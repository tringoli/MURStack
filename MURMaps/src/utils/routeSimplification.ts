import type { MtrRoute, WorldPoint3D } from '../types/map';
import { smoothstep } from './mapZoomLod';

export interface RouteAABB {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Structural subset of IndexedRoute so routeSimplification stays free of circular imports. */
export interface RoutePolylineSource {
  route: MtrRoute;
  aabb: RouteAABB;
  rank: number;
  offsetPts3D: WorldPoint3D[];
  avgY: number;
}

/** A merged corridor combining opposing/sibling tracks of the same route for mid/far zoom. */
export interface MergedTransitCorridor {
  key: string;
  primaryRoute: MtrRoute;
  routeIds: string[];
  kind: MtrRoute['kind'];
  number: string;
  color: string;
  snappedToStreets: boolean;
  rank: number;
  aabb: RouteAABB;
  avgY: number;
  /** Moderately simplified centerline for medium/city zoom. */
  midPts3D: WorldPoint3D[];
  /** Strongly simplified schematic centerline for far/regional zoom. */
  farPts3D: WorldPoint3D[];
}

export interface TransitRouteLod {
  /** Opacity multiplier (0..1) for merged single-line corridors. */
  mergedAlpha: number;
  /** Opacity multiplier (0..1) for exact individual directional tracks. */
  detailAlpha: number;
  /** Whether to use far schematic simplification (`farPts3D`) vs medium (`midPts3D`). */
  useFarSimplified: boolean;
  /** Nominal simplification epsilon in world blocks for telemetry / tests. */
  simplifyEps: number;
}

export const ROUTE_MERGE_MAX_ENDPOINT_DIST = 280;
export const ROUTE_MERGE_MAX_PAIR_DIST = 560;
export const ROUTE_MERGE_MAX_LATERAL_DIST = 75;
export const ROUTE_LOOP_THRESHOLD = 350;
export const ROUTE_MID_RDP_EPS = 9;
export const ROUTE_FAR_RDP_EPS = 26;

/** Zoom boundaries controlling merged vs exact individual MAGIC 1.7.1 tracks. */
export const ROUTE_FAR_SIMPLIFY_ZOOM = 0.16;
export const ROUTE_CROSSFADE_DETAIL_START = 0.48;
export const ROUTE_CROSSFADE_DETAIL_END = 0.64;
export const ROUTE_CROSSFADE_MERGED_START = 0.52;
export const ROUTE_CROSSFADE_MERGED_END = 0.68;

/**
 * Computes multi-scale LOD blend weights for transit line rendering:
 * - Far zoom (< 0.16): merged corridor with strong schematic RDP (`farPts3D`).
 * - Medium zoom (0.16 .. 0.48): merged corridor with moderate RDP (`midPts3D`).
 * - Transition band (0.48 .. 0.68): smooth crossfade with slight overlap so lines never dip translucent.
 * - Close zoom (>= 0.68): exact individual directional tracks only.
 */
export function getTransitRouteLod(zoom: number): TransitRouteLod {
  const z = Number.isFinite(zoom) ? zoom : 0.42;
  const mergedAlpha = 1 - smoothstep(ROUTE_CROSSFADE_MERGED_START, ROUTE_CROSSFADE_MERGED_END, z);
  const detailAlpha = smoothstep(ROUTE_CROSSFADE_DETAIL_START, ROUTE_CROSSFADE_DETAIL_END, z);
  const useFarSimplified = z < ROUTE_FAR_SIMPLIFY_ZOOM;
  const simplifyEps =
    detailAlpha >= 0.99 ? 0 : useFarSimplified ? ROUTE_FAR_RDP_EPS : ROUTE_MID_RDP_EPS;
  return { mergedAlpha, detailAlpha, useFarSimplified, simplifyEps };
}

function distXZ(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * Iterative Ramer-Douglas-Peucker simplification measured in horizontal XZ plane
 * while preserving each retained vertex's `y` elevation.
 */
export function simplifyRoutePoints3DRdp(pts: WorldPoint3D[], eps: number): WorldPoint3D[] {
  const n = pts.length;
  if (n <= 2 || eps <= 0) return pts.slice();

  const epsSq = eps * eps;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end <= start + 1) continue;

    const a = pts[start];
    const b = pts[end];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const abLenSq = abx * abx + abz * abz;

    let maxDistSq = -1;
    let maxIdx = -1;

    for (let i = start + 1; i < end; i++) {
      const p = pts[i];
      let dSq: number;
      if (abLenSq <= 1e-6) {
        const dx = p.x - a.x;
        const dz = p.z - a.z;
        dSq = dx * dx + dz * dz;
      } else {
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / abLenSq));
        const projX = a.x + abx * t;
        const projZ = a.z + abz * t;
        const dx = p.x - projX;
        const dz = p.z - projZ;
        dSq = dx * dx + dz * dz;
      }
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > epsSq && maxIdx > start && maxIdx < end) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: WorldPoint3D[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function normalizeRouteNumber(route: MtrRoute): string {
  const raw = (route.number || '').trim().toUpperCase();
  if (raw && raw !== '•' && raw !== 'ЖД' && raw !== 'RAIL') return raw;
  // MAGIC metro lines often arrive with empty `number` and name like "Линия 1|Line 1||ВЛ - МШ"
  const name = route.name || '';
  const lineMatch = name.match(/(?:линия|line)\s*(\d+)/i);
  if (lineMatch) return `LINE_${lineMatch[1]}`;
  return '';
}

function getColorBucket(hex: string): string {
  const clean = (hex || '').replace('#', '').trim();
  if (clean.length !== 6) return 'other';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return 'other';
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 28) return 'neutral';
  if (b >= r && b >= g) return g > b * 0.85 ? 'cyan' : 'blue';
  if (g >= r && g >= b) return 'green';
  if (r >= g && r >= b) return g > r * 0.55 ? 'orange' : 'red';
  return 'other';
}

