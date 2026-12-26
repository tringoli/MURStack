export interface DecodedMagicRail {
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
}

export interface MagicStopCoord {
  x: number;
  y?: number;
  z: number;
}

export interface CompactMagicLine {
  id: string;
  name?: string;
  number?: string;
  color?: number;
  circular?: boolean;
  path: Array<[number, number]>;
  sourceKind?: 'livemap' | 'rail-routes' | 'rail-graph' | 'core-rails-reconciled';
}

export interface MagicRouteCandidate {
  id: string;
  name?: string;
  number?: string;
  color?: number;
  circular?: boolean;
  stops: MagicStopCoord[];
}

export interface MagicRailGraph {
  nodes: Array<[number, number, number]>;
  adj: Array<Array<[number, number]>>;
  grid: Map<string, number[]>;
  cellSize: number;
}

const CELL_SIZE = 8;

function decodeSignedInt64Hex(hex: string): number | null {
  if (!/^[0-9a-fA-F]{1,16}$/.test(hex)) return null;
  try {
    return Number(BigInt.asIntN(64, BigInt(`0x${hex}`)));
  } catch {
    return null;
  }
}

/**
 * Decodes a MAGIC 1.7.1 physical rail ID (`X1-Y1-Z1-X2-Y2-Z2` as 64-bit signed hex)
 * into exact 3D Minecraft block coordinates.
 */
export function parseMagicRailId(id: string): DecodedMagicRail | null {
  if (!id || typeof id !== 'string') return null;
  const parts = id.split('-');
  if (parts.length !== 6) return null;
  const x1 = decodeSignedInt64Hex(parts[0]);
  const y1 = decodeSignedInt64Hex(parts[1]);
  const z1 = decodeSignedInt64Hex(parts[2]);
  const x2 = decodeSignedInt64Hex(parts[3]);
  const y2 = decodeSignedInt64Hex(parts[4]);
  const z2 = decodeSignedInt64Hex(parts[5]);
  if (
    x1 === null ||
    y1 === null ||
    z1 === null ||
    x2 === null ||
    y2 === null ||
    z2 === null
  ) {
    return null;
  }
  return { x1, y1, z1, x2, y2, z2 };
}

function perpDist2D(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dz * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

/**
 * Iterative Ramer-Douglas-Peucker simplification for 2D polylines.
 */
export function rdpSimplify2D(
  pts: Array<[number, number]>,
  eps = 1.2
): Array<[number, number]> {
  if (pts.length <= 2) {
    return pts.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
  }
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxD = -1;
    let split = start;
    for (let i = start + 1; i < end; i++) {
      const d = perpDist2D(pts[i], pts[start], pts[end]);
      if (d > maxD) {
        maxD = d;
        split = i;
      }
    }
    if (maxD > eps && split > start && split < end) {
      keep[split] = 1;
      stack.push([start, split], [split, end]);
    }
  }
  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) {
      out.push([Math.round(pts[i][0] * 10) / 10, Math.round(pts[i][1] * 10) / 10]);
    }
  }
  return out;
}

/**
 * Parses a raw `/api/livemap/lines` `path` field into valid polyline segments.
 */
function parseRawPathSegments(rawPaths: unknown): Array<Array<[number, number]>> {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) return [];
  // Already flat list of [x, z] pairs?
  if (
    Array.isArray(rawPaths[0]) &&
    rawPaths[0].length >= 2 &&
    typeof rawPaths[0][0] === 'number' &&
    typeof rawPaths[0][1] === 'number'
  ) {
    const flat = rawPaths
      .filter(
        (p): p is [number, number] =>
          Array.isArray(p) &&
          p.length >= 2 &&
          Number.isFinite(Number(p[0])) &&
          Number.isFinite(Number(p[1]))
      )
      .map((p): [number, number] => [Number(p[0]), Number(p[1])]);
    return flat.length >= 2 ? [flat] : [];
  }

  const segs: Array<Array<[number, number]>> = [];
  for (const seg of rawPaths) {
    if (!Array.isArray(seg) || seg.length < 2) continue;
    const parsed: Array<[number, number]> = [];
    for (const pt of seg) {
      if (Array.isArray(pt) && pt.length >= 2) {
        const x = Number(pt[0]);
        const z = Number(pt[1]);
        if (Number.isFinite(x) && Number.isFinite(z)) parsed.push([x, z]);
      }
    }
    if (parsed.length >= 2) segs.push(parsed);
  }
  return segs;
}

/**
 * Picks the polyline segment that best matches the route's real start/end stops
 * (avoiding depot pull-in/pull-out runs that MAGIC 1.7.1 appends to `path`, which can
 * be longer than the passenger route itself).
 */
export function pickBestLivemapSegment(
  rawPaths: unknown,
  stops?: MagicStopCoord[]
): Array<[number, number]> {
  const segs = parseRawPathSegments(rawPaths);
  if (segs.length === 0) return [];
  if (segs.length === 1) return segs[0];

  const validStops = (stops ?? []).filter(
    (s) => Number.isFinite(s.x) && Number.isFinite(s.z)
  );
  if (validStops.length >= 2) {
    const firstStop = validStops[0];
    const lastStop = validStops[validStops.length - 1];
    let bestSeg = segs[0];
    let bestScore = Infinity;

    for (const seg of segs) {
      const pStart = seg[0];
      const pEnd = seg[seg.length - 1];
      const fwdErr =
        Math.hypot(pStart[0] - firstStop.x, pStart[1] - firstStop.z) +
        Math.hypot(pEnd[0] - lastStop.x, pEnd[1] - lastStop.z);
      const revErr =
        Math.hypot(pStart[0] - lastStop.x, pStart[1] - lastStop.z) +
        Math.hypot(pEnd[0] - firstStop.x, pEnd[1] - firstStop.z);
      const endpointErr = Math.min(fwdErr, revErr);
      // Slight preference for higher vertex resolution when endpoints are essentially identical
      const score = endpointErr - Math.min(seg.length, 6000) * 0.002;
      if (score < bestScore) {
        bestScore = score;
        bestSeg = seg;
      }
    }
    return bestSeg;
  }

  let longest = segs[0];
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].length > longest.length) longest = segs[i];
  }
  return longest;
}

