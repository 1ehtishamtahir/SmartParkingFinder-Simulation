import { ZONES, VEHICLE_TYPES } from './config.js';
import { HEURISTICS } from './pathfinding.js';
import { ParkingSimulation, calculateFee } from './simulation.js';
import { ParkingRenderer } from './renderer.js';
import { runExperiment } from './experiment.js';

const canvas = document.getElementById('sim-canvas');
const sparkCanvas = document.getElementById('sparkline-canvas');
const sparkCtx = sparkCanvas.getContext('2d');

function createRandomSeed() {
  return Math.floor(Math.random() * 0x100000000);
}

const sim = new ParkingSimulation(createRandomSeed());
const renderer = new ParkingRenderer(canvas);

// DOM elements
const btnPlayPause = document.getElementById('btn-play-pause');
const btnReset = document.getElementById('btn-reset');
const speedBtns = document.querySelectorAll('.speed-btn');
const selectMode = document.getElementById('select-mode');
const selectHeuristic = document.getElementById('select-heuristic');
const selectVehicleType = document.getElementById('select-vehicle-type');
const btnDispatchVip = document.getElementById('btn-dispatch-vip');
const btnRushBurst = document.getElementById('btn-rush-burst');

const sliderArrival = document.getElementById('slider-arrival');
const valArrival = document.getElementById('val-arrival');
const sliderDwell = document.getElementById('slider-dwell');
const valDwell = document.getElementById('val-dwell');
const toggleRoutes = document.getElementById('toggle-routes');
const toggleSensors = document.getElementById('toggle-sensors');
const toggleAstar = document.getElementById('toggle-astar');
const toggleTraffic = document.getElementById('toggle-traffic');

const elClock = document.getElementById('sim-clock');
const elAvailable = document.getElementById('kpi-available');
const elOccupancy = document.getElementById('kpi-occupancy');
const elSearchTime = document.getElementById('kpi-search-time');
const elServed = document.getElementById('kpi-served');
const elYields = document.getElementById('kpi-yields');
const elCollisions = document.getElementById('kpi-collisions');
const elRevenue = document.getElementById('kpi-revenue');
const elPayments = document.getElementById('kpi-payments');
const elAvgFee = document.getElementById('kpi-avg-fee');
const elAstarNodes = document.getElementById('kpi-astar-nodes');
const elCo2 = document.getElementById('kpi-co2');
const elActiveCars = document.getElementById('kpi-active-cars');
const elZoneBars = document.getElementById('zone-bars');
const elSurgeBadge = document.getElementById('surge-badge');
const elPricingRates = document.getElementById('pricing-rates');
const elReceiptLatest = document.getElementById('receipt-latest');
const elReceiptList = document.getElementById('receipt-list');
const elInspector = document.getElementById('inspector-body');
const btnClearSel = document.getElementById('btn-clear-selection');
const elEventLog = document.getElementById('event-log');
const elVipBanner = document.getElementById('vip-banner');
const elVipBannerText = document.getElementById('vip-banner-text');

const btnRunExperiment = document.getElementById('btn-run-experiment');
const elExperimentStatus = document.getElementById('experiment-status');
const elExperimentResults = document.getElementById('experiment-results');
const elExperimentResultsBody = document.getElementById('experiment-results-body');
const btnExportCsv = document.getElementById('btn-export-csv');

const inputResPlate = document.getElementById('input-res-plate');
const selectResType = document.getElementById('select-res-type');
const selectResArrival = document.getElementById('select-res-arrival');
const btnReserveBay = document.getElementById('btn-reserve-bay');
const elResMessage = document.getElementById('res-message');
const elResPassList = document.getElementById('res-pass-list');

let lastExperimentResults = null;

// Resize observer
const resizeObserver = new ResizeObserver(() => renderer.resize());
resizeObserver.observe(document.getElementById('canvas-wrapper'));
renderer.resize();

// Controls
btnPlayPause.addEventListener('click', () => {
  sim.paused = !sim.paused;
  btnPlayPause.textContent = sim.paused ? 'Resume' : 'Pause';
});

btnReset.addEventListener('click', () => {
  sim.reset(createRandomSeed());
  elResMessage.textContent = '';
  elResMessage.classList.remove('is-error', 'is-success');
  inputResPlate.value = '';
  renderEventLog();
  renderReservationPasses();
  renderReceipts();
  updateUI();
});

speedBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    speedBtns.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    sim.speed = Number(btn.dataset.speed);
  });
});

selectMode.addEventListener('change', () => {
  sim.mode = selectMode.value;
  const label = selectMode.options[selectMode.selectedIndex].text;
  sim.logEvent(`Switched routing mode → ${label}`, 'assign');
});

selectHeuristic.addEventListener('change', () => {
  sim.heuristicId = selectHeuristic.value;
  const label = HEURISTICS[sim.heuristicId]?.label || sim.heuristicId;
  sim.logEvent(`A* pathfinding heuristic → ${label}`, 'assign');
});

btnDispatchVip.addEventListener('click', () => {
  const vType = selectVehicleType.value;
  sim.spawnVehicle(vType, true);
});

btnRushBurst.addEventListener('click', () => {
  let spawned = 0;
  for (let i = 0; i < 6; i++) {
    setTimeout(() => {
      if (sim.spawnVehicle()) spawned++;
    }, i * 320);
  }
  sim.logEvent('Rush hour burst triggered (+6 incoming vehicles).', 'assign');
});

sliderArrival.addEventListener('input', () => {
  const val = Number(sliderArrival.value);
  sim.arrivalRate = val;
  valArrival.textContent =
    val === 0 ? 'Manual' : val < 30 ? 'Quiet' : val < 65 ? 'Normal' : val < 88 ? 'Busy' : 'Rush Hour';
});

sliderDwell.addEventListener('input', () => {
  sim.avgDwell = Number(sliderDwell.value);
  valDwell.textContent = `${sim.avgDwell}s`;
});

toggleRoutes.addEventListener('change', () => {
  sim.showRoutes = toggleRoutes.checked;
});

toggleSensors.addEventListener('change', () => {
  sim.showSensors = toggleSensors.checked;
});

toggleAstar.addEventListener('change', () => {
  sim.showAstar = toggleAstar.checked;
});

toggleTraffic.addEventListener('change', () => {
  sim.showTraffic = toggleTraffic.checked;
});

btnClearSel.addEventListener('click', () => {
  sim.selectedSpotId = null;
  sim.selectedVehicleId = null;
  updateInspector();
});

// Canvas click hit-testing (vehicles first, then parking bays)
canvas.addEventListener('click', (e) => {
  const pt = renderer.screenToWorld(e.clientX, e.clientY);

  // Check moving vehicles first
  let hitVehicle = null;
  for (const v of sim.vehicles) {
    if (v.state === 'parked') continue;
    if (Math.hypot(pt.x - v.x, pt.y - v.y) <= 22) {
      hitVehicle = v;
      break;
    }
  }

  if (hitVehicle) {
    sim.selectedVehicleId = hitVehicle.id;
    sim.selectedSpotId = null;
    updateInspector();
    return;
  }

  // Check parking bays
  const hitSpot = sim.spots.find(
    (s) => pt.x >= s.x && pt.x <= s.x + s.w && pt.y >= s.y && pt.y <= s.y + s.h
  );
  if (hitSpot) {
    sim.selectedSpotId = hitSpot.id;
    sim.selectedVehicleId = null;
    updateInspector();
    return;
  }

  sim.selectedSpotId = null;
  sim.selectedVehicleId = null;
  updateInspector();
});

// Event feed, reservation & receipt hooks
sim.onEvent = () => renderEventLog();
sim.onReservationsChange = () => renderReservationPasses();
sim.onReceiptsChange = () => renderReceipts();

function formatMoney(amount) {
  const n = Number.isFinite(amount) ? amount : 0;
  return `$${n.toFixed(2)}`;
}

