import { ZONES, VEHICLE_TYPES } from './config.js';
import { HEURISTICS } from './pathfinding.js';
import { ParkingSimulation } from './simulation.js';
import { ParkingRenderer } from './renderer.js';

const canvas = document.getElementById('sim-canvas');
const sparkCanvas = document.getElementById('sparkline-canvas');
const sparkCtx = sparkCanvas.getContext('2d');

const sim = new ParkingSimulation();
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
const elAstarNodes = document.getElementById('kpi-astar-nodes');
const elCo2 = document.getElementById('kpi-co2');
const elActiveCars = document.getElementById('kpi-active-cars');
const elZoneBars = document.getElementById('zone-bars');
const elInspector = document.getElementById('inspector-body');
const btnClearSel = document.getElementById('btn-clear-selection');
const elEventLog = document.getElementById('event-log');
const elVipBanner = document.getElementById('vip-banner');
const elVipBannerText = document.getElementById('vip-banner-text');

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
  sim.reset();
  renderEventLog();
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

// Event feed hook
sim.onEvent = () => renderEventLog();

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
  elAstarNodes.textContent = `A* avg: ${s.avgNodesExpanded.toFixed(1)} nodes`;
  elCo2.textContent = `CO₂ saved: ${s.co2SavedGrams}g`;
  elActiveCars.textContent = `${s.moving} moving${s.yieldingNow ? ` · ${s.yieldingNow} yielding` : ''}`;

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
    elVipBanner.classList.remove('hidden');
    elVipBannerText.textContent = `Car #${vip.id} (${VEHICLE_TYPES[vip.type].label}) → Bay ${
      spot.id
    } (${ZONES[spot.zone].shortName}) · ${meters}m away`;
  } else {
    elVipBanner.classList.add('hidden');
  }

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
          occ
            ? `<span class="inspect-key">Occupant</span><span class="inspect-val mono">Car #${occ.id} (${Math.ceil(
                occ.dwellRemaining
              )}s left)</span>`
            : ''
        }
        ${
          res
            ? `<span class="inspect-key">Inbound</span><span class="inspect-val mono">Car #${res.id} en route</span>`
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
      elInspector.innerHTML = `
        <div class="inspect-grid">
          <span class="inspect-key">Vehicle</span>
          <span class="inspect-val mono">Car #${v.id} ${v.isVip ? '(GUIDED)' : ''}</span>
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

// Main animation loop
let lastTime = performance.now();
let uiAccumulator = 0;

renderEventLog();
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