/**
 * Compacts raw MAGIC 1.7.1 `/api/livemap/lines` entries into lean 2D polylines,
 * using route stops (from `stations-and-routes` when available) to choose the true
 * passenger segment instead of a depot detour.
 */
export function compactLivemapLines(
  rawLines: unknown[],
  stopsByRouteId?: Map<string, MagicStopCoord[]>,
  eps = 1.2
): CompactMagicLine[] {
  const compact: CompactMagicLine[] = [];
  for (const item of rawLines) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;

    const idKey = id.toUpperCase().replace(/^0+/, '') || '0';
    let stops: MagicStopCoord[] | undefined = stopsByRouteId?.get(idKey);
    if ((!stops || stops.length < 2) && Array.isArray(rec.stops)) {
      const inlineStops: MagicStopCoord[] = [];
      for (const s of rec.stops) {
        if (!s || typeof s !== 'object') continue;
        const sr = s as Record<string, unknown>;
        const x = Number(sr.x);
        const z = Number(sr.z);
        if (Number.isFinite(x) && Number.isFinite(z)) {
          inlineStops.push({
            x,
            y: Number.isFinite(Number(sr.y)) ? Number(sr.y) : undefined,
            z,
          });
        }
      }
      if (inlineStops.length >= 2) stops = inlineStops;
    }

    const bestSeg = pickBestLivemapSegment(rec.path, stops);
    if (bestSeg.length < 2) continue;

    compact.push({
      id,
      name: typeof rec.name === 'string' ? rec.name : undefined,
      number: rec.number !== undefined ? String(rec.number) : undefined,
      color: typeof rec.color === 'number' ? rec.color : undefined,
      circular: Boolean(rec.circular),
      path: rdpSimplify2D(bestSeg, eps),
      sourceKind: 'livemap',
    });
  }
  return compact;
}

/**
 * Builds an undirected 3D spatial rail graph from MAGIC 1.7.1 hex rail IDs,
 * preserving elevation separation so underground metro tunnels never snap to surface streets.
 */
export function buildMagicRailGraph(railIds: Iterable<string>): MagicRailGraph {
  const nodes: Array<[number, number, number]> = [];
  const adj: Array<Array<[number, number]>> = [];
  const grid = new Map<string, number[]>();

  const getOrAddNode = (x: number, y: number, z: number): number => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    let best = -1;
    let bestD = 3.2;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = grid.get(`${cx + dx}_${cz + dz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const id = bucket[i];
          const n = nodes[id];
          if (Math.abs(n[1] - y) > 4.0) continue;
          const d = Math.hypot(n[0] - x, n[2] - z);
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
      }
    }
    if (best !== -1) return best;
    const id = nodes.length;
    nodes.push([x, y, z]);
    adj.push([]);
    const key = `${cx}_${cz}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(id);
    else grid.set(key, [id]);
    return id;
  };

  for (const rid of railIds) {
    const seg = parseMagicRailId(rid);
    if (!seg) continue;
    const a = getOrAddNode(seg.x1, seg.y1, seg.z1);
    const b = getOrAddNode(seg.x2, seg.y2, seg.z2);
    if (a === b) continue;
    const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1, seg.z2 - seg.z1);
    // Avoid duplicating exact parallel undirected edges between identical snapped nodes
    if (!adj[a].some(([nb]) => nb === b)) {
      adj[a].push([b, len]);
      adj[b].push([a, len]);
    }
  }

  return { nodes, adj, grid, cellSize: CELL_SIZE };
}

function findNearestNodes(
  graph: MagicRailGraph,
  x: number,
  y: number,
  z: number,
  maxDist = 90,
  maxY = 8,
  limit = 4
): number[] {
  const cx = Math.floor(x / graph.cellSize);
  const cz = Math.floor(z / graph.cellSize);
  const span = Math.ceil(maxDist / graph.cellSize);
  const candidates: Array<[number, number]> = [];
  for (let dz = -span; dz <= span; dz++) {
    for (let dx = -span; dx <= span; dx++) {
      const bucket = graph.grid.get(`${cx + dx}_${cz + dz}`);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const id = bucket[i];
        const n = graph.nodes[id];
        const dy = Math.abs(n[1] - y);
        if (dy > maxY) continue;
        const d = Math.hypot(n[0] - x, n[2] - z);
        if (d <= maxDist) {
          // Strong Y-level penalty so metro platforms pick underground tracks, not street trams
          candidates.push([d + dy * 4, id]);
        }
      }
    }
  }
  candidates.sort((a, b) => a[0] - b[0]);
  return candidates.slice(0, limit).map((c) => c[1]);
}