function renderReceipts() {
  if (!sim.receipts || sim.receipts.length === 0) {
    elReceiptLatest.innerHTML =
      '<p class="empty-state">No receipts yet — receipts appear when vehicles exit.</p>';
    elReceiptList.innerHTML = '';
    return;
  }

  const latest = sim.receipts[0];
  const zoneName = ZONES[latest.zone]?.shortName || latest.zone;
  const minsLabel = `${Math.round(latest.parkedMinutes)} demo min`;
  const reassignNote = latest.reassignedFrom
    ? ` · Reassigned from ${escapeHtml(latest.reassignedFrom)} (rate kept)`
    : '';

  elReceiptLatest.innerHTML = `
    <div class="receipt-latest-head">
      <span class="mono"><strong>${escapeHtml(latest.plate)}</strong> · Bay ${escapeHtml(latest.spotId || '—')}</span>
      <span class="receipt-fee mono">${formatMoney(latest.fee)}</span>
    </div>
    <div class="receipt-meta">
      ${escapeHtml(zoneName)} · ${minsLabel} · ${formatMoney(latest.hourlyRate)}/hr (${latest.multiplier.toFixed(2)}×)${reassignNote}
    </div>
  `;

  elReceiptList.innerHTML = sim.receipts
    .slice(0, 5)
    .map((r) => {
      const zName = ZONES[r.zone]?.shortName || r.zone;
      return `
        <li>
          <span class="mono">${escapeHtml(r.plate)} · ${escapeHtml(r.spotId || '—')} (${escapeHtml(zName)}, ${Math.round(r.parkedMinutes)}m)</span>
          <span class="mono accent-green">${formatMoney(r.fee)}</span>
        </li>`;
    })
    .join('');
}

function formatReservationCountdown(res) {
  if (res.noShow) {
    const rem = Math.max(0, Math.ceil(res.expiresAt - sim.simTime));
    return `No-Show · expires in ${rem}m`;
  }
  const rem = Math.ceil(res.arrivalAt - sim.simTime);
  if (rem <= 0) return 'Arriving…';
  return `Arrives in ${rem} demo min`;
}

function renderReservationPasses() {
  const booked = sim.reservations.filter((r) => r.status === 'booked');
  if (booked.length === 0) {
    elResPassList.innerHTML = '';
    return;
  }

  elResPassList.innerHTML = booked
    .map((res) => {
      const spot = sim.getSpot(res.spotId);
      const zoneName = spot ? ZONES[spot.zone].shortName : 'Bay';
      const typeLabel = VEHICLE_TYPES[res.vehicleType]?.label || res.vehicleType;
      const lockedRate = res.lockedHourlyRate ?? (spot ? ZONES[spot.zone].rate : 4);
      const lockedMult = res.lockedMultiplier ?? 1.0;
      const est30Fee = calculateFee(lockedRate, 30);
      const reassignLine = res.reassignedFrom
        ? `<div class="res-reassigned">Reassigned from ${escapeHtml(res.reassignedFrom)} &rarr; ${escapeHtml(res.spotId)} (locked rate kept)</div>`
        : '';
      return `
        <div class="res-pass" data-reservation-id="${res.id}">
          <div class="res-pass-head">
            <span class="res-code mono">${escapeHtml(res.entryCode)}</span>
            <span class="res-plate mono">${escapeHtml(res.plate)}</span>
          </div>
          <div class="res-pass-meta">
            <span>Bay <strong class="mono">${escapeHtml(res.spotId)}</strong> · ${escapeHtml(zoneName)}</span>
            <span>${escapeHtml(typeLabel)}</span>
          </div>
          <div class="res-rate-line mono">Locked: ${formatMoney(lockedRate)}/hr (${lockedMult.toFixed(2)}×) · Est. 30 demo min: ${formatMoney(est30Fee)}</div>
          ${reassignLine}
          <div class="res-countdown mono" data-countdown-for="${res.id}">${escapeHtml(formatReservationCountdown(res))}</div>
          <div class="res-pass-actions">
            <button class="btn btn-ghost" type="button" data-action="cancel" data-reservation-id="${res.id}">Cancel Reservation</button>
            <button class="btn btn-danger" type="button" data-action="noshow" data-reservation-id="${res.id}"${res.noShow ? ' disabled' : ''}>Simulate No-Show</button>
          </div>
        </div>`;
    })
    .join('');
}

function updateReservationCountdowns() {
  const nodes = elResPassList.querySelectorAll('[data-countdown-for]');
  for (const el of nodes) {
    const id = Number(el.dataset.countdownFor);
    const res = sim.getReservation(id);
    if (res && res.status === 'booked') {
      el.textContent = formatReservationCountdown(res);
    }
  }
}

function handleReserveSubmit() {
  const result = sim.createReservation({
    plate: inputResPlate.value,
    vehicleType: selectResType.value,
    arrivalInSeconds: Number(selectResArrival.value),
  });

  if (!result.ok) {
    elResMessage.classList.remove('is-success');
    elResMessage.classList.add('is-error');
    elResMessage.textContent = result.error;
    return;
  }

  const r = result.reservation;
  elResMessage.classList.remove('is-error');
  elResMessage.classList.add('is-success');
  elResMessage.textContent = `Booked Bay ${r.spotId} for ${r.plate} · Entry code ${r.entryCode} (demo time).`;
  inputResPlate.value = '';
  updateUI();
}

