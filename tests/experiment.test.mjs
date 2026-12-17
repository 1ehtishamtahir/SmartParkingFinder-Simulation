import test from 'node:test';
import assert from 'node:assert/strict';
import { runExperiment } from '../js/experiment.js';
import { ParkingSimulation } from '../js/simulation.js';

const EXPECTED_MODES = [
  'smart-heuristic',
  'smart-nearest',
  'smart-balanced',
  'blind-cruise',
];

const WALK_SPEED_MPS = 1.4;

test('runExperiment is deterministic and returns valid fairness metrics across all 4 modes', async () => {
  const options = {
    seed: 42,
    durationSeconds: 30,
    chunkSteps: 180,
  };

  const run1 = await runExperiment(options);
  const run2 = await runExperiment(options);

  assert.equal(run1.length, 4, 'expected 4 mode results');
  assert.deepStrictEqual(run1, run2, 'repeated runs with the same seed must be identical');
  assert.deepStrictEqual(
    run1.map((r) => r.mode),
    EXPECTED_MODES,
    'modes must run in the specified order'
  );

  for (const result of run1) {
    assert.equal(result.seed, 42);
    assert.equal(result.durationSeconds, 30);

    const numericFields = [
      'vehiclesSpawned',
      'avgSearchTimeSeconds',
      'avgSearchDistanceMetres',
      'avgWalkDistanceMetres',
      'avgJourneyTimeSeconds',
      'avgWaitTimeSeconds',
      'carsServed',
      'stillSearching',
      'carsTurnedAway',
      'wrongZoneParked',
      'incompleteSearchDistanceMetres',
      'estimatedCo2EmittedGrams',
      'collisions',
    ];
    for (const field of numericFields) {
      assert.ok(
        Number.isFinite(result[field]) && result[field] >= 0,
        `${result.mode}.${field} should be finite and non-negative (got ${result[field]})`
      );
    }

    assert.ok(
      result.carsServed >= 1,
      `${result.mode} should serve at least one car (got ${result.carsServed})`
    );

    // Journey time must equal avgSearchTimeSeconds + avgWalkDistanceMetres / 1.4
    const expectedJourney = result.avgSearchTimeSeconds + result.avgWalkDistanceMetres / WALK_SPEED_MPS;
    assert.ok(
      Math.abs(result.avgJourneyTimeSeconds - expectedJourney) < 1e-9,
      `${result.mode}.avgJourneyTimeSeconds (${result.avgJourneyTimeSeconds}) must equal ${expectedJourney}`
    );

    // Accounting consistency:
    // - vehiclesSpawned counts new vehicles entering the lot at the gate (excludes pre-seeded parked cars
    //   and gate-full diversions).
    // - carsServed counts spawned vehicles that completed parking.
    // - stillSearching counts spawned vehicles currently in entering/cruising state at run end.
    // - carsTurnedAway counts gate-full diversions plus spawned cruisers that gave up and exited.
    assert.ok(
      result.carsServed + result.stillSearching <= result.vehiclesSpawned,
      `${result.mode}: carsServed (${result.carsServed}) + stillSearching (${result.stillSearching}) must be <= vehiclesSpawned (${result.vehiclesSpawned})`
    );
    assert.ok(
      result.vehiclesSpawned <= result.carsServed + result.stillSearching + result.carsTurnedAway,
      `${result.mode}: vehiclesSpawned (${result.vehiclesSpawned}) must be <= carsServed + stillSearching + carsTurnedAway`
    );

    if (result.mode === 'blind-cruise') {
      assert.equal(
        result.avgAstarNodesExpanded,
        null,
        'blind-cruise avgAstarNodesExpanded must be null when no A* runs occur'
      );
    } else {
      assert.ok(
        Number.isFinite(result.avgAstarNodesExpanded) && result.avgAstarNodesExpanded > 0,
        `${result.mode}.avgAstarNodesExpanded should be a positive finite number`
      );
    }
  }
});

test('Zone Balanced chooses a less-loaded secondary preferred zone under unequal load and nearer primary zone at similar load', () => {
  // Helper to configure exact zone occupancy for Zone A (24 bays) and Zone D (6 bays)
  function setupZoneLoads(mode, occupiedStandardCount, occupiedExpressCount) {
    const sim = new ParkingSimulation(42);
    sim.mode = mode;
    sim.arrivalRate = 0;
    sim.reset(42);
    sim.vehicles = [];
    for (const s of sim.spots) {
      s.status = 'free';
      s.occupantId = null;
      s.reservedBy = null;
    }

    // Keep A-06 (nearest Standard bay to Plaza Entrance) free; occupy other Standard bays
    const standardBays = sim.spots.filter((s) => s.zone === 'standard' && s.id !== 'A-06');
    for (let i = 0; i < occupiedStandardCount && i < standardBays.length; i++) {
      standardBays[i].status = 'occupied';
    }

    // Keep D-01 (farther Express bay, walkDist 505px > A-06 499px) free; occupy other Express bays
    const expressBays = sim.spots.filter((s) => s.zone === 'express' && s.id !== 'D-01');
    for (let i = 0; i < occupiedExpressCount && i < expressBays.length; i++) {
      expressBays[i].status = 'occupied';
    }

    const car = {
      id: 999,
      type: 'standard',
      x: 32,
      y: 122,
      spotId: null,
      waypoints: [],
      waypointIdx: 0,
      state: 'entering',
      astarMeta: null,
    };
    const chosen = sim.assignSpot(car, 'ENTRY');
    return chosen;
  }

  // Case 1: Unequal load — Zone A ~92% occupied (22/24), Zone D ~17% occupied (1/6)
  // Even with only D-01 (farther than A-06) or any Express bay open, Zone Balanced chooses Express
  const balancedUnequal = setupZoneLoads('smart-balanced', 22, 1);
  assert.ok(balancedUnequal, 'expected a spot in smart-balanced unequal load test');
  assert.equal(
    balancedUnequal.zone,
    'express',
    `Zone Balanced should pick Express when Zone A is ~92% full and Zone D is ~17% full (got ${balancedUnequal.id})`
  );

  // Confirm Nearest Entrance still picks the primary Standard bay under the same setup
  const nearestUnequal = setupZoneLoads('smart-nearest', 22, 1);
  assert.equal(
    nearestUnequal.zone,
    'standard',
    `Nearest Entrance should keep picking Standard bay A-06 (got ${nearestUnequal.id})`
  );

  // Case 2: Similar load — Zone A ~33% occupied (8/24), Zone D ~33% occupied (2/6)
  const balancedEqual = setupZoneLoads('smart-balanced', 8, 2);
  assert.ok(balancedEqual, 'expected a spot in smart-balanced similar load test');
  assert.equal(
    balancedEqual.zone,
    'standard',
    `Zone Balanced should pick the nearer primary Standard bay at similar zone loads (got ${balancedEqual.id})`
  );
  assert.equal(balancedEqual.id, 'A-06');
});