function aStarGraphPath(
  graph: MagicRailGraph,
  start: number,
  goal: number,
  maxExpansions = 12_000
): Array<[number, number]> | null {
  if (start < 0 || goal < 0) return null;
  if (start === goal) {
    const n = graph.nodes[start];
    return [[n[0], n[2]]];
  }
  const gx = graph.nodes[goal][0];
  const gy = graph.nodes[goal][1];
  const gz = graph.nodes[goal][2];
  const gScore = new Map<number, number>([[start, 0]]);
  const cameFrom = new Map<number, number>();
  const closed = new Set<number>();

  // Binary min-heap for fast A* across 14k+ rail segments
  const heapF: number[] = [];
  const heapN: number[] = [];
  const pushHeap = (f: number, node: number) => {
    let i = heapF.length;
    heapF.push(f);
    heapN.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= heapF[i]) break;
      const tf = heapF[p];
      heapF[p] = heapF[i];
      heapF[i] = tf;
      const tn = heapN[p];
      heapN[p] = heapN[i];
      heapN[i] = tn;
      i = p;
    }
  };
  const popHeap = (): number => {
    const top = heapN[0];
    const lf = heapF.pop()!;
    const ln = heapN.pop()!;
    if (heapF.length > 0) {
      heapF[0] = lf;
      heapN[0] = ln;
      let i = 0;
      const len = heapF.length;
      while (true) {
        let s = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < len && heapF[l] < heapF[s]) s = l;
        if (r < len && heapF[r] < heapF[s]) s = r;
        if (s === i) break;
        const tf = heapF[i];
        heapF[i] = heapF[s];
        heapF[s] = tf;
        const tn = heapN[i];
        heapN[i] = heapN[s];
        heapN[s] = tn;
        i = s;
      }
    }
    return top;
  };

  pushHeap(
    Math.hypot(graph.nodes[start][0] - gx, graph.nodes[start][1] - gy, graph.nodes[start][2] - gz),
    start
  );

  let expanded = 0;
  while (heapF.length > 0 && expanded < maxExpansions) {
    const u = popHeap();
    if (closed.has(u)) continue;
    if (u === goal) {
      const pts: Array<[number, number]> = [];
      let cur: number | undefined = u;
      while (cur !== undefined) {
        const n = graph.nodes[cur];
        pts.push([n[0], n[2]]);
        cur = cameFrom.get(cur);
      }
      pts.reverse();
      return pts;
    }
    closed.add(u);
    expanded++;
    const gu = gScore.get(u)!;
    const neighbors = graph.adj[u];
    for (let i = 0; i < neighbors.length; i++) {
      const [v, w] = neighbors[i];
      if (closed.has(v)) continue;
      const ng = gu + w;
      const prev = gScore.get(v);
      if (prev === undefined || ng < prev) {
        gScore.set(v, ng);
        cameFrom.set(v, u);
        const vn = graph.nodes[v];
        const h = Math.hypot(vn[0] - gx, vn[1] - gy, vn[2] - gz);
        pushHeap(ng + h, v);
      }
    }
  }
  return null;
}

/**
 * Extracts the longest simple connected chain from a small route-specific rail subgraph
 * (useful for turnaround/loop tracks like `Линия 1 Оборот Влад` with only 2-3 stops).
 */
function stitchLongestChain2D(graph: MagicRailGraph): Array<[number, number]> {
  if (graph.nodes.length < 2) return [];
  const visited = new Set<number>();
  let bestChain: number[] = [];

  const dfsFrom = (start: number): number[] => {
    // BFS farthest node to approximate diameter endpoint
    const dist = new Map<number, number>([[start, 0]]);
    const q: number[] = [start];
    let far = start;
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      const du = dist.get(u)!;
      if (du > (dist.get(far) ?? -1)) far = u;
      for (const [v, w] of graph.adj[u]) {
        if (!dist.has(v)) {
          dist.set(v, du + w);
          q.push(v);
        }
      }
    }
    for (const id of q) visited.add(id);

    // Second BFS from farthest node to recover the exact longest shortest-path spine
    const dist2 = new Map<number, number>([[far, 0]]);
    const prev = new Map<number, number>();
    const q2: number[] = [far];
    let end = far;
    for (let h = 0; h < q2.length; h++) {
      const u = q2[h];
      const du = dist2.get(u)!;
      if (du > (dist2.get(end) ?? -1)) end = u;
      for (const [v, w] of graph.adj[u]) {
        if (!dist2.has(v)) {
          dist2.set(v, du + w);
          prev.set(v, u);
          q2.push(v);
        }
      }
    }

    const chain: number[] = [];
    let cur: number | undefined = end;
    while (cur !== undefined) {
      chain.push(cur);
      cur = prev.get(cur);
    }
    chain.reverse();
    return chain;
  };

  for (let i = 0; i < graph.nodes.length; i++) {
    if (visited.has(i) || graph.adj[i].length === 0) continue;
    const chain = dfsFrom(i);
    if (chain.length > bestChain.length) bestChain = chain;
  }

  return bestChain.map((id) => [graph.nodes[id][0], graph.nodes[id][2]]);
}

function appendDeduped(
  target: Array<[number, number]>,
  segment: Array<[number, number]>
): void {
  for (const pt of segment) {
    const last = target[target.length - 1];
    if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 0.4) {
      target.push(pt);
    }
  }
}

function traceRouteStopsOnGraph(
  graph: MagicRailGraph,
  stops: MagicStopCoord[],
  maxDist = 90,
  maxY = 8,
  maxExpansions = 12_000
): { path: Array<[number, number]>; tracedLegs: number; totalLegs: number } {
  const totalLegs = Math.max(0, stops.length - 1);
  if (totalLegs === 0) return { path: [], tracedLegs: 0, totalLegs: 0 };

  const stopNodeSets = stops.map((s) =>
    findNearestNodes(graph, s.x, Number.isFinite(s.y) ? Number(s.y) : 68, s.z, maxDist, maxY, 4)
  );

  const path: Array<[number, number]> = [];
  let tracedLegs = 0;
  let lastMatchedNode: number | null = null;

  for (let i = 0; i < totalLegs; i++) {
    const fromCands = lastMatchedNode !== null ? [lastMatchedNode, ...stopNodeSets[i].filter((n) => n !== lastMatchedNode)] : stopNodeSets[i];
    const toCands = stopNodeSets[i + 1];
    let found: Array<[number, number]> | null = null;
    let foundGoal: number | null = null;

    outer: for (const sNode of fromCands.slice(0, 3)) {
      for (const eNode of toCands.slice(0, 3)) {
        const leg = aStarGraphPath(graph, sNode, eNode, maxExpansions);
        if (leg && leg.length >= 1) {
          found = leg;
          foundGoal = eNode;
          break outer;
        }
      }
    }

    if (found) {
      appendDeduped(path, found);
      tracedLegs++;
      lastMatchedNode = foundGoal;
    } else {
      lastMatchedNode = null;
    }
  }

  return { path, tracedLegs, totalLegs };
}

