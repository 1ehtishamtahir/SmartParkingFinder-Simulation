import { WORLD } from './config.js';

/**
 * Admissible heuristics for A* pathfinding on the parking lane graph.
 */
export const HEURISTICS = {
  manhattan: {
    id: 'manhattan',
    label: 'Manhattan (L1)',
    fn: (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y),
  },
  euclidean: {
    id: 'euclidean',
    label: 'Euclidean (L2)',
    fn: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
  },
  dijkstra: {
    id: 'dijkstra',
    label: 'Dijkstra (h = 0)',
    fn: () => 0,
  },
};

/**
 * Builds an undirected lane navigation graph connecting Entry Gate, Exit Gate,
 * all road intersections, and every parking spot's lane access point.
 */
export function buildRoadGraph(spots) {
  const nodes = new Map();
  const adj = new Map();

  function addNode(id, x, y) {
    if (!nodes.has(id)) {
      nodes.set(id, { id, x, y });
      adj.set(id, []);
    }
    return id;
  }

  function addEdge(a, b) {
    if (a === b) return;
    const na = nodes.get(a);
    const nb = nodes.get(b);
    const dist = Math.hypot(na.x - nb.x, na.y - nb.y);
    if (!adj.get(a).some((e) => e.to === b)) {
      adj.get(a).push({ to: b, cost: dist });
    }
    if (!adj.get(b).some((e) => e.to === a)) {
      adj.get(b).push({ to: a, cost: dist });
    }
  }

  // Gate nodes
  addNode('ENTRY', WORLD.entryGate.x, WORLD.entryGate.y);
  addNode('EXIT', WORLD.exitGate.x, WORLD.exitGate.y);

  // Road intersections
  for (let r = 0; r < WORLD.lanesY.length; r++) {
    for (let c = 0; c < WORLD.spinesX.length; c++) {
      addNode(`I_${r}_${c}`, WORLD.spinesX[c], WORLD.lanesY[r]);
    }
  }

  // Connect gates to nearest intersection
  addEdge('ENTRY', 'I_0_0');
  addEdge('I_2_2', 'EXIT');

  // Connect vertical spines
  for (let c = 0; c < WORLD.spinesX.length; c++) {
    for (let r = 0; r < WORLD.lanesY.length - 1; r++) {
      addEdge(`I_${r}_${c}`, `I_${r + 1}_${c}`);
    }
  }

  // Build horizontal lanes with spot access nodes sorted by X
  for (let r = 0; r < WORLD.lanesY.length; r++) {
    const laneY = WORLD.lanesY[r];
    const rowPoints = [];

    for (let c = 0; c < WORLD.spinesX.length; c++) {
      rowPoints.push({ id: `I_${r}_${c}`, x: WORLD.spinesX[c] });
    }

    // Group spots that share the same (cx, laneY) into one lane node
    const seenX = new Map();
    for (const spot of spots) {
      if (spot.laneY !== laneY) continue;
      const key = Math.round(spot.cx);
      let nodeId = seenX.get(key);
      if (!nodeId) {
        nodeId = `L_${r}_${key}`;
        addNode(nodeId, spot.cx, laneY);
        seenX.set(key, nodeId);
        rowPoints.push({ id: nodeId, x: spot.cx });
      }
      spot.laneNodeId = nodeId;
    }

    rowPoints.sort((a, b) => a.x - b.x);
    for (let i = 0; i < rowPoints.length - 1; i++) {
      addEdge(rowPoints[i].id, rowPoints[i + 1].id);
    }
  }

  return { nodes, adj };
}

/**
 * Finds the nearest graph node to an arbitrary (x, y) point.
 */
export function findNearestNode(graph, x, y) {
  let bestId = null;
  let bestDist = Infinity;
  for (const node of graph.nodes.values()) {
    const d = Math.hypot(node.x - x, node.y - y);
    if (d < bestDist) {
      bestDist = d;
      bestId = node.id;
    }
  }
  return bestId;
}

/**
 * Computes real-time congestion penalties per graph node based on nearby moving vehicles.
 * Returns a Map<nodeId, penaltyCost>.
 */
