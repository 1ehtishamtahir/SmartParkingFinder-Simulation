import { WORLD, ZONES } from './config.js';

export class ParkingRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.dpr = window.devicePixelRatio || 1;
    this.pulsePhase = 0;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));

    this.canvas.width = Math.floor(w * this.dpr);
    this.canvas.height = Math.floor(h * this.dpr);

    const scaleX = w / WORLD.width;
    const scaleY = h / WORLD.height;
    this.scale = Math.min(scaleX, scaleY);
    this.offsetX = (w - WORLD.width * this.scale) / 2;
    this.offsetY = (h - WORLD.height * this.scale) / 2;
  }

  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale,
    };
  }

  render(sim, dt = 0.016) {
    this.pulsePhase += dt * 3.2;
    const ctx = this.ctx;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Outer canvas background
    const cssW = this.canvas.width / this.dpr;
    const cssH = this.canvas.height / this.dpr;
    ctx.fillStyle = '#0b101b';
    ctx.fillRect(0, 0, cssW, cssH);

    // Apply world transform
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    this.drawLotSurface(ctx);
    this.drawRoads(ctx);
    if (sim.showTraffic) {
      this.drawTrafficControl(ctx, sim);
    }
    this.drawZoneHeaders(ctx);
    this.drawPlazaEntrance(ctx);
    this.drawSpots(ctx, sim);
    if (sim.showAstar) {
      this.drawAstarOverlay(ctx, sim);
    }
    if (sim.showRoutes) {
      this.drawRoutes(ctx, sim);
    }
    this.drawVehicles(ctx, sim);
    this.drawGates(ctx, sim);

    ctx.restore();
  }

  drawLotSurface(ctx) {
    // Concrete lot slab
    roundRect(ctx, 26, 26, WORLD.width - 52, WORLD.height - 52, 16);
    ctx.fillStyle = '#141c2b';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#263449';
    ctx.stroke();

    // Subtle architectural grid
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.035)';
    ctx.lineWidth = 1;
    for (let x = 60; x < WORLD.width - 40; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 30);
      ctx.lineTo(x, WORLD.height - 30);
      ctx.stroke();
    }
    for (let y = 60; y < WORLD.height - 40; y += 40) {
      ctx.beginPath();
      ctx.moveTo(30, y);
      ctx.lineTo(WORLD.width - 30, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawRoads(ctx) {
    const rw = WORLD.roadWidth;
    ctx.fillStyle = '#1e293b';

    // Horizontal driving lanes
    for (const y of WORLD.lanesY) {
      ctx.fillRect(32, y - rw / 2, WORLD.width - 64, rw);
    }

    // Vertical connector spines
    for (const x of WORLD.spinesX) {
      ctx.fillRect(x - rw / 2, 110 - rw / 2, rw, 550 - 110 + rw);
    }

    // Center dashed lane markings
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([12, 12]);

    for (const y of WORLD.lanesY) {
      ctx.beginPath();
      ctx.moveTo(64, y);
      ctx.lineTo(WORLD.width - 64, y);
      ctx.stroke();
    }
    for (const x of WORLD.spinesX) {
      ctx.beginPath();
      ctx.moveTo(x, 110);
      ctx.lineTo(x, 550);
      ctx.stroke();
    }
    ctx.restore();

    // Concrete medians between back-to-back bay rows
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(154, 217, 312, 6);
    ctx.fillRect(534, 217, 312, 6);
    ctx.fillRect(154, 437, 312, 6);
    ctx.fillRect(534, 437, 312, 6);
  }

  drawTrafficControl(ctx, sim) {
    ctx.save();
    for (const inter of sim.intersections) {
      const active = inter.holderId != null;
      const queued = inter.queueCount > 1;

      // Intersection box ring
      ctx.beginPath();
      ctx.arc(inter.x, inter.y, 26, 0, Math.PI * 2);
      ctx.strokeStyle = queued
        ? 'rgba(245, 158, 11, 0.55)'
        : active
        ? 'rgba(16, 185, 129, 0.45)'
        : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = queued ? 2 : 1.25;
      ctx.stroke();

      // Axis right-of-way indicator bar
      if (active) {
        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        if (inter.axis === 'h') {
          ctx.moveTo(inter.x - 10, inter.y);
          ctx.lineTo(inter.x + 10, inter.y);
        } else {
          ctx.moveTo(inter.x, inter.y - 10);
          ctx.lineTo(inter.x, inter.y + 10);
        }
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
        ctx.beginPath();
        ctx.arc(inter.x, inter.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawZoneHeaders(ctx) {
    ctx.save();
    ctx.font = '700 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';

    const labels = [
      { text: 'ZONE A · STANDARD', x: 310, y: 223, color: ZONES.standard.color },
      { text: 'ZONE A · STANDARD', x: 310, y: 443, color: ZONES.standard.color },
      { text: 'ZONE C (ACCESSIBLE) / ZONE B (EV)', x: 690, y: 223, color: ZONES.ev.color },
      { text: 'ZONE B (EV) / ZONE D (EXPRESS)', x: 690, y: 443, color: ZONES.express.color },
    ];

    for (const lbl of labels) {
      const tw = ctx.measureText(lbl.text).width + 14;
      roundRect(ctx, lbl.x - tw / 2, lbl.y - 9, tw, 13, 4);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = lbl.color;
      ctx.fillText(lbl.text, lbl.x, lbl.y + 0.5);
    }
    ctx.restore();
  }

  drawPlazaEntrance(ctx) {
    const px = WORLD.plazaEntrance.x;
    const py = WORLD.plazaEntrance.y;

    ctx.save();
    // Walkway canopy
    roundRect(ctx, px - 20, py - 46, 38, 92, 8);
    ctx.fillStyle = 'rgba(139, 92, 246, 0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(139, 92, 246, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Vertical label
    ctx.translate(px, py);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#ddd6fe';
    ctx.font = '700 9.5px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('PLAZA ENTRANCE', 0, 3);
    ctx.restore();
  }

  drawSpots(ctx, sim) {
    const pulse = 0.5 + 0.5 * Math.sin(this.pulsePhase * 2);

    for (const spot of sim.spots) {
      const zone = ZONES[spot.zone];
      const isSelected = sim.selectedSpotId === spot.id;

      // Bay fill
      let fill = 'rgba(15, 23, 42, 0.72)';
      if (spot.status === 'free') fill = 'rgba(16, 185, 129, 0.08)';
      else if (spot.status === 'booked') fill = `rgba(6, 182, 212, ${0.14 + pulse * 0.08})`;
      else if (spot.status === 'reserved') fill = `rgba(245, 158, 11, ${0.12 + pulse * 0.1})`;
      else if (spot.status === 'occupied') fill = 'rgba(30, 41, 59, 0.9)';
      else if (spot.status === 'blocked') fill = 'rgba(100, 116, 139, 0.24)';

      roundRect(ctx, spot.x, spot.y, spot.w, spot.h, 5);
      ctx.fillStyle = fill;
      ctx.fill();

      // Bay outline
      ctx.lineWidth = isSelected ? 2.2 : spot.status === 'booked' ? 1.5 : 1;
      ctx.strokeStyle = isSelected
        ? '#38bdf8'
        : spot.status === 'booked'
        ? '#06b6d4'
        : spot.status === 'reserved'
        ? '#f59e0b'
        : spot.status === 'blocked'
        ? '#64748b'
        : 'rgba(148, 163, 184, 0.28)';
      ctx.stroke();

      // Subtle zone color bar on open edge
      const openEdgeY = spot.faceDir === -1 ? spot.y + 1 : spot.y + spot.h - 3;
      ctx.fillStyle = zone.color;
      ctx.globalAlpha = 0.7;
      ctx.fillRect(spot.x + 4, openEdgeY, spot.w - 8, 2);
      ctx.globalAlpha = 1;

      // Spot ID label
      ctx.fillStyle = 'rgba(203, 213, 225, 0.65)';
      ctx.font = '600 9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      const labelY = spot.faceDir === -1 ? spot.y + 14 : spot.y + spot.h - 7;
      ctx.fillText(spot.id, spot.cx, labelY);

      // Zone glyph when free
      if (spot.status === 'free') {
        ctx.fillStyle = zone.color;
        ctx.globalAlpha = 0.45;
        ctx.font = '700 13px Inter, system-ui, sans-serif';
        const glyph =
          spot.zone === 'ev'
            ? '⚡'
            : spot.zone === 'accessible'
            ? '♿'
            : spot.zone === 'express'
            ? '★'
            : 'P';
        ctx.fillText(glyph, spot.cx, spot.cy + 4);
        ctx.globalAlpha = 1;
      }

      // Booked marker (keeps bay ID clearly visible)
      if (spot.status === 'booked') {
        ctx.save();
        roundRect(ctx, spot.x + 4, spot.cy - 8, spot.w - 8, 16, 4);
        ctx.fillStyle = 'rgba(8, 47, 73, 0.88)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.75)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#67e8f9';
        ctx.font = '700 8px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('BOOKED', spot.cx, spot.cy + 3);
        ctx.restore();
      }

      // Blocked hatch
      if (spot.status === 'blocked') {
        ctx.save();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(spot.x + 8, spot.y + 10);
        ctx.lineTo(spot.x + spot.w - 8, spot.y + spot.h - 10);
        ctx.moveTo(spot.x + spot.w - 8, spot.y + 10);
        ctx.lineTo(spot.x + 8, spot.y + spot.h - 10);
        ctx.stroke();
        ctx.restore();
      }

      // Overhead IoT Ultrasonic Sensor LED (mounted at back of bay)
      const ledY = spot.faceDir === -1 ? spot.y + spot.h - 7 : spot.y + 7;
      let ledColor = '#10b981';
      if (spot.status === 'booked') ledColor = '#06b6d4';
      else if (spot.status === 'reserved') ledColor = '#f59e0b';
      else if (spot.status === 'occupied') ledColor = '#ef4444';
      else if (spot.status === 'blocked') ledColor = '#64748b';

      if (sim.showSensors && spot.status !== 'blocked') {
        // Subtle ultrasonic sensor beam cone
        ctx.save();
        ctx.fillStyle = ledColor;
        ctx.globalAlpha =
          spot.status === 'reserved' || spot.status === 'booked' ? 0.16 + pulse * 0.12 : 0.09;
        ctx.beginPath();
        ctx.arc(spot.cx, ledY, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.beginPath();
      ctx.arc(spot.cx, ledY, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = ledColor;
      ctx.fill();

      // EV Charging progress bar when occupied
      if (spot.zone === 'ev' && spot.status === 'occupied') {
        const bw = spot.w - 12;
        const bx = spot.x + 6;
        const by = spot.faceDir === -1 ? spot.y + spot.h - 14 : spot.y + 11;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(bx, by, bw, 3.5);
        ctx.fillStyle = '#34d399';
        ctx.fillRect(bx, by, bw * (spot.chargeLevel / 100), 3.5);
      }
    }
  }

  drawAstarOverlay(ctx, sim) {
    // Highlight A* explored nodes for the selected vehicle or active guided VIP car
    const focusId = sim.selectedVehicleId || sim.activeVipId;
    if (!focusId) return;
    const v = sim.getVehicle(focusId);
    if (!v || !v.astarMeta || !v.astarMeta.visitedNodes || v.state === 'parked') return;

    ctx.save();
    for (const pt of v.astarMeta.visitedNodes) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(250, 204, 21, 0.22)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#facc15';
      ctx.fill();
    }
    ctx.restore();
  }

  drawRoutes(ctx, sim) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const v of sim.vehicles) {
      if (v.state !== 'entering' && v.state !== 'cruising') continue;
      if (!v.waypoints || v.waypointIdx >= v.waypoints.length) continue;

      const isFocus = v.isVip || sim.selectedVehicleId === v.id;
      ctx.beginPath();
      ctx.moveTo(v.x, v.y);
      for (let i = v.waypointIdx; i < v.waypoints.length; i++) {
        ctx.lineTo(v.waypoints[i].x, v.waypoints[i].y);
      }

      if (isFocus) {
        ctx.strokeStyle = v.isVip ? '#22d3ee' : '#38bdf8';
        ctx.lineWidth = 3.2;
        ctx.setLineDash([10, 6]);
        ctx.lineDashOffset = -this.pulsePhase * 18;
        ctx.stroke();
      } else if (v.state === 'entering') {
        ctx.strokeStyle = 'rgba(6, 182, 212, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 6]);
        ctx.lineDashOffset = -this.pulsePhase * 12;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawVehicles(ctx, sim) {
    for (const v of sim.vehicles) {
      const isSelected = sim.selectedVehicleId === v.id;

      ctx.save();
      ctx.translate(v.x, v.y);
      ctx.rotate(v.angle);

      // VIP or selected beacon ring
      if (v.isVip || isSelected) {
        const ringR = 23 + Math.sin(this.pulsePhase * 3) * 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = v.isVip ? '#22d3ee' : '#f8fafc';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Car drop shadow
      roundRect(ctx, -18, -10.5, 36, 21, 6);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.fill();

      // Car body
      roundRect(ctx, -17, -10, 34, 20, 5.5);
      ctx.fillStyle = v.color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
      ctx.stroke();

      // Windshield & rear window
      roundRect(ctx, 2, -7.5, 8, 15, 2.5);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      roundRect(ctx, -11, -7, 5, 14, 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
      ctx.fill();

      // Headlights
      if (v.state !== 'parked') {
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(15.5, -7.5, 2, 3.5);
        ctx.fillRect(15.5, 4, 2, 3.5);

        // Brake lights if stopped or actively yielding
        if (v.speed < 12 || v.yielding) {
          ctx.fillStyle = '#ef4444';
          ctx.fillRect(-17.5, -7.5, 2.5, 4);
          ctx.fillRect(-17.5, 3.5, 2.5, 4);
        }

        // Subtle forward collision-avoidance radar arc when actively yielding
        if (sim.showTraffic && v.yielding) {
          ctx.beginPath();
          ctx.arc(16, 0, 12, -0.55, 0.55);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }

      // Roof badge for EV / Accessible / VIP
      if (v.isVip) {
        ctx.fillStyle = '#082f49';
        ctx.beginPath();
        ctx.arc(-2, 0, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#67e8f9';
        ctx.beginPath();
        ctx.arc(-2, 0, 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (v.type === 'ev') {
        ctx.fillStyle = '#064e3b';
        ctx.fillRect(-5, -2.5, 5, 5);
      }

      ctx.restore();
    }
  }

  drawGates(ctx, sim) {
    const freeCount = sim.spots.filter((s) => s.status === 'free').length;

    // ENTRY GATE (top-left)
    ctx.save();
    roundRect(ctx, 10, 62, 62, 22, 5);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = freeCount > 0 ? '#10b981' : '#ef4444';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = freeCount > 0 ? '#34d399' : '#f87171';
    ctx.font = '700 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(freeCount > 0 ? `FREE ${freeCount}` : 'FULL', 41, 76.5);

    // Entry barrier arm
    const entryLen = 28 * (1 - sim.gateEntryOpen * 0.85);
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(42, 86);
    ctx.lineTo(42, 86 + entryLen);
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.fillText('ENTRY →', 42, 150);
    ctx.restore();

    // EXIT GATE (bottom-right)
    ctx.save();
    roundRect(ctx, 926, 502, 58, 20, 5);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#7dd3fc';
    ctx.font = '700 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('EXIT →', 955, 515.5);

    const exitLen = 28 * (1 - sim.gateExitOpen * 0.85);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(954, 524);
    ctx.lineTo(954, 524 + exitLen);
    ctx.stroke();
    ctx.restore();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