/**
 * Recovers missing route geometries that MAGIC 1.7.1 `/api/livemap/lines` omitted:
 * - Tier 2 (`rail-routes`): exact tagged physical rails from `/api/rail-routes`
 *   (covers turnaround tracks like `Линия 1 Оборот Влад` and `Линия 1 Оборот Машин`).
 * - Tier 3 (`rail-graph`): A* shortest-path routing across the full-world physical 3D rail
 *   graph from `/api/rail-tiles/area` (covers `Линия 2 (M2)`, `69`, `72`, `74`, `80`, `54`,
 *   `Т16`, `Тр7`, `Тр14`, `Тр15`, etc. that have empty `path` on MAGIC itself).
 */
export function recoverMissingMagicLines(
  existingLines: CompactMagicLine[],
  routes: MagicRouteCandidate[],
  railRoutesMap: Record<string, string[]>,
  fullWorldRailIds: Iterable<string>
): {
  lines: CompactMagicLine[];
  railRoutesRecovered: number;
  graphTraced: number;
  totalPhysicalRails: number;
} {
  const norm = (id: string) => id.trim().toUpperCase().replace(/^0+/, '') || '0';
  const existingIds = new Set(existingLines.map((l) => norm(l.id)));

  // Invert `/api/rail-routes` map -> routeId -> rail IDs
  const railIdsByRoute = new Map<string, string[]>();
  const allRailIds = new Set<string>();
  for (const rid of fullWorldRailIds) {
    allRailIds.add(rid);
  }
  for (const [railId, rids] of Object.entries(railRoutesMap || {})) {
    allRailIds.add(railId);
    if (!Array.isArray(rids)) continue;
    for (const r of rids) {
      if (typeof r !== 'string' || !r) continue;
      const key = norm(r);
      const list = railIdsByRoute.get(key);
      if (list) list.push(railId);
      else railIdsByRoute.set(key, [railId]);
    }
  }

  const out: CompactMagicLine[] = [...existingLines];
  const recoveredIds = new Set<string>();
  let railRoutesRecovered = 0;
  let graphTraced = 0;

  // Tier 2: exact route-tagged rails from `/api/rail-routes`
  for (const route of routes) {
    const key = norm(route.id);
    if (existingIds.has(key)) continue;
    const taggedRails = railIdsByRoute.get(key);
    if (!taggedRails || taggedRails.length === 0) continue;

    const subGraph = buildMagicRailGraph(taggedRails);
    let path: Array<[number, number]> = [];
    if (route.stops.length >= 2) {
      const traced = traceRouteStopsOnGraph(subGraph, route.stops, 95, 10, 6000);
      if (traced.path.length >= 2 && traced.tracedLegs >= Math.max(1, Math.floor(traced.totalLegs * 0.5))) {
        path = traced.path;
      }
    }
    if (path.length < 2) {
      path = stitchLongestChain2D(subGraph);
    }
    if (path.length >= 2) {
      out.push({
        id: route.id,
        name: route.name,
        number: route.number,
        color: route.color,
        circular: route.circular,
        path: rdpSimplify2D(path, 0.8),
        sourceKind: 'rail-routes',
      });
      recoveredIds.add(key);
      railRoutesRecovered++;
    }
  }

  // Tier 3: trace remaining missing routes over the full-world physical 3D rail graph
  const stillMissing = routes.filter((r) => {
    const key = norm(r.id);
    if (existingIds.has(key) || recoveredIds.has(key)) return false;
    if (r.stops.length < 2) return false;
    const name = (r.name || '').trim();
    // Skip tiny joke/test stubs so we don't spend CPU tracing dummy routes
    if (/^!tuah|test_tuah|_test_|^тест\s/i.test(name)) return false;
    return true;
  });

  if (stillMissing.length > 0 && allRailIds.size > 0) {
    const worldGraph = buildMagicRailGraph(allRailIds);
    for (const route of stillMissing) {
      const traced = traceRouteStopsOnGraph(worldGraph, route.stops, 130, 10, 14_000);
      // Require strong real-rail connectivity so we never invent straight phantom lines
      if (traced.path.length >= 2 && traced.tracedLegs >= Math.max(1, Math.ceil(traced.totalLegs * 0.6))) {
        out.push({
          id: route.id,
          name: route.name,
          number: route.number,
          color: route.color,
          circular: route.circular,
          path: rdpSimplify2D(traced.path, 0.8),
          sourceKind: 'rail-graph',
        });
        graphTraced++;
      }
    }
  }

  return {
    lines: out,
    railRoutesRecovered,
    graphTraced,
    totalPhysicalRails: allRailIds.size,
  };
}

// ---------------------------------------------------------------------------
// Core-rails 64-bit ID reconciliation & exact curved physical rail tracing
// ---------------------------------------------------------------------------

export interface CoreRailPlatformRaw {
  id: string;
  transportMode?: string;
  name?: string;
  position1?: { x: number; y: number; z: number };
  position2?: { x: number; y: number; z: number };
}

export interface CoreRailRouteRaw {
  id: string;
  transportMode?: string;
  name?: string;
  color?: number;
  routeNumber?: string | number;
  hidden?: boolean;
  circularState?: string;
  routePlatformData?: Array<{ platformId: string; customDestination?: string }>;
}

export interface CoreRailCurvePointRaw {
  x: number;
  y?: number;
  z: number;
}

export interface CoreRailSegmentRaw {
  id?: string;
  position1?: { x: number; y: number; z: number };
  position2?: { x: number; y: number; z: number };
  length?: number;
  canTravel1To2?: boolean;
  canTravel2To1?: boolean;
  curvePoints?: CoreRailCurvePointRaw[];
}

export interface CoreRailsPayloadRaw {
  platforms?: CoreRailPlatformRaw[];
  routes?: CoreRailRouteRaw[];
  rails?: CoreRailSegmentRaw[];
}

export interface CompactCoreRailPlatform {
  idHex: string;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  transportMode?: string;
}

