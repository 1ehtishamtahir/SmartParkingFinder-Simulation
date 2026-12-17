import test from 'node:test';
import assert from 'node:assert/strict';
import { ParkingSimulation } from '../js/simulation.js';

const DT = 1 / 30;

function runHeadless({ seed, mode = 'smart-heuristic', arrivalRate = 65, avgDwell = 18, durationSeconds = 300, rushBurstAt = [] }) {
  const sim = new ParkingSimulation(seed);
  sim.mode = mode;
  sim.heuristicId = 'manhattan';
  sim.arrivalRate = arrivalRate;
  sim.avgDwell = avgDwell;
  sim.speed = 1;
  sim.paused = false;
  sim.reset(seed);

  const totalSteps = Math.round(durationSeconds / DT);
  const finalWindowStep = Math.round((durationSeconds - 60) / DT);
  const burstSteps = new Set(rushBurstAt.map((s) => Math.round(s / DT)));

  const currentStop = new Map();
  const maxStop = new Map();
  let servedBeforeFinal60 = 0;

  for (let step = 0; step < totalSteps; step++) {
    if (burstSteps.has(step)) {
      for (let k = 0; k < 6; k++) {
        sim.spawnVehicle();
      }
    }

    sim.step(DT);

    if (step === finalWindowStep) {
      servedBeforeFinal60 = sim.stats.served;
    }

    for (const v of sim.vehicles) {
      if (v.state === 'parked') {
        currentStop.set(v.id, 0);
        continue;
      }
      const next = v.speed < 1 ? (currentStop.get(v.id) || 0) + DT : 0;
      currentStop.set(v.id, next);
      if (next > (maxStop.get(v.id) || 0)) {
        maxStop.set(v.id, next);
      }
    }
  }

  let longestStop = 0;
  let stoppedOver10 = 0;
  for (const dur of maxStop.values()) {
    if (dur > longestStop) longestStop = dur;
    if (dur > 10) stoppedOver10++;
  }

  return {
    served: sim.stats.served,
    servedInFinal60: sim.stats.served - servedBeforeFinal60,
    collisions: sim.stats.collisions,
    deadlockRecoveries: sim.stats.deadlockRecoveries,
    longestStop,
    stoppedOver10,
  };
}

