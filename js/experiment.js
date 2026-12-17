import { ParkingSimulation } from './simulation.js';

export const EXPERIMENT_DEFAULTS = Object.freeze({
  seed: 42,
  durationSeconds: 120,
  arrivalRate: 65,
  avgDwell: 18,
  heuristicId: 'manhattan',
  stepSeconds: 1 / 30,
  chunkSteps: 120,
});

export const EXPERIMENT_MODES = Object.freeze([
  { mode: 'smart-heuristic', modeLabel: 'A* + Multi-Factor Heuristic' },
  { mode: 'smart-nearest', modeLabel: 'A* + Nearest Entrance' },
  { mode: 'smart-balanced', modeLabel: 'A* + Zone Balanced' },
  { mode: 'blind-cruise', modeLabel: 'Unassisted: Blind Cruise' },
]);

const PX_TO_METRES = 0.14;
const CO2_GRAMS_PER_METRE = 0.12;
const WALK_SPEED_MPS = 1.4;

function yieldToHost() {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      globalThis.requestAnimationFrame(() => resolve());
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Runs the same seeded traffic scenario across all four routing modes in isolation.
 *
 * @param {object} [options]
 * @param {number} [options.seed=42]
 * @param {number} [options.durationSeconds=120]
 * @param {number} [options.arrivalRate=65]
 * @param {number} [options.avgDwell=18]
 * @param {string} [options.heuristicId='manhattan']
 * @param {number} [options.chunkSteps=120]
 * @param {(progress: { mode: string, modeLabel: string, percent: number }) => void} [options.onProgress]
 * @returns {Promise<Array<object>>}
 */
export async function runExperiment(options = {}) {
  const seed = options.seed ?? EXPERIMENT_DEFAULTS.seed;
  const durationSeconds = options.durationSeconds ?? EXPERIMENT_DEFAULTS.durationSeconds;
  const arrivalRate = options.arrivalRate ?? EXPERIMENT_DEFAULTS.arrivalRate;
  const avgDwell = options.avgDwell ?? EXPERIMENT_DEFAULTS.avgDwell;
  const heuristicId = options.heuristicId ?? EXPERIMENT_DEFAULTS.heuristicId;
  const stepSeconds = EXPERIMENT_DEFAULTS.stepSeconds;
  const chunkSteps = Math.max(1, Math.floor(options.chunkSteps ?? EXPERIMENT_DEFAULTS.chunkSteps));
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const stepsPerMode = Math.max(1, Math.round(durationSeconds / stepSeconds));
  const totalStepsAllModes = stepsPerMode * EXPERIMENT_MODES.length;
  let completedStepsAllModes = 0;

  const results = [];

  for (const { mode, modeLabel } of EXPERIMENT_MODES) {
    if (onProgress) {
      onProgress({
        mode,
        modeLabel,
        percent: Math.round((completedStepsAllModes / totalStepsAllModes) * 100),
      });
    }

    const sim = new ParkingSimulation(seed);
    sim.mode = mode;
    sim.heuristicId = heuristicId;
    sim.arrivalRate = arrivalRate;
    sim.avgDwell = avgDwell;
    sim.speed = 1;
    sim.paused = false;
    sim.reset(seed);

    let stepIdx = 0;
    while (stepIdx < stepsPerMode) {
      const end = Math.min(stepsPerMode, stepIdx + chunkSteps);
      for (; stepIdx < end; stepIdx++) {
        sim.step(stepSeconds);
      }

      completedStepsAllModes = results.length * stepsPerMode + stepIdx;

      if (onProgress) {
        onProgress({
          mode,
          modeLabel,
          percent: Math.min(100, Math.round((completedStepsAllModes / totalStepsAllModes) * 100)),
        });
      }

      await yieldToHost();
    }

    const completed = sim.stats.completedSearches;
    const avgSearchTimeSeconds = completed > 0 ? sim.stats.totalSearchTime / completed : 0;
    const avgSearchDistanceMetres =
      completed > 0 ? (sim.stats.completedSearchDistance * PX_TO_METRES) / completed : 0;
    const avgWalkDistanceMetres = completed > 0 ? sim.stats.totalWalkDistance / completed : 0;
    const avgJourneyTimeSeconds = avgSearchTimeSeconds + avgWalkDistanceMetres / WALK_SPEED_MPS;
    const avgWaitTimeSeconds = completed > 0 ? sim.stats.totalWaitTime / completed : 0;
    const avgAstarNodesExpanded =
      sim.stats.astarRuns > 0 ? sim.stats.totalNodesExpanded / sim.stats.astarRuns : null;

    const stillSearchingVehicles = sim.vehicles.filter(
      (v) => v.state === 'entering' || v.state === 'cruising'
    );
    const stillSearching = stillSearchingVehicles.length;
    const incompleteSearchDistanceMetres =
      stillSearchingVehicles.reduce((sum, v) => sum + v.distanceDriven, 0) * PX_TO_METRES;

    // Total search distance includes completed searches, turned-away cruises, and still-searching cars
    // with no double-counting (still-searching cars have not yet been added to stats.totalSearchDistance).
    const totalSearchDistanceMetresAll =
      sim.stats.totalSearchDistance * PX_TO_METRES + incompleteSearchDistanceMetres;
    const estimatedCo2EmittedGrams = totalSearchDistanceMetresAll * CO2_GRAMS_PER_METRE;

    const totalRevenue = sim.stats.totalRevenue;
    const paymentsCount = sim.stats.paymentsCount;
    const avgFee = paymentsCount > 0 ? totalRevenue / paymentsCount : 0;

    results.push({
      mode,
      modeLabel,
      seed,
      durationSeconds,
      vehiclesSpawned: sim.stats.vehiclesSpawned,
      avgSearchTimeSeconds,
      avgSearchDistanceMetres,
      avgWalkDistanceMetres,
      avgJourneyTimeSeconds,
      avgWaitTimeSeconds,
      carsServed: sim.stats.served,
      stillSearching,
      carsTurnedAway: sim.stats.turnedAway,
      wrongZoneParked: sim.stats.wrongZoneParked,
      incompleteSearchDistanceMetres,
      avgAstarNodesExpanded,
      estimatedCo2EmittedGrams,
      collisions: sim.stats.collisions,
      totalRevenue,
      paymentsCount,
      avgFee,
    });
  }

  return results;
}