export interface CompactCoreRailRoute {
  idHex: string;
  name?: string;
  number?: string;
  color?: number;
  circular?: boolean;
  transportMode?: string;
  platformIdsHex: string[];
}

export interface CompactCoreRailSegment {
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  len: number;
  can1To2: boolean;
  can2To1: boolean;
  curve2D: Array<[number, number]>;
}

export interface CompactCoreRailsData {
  platformsByHex: Map<string, CompactCoreRailPlatform>;
  routes: CompactCoreRailRoute[];
  rails: CompactCoreRailSegment[];
  curvedRailCount: number;
}

export function decIdToHex64(raw: string | number | undefined | null): string {
  if (raw === undefined || raw === null) return '';
  const s = String(raw).trim();
  if (!s) return '';
  if (/^-?\d+$/.test(s)) {
    try {
      return BigInt.asUintN(64, BigInt(s)).toString(16).toUpperCase().replace(/^0+/, '') || '0';
    } catch {
      return '';
    }
  }
  if (/^[0-9a-fA-F]+$/.test(s)) {
    return s.toUpperCase().replace(/^0+/, '') || '0';
  }
  return '';
}

export function parseCoreRailsTextPreservingIds(rawText: string): CoreRailsPayloadRaw {
  const safeText = rawText.replace(
    /"(id|platformId|routeId|stationId)"\s*:\s*(-?\d+)/g,
    (_, key: string, num: string) => `"${key}":"${num}"`
  );
  return JSON.parse(safeText) as CoreRailsPayloadRaw;
}

export function compactCoreRailsPayload(
  raw: CoreRailsPayloadRaw,
  curveRdpEps = 0.85
): CompactCoreRailsData {
  const platformsByHex = new Map<string, CompactCoreRailPlatform>();
  if (Array.isArray(raw.platforms)) {
    for (const p of raw.platforms) {
      if (!p || !p.position1 || !p.position2) continue;
      const idHex = decIdToHex64(p.id);
      if (!idHex) continue;
      platformsByHex.set(idHex, {
        idHex,
        x1: Number(p.position1.x),
        y1: Number(p.position1.y),
        z1: Number(p.position1.z),
        x2: Number(p.position2.x),
        y2: Number(p.position2.y),
        z2: Number(p.position2.z),
        transportMode: typeof p.transportMode === 'string' ? p.transportMode : undefined,
      });
    }
  }

  const routes: CompactCoreRailRoute[] = [];
  if (Array.isArray(raw.routes)) {
    for (const r of raw.routes) {
      if (!r || r.hidden) continue;
      const idHex = decIdToHex64(r.id);
      if (!idHex) continue;
      const platformIdsHex: string[] = [];
      if (Array.isArray(r.routePlatformData)) {
        for (const pd of r.routePlatformData) {
          const pid = decIdToHex64(pd?.platformId);
          if (pid) platformIdsHex.push(pid);
        }
      }
      if (platformIdsHex.length < 2) continue;
      routes.push({
        idHex,
        name: typeof r.name === 'string' ? r.name : undefined,
        number: r.routeNumber !== undefined && String(r.routeNumber).trim() !== ''
          ? String(r.routeNumber).trim()
          : undefined,
        color: typeof r.color === 'number' ? r.color : undefined,
        circular:
          typeof r.circularState === 'string'
            ? r.circularState !== 'NONE' && r.circularState !== ''
            : false,
        transportMode: typeof r.transportMode === 'string' ? r.transportMode : undefined,
        platformIdsHex,
      });
    }
  }

  const rails: CompactCoreRailSegment[] = [];
  let curvedRailCount = 0;
  if (Array.isArray(raw.rails)) {
    for (const seg of raw.rails) {
      if (!seg || !seg.position1 || !seg.position2) continue;
      const x1 = Number(seg.position1.x);
      const y1 = Number(seg.position1.y);
      const z1 = Number(seg.position1.z);
      const x2 = Number(seg.position2.x);
      const y2 = Number(seg.position2.y);
      const z2 = Number(seg.position2.z);
      if (
        !Number.isFinite(x1) ||
        !Number.isFinite(y1) ||
        !Number.isFinite(z1) ||
        !Number.isFinite(x2) ||
        !Number.isFinite(y2) ||
        !Number.isFinite(z2)
      ) {
        continue;
      }

      const rawCurve: Array<[number, number]> = [];
      if (Array.isArray(seg.curvePoints) && seg.curvePoints.length >= 2) {
        for (const cp of seg.curvePoints) {
          const cx = Number(cp?.x);
          const cz = Number(cp?.z);
          if (Number.isFinite(cx) && Number.isFinite(cz)) {
            rawCurve.push([cx, cz]);
          }
        }
      }

      let curve2D: Array<[number, number]>;
      if (rawCurve.length >= 2) {
        const first = rawCurve[0];
        const d1 = Math.hypot(first[0] - x1, first[1] - z1);
        const d2 = Math.hypot(first[0] - x2, first[1] - z2);
        if (d2 < d1) {
          rawCurve.reverse();
        }
        const startDist = Math.hypot(rawCurve[0][0] - x1, rawCurve[0][1] - z1);
        if (startDist > 0.3) rawCurve.unshift([x1, z1]);
        const endPt = rawCurve[rawCurve.length - 1];
        const endDist = Math.hypot(endPt[0] - x2, endPt[1] - z2);
        if (endDist > 0.3) rawCurve.push([x2, z2]);
        if (rawCurve.length > 4) curvedRailCount++;
        curve2D = rdpSimplify2D(rawCurve, curveRdpEps);
      } else {
        curve2D = [
          [Math.round(x1 * 10) / 10, Math.round(z1 * 10) / 10],
          [Math.round(x2 * 10) / 10, Math.round(z2 * 10) / 10],
        ];
      }

      const len =
        typeof seg.length === 'number' && Number.isFinite(seg.length) && seg.length > 0
          ? seg.length
          : Math.hypot(x2 - x1, y2 - y1, z2 - z1);

      const can1To2 = seg.canTravel1To2 !== undefined ? Boolean(seg.canTravel1To2) : true;
      const can2To1 = seg.canTravel2To1 !== undefined ? Boolean(seg.canTravel2To1) : true;

      rails.push({ x1, y1, z1, x2, y2, z2, len, can1To2, can2To1, curve2D });
    }
  }

  return { platformsByHex, routes, rails, curvedRailCount };
}