btnReserveBay.addEventListener('click', handleReserveSubmit);
inputResPlate.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleReserveSubmit();
  }
});

elResPassList.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = Number(btn.dataset.reservationId);
  const action = btn.dataset.action;

  if (action === 'cancel') {
    const res = sim.cancelReservation(id);
    if (!res.ok) {
      elResMessage.classList.remove('is-success');
      elResMessage.classList.add('is-error');
      elResMessage.textContent = res.error;
    } else {
      elResMessage.classList.remove('is-error');
      elResMessage.classList.add('is-success');
      elResMessage.textContent = 'Reservation cancelled and bay released.';
    }
    updateUI();
  } else if (action === 'noshow') {
    const res = sim.simulateNoShow(id);
    if (!res.ok) {
      elResMessage.classList.remove('is-success');
      elResMessage.classList.add('is-error');
      elResMessage.textContent = res.error;
    } else {
      elResMessage.classList.remove('is-error');
      elResMessage.classList.add('is-success');
      elResMessage.textContent = 'No-Show simulated — bay will release after grace expiry.';
    }
    updateUI();
  }
});

function renderEventLog() {
  elEventLog.innerHTML = sim.events
    .slice(0, 18)
    .map(
      (ev) =>
        `<li class="ev-${ev.kind}"><span class="mono" style="opacity:.65">[${ev.time}]</span> ${escapeHtml(
          ev.text
        )}</li>`
    )
    .join('');
}

function updateUI() {
  const s = sim.getSummary();

  const mm = String(Math.floor(sim.simTime / 60)).padStart(2, '0');
  const ss = String(Math.floor(sim.simTime % 60)).padStart(2, '0');
  elClock.textContent = `${mm}:${ss}`;

  elAvailable.textContent = `${s.free} / ${s.total - s.blocked}`;
  elOccupancy.textContent = `${s.occupancyPct}%`;
  elSearchTime.textContent = `${s.avgSearch.toFixed(1)}s`;
  elServed.textContent = String(s.served);
  elYields.textContent = String(s.yieldsCount);
  elCollisions.textContent = String(s.collisions);
  elRevenue.textContent = formatMoney(s.totalRevenue);
  elPayments.textContent = String(s.paymentsCount);
  elAvgFee.textContent = formatMoney(s.avgFee);
  elAstarNodes.textContent = `A* avg: ${s.avgNodesExpanded.toFixed(1)} nodes`;
  elCo2.textContent = `CO₂ emitted: ${Math.round(s.co2EmittedGrams)}g`;
  elActiveCars.textContent = `${s.moving} moving${s.yieldingNow ? ` · ${s.yieldingNow} yielding` : ''}`;

  // Pricing & Surge card (reads pre-computed rates from sim.getSummary())
  const isSurge = s.currentMultiplier > 1.0;
  elSurgeBadge.textContent = isSurge
    ? `Surge active · ${s.currentMultiplier.toFixed(2)}×`
    : '1.00× Base';
  elSurgeBadge.classList.toggle('surge-active', isSurge);
  elSurgeBadge.classList.toggle('surge-base', !isSurge);

  elPricingRates.innerHTML = Object.values(ZONES)
    .map((z) => {
      const r = s.zoneRates[z.id];
      const surging = r.multiplier > 1.0;
      return `
        <div class="rate-row">
          <span class="rate-zone">
            <i class="zone-swatch" style="background:${z.color}"></i>
            ${z.shortName}
          </span>
          <span class="rate-base mono">${formatMoney(r.baseRate)}</span>
          <span class="rate-mult mono${surging ? ' is-surge' : ''}">${r.multiplier.toFixed(2)}×</span>
          <span class="rate-current mono">${formatMoney(r.hourlyRate)}/hr</span>
        </div>`;
    })
    .join('');

  // Zone breakdown bars
  elZoneBars.innerHTML = s.zones
    .map((z) => {
      const pct = z.total ? Math.round((z.used / z.total) * 100) : 0;
      return `
        <div class="zone-row">
          <div class="zone-row-head">
            <span class="zone-name">
              <i class="zone-swatch" style="background:${z.color}"></i>
              ${z.shortName}
            </span>
            <span class="mono subtle">${z.free} free / ${z.total}</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pct}%;background:${z.color}"></div>
          </div>
        </div>`;
    })
    .join('');

  // VIP guidance banner
  const vip = sim.activeVipId ? sim.getVehicle(sim.activeVipId) : null;
  if (vip && vip.state === 'entering' && vip.spotId) {
    const spot = sim.getSpot(vip.spotId);
    const remainingPx = Math.round(Math.hypot(vip.x - spot.cx, vip.y - spot.cy));
    const meters = Math.max(2, Math.round(remainingPx * 0.14));
    const plateLabel = vip.plate ? ` [${vip.plate}]` : '';
    elVipBanner.classList.remove('hidden');
    elVipBannerText.textContent = `Car #${vip.id}${plateLabel} (${VEHICLE_TYPES[vip.type].label}) → Bay ${
      spot.id
    } (${ZONES[spot.zone].shortName}) · ${meters}m away`;
  } else {
    elVipBanner.classList.add('hidden');
  }

  updateReservationCountdowns();
  drawSparkline(sim.occupancyHistory);
  updateInspector();
}

