import { WORLD, ZONES, VEHICLE_TYPES, createParkingSpots } from './config.js';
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

export class ParkingSimulation {
  constructor() {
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

    this.events = [];
    this.onEvent = null;

    this.reset();
  }

  reset() {
    this.spots = createParkingSpots();
    this.graph = buildRoadGraph(this.spots);
    this.intersections = this.buildIntersections();
    this.vehicles = [];
    this.nextVehicleId = 1;

    this.simTime = 0;
    this.spawnAccumulator = 0;
    this.historyTimer = 0;
    this.occupancyHistory = [];

    this.stats = {
      served: 0,
      turnedAway: 0,
      totalSearchTime: 0,
      completedSearches: 0,
      smartDistanceSaved: 0,
      totalNodesExpanded: 0,
      astarRuns: 0,
      yieldsCount: 0,
      collisions: 0,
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
        });
      }
    }
    return list;
  }

  seedInitialOccupancy() {
    const shuffled = [...this.spots].sort(() => Math.random() - 0.5);
    const count = Math.floor(this.spots.length * 0.32);

    for (let i = 0; i < count; i++) {
      const spot = shuffled[i];
      const vType = this.pickTypeForZone(spot.zone);
      const spec = VEHICLE_TYPES[vType];
      const color = spec.colors[Math.floor(Math.random() * spec.colors.length)];
      const id = this.nextVehicleId++;
      const dwell = this.randomDwell(vType);

      const v = {
        id,
        type: vType,
        color,
        isVip: false,
        x: spot.cx,
        y: spot.cy,
        angle: spot.parkAngle,
        speed: 0,
        maxSpeed: 105 + Math.random() * 18,
        state: 'parked',
        spotId: spot.id,
        waypoints: [],
        waypointIdx: 0,
        searchTime: 0,
        distanceDriven: 0,
        dwellRemaining: dwell * (0.25 + Math.random() * 0.75),
        dwellTotal: dwell,
        astarMeta: null,
        yielding: false,
        yieldReason: null,
        waitTimer: 0,
      };

      spot.status = 'occupied';
      spot.occupantId = id;
      spot.chargeLevel = spot.zone === 'ev' ? 20 + Math.random() * 60 : 0;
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
    const r = Math.random();
    if (r < 0.52) return 'standard';
    if (r < 0.76) return 'ev';
    if (r < 0.88) return 'accessible';
    return 'express';
  }

  randomDwell(type) {
    const mult = VEHICLE_TYPES[type]?.dwellMultiplier ?? 1;
    return Math.max(5, this.avgDwell * mult * (0.65 + Math.random() * 0.7));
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
  evaluateSpotHeuristic(spot, vehicle, congestionMap, zoneOccupancyRatio, astarDriveCost = null) {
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
    if (this.mode === 'smart-nearest') {
      totalScore = walkDist + zonePenalty * 2;
    } else if (this.mode === 'smart-balanced') {
      totalScore = walkDist * 0.65 + loadPenalty * 2.2 + zonePenalty * 1.5;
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
   * Smart spot assignment using Heuristic Evaluation + Congestion-Aware A* Pathfinding.
   */
  assignSpot(vehicle, fromNodeId = 'ENTRY') {
    const freeSpots = this.spots.filter((s) => s.status === 'free');
    if (freeSpots.length === 0) return null;

    const spec = VEHICLE_TYPES[vehicle.type];
    const congestionMap = computeNodeCongestion(this.graph, this.vehicles, vehicle.id);

    const zoneOccupancyRatio = {};
    for (const zKey of Object.keys(ZONES)) {
      const allZ = this.spots.filter((s) => s.zone === zKey && s.status !== 'blocked');
      const usedZ = allZ.filter((s) => s.status === 'occupied' || s.status === 'reserved');
      zoneOccupancyRatio[zKey] = allZ.length ? usedZ.length / allZ.length : 1;
    }

    let candidates = [];
    for (const z of spec.preferredZones) {
      const inZone = freeSpots.filter((s) => s.zone === z);
      if (inZone.length > 0) {
        candidates = inZone;
        break;
      }
    }
    if (candidates.length === 0) {
      const nonAccessible = freeSpots.filter((s) => s.zone !== 'accessible');
      candidates = nonAccessible.length > 0 ? nonAccessible : freeSpots;
    }

    const preRanked = candidates
      .map((spot) => ({
        spot,
        est: this.evaluateSpotHeuristic(spot, vehicle, congestionMap, zoneOccupancyRatio),
      }))
      .sort((a, b) => a.est.totalScore - b.est.totalScore);

    const shortlist = this.mode === 'smart-heuristic' ? preRanked.slice(0, 4) : preRanked.slice(0, 1);

    let bestChoice = null;
    for (const item of shortlist) {
      const astar = findPathDetailed(this.graph, fromNodeId, item.spot.laneNodeId, {
        heuristicId: this.heuristicId,
        congestionMap: this.mode === 'smart-heuristic' ? congestionMap : null,
      });
      const evalRes = this.evaluateSpotHeuristic(
        item.spot,
        vehicle,
        congestionMap,
        zoneOccupancyRatio,
        astar.totalCost
      );
      if (!bestChoice || evalRes.totalScore < bestChoice.evalRes.totalScore) {
        bestChoice = { spot: item.spot, astar, evalRes };
      }
    }

    const { spot: chosen, astar, evalRes } = bestChoice;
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

  /**
   * Spawns a vehicle at the entry gate only when safe headway is clear.
   */
  spawnVehicle(type = null, isVip = false) {
    const entryX = WORLD.entryGate.x;
    const entryY = WORLD.entryGate.y + LANE_OFFSET;

    // Enforce safe entry headway to prevent spawn collisions
    const entryBlocked = this.vehicles.some(
      (v) => v.state !== 'parked' && Math.hypot(v.x - entryX, v.y - entryY) < 58
    );
    if (entryBlocked) return null;

    const vType = type || this.pickRandomVehicleType();
    const spec = VEHICLE_TYPES[vType];
    const color = isVip
      ? '#06b6d4'
      : spec.colors[Math.floor(Math.random() * spec.colors.length)];

    const freeCount = this.spots.filter((s) => s.status === 'free').length;
    if (freeCount === 0) {
      this.stats.turnedAway++;
      this.logEvent(`Lot full — incoming ${spec.label} diverted at gate.`, 'warn');
      return null;
    }

    const id = this.nextVehicleId++;
    const vehicle = {
      id,
      type: vType,
      color,
      isVip,
      x: entryX,
      y: entryY,
      angle: 0,
      speed: 55,
      maxSpeed: isVip ? 124 : 102 + Math.random() * 16,
      state: 'entering',
      spotId: null,
      waypoints: [],
      waypointIdx: 0,
      searchTime: 0,
      distanceDriven: 0,
      dwellRemaining: this.randomDwell(vType),
      dwellTotal: 0,
      astarMeta: null,
      yielding: false,
      yieldReason: null,
      waitTimer: 0,
    };
    vehicle.dwellTotal = vehicle.dwellRemaining;

    if (this.mode === 'blind-cruise' && !isVip) {
      vehicle.state = 'cruising';
      vehicle.waypoints = this.applyRightHandLanes(buildBlindCruiseLoop(this.graph));
      vehicle.waypointIdx = 0;
    } else {
      const spot = this.assignSpot(vehicle, 'ENTRY');
      if (!spot) return null;
      const overflow = !spec.preferredZones.includes(spot.zone);
      if (isVip) {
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
    this.gateEntryOpen = 1;
    return vehicle;
  }

  toggleSpotBlocked(spotId) {
    const spot = this.getSpot(spotId);
    if (!spot) return;

    if (spot.status === 'blocked') {
      spot.status = 'free';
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

    const prevReserverId = spot.reservedBy;
    spot.status = 'blocked';
    spot.reservedBy = null;
    spot.sensorHealth = 0;

    if (prevReserverId != null) {
      const car = this.getVehicle(prevReserverId);
      if (car && (car.state === 'entering' || car.state === 'parking')) {
        const nearestNode = findNearestNode(this.graph, car.x, car.y);
        car.spotId = null;
        const newSpot = this.assignSpot(car, nearestNode);
        if (newSpot) {
          this.logEvent(
            `Spot ${spot.id} blocked! Car #${car.id} A* rerouted → ${newSpot.id} (${car.astarMeta.nodesExpanded} nodes).`,
            'warn'
          );
        } else {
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

  /**
   * Central Traffic Controller: manages right-of-way locks at all 9 road intersections.
   */
  updateIntersectionController() {
    for (const inter of this.intersections) {
      // Release lock if holder left the intersection zone or is gone/parked
      if (inter.holderId != null) {
        const holder = this.getVehicle(inter.holderId);
        if (
          !holder ||
          holder.state === 'parked' ||
          Math.hypot(holder.x - inter.x, holder.y - inter.y) > INTERSECTION_RADIUS + 14
        ) {
          inter.holderId = null;
          inter.axis = null;
        }
      }

      // Count approaching vehicles & grant right-of-way to highest-priority waiting car
      const approaching = [];
      for (const v of this.vehicles) {
        if (v.state === 'parked' || v.state === 'unparking') continue;
        const d = Math.hypot(v.x - inter.x, v.y - inter.y);
        if (d > STOP_LINE_DIST + 16) continue;

        // Check if moving toward this intersection
        const dx = inter.x - v.x;
        const dy = inter.y - v.y;
        const headingDot = dx * Math.cos(v.angle) + dy * Math.sin(v.angle);
        if (d < INTERSECTION_RADIUS || headingDot > 0) {
          approaching.push({ v, d });
        }
      }

      inter.queueCount = approaching.length;

      if (inter.holderId == null && approaching.length > 0) {
        // Priority: already inside > exiting > longest wait > closest
        approaching.sort((a, b) => {
          const aIn = a.d < INTERSECTION_RADIUS ? 1 : 0;
          const bIn = b.d < INTERSECTION_RADIUS ? 1 : 0;
          if (aIn !== bIn) return bIn - aIn;
          if (Math.abs(a.v.waitTimer - b.v.waitTimer) > 0.6) {
            return b.v.waitTimer - a.v.waitTimer;
          }
          const aExit = a.v.state === 'exiting' ? 1 : 0;
          const bExit = b.v.state === 'exiting' ? 1 : 0;
          if (aExit !== bExit) return bExit - aExit;
          return a.d - b.d;
        });

        const winner = approaching[0].v;
        inter.holderId = winner.id;
        inter.axis = Math.abs(Math.cos(winner.angle)) >= Math.abs(Math.sin(winner.angle)) ? 'h' : 'v';
      }
    }
  }

  /**
   * Checks whether a parked vehicle can safely back out into the driving aisle.
   */
  isAisleClearForUnpark(spot, vehicleId) {
    for (const other of this.vehicles) {
      if (other.id === vehicleId || other.state === 'parked') continue;
      const dist = Math.hypot(other.x - spot.cx, other.y - spot.laneY);
      if (dist < 62) return false;
    }
    return true;
  }

  /**
   * Computes safe target speed for vehicle v using:
   *  1. Intersection right-of-way controller
   *  2. Forward lane headway / Time-To-Collision (TTC)
   *  3. Proximity safety envelope for merging / unparking vehicles
   */
  computeSafeSpeed(v, desiredSpeed) {
    let safeSpeed = desiredSpeed;
    let yieldReason = null;

    const cos = Math.cos(v.angle);
    const sin = Math.sin(v.angle);
    const myAxis = Math.abs(cos) >= Math.abs(sin) ? 'h' : 'v';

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

    // 2. Vehicle-to-vehicle forward headway & 360° predictive safety envelope
    for (const other of this.vehicles) {
      if (other.id === v.id || other.state === 'parked') continue;

      const dx = other.x - v.x;
      const dy = other.y - v.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 76 || dist < 0.01) continue;

      const forward = dx * cos + dy * sin;
      const lateral = Math.abs(-dx * sin + dy * cos);

      // Ignore vehicles cleanly in the opposite parallel lane passing safely
      const sameHeading = Math.cos(v.angle - other.angle);
      if (sameHeading < -0.7 && lateral > 18 && dist > 23) continue;

      // Forward cone adaptive cruise & hard stop
      if (forward > 2 && lateral < 24) {
        if (forward < 40) {
          safeSpeed = 0;
          yieldReason = yieldReason || `Car #${other.id}`;
        } else if (forward < 72) {
          const factor = (forward - 40) / 32;
          const capped = Math.max(10, desiredSpeed * factor);
          if (capped < safeSpeed) {
            safeSpeed = capped;
            yieldReason = yieldReason || `Headway #${other.id}`;
          }
        }
      }

      // Close-quarters side/crossing conflict guard (with deterministic priority)
      if (dist < 32 && forward > -2) {
        const otherClosing =
          (v.x - other.x) * Math.cos(other.angle) + (v.y - other.y) * Math.sin(other.angle) > 0;
        const yieldToOther =
          other.state === 'unparking' ||
          (!otherClosing && other.speed > 5) ||
          v.id > other.id;
        if (yieldToOther) {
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
    this.updateIntersectionController();

    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      this.updateVehicle(v, dt);

      if (v.state === 'done') {
        if (this.selectedVehicleId === v.id) this.selectedVehicleId = null;
        if (this.activeVipId === v.id) this.activeVipId = null;
        this.vehicles.splice(i, 1);
      }
    }

    this.checkHardCollisions();

    this.historyTimer += dt;
    if (this.historyTimer >= 2.0) {
      this.historyTimer = 0;
      this.occupancyHistory.push(this.getOccupancyPercent());
      if (this.occupancyHistory.length > 50) this.occupancyHistory.shift();
    }
  }

  updateVehicle(v, dt) {
    if (v.state === 'parked') {
      v.yielding = false;
      v.yieldReason = null;
      v.waitTimer = 0;
      v.dwellRemaining -= dt;
      const spot = this.getSpot(v.spotId);
      if (spot && spot.zone === 'ev' && spot.chargeLevel < 100) {
        spot.chargeLevel = Math.min(100, spot.chargeLevel + dt * 3.5);
      }
      if (v.dwellRemaining <= 0) {
        if (spot) {
          // Wait safely in bay until driving aisle is clear
          if (!this.isAisleClearForUnpark(spot, v.id)) {
            v.yielding = true;
            v.yieldReason = 'Aisle Traffic';
            return;
          }
          v.state = 'unparking';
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
        const curD = Math.hypot(v.x - other.x, v.y - other.y);
        const nextD = Math.hypot(nx - other.x, ny - other.y);
        if (nextD < 25 && nextD < curD) {
          blockedByEnvelope = true;
          break;
        }
      }
    }

    if (blockedByEnvelope) {
      v.speed = 0;
      v.yielding = true;
      v.yieldReason = v.yieldReason || 'Safety Envelope';
    } else {
      v.x = nx;
      v.y = ny;
      v.distanceDriven += stepDist;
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
        spot.chargeLevel = spot.zone === 'ev' ? 15 + Math.random() * 25 : 0;
        v.x = spot.cx;
        v.y = spot.cy;
        v.angle = spot.parkAngle;
      }
      v.speed = 0;
      v.yielding = false;
      v.yieldReason = null;
      v.state = 'parked';
      this.stats.served++;
      this.stats.completedSearches++;
      this.stats.totalSearchTime += v.searchTime;

      if (this.mode !== 'blind-cruise' || v.isVip) {
        const savedSec = Math.max(0, 15 - v.searchTime);
        this.stats.smartDistanceSaved += savedSec * 4.2;
      }

      if (v.isVip) {
        this.logEvent(
          `GUIDED Car #${v.id} parked in ${v.spotId} in ${v.searchTime.toFixed(1)}s.`,
          'vip'
        );
      }
    } else if (v.state === 'cruising') {
      const freeCount = this.spots.filter((s) => s.status === 'free').length;
      if (freeCount === 0 || v.searchTime > 38) {
        this.stats.turnedAway++;
        this.sendToExit(v);
      } else {
        v.waypoints = this.applyRightHandLanes(buildBlindCruiseLoop(this.graph));
        v.waypointIdx = 0;
      }
    } else if (v.state === 'unparking') {
      const spot = this.getSpot(v.spotId);
      if (spot && spot.occupantId === v.id) {
        spot.status = 'free';
        spot.occupantId = null;
        spot.chargeLevel = 0;
      }
      v.spotId = null;
      this.sendToExit(v);
    } else if (v.state === 'exiting') {
      this.gateExitOpen = 1;
      v.state = 'done';
    }
  }

  getOccupancyPercent() {
    const usable = this.spots.filter((s) => s.status !== 'blocked').length;
    if (usable === 0) return 0;
    const used = this.spots.filter(
      (s) => s.status === 'occupied' || s.status === 'reserved'
    ).length;
    return Math.round((used / usable) * 100);
  }

  getSummary() {
    const total = this.spots.length;
    const free = this.spots.filter((s) => s.status === 'free').length;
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

    const zones = Object.values(ZONES).map((z) => {
      const zSpots = this.spots.filter((s) => s.zone === z.id);
      const zFree = zSpots.filter((s) => s.status === 'free').length;
      return {
        ...z,
        total: zSpots.length,
        free: zFree,
        used: zSpots.length - zFree,
      };
    });

    return {
      total,
      free,
      occupied,
      reserved,
      blocked,
      moving,
      yieldingNow,
      yieldsCount: this.stats.yieldsCount,
      collisions: this.stats.collisions,
      occupancyPct: this.getOccupancyPercent(),
      avgSearch,
      avgNodesExpanded,
      served: this.stats.served,
      co2SavedGrams: Math.round(this.stats.smartDistanceSaved),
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