function getCorridorBucketKey(route: MtrRoute): string | null {
  // Regional rail services often run express/local variants (1/3/4 or generic "ЖД")
  // along the exact same physical track corridor. Group by color family and let
  // strict spatial overlap decide which tracks share a single corridor line.
  if (route.kind === 'rail') {
    return `rail::${getColorBucket(route.color)}`;
  }
  const normNum = normalizeRouteNumber(route);
  if (!normNum) return null;
  return `${route.kind}::${normNum}`;
}

function computePointsBounds(pts: WorldPoint3D[], pad = 24): RouteAABB {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return {
    minX: minX - pad,
    maxX: maxX + pad,
    minZ: minZ - pad,
    maxZ: maxZ + pad,
  };
}

function isLoopPolyline(pts: WorldPoint3D[]): boolean {
  if (pts.length < 4) return false;
  return distXZ(pts[0], pts[pts.length - 1]) <= ROUTE_LOOP_THRESHOLD;
}

function sampleLoopSimilarity(a: WorldPoint3D[], b: WorldPoint3D[]): boolean {
  const boxA = computePointsBounds(a, 0);
  const boxB = computePointsBounds(b, 0);
  const wA = Math.max(1, boxA.maxX - boxA.minX);
  const hA = Math.max(1, boxA.maxZ - boxA.minZ);
  const wB = Math.max(1, boxB.maxX - boxB.minX);
  const hB = Math.max(1, boxB.maxZ - boxB.minZ);
  const cAx = (boxA.minX + boxA.maxX) * 0.5;
  const cAz = (boxA.minZ + boxA.maxZ) * 0.5;
  const cBx = (boxB.minX + boxB.maxX) * 0.5;
  const cBz = (boxB.minZ + boxB.maxZ) * 0.5;

  if (Math.hypot(cAx - cBx, cAz - cBz) > 400) return false;
  const ratioW = Math.min(wA, wB) / Math.max(wA, wB);
  const ratioH = Math.min(hA, hB) / Math.max(hA, hB);
  if (ratioW < 0.7 || ratioH < 0.7) return false;

  // Verify sampled points of A lie reasonably close to B to avoid merging concentric rings.
  const samples = Math.min(12, a.length);
  let totalDist = 0;
  for (let s = 0; s < samples; s++) {
    const idx = Math.floor((s * (a.length - 1)) / Math.max(1, samples - 1));
    const hit = closestPointOnPolylineXZ(a[idx], b, 240);
    if (!hit) return false;
    totalDist += hit.dist;
  }
  return totalDist / samples <= 140;
}

