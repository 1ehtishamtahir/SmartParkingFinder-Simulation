import test from 'node:test';
import assert from 'node:assert/strict';
import { ParkingSimulation } from '../js/simulation.js';

const DT = 1 / 30;

function createCleanSim(seed = 42) {
  const sim = new ParkingSimulation(seed);
  sim.arrivalRate = 0;
  sim.speed = 1;
  sim.paused = false;
  sim.reset(seed);
  return sim;
}

test('1. Creating an EV reservation books a free EV bay, sets status booked, and returns an entry code', () => {
  const sim = createCleanSim(42);
  const astarRunsBefore = sim.stats.astarRuns;
  const spawnedBefore = sim.stats.vehiclesSpawned;

  const res = sim.createReservation({
    plate: 'abc 123',
    vehicleType: 'ev',
    arrivalInSeconds: 15,
  });

  assert.equal(res.ok, true);
  assert.equal(res.reservation.plate, 'ABC-123');
  assert.equal(res.reservation.vehicleType, 'ev');
  assert.equal(res.reservation.status, 'booked');
  assert.match(res.reservation.entryCode, /^SPF-\d{4}$/);

  const spot = sim.getSpot(res.reservation.spotId);
  assert.ok(spot);
  assert.equal(spot.zone, 'ev', 'should book an EV bay when one is free');
  assert.equal(spot.status, 'booked');
  assert.equal(spot.reservationId, res.reservation.id);
  assert.equal(sim.stats.astarRuns, astarRunsBefore, 'booking must not increment A* stats');
  assert.equal(sim.stats.vehiclesSpawned, spawnedBefore, 'booking must not increment vehiclesSpawned');
  assert.equal(sim.getSummary().booked, 1);
});

test('2. Invalid plate is rejected and creates no reservation', () => {
  const sim = createCleanSim(42);
  const bad1 = sim.createReservation({ plate: 'A', vehicleType: 'standard', arrivalInSeconds: 15 });
  const bad2 = sim.createReservation({ plate: 'ABC$123', vehicleType: 'standard', arrivalInSeconds: 15 });
  const bad3 = sim.createReservation({ plate: 'ABCDEFGHIJKLM', vehicleType: 'standard', arrivalInSeconds: 15 });

  assert.equal(bad1.ok, false);
  assert.equal(bad2.ok, false);
  assert.equal(bad3.ok, false);
  assert.equal(sim.reservations.length, 0);
  assert.equal(sim.getSummary().booked, 0);
});

test('3. Duplicate active plate is rejected', () => {
  const sim = createCleanSim(42);
  const first = sim.createReservation({ plate: 'EV-900', vehicleType: 'ev', arrivalInSeconds: 30 });
  assert.equal(first.ok, true);

  const dup = sim.createReservation({ plate: 'ev 900', vehicleType: 'standard', arrivalInSeconds: 15 });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /already has an active reservation/i);
  assert.equal(sim.reservations.length, 1);
});

test('4. Cancelling a booked reservation releases the bay to free', () => {
  const sim = createCleanSim(42);
  const created = sim.createReservation({ plate: 'CAN-101', vehicleType: 'standard', arrivalInSeconds: 30 });
  assert.equal(created.ok, true);

  const spotId = created.reservation.spotId;
  assert.equal(sim.getSpot(spotId).status, 'booked');

  const cancelled = sim.cancelReservation(created.reservation.id);
  assert.equal(cancelled.ok, true);
  assert.equal(created.reservation.status, 'cancelled');
  assert.equal(sim.getSpot(spotId).status, 'free');
  assert.equal(sim.getSpot(spotId).reservationId, null);
});

test('5. No-Show reservation stays booked until expiry, then expires and releases the bay', () => {
  const sim = createCleanSim(42);
  const created = sim.createReservation({ plate: 'NOS-202', vehicleType: 'ev', arrivalInSeconds: 30 });
  assert.equal(created.ok, true);

  const res = created.reservation;
  const spot = sim.getSpot(res.spotId);

  const ns = sim.simulateNoShow(res.id);
  assert.equal(ns.ok, true);
  assert.equal(res.noShow, true);
  assert.equal(spot.status, 'booked', 'bay must stay booked until expiry');

  // Step 2s (before 5s expiry) — still booked
  for (let i = 0; i < 30 * 2; i++) sim.step(DT);
  assert.equal(res.status, 'booked');
  assert.equal(spot.status, 'booked');

  // Step past 5s expiry — expired and released
  for (let i = 0; i < 30 * 4; i++) sim.step(DT);
  assert.equal(res.status, 'expired');
  assert.equal(spot.status, 'free');
  assert.equal(spot.reservationId, null);
});