function updateInspector() {
  if (sim.selectedSpotId) {
    const spot = sim.getSpot(sim.selectedSpotId);
    if (!spot) return;
    btnClearSel.classList.remove('hidden');
    const zone = ZONES[spot.zone];
    const occ = spot.occupantId ? sim.getVehicle(spot.occupantId) : null;
    const res = spot.reservedBy ? sim.getVehicle(spot.reservedBy) : null;
    const booking = spot.reservationId != null ? sim.getReservation(spot.reservationId) : null;

    const btnLabel =
      spot.status === 'blocked'
        ? 'Restore Sensor Online'
        : spot.status === 'occupied'
        ? 'Clear Occupant (Early Exit)'
        : 'Simulate Sensor Fault / Block Bay';

    elInspector.innerHTML = `
      <div class="inspect-grid">
        <span class="inspect-key">Bay ID</span>
        <span class="inspect-val mono">${spot.id}</span>
        <span class="inspect-key">Zone</span>
        <span class="inspect-val">${zone.shortName} ($${zone.rate}/hr)</span>
        <span class="inspect-key">Status</span>
        <span class="inspect-val"><span class="status-pill status-${spot.status}">${spot.status}</span></span>
        <span class="inspect-key">Walk to Plaza</span>
        <span class="inspect-val mono">${Math.round(spot.distToPlaza * 0.14)}m</span>
        ${
          booking && spot.status === 'booked'
            ? `<span class="inspect-key">Plate</span><span class="inspect-val mono">${escapeHtml(booking.plate)}</span>
               <span class="inspect-key">Entry Code</span><span class="inspect-val mono accent-cyan">${escapeHtml(booking.entryCode)}</span>
               <span class="inspect-key">Locked Rate</span><span class="inspect-val mono">${formatMoney(booking.lockedHourlyRate)}/hr (${booking.lockedMultiplier.toFixed(2)}×)</span>
               <span class="inspect-key">Arrival</span><span class="inspect-val mono accent-amber">${escapeHtml(formatReservationCountdown(booking))}</span>`
            : ''
        }
        ${
          booking && (spot.status === 'reserved' || spot.status === 'occupied')
            ? `<span class="inspect-key">Booked Plate</span><span class="inspect-val mono">${escapeHtml(booking.plate)} (${escapeHtml(booking.entryCode)})</span>`
            : ''
        }
        ${
          occ
            ? `<span class="inspect-key">Occupant</span><span class="inspect-val mono">Car #${occ.id} (${Math.ceil(
                occ.dwellRemaining
              )}s left)</span>
               <span class="inspect-key">Locked Rate</span><span class="inspect-val mono">${formatMoney(occ.lockedHourlyRate)}/hr (${(occ.lockedMultiplier ?? 1).toFixed(2)}×)</span>
               <span class="inspect-key">Parked (demo)</span><span class="inspect-val mono">${Math.max(0, Math.round(sim.simTime - (occ.parkedAt ?? sim.simTime)))} min · Est. ${formatMoney(calculateFee(occ.lockedHourlyRate, Math.max(0, sim.simTime - (occ.parkedAt ?? sim.simTime))))}</span>`
            : ''
        }
        ${
          res
            ? `<span class="inspect-key">Inbound</span><span class="inspect-val mono">Car #${res.id} en route</span>
               <span class="inspect-key">Locked Rate</span><span class="inspect-val mono">${formatMoney(res.lockedHourlyRate)}/hr (${(res.lockedMultiplier ?? 1).toFixed(2)}×)</span>`
            : ''
        }
        ${
          spot.zone === 'ev' && spot.status === 'occupied'
            ? `<span class="inspect-key">EV Charge</span><span class="inspect-val mono accent-green">${Math.round(
                spot.chargeLevel
              )}%</span>`
            : ''
        }
      </div>
      <button id="btn-toggle-block" class="btn ${
        spot.status === 'blocked' ? 'btn-accent' : 'btn-danger'
      }" style="width:100%" type="button">${btnLabel}</button>
    `;

    document.getElementById('btn-toggle-block').addEventListener('click', () => {
      sim.toggleSpotBlocked(spot.id);
      updateInspector();
    });
    return;
  }

  if (sim.selectedVehicleId) {
    const v = sim.getVehicle(sim.selectedVehicleId);
    if (!v) {
      sim.selectedVehicleId = null;
    } else {
      btnClearSel.classList.remove('hidden');
      const m = v.astarMeta;
      const hLabel = m ? HEURISTICS[m.heuristicId]?.label || m.heuristicId : 'None (Cruise)';
      const booking = v.reservationId != null ? sim.getReservation(v.reservationId) : null;
      elInspector.innerHTML = `
        <div class="inspect-grid">
          <span class="inspect-key">Vehicle</span>
          <span class="inspect-val mono">Car #${v.id} ${v.isVip ? '(GUIDED)' : ''}</span>
          ${
            v.plate
              ? `<span class="inspect-key">Plate</span><span class="inspect-val mono">${escapeHtml(v.plate)}</span>`
              : ''
          }
          ${
            booking
              ? `<span class="inspect-key">Entry Code</span><span class="inspect-val mono accent-cyan">${escapeHtml(booking.entryCode)}</span>`
              : ''
          }
          <span class="inspect-key">Class</span>
          <span class="inspect-val">${VEHICLE_TYPES[v.type].label}</span>
          <span class="inspect-key">State</span>
          <span class="inspect-val" style="text-transform:capitalize">${v.state}${
        v.yielding && v.yieldReason ? ` (Yield: ${escapeHtml(v.yieldReason)})` : ''
      }</span>
          <span class="inspect-key">Assigned Bay</span>
          <span class="inspect-val mono">${v.spotId || 'Searching...'}</span>
          <span class="inspect-key">Pathfinding</span>
          <span class="inspect-val mono">${m ? `A* · ${hLabel}` : hLabel}</span>
          ${
            m
              ? `<span class="inspect-key">A* Expanded</span>
                 <span class="inspect-val mono accent-amber">${m.nodesExpanded} nodes</span>
                 <span class="inspect-key">Heuristic H</span>
                 <span class="inspect-val mono accent-cyan">${m.heuristicScore} (Drive ${m.breakdown.driveCost} / Walk ${m.breakdown.walkDist})</span>`
              : ''
          }
          <span class="inspect-key">Search Time</span>
          <span class="inspect-val mono accent-cyan">${v.searchTime.toFixed(1)}s</span>
          <span class="inspect-key">Distance</span>
          <span class="inspect-val mono">${Math.round(v.distanceDriven * 0.14)}m</span>
          ${
            v.lockedHourlyRate != null
              ? `<span class="inspect-key">Locked Rate</span>
                 <span class="inspect-val mono">${formatMoney(v.lockedHourlyRate)}/hr (${(v.lockedMultiplier ?? 1).toFixed(2)}×)</span>`
              : ''
          }
          ${
            v.parkedAt != null
              ? `<span class="inspect-key">Parked (demo)</span>
                 <span class="inspect-val mono">${Math.max(0, Math.round(sim.simTime - v.parkedAt))} min · Est. ${formatMoney(calculateFee(v.lockedHourlyRate, Math.max(0, sim.simTime - v.parkedAt)))}</span>`
              : ''
          }
        </div>
      `;
      return;
    }
  }

  btnClearSel.classList.add('hidden');
  elInspector.innerHTML =
    '<p class="empty-state">Select a parking bay or vehicle on the map to inspect live sensor telemetry or simulate a sensor fault.</p>';
}

