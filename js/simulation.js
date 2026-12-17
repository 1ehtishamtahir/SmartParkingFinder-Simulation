import { WORLD, ZONES, PRICING, VEHICLE_TYPES, createParkingSpots } from './config.js';
import {
  HEURISTICS,
  buildRoadGraph,
  findNearestNode,
  computeNodeCongestion,
  findPathDetailed,
  findPath,
  buildBlindCruiseLoop,
} from './pathfinding.js';

const LANE_OFFSET = 12; // Right-hand traffic lateral offset (px)
const INTERSECTION_RADIUS = 34;
const STOP_LINE_DIST = 48;
const DEFAULT_SEED = 42;
const PX_TO_METRES = 0.14;
const CO2_GRAMS_PER_METRE = 0.12;

// Unparking & deadlock-prevention constants
const UNPARK_CORRIDOR_HALF_X = 36;
const UNPARK_CORRIDOR_HALF_Y = 26;
const UNPARK_APPROACH_DIST = 92;
const UNPARK_STOP_LINE_X = 56;
// Parked cars waiting longer than this threshold pre-claim the corridor so approaching
// lane traffic outside the corridor yields and opens a gap (prevents starvation).
const UNPARK_STARVATION_THRESHOLD = 3.5;
const INTERSECTION_STALL_TIMEOUT = 3.0;
const INTERSECTION_REACQUIRE_COOLDOWN = 2.5;
const DEADLOCK_WATCHDOG_SECONDS = 8.0;

const PLATE_REGEX = /^[A-Z0-9-]{3,12}$/;
const RESERVATION_GRACE_SECONDS = 20;
const ACTIVE_RESERVATION_STATUSES = new Set(['booked', 'arrived', 'parked']);

/**
 * Pure pricing helper: quotes base rate, dynamic surge multiplier, and effective hourly rate
 * for a zone at the given occupancy percentage (0..100). Accessible bays never surge.
 */
export function quoteRate(zone, occupancyPercent) {
  const baseRate = ZONES[zone]?.rate ?? 4;
  const occ = Number.isFinite(occupancyPercent) ? Math.max(0, occupancyPercent) : 0;

  let multiplier = 1.0;
  if (!PRICING.nonSurgeZones.includes(zone)) {
    for (const tier of PRICING.surgeThresholds) {
      if (occ >= tier.minOccupancyPct) {
        multiplier = tier.multiplier;
        break;
      }
    }
  }

  return {
    baseRate,
    multiplier,
    hourlyRate: baseRate * multiplier,
  };
}

/**
 * Pure billing helper: computes parking fee for a stay in demo minutes
 * (1 simulation second = 1 parking minute), applying the 15-minute minimum
 * and rounding only the final fee to the nearest cent.
 */
export function calculateFee(hourlyRate, parkedMinutes) {
  const rate = Number.isFinite(hourlyRate) && hourlyRate > 0 ? hourlyRate : 0;
  const mins = Number.isFinite(parkedMinutes) && parkedMinutes > 0 ? parkedMinutes : 0;
  const chargeableMinutes = Math.max(PRICING.minChargeMinutes, mins);
  const rawFee = (rate * chargeableMinutes) / 60;
  return Math.round(rawFee * 100) / 100;
}