test('6. Due reservation spawns a guided vehicle with plate & reservationId and bay becomes reserved/occupied', () => {
  const sim = createCleanSim(42);
  const created = sim.createReservation({ plate: 'ARR-303', vehicleType: 'ev', arrivalInSeconds: 2 });
  assert.equal(created.ok, true);

  const res = created.reservation;
  const spot = sim.getSpot(res.spotId);

  // Advance 2.5s so arrivalAt (2s) is reached and vehicle spawns
  for (let i = 0; i < Math.round(2.5 / DT); i++) sim.step(DT);

  const car = sim.vehicles.find((v) => v.reservationId === res.id);
  assert.ok(car, 'reserved vehicle should spawn when due');
  assert.equal(car.plate, 'ARR-303');
  assert.equal(car.reservationId, res.id);
  assert.ok(
    spot.status === 'reserved' || spot.status === 'occupied',
    `expected spot status reserved or occupied (got ${spot.status})`
  );
  assert.ok(res.status === 'arrived' || res.status === 'parked');
  assert.equal(sim.stats.vehiclesSpawned, 1, 'reserved arrival counts once in vehiclesSpawned');

  // Advance until parked
  for (let i = 0; i < 30 * 20; i++) {
    sim.step(DT);
    if (res.status === 'parked') break;
  }
  assert.equal(res.status, 'parked');
  assert.equal(spot.status, 'occupied');
  assert.equal(spot.reservationId, res.id);
});

test('7. A booked bay is never assigned to a normal arriving car', () => {
  const sim = createCleanSim(42);
  sim.vehicles = [];
  for (const s of sim.spots) {
    s.status = 'occupied';
    s.occupantId = null;
    s.reservedBy = null;
    s.reservationId = null;
  }

  // Leave only B-01 free and book it
  const target = sim.getSpot('B-01');
  target.status = 'free';

  const created = sim.createReservation({ plate: 'HOLD-1', vehicleType: 'ev', arrivalInSeconds: 30 });
  assert.equal(created.ok, true);
  assert.equal(created.reservation.spotId, 'B-01');
  assert.equal(target.status, 'booked');

  // Attempt normal spawn — must be diverted because no truly free bay exists
  const normalCar = sim.spawnVehicle('standard', false);
  assert.equal(normalCar, null, 'normal arriving car must not take the booked bay');
  assert.equal(target.status, 'booked');
  assert.equal(target.reservationId, created.reservation.id);
  assert.equal(sim.stats.turnedAway, 1);
});

test('8. Blocking a booked bay moves the reservation to another suitable free bay or cancels safely if none exists', () => {
  const sim = createCleanSim(42);
  const created = sim.createReservation({ plate: 'FLT-404', vehicleType: 'ev', arrivalInSeconds: 30 });
  assert.equal(created.ok, true);

  const originalSpotId = created.reservation.spotId;
  sim.toggleSpotBlocked(originalSpotId);

  assert.equal(sim.getSpot(originalSpotId).status, 'blocked');
  assert.equal(sim.getSpot(originalSpotId).reservationId, null);
  assert.equal(created.reservation.status, 'booked', 'reservation should remain booked after reassignment');
  assert.notEqual(created.reservation.spotId, originalSpotId, 'reservation must move to a different bay');
  const newSpot = sim.getSpot(created.reservation.spotId);
  assert.equal(newSpot.status, 'booked');
  assert.equal(newSpot.reservationId, created.reservation.id);

  // Also test no-alternative cancellation case
  for (const s of sim.spots) {
    if (s.id !== newSpot.id && s.status === 'free') {
      s.status = 'occupied';
    }
  }
  sim.toggleSpotBlocked(newSpot.id);
  assert.equal(newSpot.status, 'blocked');
  assert.equal(created.reservation.status, 'cancelled');

  // Restoring the blocked bay must not resurrect the cancelled reservation
  sim.toggleSpotBlocked(newSpot.id);
  assert.equal(newSpot.status, 'free');
  assert.equal(newSpot.reservationId, null);
  assert.equal(created.reservation.status, 'cancelled');
});

test('9. Reset clears all reservations and resets reservation ID counter', () => {
  const sim = createCleanSim(42);
  const created = sim.createReservation({ plate: 'RST-505', vehicleType: 'standard', arrivalInSeconds: 15 });
  assert.equal(created.ok, true);
  assert.equal(sim.reservations.length, 1);

  sim.reset(42);
  assert.equal(sim.reservations.length, 0);
  assert.equal(sim.nextReservationId, 1);
  assert.equal(sim.getSummary().booked, 0);
});