function drawSparkline(data) {
  const dpr = window.devicePixelRatio || 1;
  const w = sparkCanvas.clientWidth || 280;
  const h = 44;
  if (sparkCanvas.width !== Math.floor(w * dpr)) {
    sparkCanvas.width = Math.floor(w * dpr);
    sparkCanvas.height = Math.floor(h * dpr);
  }

  sparkCtx.save();
  sparkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sparkCtx.clearRect(0, 0, w, h);

  if (data.length < 2) {
    sparkCtx.restore();
    return;
  }

  sparkCtx.beginPath();
  data.forEach((val, idx) => {
    const x = (idx / (data.length - 1)) * w;
    const y = h - 4 - (val / 100) * (h - 8);
    if (idx === 0) sparkCtx.moveTo(x, y);
    else sparkCtx.lineTo(x, y);
  });

  sparkCtx.strokeStyle = '#06b6d4';
  sparkCtx.lineWidth = 2;
  sparkCtx.stroke();

  sparkCtx.lineTo(w, h);
  sparkCtx.lineTo(0, h);
  sparkCtx.closePath();
  const grad = sparkCtx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(6, 182, 212, 0.28)');
  grad.addColorStop(1, 'rgba(6, 182, 212, 0.0)');
  sparkCtx.fillStyle = grad;
  sparkCtx.fill();
  sparkCtx.restore();
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isBestValue(value, bestValue) {
  return Number.isFinite(value) && Number.isFinite(bestValue) && Math.abs(value - bestValue) < 1e-9;
}

function renderExperimentResults(results) {
  const bestSearchTime = Math.min(...results.map((r) => r.avgSearchTimeSeconds));
  const bestSearchDistance = Math.min(...results.map((r) => r.avgSearchDistanceMetres));
  const bestWalk = Math.min(...results.map((r) => r.avgWalkDistanceMetres));
  const bestJourney = Math.min(...results.map((r) => r.avgJourneyTimeSeconds));
  const bestWait = Math.min(...results.map((r) => r.avgWaitTimeSeconds));
  const bestServed = Math.max(...results.map((r) => r.carsServed));
  const bestStillSearching = Math.min(...results.map((r) => r.stillSearching));
  const bestTurnedAway = Math.min(...results.map((r) => r.carsTurnedAway));
  const bestWrongZone = Math.min(...results.map((r) => r.wrongZoneParked));
  const bestCo2 = Math.min(...results.map((r) => r.estimatedCo2EmittedGrams));
  const bestCollisions = Math.min(...results.map((r) => r.collisions));

  elExperimentResultsBody.innerHTML = results
    .map((r) => {
      const astarText = r.avgAstarNodesExpanded == null ? '—' : r.avgAstarNodesExpanded.toFixed(1);
      return `
        <tr>
          <td class="mode-cell">${escapeHtml(r.modeLabel)}</td>
          <td class="mono${isBestValue(r.avgSearchTimeSeconds, bestSearchTime) ? ' best-metric' : ''}">${r.avgSearchTimeSeconds.toFixed(2)}s</td>
          <td class="mono${isBestValue(r.avgSearchDistanceMetres, bestSearchDistance) ? ' best-metric' : ''}">${r.avgSearchDistanceMetres.toFixed(1)}m</td>
          <td class="mono${isBestValue(r.avgWalkDistanceMetres, bestWalk) ? ' best-metric' : ''}">${r.avgWalkDistanceMetres.toFixed(1)}m</td>
          <td class="mono${isBestValue(r.avgJourneyTimeSeconds, bestJourney) ? ' best-metric' : ''}">${r.avgJourneyTimeSeconds.toFixed(2)}s</td>
          <td class="mono${isBestValue(r.avgWaitTimeSeconds, bestWait) ? ' best-metric' : ''}">${r.avgWaitTimeSeconds.toFixed(2)}s</td>
          <td class="mono${isBestValue(r.carsServed, bestServed) ? ' best-metric' : ''}">${r.carsServed}</td>
          <td class="mono${isBestValue(r.stillSearching, bestStillSearching) ? ' best-metric' : ''}">${r.stillSearching}</td>
          <td class="mono${isBestValue(r.carsTurnedAway, bestTurnedAway) ? ' best-metric' : ''}">${r.carsTurnedAway}</td>
          <td class="mono${isBestValue(r.wrongZoneParked, bestWrongZone) ? ' best-metric' : ''}">${r.wrongZoneParked}</td>
          <td class="mono">${astarText}</td>
          <td class="mono${isBestValue(r.estimatedCo2EmittedGrams, bestCo2) ? ' best-metric' : ''}">${r.estimatedCo2EmittedGrams.toFixed(1)}g</td>
          <td class="mono${isBestValue(r.collisions, bestCollisions) ? ' best-metric' : ''}">${r.collisions}</td>
          <td class="mono">${formatMoney(r.totalRevenue)}</td>
          <td class="mono">${formatMoney(r.avgFee)}</td>
        </tr>`;
    })
    .join('');

  elExperimentResults.classList.remove('hidden');
  btnExportCsv.disabled = false;
}

function csvEscape(value) {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildExperimentCsv(results) {
  const headers = [
    'Mode',
    'Seed',
    'Duration (s)',
    'Vehicles Spawned',
    'Avg Search Time (s)',
    'Avg Search Distance (m)',
    'Avg Walk (m)',
    'Avg Journey (s)',
    'Avg Wait (s)',
    'Served',
    'Still Searching',
    'Turned Away',
    'Wrong-Zone Parks',
    'Incomplete Search Distance (m)',
    'Avg A* Nodes',
    'Est. CO2 Emitted (g)',
    'Collisions',
    'Total Revenue ($)',
    'Payments',
    'Avg Fee ($)',
  ];

  const rows = results.map((r) => [
    r.modeLabel,
    r.seed,
    r.durationSeconds,
    r.vehiclesSpawned,
    r.avgSearchTimeSeconds.toFixed(2),
    r.avgSearchDistanceMetres.toFixed(2),
    r.avgWalkDistanceMetres.toFixed(2),
    r.avgJourneyTimeSeconds.toFixed(2),
    r.avgWaitTimeSeconds.toFixed(2),
    r.carsServed,
    r.stillSearching,
    r.carsTurnedAway,
    r.wrongZoneParked,
    r.incompleteSearchDistanceMetres.toFixed(2),
    r.avgAstarNodesExpanded == null ? '' : r.avgAstarNodesExpanded.toFixed(2),
    r.estimatedCo2EmittedGrams.toFixed(2),
    r.collisions,
    r.totalRevenue.toFixed(2),
    r.paymentsCount,
    r.avgFee.toFixed(2),
  ]);

  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

btnRunExperiment.addEventListener('click', async () => {
  btnRunExperiment.disabled = true;
  btnExportCsv.disabled = true;
  elExperimentStatus.classList.remove('is-error');
  elExperimentStatus.textContent = 'Starting experiment (Seed 42)… 0%';

  try {
    const results = await runExperiment({
      onProgress: ({ modeLabel, percent }) => {
        elExperimentStatus.textContent = `Running ${modeLabel}… ${percent}%`;
      },
    });
    lastExperimentResults = results;
    renderExperimentResults(results);
    elExperimentStatus.textContent = 'Completed · Seed 42 · 4 modes compared.';
  } catch (err) {
    console.error('Algorithm experiment failed:', err);
    elExperimentStatus.classList.add('is-error');
    elExperimentStatus.textContent = `Experiment failed: ${err instanceof Error ? err.message : String(err)}`;
    if (!lastExperimentResults) {
      elExperimentResults.classList.add('hidden');
      elExperimentResultsBody.innerHTML = '';
    }
  } finally {
    btnRunExperiment.disabled = false;
    btnExportCsv.disabled = !lastExperimentResults;
  }
});

btnExportCsv.addEventListener('click', () => {
  if (!lastExperimentResults || lastExperimentResults.length === 0) return;
  const csv = buildExperimentCsv(lastExperimentResults);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'smart-parking-experiment-seed-42.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 0);
});

// Main animation loop
let lastTime = performance.now();
let uiAccumulator = 0;

renderEventLog();
renderReservationPasses();
renderReceipts();
updateUI();

// Spawn one initial guided car right away so the user sees routing in action immediately
setTimeout(() => sim.spawnVehicle('ev', true), 450);

function frame(now) {
  const dt = (now - lastTime) / 1000;
  lastTime = now;

  sim.step(dt);
  renderer.render(sim, dt);

  uiAccumulator += dt;
  if (uiAccumulator >= 0.2) {
    uiAccumulator = 0;
    updateUI();
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