interface CurvedGraphEdge {
  to: number;
  weight: number;
  allowed: boolean;
  curve2D: Array<[number, number]>;
}

interface CurvedRailGraph {
  nodes: Array<[number, number, number]>;
  adj: CurvedGraphEdge[][];
  grid: Map<string, number[]>;
  cellSize: number;
}

function buildCurvedRailGraph(rails: CompactCoreRailSegment[]): CurvedRailGraph {
  const nodes: Array<[number, number, number]> = [];
  const adj: CurvedGraphEdge[][] = [];
  const grid = new Map<string, number[]>();

  const getOrAddNode = (x: number, y: number, z: number): number => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    let best = -1;
    let bestD = 2.6;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = grid.get(`${cx + dx}_${cz + dz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const id = bucket[i];
          const n = nodes[id];
          if (Math.abs(n[1] - y) > 3.5) continue;
          const d = Math.hypot(n[0] - x, n[2] - z);
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
      }
    }
    if (best !== -1) return best;
    const id = nodes.length;
    nodes.push([x, y, z]);
    adj.push([]);
    const key = `${cx}_${cz}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(id);
    else grid.set(key, [id]);
    return id;
  };

  for (let i = 0; i < rails.length; i++) {
    const seg = rails[i];
    const a = getOrAddNode(seg.x1, seg.y1, seg.z1);
    const b = getOrAddNode(seg.x2, seg.y2, seg.z2);
    if (a === b) continue;

    const fwdCurve = seg.curve2D;
    const revCurve: Array<[number, number]> = new Array(fwdCurve.length);
    for (let k = 0; k < fwdCurve.length; k++) {
      revCurve[k] = fwdCurve[fwdCurve.length - 1 - k];
    }

    const bothFalse = !seg.can1To2 && !seg.can2To1;
    const fwdAllowed = bothFalse ? true : seg.can1To2;
    const revAllowed = bothFalse ? true : seg.can2To1;

    const fwdWeight = seg.len * (fwdAllowed ? 1.0 : 3.2);
    const revWeight = seg.len * (revAllowed ? 1.0 : 3.2);

    const existingAB = adj[a].find((e) => e.to === b);
    if (!existingAB) {
      adj[a].push({ to: b, weight: fwdWeight, allowed: fwdAllowed, curve2D: fwdCurve });
    } else if (fwdAllowed && !existingAB.allowed) {
      existingAB.allowed = true;
      existingAB.weight = fwdWeight;
      existingAB.curve2D = fwdCurve;
    } else if (fwdCurve.length > existingAB.curve2D.length && fwdAllowed === existingAB.allowed) {
      existingAB.curve2D = fwdCurve;
    }

    const existingBA = adj[b].find((e) => e.to === a);
    if (!existingBA) {
      adj[b].push({ to: a, weight: revWeight, allowed: revAllowed, curve2D: revCurve });
    } else if (revAllowed && !existingBA.allowed) {
      existingBA.allowed = true;
      existingBA.weight = revWeight;
      existingBA.curve2D = revCurve;
    } else if (revCurve.length > existingBA.curve2D.length && revAllowed === existingBA.allowed) {
      existingBA.curve2D = revCurve;
    }
  }

  return { nodes, adj, grid, cellSize: CELL_SIZE };
}

function findNearestCurvedNodes(
  graph: CurvedRailGraph,
  x: number,
  y: number,
  z: number,
  maxDist = 12,
  maxY = 6,
  limit = 4
): number[] {
  const cx = Math.floor(x / graph.cellSize);
  const cz = Math.floor(z / graph.cellSize);
  const span = Math.ceil(maxDist / graph.cellSize);
  const candidates: Array<[number, number]> = [];
  for (let dz = -span; dz <= span; dz++) {
    for (let dx = -span; dx <= span; dx++) {
      const bucket = graph.grid.get(`${cx + dx}_${cz + dz}`);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const id = bucket[i];
        const n = graph.nodes[id];
        const dy = Math.abs(n[1] - y);
        if (dy > maxY) continue;
        const d = Math.hypot(n[0] - x, n[2] - z);
        if (d <= maxDist) {
          candidates.push([d + dy * 4, id]);
        }
      }
    }
  }
  candidates.sort((a, b) => a[0] - b[0]);
  return candidates.slice(0, limit).map((c) => c[1]);
}