export const ROUTE_MERGE_MAX_CORRIDOR_DIST = 110;
export const ROUTE_MERGE_MIN_OVERLAP_RATIO = 0.75;
export const ROUTE_SUBSET_MAX_DIST = 75;
export const ROUTE_SUBSET_MIN_OVERLAP_RATIO = 0.85;

function computeOverlapRatio(a: WorldPoint3D[], b: WorldPoint3D[], maxDist: number): number {
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  const samples = Math.min(20, Math.max(4, shorter.length));
  let matched = 0;
  for (let s = 0; s < samples; s++) {
    const idx = Math.floor((s * (shorter.length - 1)) / Math.max(1, samples - 1));
    if (closestPointOnPolylineXZ(shorter[idx], longer, maxDist)) {
      matched++;
    }
  }
  return matched / samples;
}

function routesMatchCorridor(primary: RoutePolylineSource, candidate: RoutePolylineSource): boolean {
  const a = primary.offsetPts3D;
  const b = candidate.offsetPts3D;
  if (a.length < 2 || b.length < 2) return false;

  const loopA = isLoopPolyline(a);
  const loopB = isLoopPolyline(b);
  if (loopA && loopB) {
    return sampleLoopSimilarity(a, b);
  }
  if (loopA !== loopB) {
    return false;
  }

  const dFwdStart = distXZ(b[0], a[0]);
  const dFwdEnd = distXZ(b[b.length - 1], a[a.length - 1]);
  const dRevStart = distXZ(b[0], a[a.length - 1]);
  const dRevEnd = distXZ(b[b.length - 1], a[0]);

  const fwdOk =
    dFwdStart <= ROUTE_MERGE_MAX_ENDPOINT_DIST &&
    dFwdEnd <= ROUTE_MERGE_MAX_ENDPOINT_DIST &&
    dFwdStart + dFwdEnd <= ROUTE_MERGE_MAX_PAIR_DIST;
  const revOk =
    dRevStart <= ROUTE_MERGE_MAX_ENDPOINT_DIST &&
    dRevEnd <= ROUTE_MERGE_MAX_ENDPOINT_DIST &&
    dRevStart + dRevEnd <= ROUTE_MERGE_MAX_PAIR_DIST;

  if (fwdOk || revOk) {
    return computeOverlapRatio(a, b, ROUTE_MERGE_MAX_CORRIDOR_DIST) >= ROUTE_MERGE_MIN_OVERLAP_RATIO;
  }

  // Subset / partial-track merge (e.g. MAGIC M1 "МШ - ВЛ" or turnaround stub running right beside full line)
  return computeOverlapRatio(a, b, ROUTE_SUBSET_MAX_DIST) >= ROUTE_SUBSET_MIN_OVERLAP_RATIO;
}