test('1. Unparking conflict clears cleanly with 0 collisions', () => {
  const sim = new ParkingSimulation(42);
  sim.arrivalRate = 0;
  sim.reset(42);
  sim.vehicles = [];
  for (const s of sim.spots) {
    s.status = 'free';
    s.occupantId = null;
    s.reservedBy = null;
  }

  // Bay A-03 is at cx=284, cy=180, laneY=110 (opens upward to top lane)
  const spot = sim.getSpot('A-03');
  spot.status = 'occupied';
  spot.occupantId = 1;

  const unparkingCar = {
    id: 1,
    type: 'standard',
    color: '#e2e8f0',
    isVip: false,
    x: spot.cx,
    y: spot.cy,
    angle: spot.parkAngle,
    speed: 0,
    maxSpeed: 108,
    state: 'parked',
    spotId: spot.id,
    waypoints: [],
    waypointIdx: 0,
    searchTime: 0,
    distanceDriven: 0,
    waitTime: 0,
    dwellRemaining: 0.05,
    dwellTotal: 10,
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

  // Approaching Eastbound car on y = 122 heading toward x = 284
  const laneCar = {
    id: 2,
    type: 'standard',
    color: '#60a5fa',
    isVip: false,
    x: 195,
    y: 122,
    angle: 0,
    speed: 95,
    maxSpeed: 105,
    state: 'exiting',
    spotId: null,
    waypoints: [
      { x: 500, y: 122, isRoad: true },
      { x: 868, y: 122, isRoad: true },
    ],
    waypointIdx: 0,
    searchTime: 0,
    distanceDriven: 0,
    waitTime: 0,
    dwellRemaining: 0,
    dwellTotal: 0,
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

  sim.vehicles.push(unparkingCar, laneCar);

  let unparkReachedExit = false;
  let laneCarPassedConflict = false;
  for (let i = 0; i < 30 * 15; i++) {
    sim.step(DT);
    if (unparkingCar.state === 'exiting' || unparkingCar.state === 'done') {
      unparkReachedExit = true;
    }
    if (laneCar.x > 340 || laneCar.state === 'done') {
      laneCarPassedConflict = true;
    }
    if (unparkReachedExit && laneCarPassedConflict) break;
  }

  assert.equal(sim.stats.collisions, 0, 'unparking conflict must have 0 collisions');
  assert.ok(unparkReachedExit, 'unparking car should reach the lane and transition to exiting');
  assert.ok(laneCarPassedConflict, 'lane car should resume and clear the conflict zone');
});

test('2. Opposite-lane passing succeeds without stopping or colliding', () => {
  const sim = new ParkingSimulation(42);
  sim.arrivalRate = 0;
  sim.reset(42);
  sim.vehicles = [];

  const eastCar = {
    id: 1,
    type: 'standard',
    color: '#e2e8f0',
    isVip: false,
    x: 200,
    y: 122,
    angle: 0,
    speed: 100,
    maxSpeed: 105,
    state: 'exiting',
    spotId: null,
    waypoints: [{ x: 460, y: 122, isRoad: true }],
    waypointIdx: 0,
    searchTime: 0,
    distanceDriven: 0,
    waitTime: 0,
    dwellRemaining: 0,
    dwellTotal: 0,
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

  const westCar = {
    id: 2,
    type: 'ev',
    color: '#34d399',
    isVip: false,
    x: 460,
    y: 98,
    angle: Math.PI,
    speed: 100,
    maxSpeed: 105,
    state: 'exiting',
    spotId: null,
    waypoints: [{ x: 200, y: 98, isRoad: true }],
    waypointIdx: 0,
    searchTime: 0,
    distanceDriven: 0,
    waitTime: 0,
    dwellRemaining: 0,
    dwellTotal: 0,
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

  sim.vehicles.push(eastCar, westCar);

  let maxStopped = 0;
  for (let i = 0; i < 30 * 6; i++) {
    sim.step(DT);
    maxStopped = Math.max(maxStopped, eastCar.stoppedTime, westCar.stoppedTime);
    if (eastCar.x > 400 && westCar.x < 260) break;
  }

  assert.equal(sim.stats.collisions, 0, 'opposite-lane passing must have 0 collisions');
  assert.ok(eastCar.x > 400 && westCar.x < 260, 'both cars must pass each other completely');
  assert.ok(maxStopped < 0.5, `neither car should stop while passing (maxStopped=${maxStopped.toFixed(2)}s)`);
});

test('3. Intersection lock held by a stopped car outside the box is released so crossing traffic clears', () => {
  const sim = new ParkingSimulation(42);
  sim.arrivalRate = 0;
  sim.reset(42);
  sim.vehicles = [];

  // Intersection I_1_1 is at (500, 330)
  const inter = sim.intersections.find((i) => i.id === 'I_1_1');
  assert.ok(inter, 'expected intersection I_1_1');

  // Car 1 is stopped outside I_1_1 (dist = 46px >= INTERSECTION_RADIUS=34) holding the lock,
  // blocked by Car 3 directly ahead of it on the same lane.
  const stalledHolder = {
    id: 1,
    type: 'standard',
    color: '#e2e8f0',
    isVip: false,
    x: 454,
    y: 342,
    angle: 0,
    speed: 0,
    maxSpeed: 105,
    state: 'entering',
    spotId: null,
    waypoints: [{ x: 868, y: 342, isRoad: true }],
    waypointIdx: 0,
    searchTime: 0,
    distanceDriven: 0,
    waitTime: 0,
    dwellRemaining: 0,
    dwellTotal: 0,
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

  // Crossing car approaching I_1_1 from North along x = 488
  const crossingCar = {
    id: 2,
    type: 'ev',
    color: '#34d399',
    isVip: false,
    x: 488,
    y: 286,
    angle: Math.PI / 2,
    speed: 0,
    maxSpeed: 105,
    state: 'exiting',
    spotId: null,
    waypoints: [{ x: 488, y: 562, isRoad: true }],
    waypointIdx: 0,
    searchTime: 0,
    distanceDriven: 0,
    waitTime: 0,
    dwellRemaining: 0,
    dwellTotal: 0,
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

  sim.vehicles.push(stalledHolder, crossingCar);
  inter.holderId = stalledHolder.id;
  inter.axis = 'h';

  // Keep stalledHolder pinned for 3.5s to simulate a downstream blockage, then release it
  for (let i = 0; i < 30 * 8; i++) {
    if (i < 30 * 4) {
      stalledHolder.x = 454;
      stalledHolder.speed = 0;
    }
    sim.step(DT);
    if (crossingCar.y > 400) break;
  }

  assert.equal(sim.stats.collisions, 0, 'intersection recovery must have 0 collisions');
  assert.ok(
    crossingCar.y > 400,
    `crossing car should clear I_1_1 after lock release (y=${crossingCar.y.toFixed(1)})`
  );
});

test('4. Long-run flow (300s, arrivalRate 65) across multiple seeds has 0 deadlocks and 0 collisions', () => {
  for (const seed of [1, 2, 42]) {
    const res = runHeadless({ seed, mode: 'smart-heuristic', arrivalRate: 65, durationSeconds: 300 });
    assert.equal(res.collisions, 0, `seed ${seed}: expected 0 collisions`);
    assert.equal(
      res.stoppedOver10,
      0,
      `seed ${seed}: expected 0 vehicles stopped >10s (got ${res.stoppedOver10}, longest=${res.longestStop.toFixed(2)}s)`
    );
    assert.ok(
      res.servedInFinal60 > 0,
      `seed ${seed}: expected carsServed to keep increasing in final 60s (got +${res.servedInFinal60})`
    );
  }
});

test('5. High-load flow (Rush Burst and arrivalRate 100) maintains continuous throughput and 0 collisions', () => {
  const burstRes = runHeadless({
    seed: 42,
    mode: 'smart-heuristic',
    arrivalRate: 65,
    durationSeconds: 180,
    rushBurstAt: [20, 60, 100],
  });
  assert.equal(burstRes.collisions, 0, 'Rush Burst run must have 0 collisions');
  assert.equal(
    burstRes.stoppedOver10,
    0,
    `Rush Burst run should have 0 vehicles stopped >10s (longest=${burstRes.longestStop.toFixed(2)}s)`
  );
  assert.ok(burstRes.servedInFinal60 > 0, 'Rush Burst run must keep serving cars in final 60s');

  const highRes = runHeadless({
    seed: 42,
    mode: 'smart-heuristic',
    arrivalRate: 100,
    durationSeconds: 300,
  });
  assert.equal(highRes.collisions, 0, 'arrivalRate 100 run must have 0 collisions');
  assert.ok(highRes.servedInFinal60 > 0, 'arrivalRate 100 run must keep serving cars in final 60s');
  // Under continuous 100% arrival saturation, transient queue peaks stay bounded and clear cleanly
  assert.ok(
    highRes.longestStop <= 12,
    `arrivalRate 100 run longest stop should stay bounded (got ${highRes.longestStop.toFixed(2)}s)`
  );
});

test('6. Blind Cruise flow (300s) does not deadlock and has 0 collisions', () => {
  const res = runHeadless({
    seed: 42,
    mode: 'blind-cruise',
    arrivalRate: 65,
    durationSeconds: 300,
  });
  assert.equal(res.collisions, 0, 'Blind Cruise must have 0 collisions');
  assert.equal(
    res.stoppedOver10,
    0,
    `Blind Cruise should have 0 vehicles stopped >10s (longest=${res.longestStop.toFixed(2)}s)`
  );
  assert.ok(res.servedInFinal60 > 0, 'Blind Cruise must keep serving cars in final 60s');
});
