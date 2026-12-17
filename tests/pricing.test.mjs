import test from 'node:test';
import assert from 'node:assert/strict';
import { ParkingSimulation, quoteRate, calculateFee } from '../js/simulation.js';

const DT = 1 / 30;

function createCleanSim(seed = 42) {
  const sim = new ParkingSimulation(seed);
  sim.arrivalRate = 0;
  sim.speed = 1;
  sim.paused = false;
  sim.reset(seed);
  return sim;
}

test('1. quoteRate applies base rate and dynamic surge tiers for Standard', () => {
  const q50 = quoteRate('standard', 50);
  assert.deepStrictEqual(q50, { baseRate: 4, multiplier: 1.0, hourlyRate: 4 });

  const q60 = quoteRate('standard', 60);
  assert.deepStrictEqual(q60, { baseRate: 4, multiplier: 1.25, hourlyRate: 5 });

  const q80 = quoteRate('standard', 80);
  assert.deepStrictEqual(q80, { baseRate: 4, multiplier: 1.5, hourlyRate: 6 });
});

test('2. Accessible bays never surge even at 95% occupancy', () => {
  const q95 = quoteRate('accessible', 95);
  assert.deepStrictEqual(q95, { baseRate: 3, multiplier: 1.0, hourlyRate: 3 });
});

test('3. calculateFee worked example, 15-minute minimum, and cent rounding', () => {
  // Worked example: Standard ($4/hr), no surge, 18 demo minutes = $1.20
  assert.equal(calculateFee(4, 18), 1.2);
  // 5 minutes bills the 15-minute minimum: $4 * 15/60 = $1.00
  assert.equal(calculateFee(4, 5), 1.0);
  // Negative / NaN guards
  assert.equal(calculateFee(4, -10), 1.0);
  assert.equal(calculateFee(NaN, 20), 0);
  // Cent rounding: $7/hr for 17 minutes = 1.98333... -> $1.98
  assert.equal(calculateFee(7, 17), 1.98);
});

test('4. Rate locking preserves locked rate when occupancy later rises past 80%', () => {
  const sim = createCleanSim(42);
  // Occupancy at reset is ~32% (< 60%, so 1.00x)
  const car = sim.spawnVehicle('standard', false);
  assert.ok(car);
  assert.equal(car.lockedBaseRate, 4);
  assert.equal(car.lockedMultiplier, 1.0);
  assert.equal(car.lockedHourlyRate, 4);

  // Push occupancy above 80% (e.g. 42 of 48 bays occupied = 87.5%)
  let used = sim.spots.filter((s) => s.status !== 'free').length;
  for (const s of sim.spots) {
    if (used >= 42) break;
    if (s.status === 'free') {
      s.status = 'occupied';
      used++;
    }
  }

  const summary = sim.getSummary();
  assert.equal(summary.currentMultiplier, 1.5, 'new quotes should surge to 1.50x above 80%');
  assert.equal(summary.zoneRates.standard.hourlyRate, 6);
  assert.equal(summary.zoneRates.accessible.hourlyRate, 3, 'accessible must stay $3.00');

  // Existing car keeps its originally locked $4.00/hr (1.00x) rate
  assert.equal(car.lockedMultiplier, 1.0);
  assert.equal(car.lockedHourlyRate, 4);
});