function closestPointOnPolylineXZ(
  p: WorldPoint3D,
  poly: WorldPoint3D[],
  maxDist: number
): { x: number; y: number; z: number; dist: number } | null {
  const maxDistSq = maxDist * maxDist;
  let bestDistSq = maxDistSq;
  let found = false;
  let bx = 0;
  let by = 0;
  let bz = 0;

  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];

    const segMinX = (a.x < b.x ? a.x : b.x) - maxDist;
    const segMaxX = (a.x > b.x ? a.x : b.x) + maxDist;
    if (p.x < segMinX || p.x > segMaxX) continue;
    const segMinZ = (a.z < b.z ? a.z : b.z) - maxDist;
    const segMaxZ = (a.z > b.z ? a.z : b.z) + maxDist;
    if (p.z < segMinZ || p.z > segMaxZ) continue;

    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const lenSq = abx * abx + abz * abz;
    const t =
      lenSq <= 1e-6 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / lenSq));
    const qx = a.x + abx * t;
    const qz = a.z + abz * t;
    const dx = p.x - qx;
    const dz = p.z - qz;
    const dSq = dx * dx + dz * dz;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bx = qx;
      by = a.y + (b.y - a.y) * t;
      bz = qz;
      found = true;
    }
  }

  return found ? { x: bx, y: by, z: bz, dist: Math.sqrt(bestDistSq) } : null;
}

function orientSiblingLikePrimary(primary: WorldPoint3D[], sibling: WorldPoint3D[]): WorldPoint3D[] {
  if (primary.length < 2 || sibling.length < 2) return sibling;
  const fwdScore =
    distXZ(sibling[0], primary[0]) + distXZ(sibling[sibling.length - 1], primary[primary.length - 1]);
  const revScore =
    distXZ(sibling[0], primary[primary.length - 1]) + distXZ(sibling[sibling.length - 1], primary[0]);
  return revScore < fwdScore ? sibling.slice().reverse() : sibling;
}

function computeMergedCenterline(members: RoutePolylineSource[]): WorldPoint3D[] {
  const primary = members[0];
  const basePts = primary.offsetPts3D;
  if (members.length <= 1 || basePts.length < 2) {
    return basePts.slice();
  }

  const orientedSiblings = members
    .slice(1)
    .map((m) => orientSiblingLikePrimary(basePts, m.offsetPts3D));

  const out: WorldPoint3D[] = new Array(basePts.length);
  for (let i = 0; i < basePts.length; i++) {
    const p = basePts[i];
    let sx = p.x;
    let sy = p.y;
    let sz = p.z;
    let count = 1;

    for (let s = 0; s < orientedSiblings.length; s++) {
      const hit = closestPointOnPolylineXZ(p, orientedSiblings[s], ROUTE_MERGE_MAX_LATERAL_DIST);
      if (hit) {
        sx += hit.x;
        sy += hit.y;
        sz += hit.z;
        count++;
      }
    }

    out[i] = count === 1 ? p : { x: sx / count, y: sy / count, z: sz / count };
  }

  return out;
}

function polylineLengthXZ(pts: WorldPoint3D[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += distXZ(pts[i - 1], pts[i]);
  }
  return len;
}

/**
 * Groups opposing/sibling tracks belonging to the same route corridor and merges
 * each group into ONE centered, multi-scale simplified corridor line.
 *
 * Distinct branches whose endpoints do not match (e.g. M2 `БР-ЛС` vs `ТС-ЛС`) remain separate.
 */