export function computeNodeCongestion(graph, vehicles, excludeVehicleId = null) {
  const congestion = new Map();
  const moving = vehicles.filter((v) => v.state !== 'parked' && v.id !== excludeVehicleId);
  if (moving.length === 0) return congestion;

  for (const node of graph.nodes.values()) {
    let load = 0;
    for (const v of moving) {
      const d = Math.hypot(v.x - node.x, v.y - node.y);
      if (d < 95) {
        load += (1 - d / 95) * 65; // up to +65px equivalent cost per nearby car
      }
    }
    if (load > 0) congestion.set(node.id, load);
  }
  return congestion;
}

/**
 * Congestion-aware A* shortest path on the road graph.
 * Returns { waypoints, totalCost, nodesExpanded, visitedNodes, heuristicId }.
 */
export function findPathDetailed(graph, startId, goalId, options = {}) {
  const { heuristicId = 'manhattan', congestionMap = null } = options;
  const hSpec = HEURISTICS[heuristicId] || HEURISTICS.manhattan;
  const hFn = hSpec.fn;

  if (!graph.nodes.has(startId) || !graph.nodes.has(goalId)) {
    return { waypoints: [], totalCost: Infinity, nodesExpanded: 0, visitedNodes: [], heuristicId: hSpec.id };
  }
  if (startId === goalId) {
    const n = graph.nodes.get(startId);
    return {
      waypoints: [{ x: n.x, y: n.y }],
      totalCost: 0,
      nodesExpanded: 1,
      visitedNodes: [{ x: n.x, y: n.y }],
      heuristicId: hSpec.id,
    };
  }

  const startNode = graph.nodes.get(startId);
  const goalNode = graph.nodes.get(goalId);
  const open = new Set([startId]);
  const closed = new Set();
  const cameFrom = new Map();
  const gScore = new Map([[startId, 0]]);
  const fScore = new Map([[startId, hFn(startNode, goalNode)]]);

  let nodesExpanded = 0;

  while (open.size > 0) {
    let current = null;
    let lowestF = Infinity;
    for (const id of open) {
      const f = fScore.get(id) ?? Infinity;
      if (f < lowestF) {
        lowestF = f;
        current = id;
      }
    }

    nodesExpanded++;

    if (current === goalId) {
      const rawPath = [];
      let cur = current;
      while (cur) {
        const n = graph.nodes.get(cur);
        rawPath.push({ x: n.x, y: n.y });
        cur = cameFrom.get(cur);
      }
      rawPath.reverse();
      const visitedNodes = Array.from(closed, (id) => {
        const n = graph.nodes.get(id);
        return { x: n.x, y: n.y };
      });
      return {
        waypoints: simplifyWaypoints(rawPath),
        totalCost: gScore.get(goalId) ?? 0,
        nodesExpanded,
        visitedNodes,
        heuristicId: hSpec.id,
      };
    }

    open.delete(current);
    closed.add(current);
    const curG = gScore.get(current) ?? Infinity;

    for (const edge of graph.adj.get(current) || []) {
      if (closed.has(edge.to)) continue;
      const congestionPenalty = congestionMap ? (congestionMap.get(edge.to) ?? 0) : 0;
      const tentativeG = curG + edge.cost + congestionPenalty;

      if (tentativeG < (gScore.get(edge.to) ?? Infinity)) {
        cameFrom.set(edge.to, current);
        gScore.set(edge.to, tentativeG);
        const nb = graph.nodes.get(edge.to);
        fScore.set(edge.to, tentativeG + hFn(nb, goalNode));
        open.add(edge.to);
      }
    }
  }

  return { waypoints: [], totalCost: Infinity, nodesExpanded, visitedNodes: [], heuristicId: hSpec.id };
}

/**
 * Convenience wrapper returning just the waypoints array.
 */
export function findPath(graph, startId, goalId, options = {}) {
  return findPathDetailed(graph, startId, goalId, options).waypoints;
}

/**
 * Removes collinear intermediate points so vehicles move cleanly along straights.
 */
function simplifyWaypoints(pts) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 0.5) {
      out.push(b);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Generates a realistic cruising loop for "Blind Cruise" mode (no smart guidance).
 */
export function buildBlindCruiseLoop(graph) {
  const loopNodes = ['I_0_0', 'I_0_2', 'I_1_2', 'I_1_0', 'I_2_0', 'I_2_2', 'I_1_2', 'I_0_2', 'I_0_0'];
  const pts = [];
  for (const id of loopNodes) {
    const n = graph.nodes.get(id);
    if (n) pts.push({ x: n.x, y: n.y });
  }
  return pts;
}
