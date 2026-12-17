export const WORLD = {
  width: 1000,
  height: 660,
  lanesY: [110, 330, 550],
  spinesX: [120, 500, 880],
  roadWidth: 54,
  entryGate: { x: 32, y: 110 },
  exitGate: { x: 968, y: 550 },
  plazaEntrance: { x: 938, y: 145 },
};

export const ZONES = {
  standard: {
    id: 'standard',
    code: 'A',
    name: 'Zone A · Standard',
    shortName: 'Standard',
    color: '#3b82f6',
    rate: 4,
  },
  ev: {
    id: 'ev',
    code: 'B',
    name: 'Zone B · EV Charging',
    shortName: 'EV Charging',
    color: '#10b981',
    rate: 6,
  },
  accessible: {
    id: 'accessible',
    code: 'C',
    name: 'Zone C · Accessible',
    shortName: 'Accessible',
    color: '#8b5cf6',
    rate: 3,
  },
  express: {
    id: 'express',
    code: 'D',
    name: 'Zone D · Express',
    shortName: 'Express',
    color: '#f59e0b',
    rate: 7,
  },
};

export const PRICING = {
  minChargeMinutes: 15,
  surgeThresholds: [
    { minOccupancyPct: 80, multiplier: 1.5 },
    { minOccupancyPct: 60, multiplier: 1.25 },
    { minOccupancyPct: 0, multiplier: 1.0 },
  ],
  nonSurgeZones: ['accessible'],
};

export const VEHICLE_TYPES = {
  standard: {
    id: 'standard',
    label: 'Standard',
    preferredZones: ['standard', 'express'],
    colors: ['#e2e8f0', '#94a3b8', '#60a5fa', '#f87171', '#fb923c', '#38bdf8'],
    dwellMultiplier: 1.0,
  },
  ev: {
    id: 'ev',
    label: 'EV',
    preferredZones: ['ev', 'standard', 'express'],
    colors: ['#34d399', '#2dd4bf', '#22d3ee', '#a7f3d0'],
    dwellMultiplier: 1.25,
  },
  accessible: {
    id: 'accessible',
    label: 'Accessible',
    preferredZones: ['accessible', 'standard', 'express'],
    colors: ['#a78bfa', '#c084fc', '#818cf8'],
    dwellMultiplier: 1.1,
  },
  express: {
    id: 'express',
    label: 'Express',
    preferredZones: ['express', 'standard'],
    colors: ['#fbbf24', '#facc15', '#fde047'],
    dwellMultiplier: 0.55,
  },
};

/**
 * Generates all 48 parking bays with exact world coordinates and lane attachment points.
 */
export function createParkingSpots() {
  const spots = [];
  const bayW = 48;
  const bayH = 72;
  const gap = 4;

  const blocks = [
    // West side (x: 156..464) -> Zone A Standard
    { startX: 156, y: 144, laneY: 110, faceDir: -1, zone: 'standard', prefix: 'A', startNum: 1 },
    { startX: 156, y: 224, laneY: 330, faceDir: 1,  zone: 'standard', prefix: 'A', startNum: 7 },
    { startX: 156, y: 364, laneY: 330, faceDir: -1, zone: 'standard', prefix: 'A', startNum: 13 },
    { startX: 156, y: 444, laneY: 550, faceDir: 1,  zone: 'standard', prefix: 'A', startNum: 19 },
    // East side (x: 536..844) -> Zone C (Accessible), Zone B (EV), Zone D (Express)
    { startX: 536, y: 144, laneY: 110, faceDir: -1, zone: 'accessible', prefix: 'C', startNum: 1 },
    { startX: 536, y: 224, laneY: 330, faceDir: 1,  zone: 'ev',         prefix: 'B', startNum: 1 },
    { startX: 536, y: 364, laneY: 330, faceDir: -1, zone: 'ev',         prefix: 'B', startNum: 7 },
    { startX: 536, y: 444, laneY: 550, faceDir: 1,  zone: 'express',    prefix: 'D', startNum: 1 },
  ];

  for (const blk of blocks) {
    for (let i = 0; i < 6; i++) {
      const x = blk.startX + i * (bayW + gap);
      const y = blk.y;
      const cx = x + bayW / 2;
      const cy = y + bayH / 2;
      const num = String(blk.startNum + i).padStart(2, '0');
      const id = `${blk.prefix}-${num}`;
      const distToPlaza = Math.hypot(cx - WORLD.plazaEntrance.x, cy - WORLD.plazaEntrance.y);
      const distToEntry = Math.hypot(cx - WORLD.entryGate.x, cy - WORLD.entryGate.y);

      spots.push({
        id,
        zone: blk.zone,
        x,
        y,
        w: bayW,
        h: bayH,
        cx,
        cy,
        laneY: blk.laneY,
        // faceDir: -1 means opens upward to lane above; +1 means opens downward to lane below
        faceDir: blk.faceDir,
        parkAngle: blk.faceDir === -1 ? Math.PI / 2 : -Math.PI / 2,
        status: 'free', // 'free' | 'booked' | 'reserved' | 'occupied' | 'blocked'
        occupantId: null,
        reservedBy: null,
        reservationId: null,
        distToPlaza,
        distToEntry,
        sensorHealth: 99,
        chargeLevel: 0,
      });
    }
  }

  return spots;
}