test('5. Reserved car keeps booking-locked rate through surge onto its exit receipt', () => {
  const sim = createCleanSim(42);
  // Clear pre-seeded vehicles so only our reserved car exits
  sim.vehicles = [];
  for (const s of sim.spots) {
    s.status = 'free';
    s.occupantId = null;
    s.reservedBy = null;
    s.reservationId = null;
  }

  const created = sim.createReservation({ plate: 'LOCK-1', vehicleType: 'ev', arrivalInSeconds: 2 });
  assert.equal(created.ok, true);
  assert.equal(created.reservation.lockedBaseRate, 6);
  assert.equal(created.reservation.lockedMultiplier, 1.0);
  assert.equal(created.reservation.lockedHourlyRate, 6);

  // Push occupancy past 80% BEFORE arrival
  let used = 1;
  for (const s of sim.spots) {
    if (used >= 41) break;
    if (s.status === 'free') {
      s.status = 'occupied';
      used++;
    }
  }
  assert.equal(sim.getSummary().currentMultiplier, 1.5);

  // Advance until the reserved car arrives, parks, and completes unparking (receipt created)
  for (let i = 0; i < 30 * 90; i++) {
    sim.step(DT);
    if (sim.receipts.length > 0) break;
  }

  assert.equal(sim.receipts.length, 1, 'expected exactly one receipt on exit');
  const receipt = sim.receipts[0];
  assert.equal(receipt.plate, 'LOCK-1');
  assert.equal(receipt.reserved, true);
  assert.equal(receipt.baseRate, 6);
  assert.equal(receipt.multiplier, 1.0, 'receipt must use booking-locked 1.00x, not arrival 1.50x');
  assert.equal(receipt.hourlyRate, 6);
  assert.equal(receipt.fee, calculateFee(6, receipt.parkedMinutes));
});

test('6. Full lifecycle creates one receipt per exit and revenue totals match receipt sums', () => {
  const sim = createCleanSim(42);
  sim.arrivalRate = 45;
  sim.avgDwell = 10;
  sim.reset(42);

  for (let i = 0; i < 30 * 60; i++) {
    sim.step(DT);
  }

  assert.ok(sim.receipts.length >= 1, 'expected at least one exit receipt in 60s');
  assert.equal(sim.stats.paymentsCount, sim.receipts.length);

  const sumFees = sim.receipts.reduce((acc, r) => acc + r.fee, 0);
  assert.ok(
    Math.abs(sim.stats.totalRevenue - sumFees) < 1e-9,
    `totalRevenue (${sim.stats.totalRevenue}) must equal sum of receipts (${sumFees})`
  );

  const sumByZone = Object.values(sim.stats.revenueByZone).reduce((a, b) => a + b, 0);
  assert.ok(
    Math.abs(sumByZone - sumFees) < 1e-9,
    `sum of revenueByZone (${sumByZone}) must equal totalRevenue (${sumFees})`
  );
});

test('7. Cancelled and No-Show reservations produce no receipt and $0 revenue', () => {
  const sim = createCleanSim(42);
  sim.vehicles = [];
  for (const s of sim.spots) {
    s.status = 'free';
    s.occupantId = null;
    s.reservedBy = null;
    s.reservationId = null;
  }

  const r1 = sim.createReservation({ plate: 'CAN-00', vehicleType: 'standard', arrivalInSeconds: 30 });
  const r2 = sim.createReservation({ plate: 'NOS-00', vehicleType: 'ev', arrivalInSeconds: 30 });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);

  sim.cancelReservation(r1.reservation.id);
  sim.simulateNoShow(r2.reservation.id);

  for (let i = 0; i < 30 * 8; i++) sim.step(DT);

  assert.equal(r1.reservation.status, 'cancelled');
  assert.equal(r2.reservation.status, 'expired');
  assert.equal(sim.receipts.length, 0);
  assert.equal(sim.stats.paymentsCount, 0);
  assert.equal(sim.stats.totalRevenue, 0);
});

test('8. Reset clears receipts, totalRevenue, paymentsCount, and revenueByZone', () => {
  const sim = createCleanSim(42);
  sim.avgDwell = 8;
  sim.reset(42);

  for (let i = 0; i < 30 * 30; i++) sim.step(DT);
  assert.ok(sim.stats.paymentsCount > 0, 'expected receipts before reset');
  assert.ok(sim.stats.totalRevenue > 0, 'expected revenue before reset');

  sim.reset(42);
  assert.equal(sim.receipts.length, 0);
  assert.equal(sim.stats.paymentsCount, 0);
  assert.equal(sim.stats.totalRevenue, 0);
  assert.deepStrictEqual(sim.stats.revenueByZone, {
    standard: 0,
    ev: 0,
    accessible: 0,
    express: 0,
  });
});