function aStarCurvedPath(
  graph: CurvedRailGraph,
  start: number,
  goal: number,
  maxExpansions = 18_000
): Array<[number, number]> | null {
  if (start < 0 || goal < 0) return null;
  if (start === goal) {
    const n = graph.nodes[start];
    return [[n[0], n[2]]];
  }
  const gx = graph.nodes[goal][0];
  const gy = graph.nodes[goal][1];
  const gz = graph.nodes[goal][2];
  const gScore = new Map<number, number>([[start, 0]]);
  const cameFromNode = new Map<number, number>();
  const cameFromEdge = new Map<number, CurvedGraphEdge>();
  const closed = new Set<number>();

  const heapF: number[] = [];
  const heapN: number[] = [];
  const pushHeap = (f: number, node: number) => {
    let i = heapF.length;
    heapF.push(f);
    heapN.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= heapF[i]) break;
      const tf = heapF[p];
      heapF[p] = heapF[i];
      heapF[i] = tf;
      const tn = heapN[p];
      heapN[p] = heapN[i];
      heapN[i] = tn;
      i = p;
    }
  };
  const popHeap = (): number => {
    const top = heapN[0];
    const lf = heapF.pop()!;
    const ln = heapN.pop()!;
    if (heapF.length > 0) {
      heapF[0] = lf;
      heapN[0] = ln;
      let i = 0;
      const len = heapF.length;
      while (true) {
        let s = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < len && heapF[l] < heapF[s]) s = l;
        if (r < len && heapF[r] < heapF[s]) s = r;
        if (s === i) break;
        const tf = heapF[i];
        heapF[i] = heapF[s];
        heapF[s] = tf;
        const tn = heapN[i];
        heapN[i] = heapN[s];
        heapN[s] = tn;
        i = s;
      }
    }
    return top;
  };

  pushHeap(
    Math.hypot(graph.nodes[start][0] - gx, graph.nodes[start][1] - gy, graph.nodes[start][2] - gz),
    start
  );

  let expanded = 0;
  while (heapF.length > 0 && expanded < maxExpansions) {
    const u = popHeap();
    if (closed.has(u)) continue;
    if (u === goal) {
      const edges: CurvedGraphEdge[] = [];
      let cur = u;
      while (cameFromNode.has(cur)) {
        const edge = cameFromEdge.get(cur)!;
        edges.push(edge);
        cur = cameFromNode.get(cur)!;
      }
      edges.reverse();
      const out: Array<[number, number]> = [];
      for (const e of edges) {
        appendDeduped(out, e.curve2D);
      }
      return out;
    }
    closed.add(u);
    expanded++;
    const gu = gScore.get(u)!;
    const neighbors = graph.adj[u];
    for (let i = 0; i < neighbors.length; i++) {
      const edge = neighbors[i];
      const v = edge.to;
      if (closed.has(v)) continue;
      const ng = gu + edge.weight;
      const prev = gScore.get(v);
      if (prev === undefined || ng < prev) {
        gScore.set(v, ng);
        cameFromNode.set(v, u);
        cameFromEdge.set(v, edge);
        const vn = graph.nodes[v];
        const h = Math.hypot(vn[0] - gx, vn[1] - gy, vn[2] - gz);
        pushHeap(ng + h, v);
      }
    }
  }
  return null;
}

function resolvePlatformAnchorNodes(
  graph: CurvedRailGraph,
  plat: CompactCoreRailPlatform
): number[] {
  const candidates: number[] = [];
  const addUnique = (ids: number[]) => {
    for (const id of ids) {
      if (!candidates.includes(id)) candidates.push(id);
    }
  };
  addUnique(findNearestCurvedNodes(graph, plat.x1, plat.y1, plat.z1, 8, 5, 2));
  addUnique(findNearestCurvedNodes(graph, plat.x2, plat.y2, plat.z2, 8, 5, 2));
  if (candidates.length === 0) {
    const mx = (plat.x1 + plat.x2) * 0.5;
    const my = (plat.y1 + plat.y2) * 0.5;
    const mz = (plat.z1 + plat.z2) * 0.5;
    addUnique(findNearestCurvedNodes(graph, mx, my, mz, 30, 8, 3));
  }
  if (candidates.length === 0) {
    const mx = (plat.x1 + plat.x2) * 0.5;
    const my = (plat.y1 + plat.y2) * 0.5;
    const mz = (plat.z1 + plat.z2) * 0.5;
    addUnique(findNearestCurvedNodes(graph, mx, my, mz, 140, 12, 3));
  }
  return candidates.slice(0, 4);
}