export function buildMergedTransitCorridors(
  routes: RoutePolylineSource[]
): MergedTransitCorridor[] {
  if (routes.length === 0) return [];

  const buckets = new Map<string, RoutePolylineSource[]>();
  const standalone: RoutePolylineSource[] = [];

  for (let i = 0; i < routes.length; i++) {
    const item = routes[i];
    if (item.offsetPts3D.length < 2) continue;
    const bucketKey = getCorridorBucketKey(item.route);
    if (!bucketKey) {
      standalone.push(item);
      continue;
    }
    let list = buckets.get(bucketKey);
    if (!list) {
      list = [];
      buckets.set(bucketKey, list);
    }
    list.push(item);
  }

  const corridors: MergedTransitCorridor[] = [];

  const finalizeGroup = (key: string, members: RoutePolylineSource[]) => {
    // Among members that cover BOTH endpoints of the longest track in the group
    // (within ROUTE_MERGE_MAX_ENDPOINT_DIST) and stay >= 82% of its length, pick the
    // cleanest direct backbone (avoids brief local detour bulges without ever letting
    // a truncated sibling like "КРГ - ММС" stopping 4 km short clip a full route).
    const withLen = members.map((m) => ({ m, len: polylineLengthXZ(m.offsetPts3D) }));
    const longest = withLen.reduce((best, item) => (item.len > best.len ? item : best), withLen[0]);
    const longPts = longest.m.offsetPts3D;
    const longStart = longPts[0];
    const longEnd = longPts[longPts.length - 1];
    const fullThreshold = longest.len * 0.82;

    const coversFullSpan = (pts: WorldPoint3D[], len: number): boolean => {
      if (len < fullThreshold) return false;
      const p0 = pts[0];
      const p1 = pts[pts.length - 1];
      const fwdOk =
        distXZ(p0, longStart) <= ROUTE_MERGE_MAX_ENDPOINT_DIST &&
        distXZ(p1, longEnd) <= ROUTE_MERGE_MAX_ENDPOINT_DIST;
      const revOk =
        distXZ(p0, longEnd) <= ROUTE_MERGE_MAX_ENDPOINT_DIST &&
        distXZ(p1, longStart) <= ROUTE_MERGE_MAX_ENDPOINT_DIST;
      return fwdOk || revOk;
    };

    withLen.sort((a, b) => {
      const aFull = coversFullSpan(a.m.offsetPts3D, a.len) ? 1 : 0;
      const bFull = coversFullSpan(b.m.offsetPts3D, b.len) ? 1 : 0;
      if (aFull !== bFull) return bFull - aFull;
      if (aFull === 1 && Math.abs(a.len - b.len) > 1) return a.len - b.len;
      if (Math.abs(a.len - b.len) > 1) return b.len - a.len;
      return b.m.offsetPts3D.length - a.m.offsetPts3D.length;
    });
    const sorted = withLen.map((item) => item.m);
    const primary = sorted[0];
    const mergedPts = computeMergedCenterline(sorted);
    const midPts3D = simplifyRoutePoints3DRdp(mergedPts, ROUTE_MID_RDP_EPS);
    const farPts3D = simplifyRoutePoints3DRdp(midPts3D, ROUTE_FAR_RDP_EPS);

    let sumY = 0;
    for (let i = 0; i < sorted.length; i++) {
      sumY += sorted[i].avgY;
    }
    const avgY = sumY / sorted.length;

    corridors.push({
      key,
      primaryRoute: primary.route,
      routeIds: sorted.map((m) => m.route.id),
      kind: primary.route.kind,
      number: primary.route.number,
      color: primary.route.color,
      snappedToStreets: sorted.some((m) => m.route.snappedToStreets),
      rank: primary.rank,
      aabb: computePointsBounds(mergedPts, 24),
      avgY,
      midPts3D,
      farPts3D,
    });
  };

  for (const [bucketKey, list] of buckets.entries()) {
    // Process longest lines first so full routes always become group leaders instead of short stubs.
    list.sort((a, b) => polylineLengthXZ(b.offsetPts3D) - polylineLengthXZ(a.offsetPts3D));
    const groups: RoutePolylineSource[][] = [];
    for (let i = 0; i < list.length; i++) {
      const candidate = list[i];
      let matched = false;
      for (let g = 0; g < groups.length; g++) {
        if (routesMatchCorridor(groups[g][0], candidate)) {
          groups[g].push(candidate);
          matched = true;
          break;
        }
      }
      if (!matched) {
        groups.push([candidate]);
      }
    }

    for (let g = 0; g < groups.length; g++) {
      finalizeGroup(`${bucketKey}#${g}`, groups[g]);
    }
  }

  for (let i = 0; i < standalone.length; i++) {
    finalizeGroup(`single::${standalone[i].route.id}`, [standalone[i]]);
  }

  corridors.sort((a, b) => a.rank - b.rank);
  return corridors;
}