function createMulberry32(seed) {
  let a = seed >>> 0;
  return function nextRandom() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ParkingSimulation {
  constructor(seed = DEFAULT_SEED) {
    this.mode = 'smart-heuristic'; // 'smart-heuristic' | 'smart-nearest' | 'smart-balanced' | 'blind-cruise'
    this.heuristicId = 'manhattan'; // 'manhattan' | 'euclidean' | 'dijkstra'
    this.speed = 1;
    this.paused = false;
    this.arrivalRate = 45; // 0..100
    this.avgDwell = 18; // seconds
    this.showRoutes = true;
    this.showSensors = true;
    this.showAstar = true;
    this.showTraffic = true;

    this.seed = seed >>> 0;
    this._rng = createMulberry32(this.seed);

    this.events = [];
    this.onEvent = null;
    this.onReservationsChange = null;
    this.onReceiptsChange = null;

    this.reset(this.seed);
  }

  random() {
    return this._rng();
  }

  reset(seed = this.seed) {
    this.seed = (seed ?? DEFAULT_SEED) >>> 0;
    this._rng = createMulberry32(this.seed);

    this.spots = createParkingSpots();
    this.graph = buildRoadGraph(this.spots);
    this.intersections = this.buildIntersections();
    this.vehicles = [];
    this.nextVehicleId = 1;
    this.reservations = [];
    this.nextReservationId = 1;
    this.receipts = [];
    this.nextReceiptId = 1;

    this.simTime = 0;
    this.spawnAccumulator = 0;
    this.historyTimer = 0;
    this.occupancyHistory = [];

    this.stats = {
      vehiclesSpawned: 0,
      served: 0,
      turnedAway: 0,
      totalSearchTime: 0,
      completedSearches: 0,
      completedSearchDistance: 0,
      totalSearchDistance: 0,
      totalWalkDistance: 0,
      totalWaitTime: 0,
      wrongZoneParked: 0,
      totalNodesExpanded: 0,
      astarRuns: 0,
      yieldsCount: 0,
      collisions: 0,
      deadlockRecoveries: 0,
      totalRevenue: 0,
      paymentsCount: 0,
      revenueByZone: {
        standard: 0,
        ev: 0,
        accessible: 0,
        express: 0,
      },
    };

    this.gateEntryOpen = 0;
    this.gateExitOpen = 0;

    this.selectedSpotId = null;
    this.selectedVehicleId = null;
    this.activeVipId = null;

    this.events = [];
    this.seedInitialOccupancy();
    this.logEvent(
      `A* (${HEURISTICS[this.heuristicId].label}) + Traffic Controller & Collision Avoidance online.`,
      'assign'
    );
    this.notifyReservationsChanged();
    this.notifyReceiptsChanged();
  }

  notifyReservationsChanged() {
    if (typeof this.onReservationsChange === 'function') {
      this.onReservationsChange();
    }
  }

  notifyReceiptsChanged() {
    if (typeof this.onReceiptsChange === 'function') {
      this.onReceiptsChange();
    }
  }

  buildIntersections() {
    const list = [];
    for (let r = 0; r < WORLD.lanesY.length; r++) {
      for (let c = 0; c < WORLD.spinesX.length; c++) {
        list.push({
          id: `I_${r}_${c}`,
          x: WORLD.spinesX[c],
          y: WORLD.lanesY[r],
          holderId: null, // vehicle ID currently granted right-of-way
          axis: null,     // 'h' | 'v'
          queueCount: 0,
          lockAge: 0,
          holderStallTime: 0,
          cooldowns: new Map(),
        });
      }
    }
    return list;
  }

  seedInitialOccupancy() {
    const shuffled = [...this.spots];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    const count = Math.floor(this.spots.length * 0.32);

    for (let i = 0; i < count; i++) {
      const spot = shuffled[i];
      const vType = this.pickTypeForZone(spot.zone);
      const spec = VEHICLE_TYPES[vType];
      const color = spec.colors[Math.floor(this.random() * spec.colors.length)];
      const id = this.nextVehicleId++;
      const dwell = this.randomDwell(vType);
      // Preserve exact RNG draw order: maxSpeed before dwellRemaining
      const maxSpeed = 105 + this.random() * 18;
      const dwellRemaining = dwell * (0.25 + this.random() * 0.75);
      // Pre-seeded vehicles lock at base rate (1.00x) and back-date parkedAt to reflect
      // time already spent parked before simTime = 0, so exit receipts reflect their full stay.
      const baseRate = ZONES[spot.zone]?.rate ?? 4;

      const v = {
        id,
        type: vType,
        color,
        isVip: false,
        plate: null,
        reservationId: null,
        x: spot.cx,
        y: spot.cy,
        angle: spot.parkAngle,
        speed: 0,
        maxSpeed,
        state: 'parked',
        spotId: spot.id,
        waypoints: [],
        waypointIdx: 0,
        searchTime: 0,
        distanceDriven: 0,
        waitTime: 0,
        dwellRemaining,
        dwellTotal: dwell,
        lockedBaseRate: baseRate,
        lockedMultiplier: 1.0,
        lockedHourlyRate: baseRate,
        parkedAt: -(dwell - dwellRemaining),
        unparkStartedAt: null,
        astarMeta: null,
        yielding: false,
        yieldReason: null,
        waitTimer: 0,
        stoppedTime: 0,
        unparkWaitTime: 0,
        unparkCorridor: null,
        recoveryPriorityTimer: 0,
        recoveryCooldown: 0,
      };

      spot.status = 'occupied';
      spot.occupantId = id;
      spot.chargeLevel = spot.zone === 'ev' ? 20 + this.random() * 60 : 0;
      this.vehicles.push(v);
    }

    this.occupancyHistory.push(this.getOccupancyPercent());
  }

  pickTypeForZone(zone) {
    if (zone === 'ev') return 'ev';
    if (zone === 'accessible') return 'accessible';
    if (zone === 'express') return 'express';
    return 'standard';
  }

  pickRandomVehicleType() {
    const r = this.random();
    if (r < 0.52) return 'standard';
    if (r < 0.76) return 'ev';
    if (r < 0.88) return 'accessible';
    return 'express';
  }

  randomDwell(type) {
    const mult = VEHICLE_TYPES[type]?.dwellMultiplier ?? 1;
    return Math.max(5, this.avgDwell * mult * (0.65 + this.random() * 0.7));
  }

  logEvent(text, kind = 'info') {
    const mm = String(Math.floor(this.simTime / 60)).padStart(2, '0');
    const ss = String(Math.floor(this.simTime % 60)).padStart(2, '0');
    const item = { time: `${mm}:${ss}`, text, kind };
    this.events.unshift(item);
    if (this.events.length > 40) this.events.pop();
    if (this.onEvent) this.onEvent(item);
  }

  getSpot(id) {
    return this.spots.find((s) => s.id === id) || null;
  }

  getVehicle(id) {
    return this.vehicles.find((v) => v.id === id) || null;
  }

  /**
   * Computes a multi-factor heuristic score H(spot, vehicle) — lower is better.
   */
  evaluateSpotHeuristic(
    spot,
    vehicle,
    congestionMap,
    zoneOccupancyRatio,
    astarDriveCost = null,
    modeOverride = null
  ) {
    const mode = modeOverride || this.mode;
    const spec = VEHICLE_TYPES[vehicle.type];
    const walkDist =
      vehicle.type === 'express'
        ? Math.hypot(spot.cx - WORLD.exitGate.x, spot.cy - WORLD.exitGate.y)
        : spot.distToPlaza;

    const driveCost =
      astarDriveCost != null
        ? astarDriveCost
        : Math.abs(vehicle.x - spot.cx) + Math.abs(vehicle.y - spot.laneY);

    const laneCongestion = congestionMap.get(spot.laneNodeId) ?? 0;
    const prefIdx = spec.preferredZones.indexOf(spot.zone);
    const zonePenalty = prefIdx === 0 ? 0 : prefIdx > 0 ? 180 : 340;
    const loadPenalty = (zoneOccupancyRatio[spot.zone] ?? 0) * 140;

    let totalScore;
    if (mode === 'smart-nearest') {
      totalScore = walkDist + zonePenalty * 2;
    } else if (mode === 'smart-balanced') {
      // Zone Balanced scoring (lower is better):
      //   walkDist * 0.55 + zoneOccupancyRatio * 520 + secondaryPrefOffset
      // - At equal zone loads, the 90-point secondary-preference offset keeps vehicles in
      //   their primary preferred zone (choosing the nearer bay within it).
      // - Under unequal load (e.g. 90% in primary vs 10% in secondary => 416-point load gap),
      //   zone load outweighs the 90-point offset plus a moderate walking-distance disadvantage.
      const balancedZoneOffset = prefIdx === 0 ? 0 : prefIdx > 0 ? 90 : 340;
      const zoneOcc = zoneOccupancyRatio[spot.zone] ?? 0;
      totalScore = walkDist * 0.55 + zoneOcc * 520 + balancedZoneOffset;
    } else {
      totalScore =
        driveCost * 0.45 +
        walkDist * 0.55 +
        laneCongestion * 1.4 +
        zonePenalty +
        loadPenalty * 0.5;
    }

    return {
      totalScore,
      driveCost: Math.round(driveCost),
      walkDist: Math.round(walkDist),
      laneCongestion: Math.round(laneCongestion),
      zonePenalty,
      loadPenalty: Math.round(loadPenalty),
    };
  }

  /**
   * Applies Right-Hand Traffic (RHT) lateral lane offset to road waypoints
   * so opposing traffic flows cleanly on separate lanes without head-on collisions.
   */
  applyRightHandLanes(rawWaypoints, finalBayPoint = null) {
    if (!rawWaypoints || rawWaypoints.length === 0) return [];
    const out = [];

    for (let i = 0; i < rawWaypoints.length; i++) {
      const cur = rawWaypoints[i];
      const prev = i > 0 ? rawWaypoints[i - 1] : null;
      const next = i < rawWaypoints.length - 1 ? rawWaypoints[i + 1] : null;

      if (!prev && next) {
        const off = rightOffset(cur, next, LANE_OFFSET);
        out.push({ x: cur.x + off.x, y: cur.y + off.y, isRoad: true });
      } else if (prev && !next) {
        const off = rightOffset(prev, cur, LANE_OFFSET);
        out.push({ x: cur.x + off.x, y: cur.y + off.y, isRoad: true });
      } else if (prev && next) {
        // At a corner, combine incoming & outgoing right-hand lane offsets for a clean turn apex
        const inOff = rightOffset(prev, cur, LANE_OFFSET);
        const outOff = rightOffset(cur, next, LANE_OFFSET);
        const isParallel = Math.abs(inOff.x - outOff.x) < 0.1 && Math.abs(inOff.y - outOff.y) < 0.1;
        if (isParallel) {
          out.push({ x: cur.x + inOff.x, y: cur.y + inOff.y, isRoad: true });
        } else {
          out.push({ x: cur.x + inOff.x + outOff.x, y: cur.y + inOff.y + outOff.y, isRoad: true });
        }
      } else {
        out.push({ x: cur.x, y: cur.y, isRoad: true });
      }
    }

    if (finalBayPoint) {
      out.push({ x: finalBayPoint.x, y: finalBayPoint.y, isRoad: false });
    }
    return out;
  }

  /**
   * Pure spot-choice helper: evaluates free bays using the current (or overridden)
   * smart mode without mutating spots, vehicles, or A* stats.
   */
  chooseBestSpot(vehicleLike, fromNodeId = 'ENTRY', options = {}) {
    const excludeSet = options.excludeSpotIds ? new Set(options.excludeSpotIds) : null;
    const mode = options.mode || this.mode;
    const freeSpots = this.spots.filter(
      (s) => s.status === 'free' && !(excludeSet && excludeSet.has(s.id))
    );
    if (freeSpots.length === 0) return null;

    const spec = VEHICLE_TYPES[vehicleLike.type];
    if (!spec) return null;
    const congestionMap = computeNodeCongestion(this.graph, this.vehicles, vehicleLike.id ?? -1);

    const zoneOccupancyRatio = {};
    for (const zKey of Object.keys(ZONES)) {
      const allZ = this.spots.filter((s) => s.zone === zKey && s.status !== 'blocked');
      const usedZ = allZ.filter(
        (s) => s.status === 'occupied' || s.status === 'reserved' || s.status === 'booked'
      );
      zoneOccupancyRatio[zKey] = allZ.length ? usedZ.length / allZ.length : 1;
    }

    let candidates = [];
    if (mode === 'smart-balanced') {
      // Zone Balanced evaluates free bays across ALL preferred zones so load can balance across zones
      candidates = freeSpots.filter((s) => spec.preferredZones.includes(s.zone));
    } else {
      for (const z of spec.preferredZones) {
        const inZone = freeSpots.filter((s) => s.zone === z);
        if (inZone.length > 0) {
          candidates = inZone;
          break;
        }
      }
    }
    if (candidates.length === 0) {
      const nonAccessible = freeSpots.filter((s) => s.zone !== 'accessible');
      candidates = nonAccessible.length > 0 ? nonAccessible : freeSpots;
    }

    const preRanked = candidates
      .map((spot) => ({
        spot,
        est: this.evaluateSpotHeuristic(spot, vehicleLike, congestionMap, zoneOccupancyRatio, null, mode),
      }))
      .sort((a, b) => a.est.totalScore - b.est.totalScore);

    const shortlist = mode === 'smart-heuristic' ? preRanked.slice(0, 4) : preRanked.slice(0, 1);

    let bestChoice = null;
    for (const item of shortlist) {
      const astar = findPathDetailed(this.graph, fromNodeId, item.spot.laneNodeId, {
        heuristicId: this.heuristicId,
        congestionMap: mode === 'smart-heuristic' ? congestionMap : null,
      });
      const evalRes = this.evaluateSpotHeuristic(
        item.spot,
        vehicleLike,
        congestionMap,
        zoneOccupancyRatio,
        astar.totalCost,
        mode
      );
      if (!bestChoice || evalRes.totalScore < bestChoice.evalRes.totalScore) {
        bestChoice = { spot: item.spot, astar, evalRes };
      }
    }

    return bestChoice;
  }

  /**
   * Smart spot assignment using Heuristic Evaluation + Congestion-Aware A* Pathfinding.
   */
  assignSpot(vehicle, fromNodeId = 'ENTRY') {
    const bestChoice = this.chooseBestSpot(vehicle, fromNodeId);
    if (!bestChoice) return null;

    const { spot: chosen, astar, evalRes } = bestChoice;
    // Lock rate immediately before marking bay reserved (preserve existing lock if rerouted)
    if (vehicle.lockedHourlyRate == null) {
      const quote = quoteRate(chosen.zone, this.getExactOccupancyPercent());
      vehicle.lockedBaseRate = quote.baseRate;
      vehicle.lockedMultiplier = quote.multiplier;
      vehicle.lockedHourlyRate = quote.hourlyRate;
    }

    chosen.status = 'reserved';
    chosen.reservedBy = vehicle.id;
    vehicle.spotId = chosen.id;

    vehicle.waypoints = this.applyRightHandLanes(astar.waypoints, { x: chosen.cx, y: chosen.cy });
    vehicle.waypointIdx = 0;
    vehicle.state = 'entering';
    vehicle.astarMeta = {
      heuristicId: astar.heuristicId,
      nodesExpanded: astar.nodesExpanded,
      pathCost: Math.round(astar.totalCost),
      visitedNodes: astar.visitedNodes,
      heuristicScore: Number((evalRes.totalScore / 10).toFixed(1)),
      breakdown: evalRes,
    };

    this.stats.totalNodesExpanded += astar.nodesExpanded;
    this.stats.astarRuns++;

    return chosen;
  }

  getReservation(reservationId) {
    return this.reservations.find((r) => r.id === reservationId) || null;
  }

  generateEntryCode() {
    const activeCodes = new Set(
      this.reservations
        .filter((r) => ACTIVE_RESERVATION_STATUSES.has(r.status))
        .map((r) => r.entryCode)
    );
    for (let attempt = 0; attempt < 50; attempt++) {
      const num = 1000 + Math.floor(this.random() * 9000);
      const code = `SPF-${num}`;
      if (!activeCodes.has(code)) return code;
    }
    return `SPF-${String(this.nextReservationId).padStart(4, '0')}`;
  }

  /**
   * Books a suitable bay in advance for a future arrival (in-memory only).
   * Uses the current smart scoring mode, falling back to smart-heuristic when live mode is Blind Cruise.
   */
  createReservation({ plate, vehicleType, arrivalInSeconds } = {}) {
    const normalizedPlate = String(plate ?? '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '-');

    if (!PLATE_REGEX.test(normalizedPlate)) {
      return {
        ok: false,
        error: 'Plate must be 3–12 characters using letters, numbers, or hyphens (e.g. ABC-123).',
      };
    }

    if (!VEHICLE_TYPES[vehicleType]) {
      return { ok: false, error: 'Choose a valid vehicle type (Standard, EV, Accessible, or Express).' };
    }

    const arrivalSec = Number(arrivalInSeconds);
    if (!Number.isFinite(arrivalSec) || arrivalSec <= 0) {
      return { ok: false, error: 'Arrival time must be a positive number of demo minutes.' };
    }

    const duplicate = this.reservations.find(
      (r) => r.plate === normalizedPlate && ACTIVE_RESERVATION_STATUSES.has(r.status)
    );
    if (duplicate) {
      return {
        ok: false,
        error: `Plate ${normalizedPlate} already has an active reservation (${duplicate.entryCode} · Bay ${duplicate.spotId}).`,
      };
    }

    const scoringMode = this.mode === 'blind-cruise' ? 'smart-heuristic' : this.mode;
    const choice = this.chooseBestSpot(
      {
        id: -1,
        type: vehicleType,
        x: WORLD.entryGate.x,
        y: WORLD.entryGate.y + LANE_OFFSET,
      },
      'ENTRY',
      { mode: scoringMode }
    );
    if (!choice) {
      return { ok: false, error: 'No suitable free bay is currently available to book.' };
    }

    const id = this.nextReservationId++;
    const entryCode = this.generateEntryCode();
    const createdAt = this.simTime;
    const arrivalAt = createdAt + arrivalSec;
    const expiresAt = arrivalAt + RESERVATION_GRACE_SECONDS;
    // Lock rate at booking time using occupancy immediately before this bay becomes booked
    const quote = quoteRate(choice.spot.zone, this.getExactOccupancyPercent());

    const reservation = {
      id,
      plate: normalizedPlate,
      vehicleType,
      spotId: choice.spot.id,
      originalSpotId: choice.spot.id,
      reassignedFrom: null,
      createdAt,
      arrivalAt,
      expiresAt,
      entryCode,
      status: 'booked',
      noShow: false,
      lockedBaseRate: quote.baseRate,
      lockedMultiplier: quote.multiplier,
      lockedHourlyRate: quote.hourlyRate,
    };

    choice.spot.status = 'booked';
    choice.spot.reservationId = id;
    choice.spot.reservedBy = null;

    this.reservations.push(reservation);
    this.logEvent(
      `Reservation ${entryCode}: ${normalizedPlate} booked ${VEHICLE_TYPES[vehicleType].label} bay ${choice.spot.id} at $${quote.hourlyRate.toFixed(2)}/hr (${quote.multiplier.toFixed(2)}×), arriving in ${Math.round(arrivalSec)} demo minutes.`,
      'assign'
    );
    this.notifyReservationsChanged();

    return { ok: true, reservation };
  }

  cancelReservation(reservationId) {
    const res = this.getReservation(reservationId);
    if (!res) {
      return { ok: false, error: 'Reservation not found.' };
    }
    if (res.status !== 'booked') {
      return { ok: false, error: 'Only booked reservations can be cancelled.' };
    }

    const spot = this.getSpot(res.spotId);
    if (spot && spot.status === 'booked' && spot.reservationId === res.id) {
      spot.status = 'free';
      spot.reservationId = null;
    }

    res.status = 'cancelled';
    this.logEvent(
      `Reservation ${res.entryCode} (${res.plate}) cancelled — Bay ${res.spotId} released.`,
      'leave'
    );
    this.notifyReservationsChanged();
    return { ok: true };
  }

  simulateNoShow(reservationId) {
    const res = this.getReservation(reservationId);
    if (!res) {
      return { ok: false, error: 'Reservation not found.' };
    }
    if (res.status !== 'booked') {
      return { ok: false, error: 'Only booked reservations can be marked No-Show.' };
    }

    res.noShow = true;
    res.expiresAt = Math.max(this.simTime, Math.min(res.expiresAt, this.simTime + 5));
    this.logEvent(
      `Reservation ${res.entryCode} (${res.plate}) marked No-Show — Bay ${res.spotId} will release after grace expiry.`,
      'warn'
    );
    this.notifyReservationsChanged();
    return { ok: true };
  }

  updateReservations() {
    for (const res of this.reservations) {
      if (res.status !== 'booked') continue;

      if (res.noShow) {
        if (this.simTime >= res.expiresAt) {
          const spot = this.getSpot(res.spotId);
          if (spot && spot.status === 'booked' && spot.reservationId === res.id) {
            spot.status = 'free';
            spot.reservationId = null;
          }
          res.status = 'expired';
          this.logEvent(
            `Reservation ${res.entryCode} (${res.plate}) expired (No-Show) — Bay ${res.spotId} released.`,
            'warn'
          );
          this.notifyReservationsChanged();
        }
        continue;
      }

      if (this.simTime >= res.arrivalAt) {
        this.spawnVehicle(res.vehicleType, true, {
          plate: res.plate,
          reservationId: res.id,
          assignedSpotId: res.spotId,
        });
      }
    }
  }

  /**
   * Spawns a vehicle at the entry gate only when safe headway is clear.
   * Supports optional reservation arrival via options: { plate, reservationId, assignedSpotId }.
   */
  spawnVehicle(type = null, isVip = false, options = {}) {
    const entryX = WORLD.entryGate.x;
    const entryY = WORLD.entryGate.y + LANE_OFFSET;

    const isReservedArrival = options && options.reservationId != null;
    let reservation = null;
    let bookedSpot = null;

    if (isReservedArrival) {
      reservation = this.getReservation(options.reservationId);
      bookedSpot = this.getSpot(options.assignedSpotId ?? reservation?.spotId);
      if (
        !reservation ||
        reservation.status !== 'booked' ||
        !bookedSpot ||
        bookedSpot.status !== 'booked' ||
        bookedSpot.reservationId !== reservation.id
      ) {
        return null;
      }
    }

    // Enforce safe entry headway to prevent spawn collisions
    const entryBlocked = this.vehicles.some(
      (v) => v.state !== 'parked' && Math.hypot(v.x - entryX, v.y - entryY) < 58
    );
    if (entryBlocked) return null;

    const vType = type || (reservation ? reservation.vehicleType : this.pickRandomVehicleType());
    const spec = VEHICLE_TYPES[vType];
    const guided = isVip || isReservedArrival;
    const color = guided
      ? '#06b6d4'
      : spec.colors[Math.floor(this.random() * spec.colors.length)];

    if (!isReservedArrival) {
      const freeCount = this.spots.filter((s) => s.status === 'free').length;
      if (freeCount === 0) {
        this.stats.turnedAway++;
        this.logEvent(`Lot full — incoming ${spec.label} diverted at gate.`, 'warn');
        return null;
      }
    }

    const id = this.nextVehicleId++;
    const vehicle = {
      id,
      type: vType,
      color,
      isVip: guided,
      plate: isReservedArrival ? (options.plate ?? reservation.plate) : null,
      reservationId: isReservedArrival ? reservation.id : null,
      x: entryX,
      y: entryY,
      angle: 0,
      speed: 55,
      maxSpeed: guided ? 124 : 102 + this.random() * 16,
      state: 'entering',
      spotId: null,
      waypoints: [],
      waypointIdx: 0,
      searchTime: 0,
      distanceDriven: 0,
      waitTime: 0,
      dwellRemaining: this.randomDwell(vType),
      dwellTotal: 0,
      lockedBaseRate: isReservedArrival ? reservation.lockedBaseRate : null,
      lockedMultiplier: isReservedArrival ? reservation.lockedMultiplier : null,
      lockedHourlyRate: isReservedArrival ? reservation.lockedHourlyRate : null,
      parkedAt: null,
      unparkStartedAt: null,
      astarMeta: null,
      yielding: false,
      yieldReason: null,
      waitTimer: 0,
      stoppedTime: 0,
      unparkWaitTime: 0,
      unparkCorridor: null,
      recoveryPriorityTimer: 0,
      recoveryCooldown: 0,
    };
    vehicle.dwellTotal = vehicle.dwellRemaining;

    if (isReservedArrival) {
      const routingMode = this.mode === 'blind-cruise' ? 'smart-heuristic' : this.mode;
      const congestionMap = computeNodeCongestion(this.graph, this.vehicles, vehicle.id);
      const zoneOccupancyRatio = {};
      for (const zKey of Object.keys(ZONES)) {
        const allZ = this.spots.filter((s) => s.zone === zKey && s.status !== 'blocked');
        const usedZ = allZ.filter(
          (s) => s.status === 'occupied' || s.status === 'reserved' || s.status === 'booked'
        );
        zoneOccupancyRatio[zKey] = allZ.length ? usedZ.length / allZ.length : 1;
      }

      const astar = findPathDetailed(this.graph, 'ENTRY', bookedSpot.laneNodeId, {
        heuristicId: this.heuristicId,
        congestionMap: routingMode === 'smart-heuristic' ? congestionMap : null,
      });
      const evalRes = this.evaluateSpotHeuristic(
        bookedSpot,
        vehicle,
        congestionMap,
        zoneOccupancyRatio,
        astar.totalCost,
        routingMode
      );

      bookedSpot.status = 'reserved';
      bookedSpot.reservedBy = vehicle.id;
      vehicle.spotId = bookedSpot.id;
      vehicle.waypoints = this.applyRightHandLanes(astar.waypoints, {
        x: bookedSpot.cx,
        y: bookedSpot.cy,
      });
      vehicle.waypointIdx = 0;
      vehicle.state = 'entering';
      vehicle.astarMeta = {
        heuristicId: astar.heuristicId,
        nodesExpanded: astar.nodesExpanded,
        pathCost: Math.round(astar.totalCost),
        visitedNodes: astar.visitedNodes,
        heuristicScore: Number((evalRes.totalScore / 10).toFixed(1)),
        breakdown: evalRes,
      };

      this.stats.totalNodesExpanded += astar.nodesExpanded;
      this.stats.astarRuns++;

      reservation.status = 'arrived';
      this.activeVipId = vehicle.id;
      this.selectedVehicleId = vehicle.id;
      this.selectedSpotId = null;

      this.logEvent(
        `Reservation ${reservation.entryCode} (${vehicle.plate}) arrived → Guided to ${bookedSpot.id} via A* (${vehicle.astarMeta.nodesExpanded} nodes).`,
        'vip'
      );
      this.notifyReservationsChanged();
    } else if (this.mode === 'blind-cruise' && !guided) {
      vehicle.state = 'cruising';
      vehicle.waypoints = this.applyRightHandLanes(buildBlindCruiseLoop(this.graph));
      vehicle.waypointIdx = 0;
    } else {
      const spot = this.assignSpot(vehicle, 'ENTRY');
      if (!spot) return null;
      const overflow = !spec.preferredZones.includes(spot.zone);
      if (guided) {
        this.activeVipId = vehicle.id;
        this.selectedVehicleId = vehicle.id;
        this.selectedSpotId = null;
        this.logEvent(
          `GUIDED Car #${id} (${spec.label}) → ${spot.id} via A* (${vehicle.astarMeta.nodesExpanded} nodes, H=${vehicle.astarMeta.heuristicScore})`,
          'vip'
        );
      } else if (overflow) {
        this.logEvent(
          `Car #${id} (${spec.label}) overflow → Assigned ${spot.id}`,
          'assign'
        );
      }
    }

    this.vehicles.push(vehicle);
    this.stats.vehiclesSpawned++;
    this.gateEntryOpen = 1;
    return vehicle;
  }

  toggleSpotBlocked(spotId) {
    const spot = this.getSpot(spotId);
    if (!spot) return;

    if (spot.status === 'blocked') {
      spot.status = 'free';
      spot.reservationId = null;
      spot.reservedBy = null;
      spot.sensorHealth = 99;
      this.logEvent(`Sensor ${spot.id} restored online (Available).`, 'leave');
      return;
    }

    if (spot.status === 'occupied') {
      const occ = this.getVehicle(spot.occupantId);
      if (occ) occ.dwellRemaining = 0.2;
      this.logEvent(`Maintenance requested on ${spot.id} — clearing occupant.`, 'warn');
      return;
    }

    if (spot.status === 'booked') {
      const res = spot.reservationId != null ? this.getReservation(spot.reservationId) : null;
      if (res && res.status === 'booked') {
        const scoringMode = this.mode === 'blind-cruise' ? 'smart-heuristic' : this.mode;
        const replacement = this.chooseBestSpot(
          {
            id: -1,
            type: res.vehicleType,
            x: WORLD.entryGate.x,
            y: WORLD.entryGate.y + LANE_OFFSET,
          },
          'ENTRY',
          { excludeSpotIds: [spot.id], mode: scoringMode }
        );

        spot.status = 'blocked';
        spot.reservationId = null;
        spot.reservedBy = null;
        spot.sensorHealth = 0;

        if (replacement) {
          replacement.spot.status = 'booked';
          replacement.spot.reservationId = res.id;
          replacement.spot.reservedBy = null;
          res.reassignedFrom = res.reassignedFrom || spot.id;
          res.spotId = replacement.spot.id;
          this.logEvent(
            `Spot ${spot.id} blocked! Reservation ${res.entryCode} (${res.plate}) reassigned → ${replacement.spot.id} (rate locked at $${res.lockedHourlyRate.toFixed(2)}/hr).`,
            'warn'
          );
        } else {
          res.status = 'cancelled';
          this.logEvent(
            `Spot ${spot.id} sensor fault & no alternate bay — Reservation ${res.entryCode} (${res.plate}) cancelled.`,
            'warn'
          );
        }
        this.notifyReservationsChanged();
      } else {
        spot.status = 'blocked';
        spot.reservationId = null;
        spot.reservedBy = null;
        spot.sensorHealth = 0;
        this.logEvent(`Spot ${spot.id} marked out-of-service / blocked.`, 'warn');
      }
      return;
    }

    const prevReserverId = spot.reservedBy;
    const prevReservationId = spot.reservationId;
    spot.status = 'blocked';
    spot.reservedBy = null;
    spot.reservationId = null;
    spot.sensorHealth = 0;

    if (prevReserverId != null) {
      const car = this.getVehicle(prevReserverId);
      if (car && (car.state === 'entering' || car.state === 'parking')) {
        const nearestNode = findNearestNode(this.graph, car.x, car.y);
        car.spotId = null;
        const newSpot = this.assignSpot(car, nearestNode);
        if (newSpot) {
          if (prevReservationId != null) {
            const res = this.getReservation(prevReservationId);
            if (res) {
              res.spotId = newSpot.id;
              newSpot.reservationId = res.id;
              this.notifyReservationsChanged();
            }
          }
          this.logEvent(
            `Spot ${spot.id} blocked! Car #${car.id} A* rerouted → ${newSpot.id} (${car.astarMeta.nodesExpanded} nodes).`,
            'warn'
          );
        } else {
          if (prevReservationId != null) {
            const res = this.getReservation(prevReservationId);
            if (res) {
              res.status = 'cancelled';
              this.notifyReservationsChanged();
            }
          }
          this.sendToExit(car);
          this.logEvent(
            `Spot ${spot.id} blocked & no alternate bays — Car #${car.id} exiting.`,
            'warn'
          );
        }
      }
    } else {
      this.logEvent(`Spot ${spot.id} marked out-of-service / blocked.`, 'warn');
    }
  }

  sendToExit(car) {
    const nearestNode = findNearestNode(this.graph, car.x, car.y);
    const raw = findPath(this.graph, nearestNode, 'EXIT', {
      heuristicId: this.heuristicId,
    });
    car.waypoints = this.applyRightHandLanes(raw);
    car.waypointIdx = 0;
    car.state = 'exiting';
  }

  isInsideAnyIntersection(v) {
    for (const inter of this.intersections) {
      if (Math.hypot(v.x - inter.x, v.y - inter.y) < INTERSECTION_RADIUS) {
        return true;
      }
    }
    return false;
  }

  /**
   * Shared, strictly antisymmetric priority comparator between two moving vehicles.
   * Returns < 0 if `a` has higher priority than `b`, > 0 if `b` has higher priority.
   * Order: recovery boost > committed unparking > inside intersection > longest wait > lowest ID.
   */
  compareVehiclePriority(a, b) {
    if (a.id === b.id) return 0;

    const aRec = a.recoveryPriorityTimer > 0 ? 1 : 0;
    const bRec = b.recoveryPriorityTimer > 0 ? 1 : 0;
    if (aRec !== bRec) return bRec - aRec;

    const aUnpark = a.state === 'unparking' ? 1 : 0;
    const bUnpark = b.state === 'unparking' ? 1 : 0;
    if (aUnpark !== bUnpark) return bUnpark - aUnpark;

    const aIn = this.isInsideAnyIntersection(a) ? 1 : 0;
    const bIn = this.isInsideAnyIntersection(b) ? 1 : 0;
    if (aIn !== bIn) return bIn - aIn;

    if (Math.abs(a.waitTimer - b.waitTimer) > 0.6) {
      return b.waitTimer - a.waitTimer;
    }

    return a.id - b.id;
  }

  /**
   * Returns true if `a` (at optional position ax, ay) and `b` are traveling in
   * opposite parallel right-hand lanes with safe lateral clearance.
   */
  isOppositeParallelLane(a, b, ax = a.x, ay = a.y) {
    const sameHeading = Math.cos(a.angle - b.angle);
    if (sameHeading >= -0.75) return false;
    const dx = b.x - ax;
    const dy = b.y - ay;
    const dist = Math.hypot(dx, dy);
    if (dist < 20) return false;
    const lateral = Math.abs(-dx * Math.sin(a.angle) + dy * Math.cos(a.angle));
    return lateral >= 19.5;
  }

  /**
   * Central Traffic Controller: manages right-of-way locks at all 9 road intersections.
   */
  updateIntersectionController(dt) {
    for (const inter of this.intersections) {
      // Tick down lock-reacquisition cooldowns
      for (const [vid, rem] of inter.cooldowns.entries()) {
        const next = rem - dt;
        if (next <= 0) inter.cooldowns.delete(vid);
        else inter.cooldowns.set(vid, next);
      }

      // Check current lock holder
      if (inter.holderId != null) {
        const holder = this.getVehicle(inter.holderId);
        if (!holder || holder.state === 'parked') {
          inter.holderId = null;
          inter.axis = null;
          inter.lockAge = 0;
          inter.holderStallTime = 0;
        } else {
          const dist = Math.hypot(holder.x - inter.x, holder.y - inter.y);
          const dx = inter.x - holder.x;
          const dy = inter.y - holder.y;
          const headingDot = dx * Math.cos(holder.angle) + dy * Math.sin(holder.angle);

          if (dist > INTERSECTION_RADIUS + 14 || (dist >= INTERSECTION_RADIUS && headingDot <= 0)) {
            inter.holderId = null;
            inter.axis = null;
            inter.lockAge = 0;
            inter.holderStallTime = 0;
          } else {
            inter.lockAge += dt;
            // Track non-progress only while holder is still outside the physical intersection box
            if (dist >= INTERSECTION_RADIUS && holder.speed < 2) {
              inter.holderStallTime += dt;
              if (inter.holderStallTime > INTERSECTION_STALL_TIMEOUT) {
                inter.cooldowns.set(holder.id, INTERSECTION_REACQUIRE_COOLDOWN);
                inter.holderId = null;
                inter.axis = null;
                inter.lockAge = 0;
                inter.holderStallTime = 0;
              }
            } else {
              inter.holderStallTime = 0;
            }
          }
        }
      }

      // Count approaching vehicles & grant right-of-way to highest-priority waiting car
      const approaching = [];
      let occupantInside = null;
      for (const v of this.vehicles) {
        if (v.state === 'parked' || v.state === 'unparking') continue;
        const d = Math.hypot(v.x - inter.x, v.y - inter.y);
        if (d < INTERSECTION_RADIUS - 2) {
          occupantInside = v;
        }
        if (d > STOP_LINE_DIST + 16) continue;

        const dx = inter.x - v.x;
        const dy = inter.y - v.y;
        const headingDot = dx * Math.cos(v.angle) + dy * Math.sin(v.angle);
        if (d < INTERSECTION_RADIUS || headingDot > 0) {
          approaching.push({ v, d });
        }
      }

      inter.queueCount = approaching.length;

      if (inter.holderId == null && approaching.length > 0) {
        // Safety: if a car is already physically inside the conflict area, only it may hold the lock
        if (occupantInside) {
          inter.holderId = occupantInside.id;
          inter.axis =
            Math.abs(Math.cos(occupantInside.angle)) >= Math.abs(Math.sin(occupantInside.angle))
              ? 'h'
              : 'v';
          inter.lockAge = 0;
          inter.holderStallTime = 0;
        } else {
          const eligible = approaching.filter((a) => !inter.cooldowns.has(a.v.id));
          const pool = eligible.length > 0 ? eligible : approaching;

          pool.sort((a, b) => {
            const aIn = a.d < INTERSECTION_RADIUS ? 1 : 0;
            const bIn = b.d < INTERSECTION_RADIUS ? 1 : 0;
            if (aIn !== bIn) return bIn - aIn;
            const prio = this.compareVehiclePriority(a.v, b.v);
            if (prio !== 0) return prio;
            return a.d - b.d;
          });

          const winner = pool[0].v;
          inter.holderId = winner.id;
          inter.axis =
            Math.abs(Math.cos(winner.angle)) >= Math.abs(Math.sin(winner.angle)) ? 'h' : 'v';
          inter.lockAge = 0;
          inter.holderStallTime = 0;
        }
      }
    }
  }

  /**
   * Checks whether a parked vehicle's full exit corridor is clear of both
   * physically present vehicles and approaching lane traffic.
   */
  isAisleClearForUnpark(spot, vehicleId, allowApproachingYield = false) {
    for (const other of this.vehicles) {
      if (other.id === vehicleId || other.state === 'parked') continue;

      const dx = other.x - spot.cx;
      const dyLane = Math.abs(other.y - spot.laneY);

      // Physical occupancy in corridor or bay mouth — NEVER override for safety
      if (Math.abs(dx) < 42 && dyLane < 28) return false;
      if (Math.hypot(other.x - spot.cx, other.y - spot.cy) < 48) return false;

      // Do not unpark simultaneously beside another unparking car on the same aisle
      if (other.state === 'unparking' && other.unparkCorridor) {
        if (
          Math.abs(other.unparkCorridor.laneY - spot.laneY) < 10 &&
          Math.abs(other.unparkCorridor.cx - spot.cx) < 68
        ) {
          return false;
        }
      }

      // Check approaching lane traffic from either direction
      if (!allowApproachingYield && dyLane < 28 && Math.abs(dx) < UNPARK_APPROACH_DIST) {
        const headingTowardSpot = (spot.cx - other.x) * Math.cos(other.angle) > 0;
        if (headingTowardSpot && other.speed > 10) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Computes safe target speed for vehicle v using:
   *  1. Intersection right-of-way controller
   *  2. Unparking exit-corridor right-of-way (committed unparking + anti-starvation pre-claims)
   *  3. Forward lane headway & strictly antisymmetric close-quarters priority
   */
  computeSafeSpeed(v, desiredSpeed) {
    let safeSpeed = desiredSpeed;
    let yieldReason = null;

    const cos = Math.cos(v.angle);
    const sin = Math.sin(v.angle);

    // 1. Intersection Traffic Controller check (exclusive intersection clearance)
    if (v.state !== 'unparking') {
      for (const inter of this.intersections) {
        if (inter.holderId === null || inter.holderId === v.id) continue;
        const d = Math.hypot(v.x - inter.x, v.y - inter.y);
        if (d < STOP_LINE_DIST + 10 && d > INTERSECTION_RADIUS - 6) {
          const dx = inter.x - v.x;
          const dy = inter.y - v.y;
          const approaching = dx * cos + dy * sin > 8;
          if (approaching) {
            safeSpeed = 0;
            yieldReason = `Intersection ${inter.id}`;
            break;
          }
        }
      }
    }

    // 1b. Yield outside exit corridor for committed unparking cars and starving parked cars
    if (v.state !== 'unparking' && safeSpeed > 0) {
      for (const other of this.vehicles) {
        if (other.id === v.id) continue;
        let corrX = null;
        let corrLaneY = null;
        if (other.state === 'unparking' && other.unparkCorridor) {
          corrX = other.unparkCorridor.cx;
          corrLaneY = other.unparkCorridor.laneY;
        } else if (
          other.state === 'parked' &&
          other.unparkWaitTime >= UNPARK_STARVATION_THRESHOLD &&
          other.spotId
        ) {
          const sp = this.getSpot(other.spotId);
          // Only pre-claim a gap when no stopped car is already sitting inside the corridor
          if (sp) {
            const stoppedInside = this.vehicles.some(
              (c) =>
                c.id !== other.id &&
                c.state !== 'parked' &&
                c.speed < 5 &&
                Math.abs(c.x - sp.cx) < 42 &&
                Math.abs(c.y - sp.laneY) < 28
            );
            if (!stoppedInside) {
              corrX = sp.cx;
              corrLaneY = sp.laneY;
            }
          }
        } else if (
          other.state === 'entering' &&
          other.spotId &&
          other.waypointIdx === other.waypoints.length - 1 &&
          other.waitTimer >= UNPARK_STARVATION_THRESHOLD
        ) {
          const sp = this.getSpot(other.spotId);
          if (sp) {
            corrX = sp.cx;
            corrLaneY = sp.laneY;
          }
        }
        if (corrX == null) continue;

        if (Math.abs(v.y - corrLaneY) >= 28) continue;
        const dxToCorr = corrX - v.x;
        const absDx = Math.abs(dxToCorr);
        // Only yield if approaching from outside the corridor; if already inside, clear it!
        if (absDx >= 42 && absDx < UNPARK_APPROACH_DIST && dxToCorr * cos > 4) {
          if (absDx <= UNPARK_STOP_LINE_X) {
            safeSpeed = 0;
            yieldReason = yieldReason || `Unparking #${other.id}`;
          } else {
            const factor = (absDx - UNPARK_STOP_LINE_X) / (UNPARK_APPROACH_DIST - UNPARK_STOP_LINE_X);
            const capped = Math.max(10, desiredSpeed * factor);
            if (capped < safeSpeed) {
              safeSpeed = capped;
              yieldReason = yieldReason || `Unparking #${other.id}`;
            }
          }
        }
      }
    }

    // 1c. Bay-entry left-turn yield: before crossing an opposing lane into a parking bay,
    // wait on our own side of the aisle (24px lateral clearance) while oncoming cars pass.
    if (
      v.state === 'entering' &&
      v.spotId &&
      v.waypointIdx === v.waypoints.length - 1 &&
      safeSpeed > 0
    ) {
      const spot = this.getSpot(v.spotId);
      if (spot) {
        const bayBelow = spot.cy > spot.laneY;
        const stillOnFarLane = bayBelow ? v.y <= spot.laneY - 4 : v.y >= spot.laneY + 4;
        if (stillOnFarLane) {
          const crossedLaneY = bayBelow ? spot.laneY + LANE_OFFSET : spot.laneY - LANE_OFFSET;
          const oncomingDir = bayBelow ? 1 : -1; // Eastbound (+1) on bottom lane, Westbound (-1) on top lane
          for (const other of this.vehicles) {
            if (other.id === v.id || other.state === 'parked') continue;
            if (Math.abs(other.y - crossedLaneY) > 14) continue;
            if (Math.cos(other.angle) * oncomingDir < 0.5) continue;
            // Signed distance from `other` to `spot.cx` along `other`'s travel direction
            const distAheadOfOther = (spot.cx - other.x) * oncomingDir;
            const physicallyInTurnZone = distAheadOfOther > -28 && distAheadOfOther < 28;
            const oncomingApproaching =
              v.waitTimer < UNPARK_STARVATION_THRESHOLD &&
              other.speed > 8 &&
              distAheadOfOther >= 28 &&
              distAheadOfOther < 110;
            if (physicallyInTurnZone || oncomingApproaching) {
              safeSpeed = 0;
              yieldReason = yieldReason || `Oncoming #${other.id}`;
              break;
            }
          }
        }
      }
    }

    // 2. Vehicle-to-vehicle forward headway & antisymmetric close-quarters priority
    for (const other of this.vehicles) {
      if (other.id === v.id || other.state === 'parked') continue;

      const dx = other.x - v.x;
      const dy = other.y - v.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 76 || dist < 0.01) continue;

      // Ignore vehicles cleanly in the opposite parallel right-hand lane
      if (this.isOppositeParallelLane(v, other)) continue;

      // A committed unparking car must not yield to a lane car already outside its exit corridor
      if (v.state === 'unparking' && v.unparkCorridor) {
        const outsideCorridor = Math.abs(other.x - v.unparkCorridor.cx) >= UNPARK_CORRIDOR_HALF_X;
        if (outsideCorridor) continue;
      }

      const forward = dx * cos + dy * sin;
      const lateral = Math.abs(-dx * sin + dy * cos);
      const sameHeading = Math.cos(v.angle - other.angle);
      const vHasPriority = this.compareVehiclePriority(v, other) < 0;

      // Forward cone adaptive cruise & hard stop
      if (sameHeading > 0.5) {
        // Same-direction lane following
        if (forward > 2 && lateral < 20) {
          if (forward < 38) {
            safeSpeed = 0;
            yieldReason = yieldReason || `Car #${other.id}`;
          } else if (forward < 70) {
            const factor = (forward - 38) / 32;
            const capped = Math.max(10, desiredSpeed * factor);
            if (capped < safeSpeed) {
              safeSpeed = capped;
              yieldReason = yieldReason || `Headway #${other.id}`;
            }
          }
        }
      } else {
        // Crossing or perpendicular conflict:
        // Brake early enough (44px) so stopping distance (~17px) leaves >= 24px lateral
        // clearance for the crossing car to clear the conflict zone without deadlocking.
        const directBodyBlock = forward > 2 && forward < 44 && lateral < 18;
        const peripheralCrossBlock =
          forward > 2 && forward < 46 && lateral < 22 && (!vHasPriority || other.speed > 5);
        if (directBodyBlock || peripheralCrossBlock) {
          safeSpeed = 0;
          yieldReason = yieldReason || `Car #${other.id}`;
        } else if (forward >= 44 && forward < 72 && lateral < 22) {
          const factor = (forward - 44) / 28;
          const capped = Math.max(10, desiredSpeed * factor);
          if (capped < safeSpeed) {
            safeSpeed = capped;
            yieldReason = yieldReason || `Headway #${other.id}`;
          }
        }
      }

      // Close-quarters side/crossing conflict guard (strictly antisymmetric priority)
      if (dist < 32 && forward > -2) {
        if (!vHasPriority) {
          safeSpeed = 0;
          yieldReason = yieldReason || `Yield #${other.id}`;
        }
      }
    }

    return { safeSpeed, yieldReason };
  }

  /**
   * Monitors active moving vehicles for physical overlap (hard collision telemetry).
   */
  checkHardCollisions() {
    const moving = this.vehicles.filter((v) => v.state !== 'parked');
    for (let i = 0; i < moving.length; i++) {
      for (let j = i + 1; j < moving.length; j++) {
        const a = moving[i];
        const b = moving[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        // Car width is 20px, length 34px; < 19px center-to-center is a real overlap
        if (dist < 19) {
          // Gently separate along axis so simulation never gets physically entangled
          const nx = (a.x - b.x) / (dist || 1);
          const ny = (a.y - b.y) / (dist || 1);
          const push = (19 - dist) * 0.5;
          a.x += nx * push;
          a.y += ny * push;
          b.x -= nx * push;
          b.y -= ny * push;
          a.speed = 0;
          b.speed = 0;
          this.stats.collisions++;
        }
      }
    }
  }

  step(rawDt) {
    if (this.paused) return;
    const dt = Math.min(rawDt, 0.05) * this.speed;
    this.simTime += dt;

    this.gateEntryOpen = Math.max(0, this.gateEntryOpen - dt * 0.9);
    this.gateExitOpen = Math.max(0, this.gateExitOpen - dt * 0.9);

    // Process due advance reservations & No-Show expiries before ambient traffic spawns
    this.updateReservations();

    if (this.arrivalRate > 0) {
      const interval = 6.2 - (this.arrivalRate / 100) * 5.45;
      this.spawnAccumulator += dt;
      if (this.spawnAccumulator >= interval) {
        this.spawnAccumulator = 0;
        if (this.vehicles.length < 56) {
          this.spawnVehicle();
        }
      }
    }

    // Run central intersection traffic controller before moving vehicles
    this.updateIntersectionController(dt);

    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      this.updateVehicle(v, dt);

      if (v.state === 'done') {
        if (this.selectedVehicleId === v.id) this.selectedVehicleId = null;
        if (this.activeVipId === v.id) this.activeVipId = null;
        this.vehicles.splice(i, 1);
      }
    }

    this.runDeadlockWatchdog();
    this.checkHardCollisions();

    this.historyTimer += dt;
    if (this.historyTimer >= 2.0) {
      this.historyTimer = 0;
      this.occupancyHistory.push(this.getOccupancyPercent());
      if (this.occupancyHistory.length > 50) this.occupancyHistory.shift();
    }
  }

  updateVehicle(v, dt) {
    if (v.recoveryPriorityTimer > 0) {
      v.recoveryPriorityTimer = Math.max(0, v.recoveryPriorityTimer - dt);
    }
    if (v.recoveryCooldown > 0) {
      v.recoveryCooldown = Math.max(0, v.recoveryCooldown - dt);
    }

    if (v.state === 'parked') {
      v.yielding = false;
      v.yieldReason = null;
      v.waitTimer = 0;
      v.stoppedTime = 0;
      v.unparkCorridor = null;
      v.dwellRemaining -= dt;
      const spot = this.getSpot(v.spotId);
      if (spot && spot.zone === 'ev' && spot.chargeLevel < 100) {
        spot.chargeLevel = Math.min(100, spot.chargeLevel + dt * 3.5);
      }
      if (v.dwellRemaining <= 0) {
        if (spot) {
          const allowYield = v.unparkWaitTime >= UNPARK_STARVATION_THRESHOLD;
          // Wait safely in bay until exit corridor is clear
          if (!this.isAisleClearForUnpark(spot, v.id, allowYield)) {
            v.unparkWaitTime += dt;
            v.yielding = true;
            v.yieldReason = 'Aisle Traffic';
            return;
          }
          v.unparkWaitTime = 0;
          v.unparkStartedAt = this.simTime;
          v.state = 'unparking';
          v.unparkCorridor = {
            spotId: spot.id,
            cx: spot.cx,
            laneY: spot.laneY,
            minY: Math.min(spot.cy, spot.laneY) - UNPARK_CORRIDOR_HALF_Y,
            maxY: Math.max(spot.cy, spot.laneY) + UNPARK_CORRIDOR_HALF_Y,
          };
          v.waypoints = [{ x: spot.cx, y: spot.laneY + LANE_OFFSET }];
          v.waypointIdx = 0;
        } else {
          this.sendToExit(v);
        }
      }
      return;
    }

    if (v.state === 'entering' || v.state === 'cruising') {
      v.searchTime += dt;
    }

    if (v.state === 'cruising') {
      const nearbySpot = this.findAdjacentFreeSpotForCruiser(v);
      if (nearbySpot) {
        if (v.lockedHourlyRate == null) {
          const quote = quoteRate(nearbySpot.zone, this.getExactOccupancyPercent());
          v.lockedBaseRate = quote.baseRate;
          v.lockedMultiplier = quote.multiplier;
          v.lockedHourlyRate = quote.hourlyRate;
        }
        nearbySpot.status = 'reserved';
        nearbySpot.reservedBy = v.id;
        v.spotId = nearbySpot.id;
        v.waypoints = [
          { x: nearbySpot.cx, y: v.y },
          { x: nearbySpot.cx, y: nearbySpot.cy },
        ];
        v.waypointIdx = 0;
        v.state = 'entering';
      }
    }

    const target = v.waypoints[v.waypointIdx];
    if (!target) {
      this.handlePathComplete(v);
      return;
    }

    const dx = target.x - v.x;
    const dy = target.y - v.y;
    const dist = Math.hypot(dx, dy);

    if (dist < 5.5) {
      v.x = target.x;
      v.y = target.y;
      v.waypointIdx++;
      if (v.waypointIdx >= v.waypoints.length) {
        this.handlePathComplete(v);
      } else if (v.state === 'entering' && v.waypointIdx === v.waypoints.length - 1) {
        // Slow down for the 90-degree turn into the parking bay so we don't overshoot into oncoming traffic
        v.speed = Math.min(v.speed, 32);
      }
      return;
    }

    const desiredAngle = Math.atan2(dy, dx);
    v.angle = lerpAngle(v.angle, desiredAngle, Math.min(1, dt * 11));

    let desiredSpeed = v.state === 'unparking' ? 58 : v.maxSpeed;
    const finalLeg = v.state === 'entering' && v.waypointIdx === v.waypoints.length - 1;
    if (finalLeg) desiredSpeed = 60;

    const { safeSpeed, yieldReason } = this.computeSafeSpeed(v, desiredSpeed);
    const wasYielding = v.yielding;
    v.yielding = safeSpeed < desiredSpeed * 0.5;
    v.yieldReason = yieldReason;

    if (v.yielding && !wasYielding) {
      this.stats.yieldsCount++;
    }

    if (safeSpeed < 5) {
      v.waitTimer += dt;
    } else {
      v.waitTimer = Math.max(0, v.waitTimer - dt * 2);
    }

    const accel = safeSpeed > v.speed ? 195 : 360;
    if (v.speed < safeSpeed) {
      v.speed = Math.min(safeSpeed, v.speed + accel * dt);
    } else {
      v.speed = Math.max(safeSpeed, v.speed - accel * dt);
    }

    const stepDist = Math.min(dist, v.speed * dt);
    const nx = v.x + (dx / dist) * stepDist;
    const ny = v.y + (dy / dist) * stepDist;

    // Hard predictive safety envelope: never step into an occupied vehicle footprint
    let blockedByEnvelope = false;
    if (stepDist > 0.01) {
      for (const other of this.vehicles) {
        if (other.id === v.id || other.state === 'parked') continue;
        // Allow opposing cars in separate right-hand lanes (24px apart) to pass cleanly
        if (this.isOppositeParallelLane(v, other, nx, ny)) continue;

        const curD = Math.hypot(v.x - other.x, v.y - other.y);
        const nextD = Math.hypot(nx - other.x, ny - other.y);
        if (nextD >= curD) continue;

        // Hard physical protection (>19px overlap threshold)
        if (nextD < 21.5) {
          blockedByEnvelope = true;
          break;
        }
        // Soft priority buffer: only the lower-priority car holds back between 21.5px and 24.5px
        if (nextD < 24.5 && this.compareVehiclePriority(v, other) > 0) {
          blockedByEnvelope = true;
          break;
        }
      }
    }

    if (blockedByEnvelope) {
      v.speed = 0;
      v.yielding = true;
      v.yieldReason = v.yieldReason || 'Safety Envelope';
      if (safeSpeed >= 5) {
        v.waitTimer += dt;
      }
    } else {
      v.x = nx;
      v.y = ny;
      v.distanceDriven += stepDist;
    }

    if (v.speed < 1) {
      v.stoppedTime += dt;
    } else {
      v.stoppedTime = 0;
    }

    if (v.yielding || v.speed < 5) {
      v.waitTime += dt;
    }
  }

  /**
   * Last-resort safety-net watchdog: detects any non-parked vehicle stopped for > 8s,
   * traces past legitimate queue followers to the leader or cycle, releases stale locks,
   * recomputes its route if needed, and grants temporary priority without teleporting.
   */
  runDeadlockWatchdog() {
    const stalled = this.vehicles.filter(
      (v) => v.state !== 'parked' && v.stoppedTime > DEADLOCK_WATCHDOG_SECONDS && v.recoveryCooldown <= 0
    );
    if (stalled.length === 0) return;

    const findSameLaneAhead = (v) => {
      const cos = Math.cos(v.angle);
      const sin = Math.sin(v.angle);
      let closest = null;
      let bestFwd = Infinity;
      for (const other of this.vehicles) {
        if (other.id === v.id || other.state === 'parked' || other.speed >= 1) continue;
        if (Math.cos(v.angle - other.angle) <= 0.7) continue;
        const dx = other.x - v.x;
        const dy = other.y - v.y;
        const fwd = dx * cos + dy * sin;
        const lat = Math.abs(-dx * sin + dy * cos);
        if (fwd > 2 && fwd < 48 && lat < 16 && fwd < bestFwd) {
          bestFwd = fwd;
          closest = other;
        }
      }
      return closest;
    };

    const recoveredIds = new Set();
    for (const start of stalled) {
      // Follow queue chain to find the leader or cycle
      const chain = [start];
      const seen = new Set([start.id]);
      let cur = start;
      while (true) {
        const ahead = findSameLaneAhead(cur);
        if (!ahead) break;
        if (seen.has(ahead.id)) break;
        seen.add(ahead.id);
        chain.push(ahead);
        cur = ahead;
      }

      const leader = chain[chain.length - 1];
      if (recoveredIds.has(leader.id) || leader.recoveryCooldown > 0) continue;
      recoveredIds.add(leader.id);

      const waited = leader.stoppedTime;

      // Release any intersection lock held by a stalled car near this leader
      for (const inter of this.intersections) {
        if (inter.holderId != null) {
          const holder = this.getVehicle(inter.holderId);
          const nearInter = Math.hypot(leader.x - inter.x, leader.y - inter.y) < STOP_LINE_DIST + 20;
          if (nearInter && (!holder || holder.speed < 1)) {
            if (holder && holder.id !== leader.id) {
              inter.cooldowns.set(holder.id, INTERSECTION_REACQUIRE_COOLDOWN);
            }
            inter.holderId = null;
            inter.axis = null;
            inter.lockAge = 0;
            inter.holderStallTime = 0;
          }
        }
      }

      // Recompute route from nearest graph node if not on final bay-entry leg,
      // skipping waypoint[0] if it lies behind the vehicle so it never U-turns head-on into traffic.
      const onFinalBayLeg =
        leader.state === 'entering' &&
        leader.waypoints.length > 0 &&
        leader.waypointIdx >= leader.waypoints.length - 1;
      if (!onFinalBayLeg && leader.state !== 'unparking') {
        const nearestNode = findNearestNode(this.graph, leader.x, leader.y);
        let newWaypoints = null;
        if (leader.state === 'exiting') {
          const raw = findPath(this.graph, nearestNode, 'EXIT', { heuristicId: this.heuristicId });
          newWaypoints = this.applyRightHandLanes(raw);
        } else if (leader.state === 'entering' && leader.spotId) {
          const spot = this.getSpot(leader.spotId);
          if (spot) {
            const raw = findPath(this.graph, nearestNode, spot.laneNodeId, {
              heuristicId: this.heuristicId,
            });
            newWaypoints = this.applyRightHandLanes(raw, { x: spot.cx, y: spot.cy });
          }
        } else if (leader.state === 'cruising') {
          newWaypoints = this.applyRightHandLanes(buildBlindCruiseLoop(this.graph));
        }
        if (newWaypoints && newWaypoints.length > 0) {
          let startIdx = 0;
          if (newWaypoints.length > 1) {
            const toFirstDot =
              (newWaypoints[0].x - leader.x) * Math.cos(leader.angle) +
              (newWaypoints[0].y - leader.y) * Math.sin(leader.angle);
            if (toFirstDot < 0) startIdx = 1;
          }
          leader.waypoints = newWaypoints;
          leader.waypointIdx = startIdx;
        }
      }

      leader.recoveryPriorityTimer = 3.0;
      leader.recoveryCooldown = 5.0;
      leader.stoppedTime = 0;
      this.stats.deadlockRecoveries++;
      this.logEvent(
        `Deadlock recovered: Car #${leader.id} granted priority after waiting ${waited.toFixed(1)}s.`,
        'warn'
      );
    }
  }

  findAdjacentFreeSpotForCruiser(v) {
    const spec = VEHICLE_TYPES[v.type];
    for (const spot of this.spots) {
      if (spot.status !== 'free') continue;
      if (Math.abs(v.y - spot.laneY) > 22) continue;
      if (Math.abs(v.x - spot.cx) > 36) continue;
      if (v.searchTime < 9 && !spec.preferredZones.includes(spot.zone)) continue;
      return spot;
    }
    return null;
  }

  handlePathComplete(v) {
    if (v.state === 'entering') {
      const spot = this.getSpot(v.spotId);
      if (spot) {
        spot.status = 'occupied';
        spot.reservedBy = null;
        spot.occupantId = v.id;
        spot.chargeLevel = spot.zone === 'ev' ? 15 + this.random() * 25 : 0;
        v.x = spot.cx;
        v.y = spot.cy;
        v.angle = spot.parkAngle;
      }
      v.speed = 0;
      v.yielding = false;
      v.yieldReason = null;
      v.state = 'parked';
      v.parkedAt = this.simTime;
      v.unparkStartedAt = null;
      this.stats.served++;
      this.stats.completedSearches++;
      this.stats.totalSearchTime += v.searchTime;
      this.stats.completedSearchDistance += v.distanceDriven;
      this.stats.totalSearchDistance += v.distanceDriven;
      this.stats.totalWaitTime += v.waitTime;
      if (spot) {
        this.stats.totalWalkDistance += spot.distToPlaza * PX_TO_METRES;
        const spec = VEHICLE_TYPES[v.type];
        if (spec && !spec.preferredZones.includes(spot.zone)) {
          this.stats.wrongZoneParked++;
        }
      }

      if (v.reservationId != null) {
        const res = this.getReservation(v.reservationId);
        if (res && res.status === 'arrived') {
          res.status = 'parked';
          this.notifyReservationsChanged();
        }
      }

      if (v.isVip) {
        const plateTag = v.plate ? ` [${v.plate}]` : '';
        this.logEvent(
          `GUIDED Car #${v.id}${plateTag} parked in ${v.spotId} in ${v.searchTime.toFixed(1)}s.`,
          'vip'
        );
      }
    } else if (v.state === 'cruising') {
      const freeCount = this.spots.filter((s) => s.status === 'free').length;
      if (freeCount === 0 || v.searchTime > 38) {
        this.stats.turnedAway++;
        this.stats.totalSearchDistance += v.distanceDriven;
        this.sendToExit(v);
      } else {
        v.waypoints = this.applyRightHandLanes(buildBlindCruiseLoop(this.graph));
        v.waypointIdx = 0;
      }
    } else if (v.state === 'unparking') {
      v.unparkCorridor = null;
      const spot = this.getSpot(v.spotId);
      const res = v.reservationId != null ? this.getReservation(v.reservationId) : null;
      const zone = spot ? spot.zone : v.type in ZONES ? v.type : 'standard';
      const parkedMinutes = Math.max(0, (v.unparkStartedAt ?? this.simTime) - (v.parkedAt ?? this.simTime));
      const baseRate = v.lockedBaseRate ?? (ZONES[zone]?.rate ?? 4);
      const multiplier = v.lockedMultiplier ?? 1.0;
      const hourlyRate = v.lockedHourlyRate ?? baseRate * multiplier;
      const fee = calculateFee(hourlyRate, parkedMinutes);

      const receipt = {
        id: this.nextReceiptId++,
        plate: v.plate || `Car #${v.id}`,
        vehicleType: v.type,
        spotId: spot ? spot.id : v.spotId,
        zone,
        parkedMinutes,
        baseRate,
        multiplier,
        hourlyRate,
        fee,
        reserved: v.reservationId != null,
        reassignedFrom: res?.reassignedFrom || null,
        exitedAt: this.simTime,
      };
      this.receipts.unshift(receipt);
      if (this.receipts.length > 100) this.receipts.pop();
      this.stats.totalRevenue += fee;
      this.stats.paymentsCount++;
      if (zone in this.stats.revenueByZone) {
        this.stats.revenueByZone[zone] += fee;
      }
      this.notifyReceiptsChanged();

      if (spot && spot.occupantId === v.id) {
        spot.status = 'free';
        spot.occupantId = null;
        spot.reservationId = null;
        spot.chargeLevel = 0;
      }
      if (res && (res.status === 'parked' || res.status === 'arrived')) {
        res.status = 'completed';
        this.notifyReservationsChanged();
      }
      v.spotId = null;
      this.sendToExit(v);
    } else if (v.state === 'exiting') {
      this.gateExitOpen = 1;
      v.state = 'done';
    }
  }

  getExactOccupancyPercent() {
    const usable = this.spots.filter((s) => s.status !== 'blocked').length;
    if (usable === 0) return 0;
    const used = this.spots.filter(
      (s) => s.status === 'occupied' || s.status === 'reserved' || s.status === 'booked'
    ).length;
    return (used / usable) * 100;
  }

  getOccupancyPercent() {
    return Math.round(this.getExactOccupancyPercent());
  }

  getSummary() {
    const total = this.spots.length;
    const free = this.spots.filter((s) => s.status === 'free').length;
    const booked = this.spots.filter((s) => s.status === 'booked').length;
    const occupied = this.spots.filter((s) => s.status === 'occupied').length;
    const reserved = this.spots.filter((s) => s.status === 'reserved').length;
    const blocked = this.spots.filter((s) => s.status === 'blocked').length;
    const moving = this.vehicles.filter((v) => v.state !== 'parked').length;
    const yieldingNow = this.vehicles.filter((v) => v.yielding).length;
    const avgSearch =
      this.stats.completedSearches > 0
        ? this.stats.totalSearchTime / this.stats.completedSearches
        : 0;
    const avgNodesExpanded =
      this.stats.astarRuns > 0
        ? this.stats.totalNodesExpanded / this.stats.astarRuns
        : 0;
    const searchDistanceMetres = this.stats.totalSearchDistance * PX_TO_METRES;
    const co2EmittedGrams = searchDistanceMetres * CO2_GRAMS_PER_METRE;
    const exactOcc = this.getExactOccupancyPercent();
    const zoneRates = {
      standard: quoteRate('standard', exactOcc),
      ev: quoteRate('ev', exactOcc),
      accessible: quoteRate('accessible', exactOcc),
      express: quoteRate('express', exactOcc),
    };
    const currentMultiplier = zoneRates.standard.multiplier;
    const avgFee =
      this.stats.paymentsCount > 0 ? this.stats.totalRevenue / this.stats.paymentsCount : 0;

    const zones = Object.values(ZONES).map((z) => {
      const zSpots = this.spots.filter((s) => s.zone === z.id);
      const zFree = zSpots.filter((s) => s.status === 'free').length;
      const zBooked = zSpots.filter((s) => s.status === 'booked').length;
      const zUsed = zSpots.filter(
        (s) => s.status === 'occupied' || s.status === 'reserved' || s.status === 'booked'
      ).length;
      return {
        ...z,
        total: zSpots.length,
        free: zFree,
        booked: zBooked,
        used: zUsed,
      };
    });

    return {
      total,
      free,
      booked,
      occupied,
      reserved,
      blocked,
      moving,
      yieldingNow,
      yieldsCount: this.stats.yieldsCount,
      collisions: this.stats.collisions,
      deadlockRecoveries: this.stats.deadlockRecoveries,
      occupancyPct: this.getOccupancyPercent(),
      avgSearch,
      avgNodesExpanded,
      vehiclesSpawned: this.stats.vehiclesSpawned,
      served: this.stats.served,
      stillSearching: this.vehicles.filter((v) => v.state === 'entering' || v.state === 'cruising').length,
      turnedAway: this.stats.turnedAway,
      totalWalkDistance: this.stats.totalWalkDistance,
      wrongZoneParked: this.stats.wrongZoneParked,
      co2EmittedGrams,
      totalRevenue: this.stats.totalRevenue,
      paymentsCount: this.stats.paymentsCount,
      avgFee,
      revenueByZone: { ...this.stats.revenueByZone },
      currentMultiplier,
      zoneRates,
      zones,
    };
  }
}

function rightOffset(from, to, offset) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  // Screen Y increases downward: right-hand normal of (dx, dy) is (-dy, dx)
  return { x: (-dy / len) * offset, y: (dx / len) * offset };
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