export function reconcileRoutesWithCoreRails(
  existingLines: CompactMagicLine[],
  coreRails: CompactCoreRailsData,
  fallbackRoutes: MagicRouteCandidate[] = [],
  railRoutesMap: Record<string, string[]> = {},
  fullWorldRailIds: Iterable<string> = []
): {
  lines: CompactMagicLine[];
  coreRailsReconciled: number;
  railRoutesRecovered: number;
  graphTraced: number;
  totalCurvedRails: number;
  totalPhysicalRails: number;
  missingRouteIds: string[];
} {
  const norm = (id: string) => id.trim().toUpperCase().replace(/^0+/, '') || '0';
  const existingByNorm = new Map<string, CompactMagicLine>();
  for (const l of existingLines) {
    existingByNorm.set(norm(l.id), l);
  }

  const fbByNorm = new Map<string, MagicRouteCandidate>();
  for (const r of fallbackRoutes) {
    fbByNorm.set(norm(r.id), r);
  }

  const isNameSkippable = (name?: string): boolean =>
    /^!tuah|test_tuah|_test_|^тест\s/i.test((name ?? '').trim());

  const outByNorm = new Map<string, CompactMagicLine>();
  for (const l of existingLines) {
    outByNorm.set(norm(l.id), l);
  }

  const minDistToPolyline2D = (
    px: number,
    pz: number,
    path: Array<[number, number]>
  ): number => {
    if (path.length === 0) return Infinity;
    if (path.length === 1) return Math.hypot(path[0][0] - px, path[0][1] - pz);
    let best = Infinity;
    for (let i = 1; i < path.length; i++) {
      const ax = path[i - 1][0];
      const az = path[i - 1][1];
      const bx = path[i][0];
      const bz = path[i][1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      const t =
        lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq)) : 0;
      const d = Math.hypot(ax + t * vx - px, az + t * vz - pz);
      if (d < best) best = d;
    }
    return best;
  };

  const measurePathPlatformGaps = (
    path: Array<[number, number]>,
    platforms: CompactCoreRailPlatform[]
  ): { endGap: number; maxMidGap: number } => {
    if (path.length < 2 || platforms.length < 2) {
      return { endGap: Infinity, maxMidGap: Infinity };
    }
    const pFirst = platforms[0];
    const pLast = platforms[platforms.length - 1];
    const sx = (pFirst.x1 + pFirst.x2) * 0.5;
    const sz = (pFirst.z1 + pFirst.z2) * 0.5;
    const ex = (pLast.x1 + pLast.x2) * 0.5;
    const ez = (pLast.z1 + pLast.z2) * 0.5;
    const l0 = path[0];
    const l1 = path[path.length - 1];
    const fwdEndGap = Math.max(Math.hypot(l0[0] - sx, l0[1] - sz), Math.hypot(l1[0] - ex, l1[1] - ez));
    const revEndGap = Math.max(Math.hypot(l0[0] - ex, l0[1] - ez), Math.hypot(l1[0] - sx, l1[1] - sz));
    const endGap = Math.min(fwdEndGap, revEndGap);

    let maxMidGap = 0;
    for (let i = 0; i < platforms.length; i++) {
      const p = platforms[i];
      const mx = (p.x1 + p.x2) * 0.5;
      const mz = (p.z1 + p.z2) * 0.5;
      const d = minDistToPolyline2D(mx, mz, path);
      if (d > maxMidGap) maxMidGap = d;
    }
    return { endGap, maxMidGap };
  };

  const getRoutePlatforms = (r: CompactCoreRailRoute): CompactCoreRailPlatform[] =>
    r.platformIdsHex
      .map((pid) => coreRails.platformsByHex.get(pid))
      .filter((p): p is CompactCoreRailPlatform => Boolean(p));

  const existingGapsByNorm = new Map<string, { endGap: number; maxMidGap: number }>();

  const candidatesToReconcile = coreRails.routes.filter((r) => {
    if (isNameSkippable(r.name)) return false;
    const existing = existingByNorm.get(r.idHex);
    if (!existing) return true;
    const minGoodVertices = Math.max(4, r.platformIdsHex.length * 2);
    if (existing.path.length < minGoodVertices) return true;
    const platforms = getRoutePlatforms(r);
    if (platforms.length >= 2) {
      const gaps = measurePathPlatformGaps(existing.path, platforms);
      existingGapsByNorm.set(r.idHex, gaps);
      if (gaps.endGap > 120 || gaps.maxMidGap > 180) return true;
    }
    return false;
  });

  let coreRailsReconciled = 0;
  if (candidatesToReconcile.length > 0 && coreRails.rails.length > 0) {
    const curvedGraph = buildCurvedRailGraph(coreRails.rails);
    for (const route of candidatesToReconcile) {
      const platforms = getRoutePlatforms(route);
      if (platforms.length < 2) continue;

      const nodeSets = platforms.map((p) => resolvePlatformAnchorNodes(curvedGraph, p));
      const fullPath: Array<[number, number]> = [];
      let tracedLegs = 0;
      let lastGoalNode: number | null = null;
      const totalLegs = platforms.length - 1;

      for (let i = 0; i < totalLegs; i++) {
        const fromCands: number[] =
          lastGoalNode !== null
            ? [lastGoalNode, ...nodeSets[i].filter((n) => n !== lastGoalNode)]
            : nodeSets[i];
        const toCands: number[] = nodeSets[i + 1];

        let found: Array<[number, number]> | null = null;
        let foundGoal: number | null = null;
        outer: for (const sNode of fromCands.slice(0, 3)) {
          for (const eNode of toCands.slice(0, 3)) {
            if (sNode === eNode) continue;
            const segPath = aStarCurvedPath(curvedGraph, sNode, eNode, 18_000);
            if (segPath && segPath.length >= 2) {
              found = segPath;
              foundGoal = eNode;
              break outer;
            }
          }
        }

        if (found) {
          appendDeduped(fullPath, found);
          tracedLegs++;
          lastGoalNode = foundGoal;
        } else {
          lastGoalNode = null;
        }
      }

      if (route.circular && tracedLegs > 0 && lastGoalNode !== null && nodeSets[0]?.length) {
        const closing = aStarCurvedPath(curvedGraph, lastGoalNode, nodeSets[0][0], 10_000);
        if (closing && closing.length >= 2) {
          appendDeduped(fullPath, closing);
        }
      }

      const requiredLegs = Math.max(1, Math.ceil(totalLegs * 0.55));
      if (fullPath.length >= 2 && tracedLegs >= requiredLegs) {
        const simplified = rdpSimplify2D(fullPath, 0.85);
        const existing = outByNorm.get(route.idHex);
        const existingGaps = existingGapsByNorm.get(route.idHex);
        const newGaps = measurePathPlatformGaps(simplified, platforms);
        const fixesTruncation =
          existingGaps !== undefined &&
          (newGaps.endGap + 20 < existingGaps.endGap ||
            newGaps.maxMidGap + 25 < existingGaps.maxMidGap);
        const isBetterOrMoreDetailed =
          !existing ||
          fixesTruncation ||
          (newGaps.endGap <= (existingGaps?.endGap ?? Infinity) + 25 &&
            simplified.length > existing.path.length);

        if (isBetterOrMoreDetailed) {
          const fb = fbByNorm.get(route.idHex);
          outByNorm.set(route.idHex, {
            id: fb?.id ?? route.idHex,
            name: route.name ?? fb?.name,
            number: route.number ?? fb?.number,
            color: route.color ?? fb?.color,
            circular: route.circular ?? fb?.circular,
            path: simplified,
            sourceKind: 'core-rails-reconciled',
          });
          coreRailsReconciled++;
        }
      }
    }
  }

  const baseRecovered = recoverMissingMagicLines(
    Array.from(outByNorm.values()),
    fallbackRoutes,
    railRoutesMap,
    fullWorldRailIds
  );

  const finalIds = new Set(baseRecovered.lines.map((l) => norm(l.id)));
  const missingRouteIds: string[] = [];
  for (const r of coreRails.routes) {
    if (isNameSkippable(r.name)) continue;
    if (!finalIds.has(r.idHex)) {
      missingRouteIds.push(r.idHex);
    }
  }

  return {
    lines: baseRecovered.lines,
    coreRailsReconciled,
    railRoutesRecovered: baseRecovered.railRoutesRecovered,
    graphTraced: baseRecovered.graphTraced,
    totalCurvedRails: coreRails.curvedRailCount,
    totalPhysicalRails: Math.max(coreRails.rails.length, baseRecovered.totalPhysicalRails),
    missingRouteIds,
  };
}
