import type { MtrRoute, WorldPoint, WorldPoint3D } from '../types/map';
import {
  buildTurnaroundConnector3D,
  removePathVortices3D,
  SERVER_GROUND_Y,
  smoothMagic3DPath,
} from './geometry';
import { pickBestLivemapSegment, type MagicStopCoord } from './magicRailGraph';

/**
 * Raw MAGIC API (MTR Addon for General Improvement and Customisation 1.7.x / JME)
 * rail segment schema served by `http://map.murs-mc.ru:8088/api/rails?dimension=0`
 * or `/mtr/api/map/rails?dimension=0`.
 */
export type MagicRailPointRaw =
  | {
      x: number;
      y?: number;
      z: number;
    }
  | [number, number]
  | [number, number, number];

export interface MagicConnectedNodeRaw {
  routes?: Array<string | number>;
}

export interface MagicRailSegment {
  id?: string;
  curvePoints?: MagicRailPointRaw[];
  points?: MagicRailPointRaw[];
  position1?: MagicRailPointRaw;
  position2?: MagicRailPointRaw;
  pos1?: MagicRailPointRaw;
  pos2?: MagicRailPointRaw;
  /** Optional MTR 4 / MAGIC rail end tangents (degrees or radians) for exact curve reconstruction */
  angle1?: number;
  angle2?: number;
  facing1?: number;
  facing2?: number;
  connectedNodes?: MagicConnectedNodeRaw[];
  routes?: Array<string | number>;
  speedLimit1?: number;
  speedLimit2?: number;
  speedLimit?: number;
}

export interface MagicVehicleCarLive {
  x: number;
  y: number;
  z: number;
  angle?: number;
}

export interface MagicVehicleLive {
  id?: string;
  routeId?: string;
  routeNumber?: string;
  color?: string;
  nextStop?: string;
  destination?: string;
  x: number;
  y: number;
  z: number;
  angle?: number;
  speedKmh?: number;
  speedLimitKmh?: number;
  carCount?: number;
  cars?: MagicVehicleCarLive[];
  updatedAtMs?: number;
}

export interface MagicLivemapLine {
  id: string;
  name?: string;
  number?: string;
  color?: string;
  circular?: boolean;
  path: Array<[number, number]>;
}

export interface MagicTraceResult {
  routes: MtrRoute[];
  railsLoaded: number;
  routesTracedFromMagicRails: number;
  routesSmoothedFromMagic3D: number;
  totalRoutes: number;
  liveVehiclesCount: number;
}

function readMagicPoint(
  raw: MagicRailPointRaw | unknown
): { x: number; y: number | null; z: number } | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    if (raw.length === 2) {
      const x = Number(raw[0]);
      const z = Number(raw[1]);
      if (Number.isFinite(x) && Number.isFinite(z)) return { x, y: null, z };
      return null;
    }
    if (raw.length >= 3) {
      const x = Number(raw[0]);
      const y = Number(raw[1]);
      const z = Number(raw[2]);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        return { x, y: Number.isFinite(y) ? y : null, z };
      }
      return null;
    }
    return null;
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    const x = Number(rec.x);
    const z = Number(rec.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const rawY = rec.y !== undefined && rec.y !== null ? Number(rec.y) : NaN;
    return { x, y: Number.isFinite(rawY) ? rawY : null, z };
  }
  return null;
}

export function normalizeMagicId(value: string | number | null | undefined): string {
  if (value === undefined || value === null) return '';
  const raw = String(value).trim().toLowerCase();
  if (!raw) return '';
  return raw.startsWith('0x') ? raw.slice(2) : raw;
}

function angleToUnitVec2D(rawAngle: number): { dx: number; dz: number } {
  // Handle both radians (|a| <= 2*PI + 0.05) and degrees
  const rad = Math.abs(rawAngle) > Math.PI * 2 + 0.05 ? (rawAngle * Math.PI) / 180 : rawAngle;
  return { dx: Math.cos(rad), dz: Math.sin(rad) };
}

export function extractMagicRailPoints3D(rail: MagicRailSegment): WorldPoint3D[] {
  const pts: WorldPoint3D[] = [];
  const p1 = readMagicPoint(rail.position1 ?? rail.pos1);
  const p2 = readMagicPoint(rail.position2 ?? rail.pos2);
  const hasEndY1 = p1?.y !== null && p1?.y !== undefined;
  const hasEndY2 = p2?.y !== null && p2?.y !== undefined;
  const fallbackY1 = hasEndY1 ? (p1!.y as number) : hasEndY2 ? (p2!.y as number) : SERVER_GROUND_Y;
  const fallbackY2 = hasEndY2 ? (p2!.y as number) : hasEndY1 ? (p1!.y as number) : SERVER_GROUND_Y;

  const rawCurve =
    Array.isArray(rail.curvePoints) && rail.curvePoints.length >= 2
      ? rail.curvePoints
      : Array.isArray(rail.points) && rail.points.length >= 2
      ? rail.points
      : null;

  if (rawCurve && rawCurve.length >= 2) {
    const total = rawCurve.length;
    for (let idx = 0; idx < total; idx++) {
      const pt = readMagicPoint(rawCurve[idx]);
      if (!pt) continue;
      // MAGIC `/api/rails` curvePoints frequently omit `y` — interpolate from position1.y -> position2.y
      // so underground metro & elevated viaduct curves stay at their true Y and stitch cleanly!
      const u = total > 1 ? idx / (total - 1) : 0;
      const y = pt.y !== null ? pt.y : fallbackY1 + (fallbackY2 - fallbackY1) * u;
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.z - prev.z) >= 0.25 || Math.abs(y - prev.y) >= 0.25) {
        pts.push({ x: pt.x, y, z: pt.z });
      }
    }
    // Always preserve exact last curvePoint for zero-gap endpoint stitching
    const lastRaw = readMagicPoint(rawCurve[total - 1]);
    if (lastRaw && pts.length >= 1) {
      const ly = lastRaw.y !== null ? lastRaw.y : fallbackY2;
      const prev = pts[pts.length - 1];
      if (Math.hypot(lastRaw.x - prev.x, lastRaw.z - prev.z) > 0.05) {
        pts.push({ x: lastRaw.x, y: ly, z: lastRaw.z });
      }
    }
  }
  if (pts.length >= 2) return pts;

  if (p1 && p2) {
    const y1 = p1.y !== null ? p1.y : SERVER_GROUND_Y;
    const y2 = p2.y !== null ? p2.y : SERVER_GROUND_Y;
    const dist = Math.hypot(p2.x - p1.x, p2.z - p1.z);

    // If MAGIC provides end headings (angle1/angle2 or facing1/facing2), reconstruct block-exact cubic Bezier!
    const rawA1 = Number.isFinite(Number(rail.angle1))
      ? Number(rail.angle1)
      : Number.isFinite(Number(rail.facing1))
      ? Number(rail.facing1)
      : NaN;
    const rawA2 = Number.isFinite(Number(rail.angle2))
      ? Number(rail.angle2)
      : Number.isFinite(Number(rail.facing2))
      ? Number(rail.facing2)
      : NaN;

    if (dist >= 3 && Number.isFinite(rawA1) && Number.isFinite(rawA2)) {
      const t1 = angleToUnitVec2D(rawA1);
      const t2 = angleToUnitVec2D(rawA2);
      // Orient tangents toward the opposite endpoint
      const chordX = (p2.x - p1.x) / dist;
      const chordZ = (p2.z - p1.z) / dist;
      const s1 = t1.dx * chordX + t1.dz * chordZ >= 0 ? 1 : -1;
      const s2 = t2.dx * -chordX + t2.dz * -chordZ >= 0 ? 1 : -1;
      const handle = dist * 0.35;
      const c1x = p1.x + t1.dx * s1 * handle;
      const c1z = p1.z + t1.dz * s1 * handle;
      const c2x = p2.x + t2.dx * s2 * handle;
      const c2z = p2.z + t2.dz * s2 * handle;

      const steps = Math.max(4, Math.min(48, Math.ceil(dist / 2)));
      const sampled: WorldPoint3D[] = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const omu = 1 - u;
        const bx = omu * omu * omu * p1.x + 3 * omu * omu * u * c1x + 3 * omu * u * u * c2x + u * u * u * p2.x;
        const bz = omu * omu * omu * p1.z + 3 * omu * omu * u * c1z + 3 * omu * u * u * c2z + u * u * u * p2.z;
        const by = y1 + (y2 - y1) * u;
        sampled.push({
          x: Math.round(bx * 10) / 10,
          y: Math.round(by * 10) / 10,
          z: Math.round(bz * 10) / 10,
        });
      }
      return sampled;
    }

    return [
      { x: p1.x, y: y1, z: p1.z },
      { x: p2.x, y: y2, z: p2.z },
    ];
  }

  return pts;
}

/**
 * Light deviation-bounded smoothing for block-for-block MAGIC rail traces:
 * rounds 1-block Minecraft voxel staircases into silky continuous curves while
 * guaranteeing every smoothed point stays within `maxDeviation` (~0.45 blocks) of the real rail!
 */
export function smoothMagicBlockExact3D(
  points: WorldPoint3D[],
  maxDeviation = 0.45
): WorldPoint3D[] {
  if (points.length <= 2) return points;
  // Pass 1: Subtle Chaikin corner-polishing only on dense short steps, clamped to maxDeviation
  const current = points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const refined: WorldPoint3D[] = [current[0]];

  for (let i = 1; i < current.length - 1; i++) {
    const prev = current[i - 1];
    const curr = current[i];
    const next = current[i + 1];

    // Weighted midpoint (0.22 prev + 0.56 curr + 0.22 next) preserves exact curve radius
    const sx = prev.x * 0.22 + curr.x * 0.56 + next.x * 0.22;
    const sy = prev.y * 0.22 + curr.y * 0.56 + next.y * 0.22;
    const sz = prev.z * 0.22 + curr.z * 0.56 + next.z * 0.22;

    const dx = sx - curr.x;
    const dz = sz - curr.z;
    const shift = Math.hypot(dx, dz);
    const clampScale = shift > maxDeviation && shift > 1e-4 ? maxDeviation / shift : 1;

    const nx = Math.round((curr.x + dx * clampScale) * 10) / 10;
    const ny = Math.round(sy * 10) / 10;
    const nz = Math.round((curr.z + dz * clampScale) * 10) / 10;
    const last = refined[refined.length - 1];
    if (Math.hypot(nx - last.x, nz - last.z) >= 0.65 || Math.abs(ny - last.y) >= 0.4) {
      refined.push({ x: nx, y: ny, z: nz });
    }
  }
  refined.push(current[current.length - 1]);

  // Pass 2: For any long straight gap (> 16 blocks), add gentle Catmull-Rom curve continuity
  if (refined.length <= 3) return refined;
  const out: WorldPoint3D[] = [refined[0]];
  for (let i = 0; i < refined.length - 1; i++) {
    const p1 = refined[i];
    const p2 = refined[i + 1];
    const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    if (segLen > 14 && i > 0 && i + 2 < refined.length) {
      const p0 = refined[i - 1];
      const p3 = refined[i + 2];
      const steps = Math.min(4, Math.ceil(segLen / 10));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        const cx =
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
        const cz =
          0.5 *
          (2 * p1.z +
            (-p0.z + p2.z) * t +
            (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
            (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
        const cy = p1.y + (p2.y - p1.y) * t;
        out.push({
          x: Math.round(cx * 10) / 10,
          y: Math.round(cy * 10) / 10,
          z: Math.round(cz * 10) / 10,
        });
      }
    }
    out.push(p2);
  }
  return out;
}

function pushNormalizedRouteIds(target: Set<string>, rawList: unknown): void {
  if (!Array.isArray(rawList)) return;
  for (const item of rawList) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const nested = rec.id ?? rec.routeId ?? rec.hexId;
      const norm = normalizeMagicId(nested as string | number | undefined);
      if (norm) target.add(norm);
    } else {
      const norm = normalizeMagicId(item as string | number | undefined);
      if (norm) target.add(norm);
    }
  }
}

export function getRouteIdsForMagicRail(rail: MagicRailSegment): string[] {
  const out = new Set<string>();
  const rec = rail as unknown as Record<string, unknown>;
  pushNormalizedRouteIds(out, rail.routes);
  pushNormalizedRouteIds(out, rec.routeIds);
  const nodes = Array.isArray(rail.connectedNodes) ? rail.connectedNodes : [];
  for (const node of nodes) {
    pushNormalizedRouteIds(out, node?.routes);
    pushNormalizedRouteIds(out, (node as unknown as Record<string, unknown>)?.routeIds);
  }
  return Array.from(out);
}

function extractRecordArray(obj: Record<string, unknown>, keys: string[]): unknown[] {
  for (const key of keys) {
    const val = obj[key];
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const entries = Object.values(val as Record<string, unknown>);
      if (entries.length > 0 && entries.every((item) => item && typeof item === 'object')) {
        return entries;
      }
    }
  }
  return [];
}

function parseSingleMagicVehicle(
  raw: unknown,
  fallbackId?: string,
  nowMs = Date.now()
): MagicVehicleLive | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;

  // Parse optional multi-car positions (MAGIC 1.7.x / MTR 4 train payloads)
  const rawCars = Array.isArray(rec.cars)
    ? rec.cars
    : Array.isArray(rec.carPositions)
    ? rec.carPositions
    : Array.isArray(rec.carriages)
    ? rec.carriages
    : [];
  const cars: MagicVehicleCarLive[] = [];
  for (const c of rawCars) {
    if (!c || typeof c !== 'object') continue;
    const crec = c as Record<string, unknown>;
    const cp = readMagicPoint(crec.position ?? crec.pos ?? crec.coords ?? crec);
    if (!cp) continue;
    const cAngleRaw = crec.angle ?? crec.heading ?? crec.yaw ?? crec.rotation;
    const cAngle = cAngleRaw !== undefined && Number.isFinite(Number(cAngleRaw)) ? Number(cAngleRaw) : undefined;
    cars.push({
      x: cp.x,
      y: cp.y !== null ? cp.y : SERVER_GROUND_Y,
      z: cp.z,
      angle: cAngle,
    });
  }

  const posPt =
    readMagicPoint(rec.position ?? rec.pos ?? rec.coords ?? rec) ??
    (cars.length > 0 ? { x: cars[0].x, y: cars[0].y, z: cars[0].z } : null);
  if (!posPt) return null;

  const rawRouteId =
    rec.routeId ?? rec.route_id ?? rec.routeHexId ?? rec.lineId ?? rec.hexId ?? rec.route;
  const routeId =
    rawRouteId !== undefined && rawRouteId !== null
      ? typeof rawRouteId === 'object'
        ? normalizeMagicId(
            ((rawRouteId as Record<string, unknown>).id ??
              (rawRouteId as Record<string, unknown>).hexId) as string | number | undefined
          )
        : normalizeMagicId(rawRouteId as string | number)
      : undefined;

  // Skip idle depot trains with zero routeId (MAGIC 1.7.1 emits "0000000000000000")
  if (routeId && /^0+$/.test(routeId)) return null;

  // Forward heading: prefer MAGIC 1.7.1 upcoming `track` vector (always points in direction of travel,
  // unlike `bearing` which may reflect reverse cab orientation), then `cars[0] -> position`, then `bearing`
  let angle: number | undefined;
  const rawTrack = Array.isArray(rec.track) ? rec.track : [];
  if (rawTrack.length >= 2) {
    const t0 = readMagicPoint(rawTrack[0]);
    for (let i = 1; i < rawTrack.length; i++) {
      const ti = readMagicPoint(rawTrack[i]);
      if (t0 && ti && Math.hypot(ti.x - t0.x, ti.z - t0.z) >= 0.4) {
        angle = Math.atan2(ti.z - t0.z, ti.x - t0.x);
        break;
      }
    }
  }
  if (angle === undefined && cars.length >= 1) {
    const dx = posPt.x - cars[0].x;
    const dz = posPt.z - cars[0].z;
    if (Math.hypot(dx, dz) >= 0.4) {
      angle = Math.atan2(dz, dx);
    }
  }
  if (angle === undefined) {
    const rawAngle = rec.angle ?? rec.heading ?? rec.yaw ?? rec.rotation ?? rec.facing ?? rec.bearing;
    if (rawAngle !== undefined && rawAngle !== null && Number.isFinite(Number(rawAngle))) {
      const num = Number(rawAngle);
      angle = Math.abs(num) > Math.PI * 2 + 0.05 ? (num * Math.PI) / 180 : num;
    }
  }

  const rawSpeedKmhField = rec.speedKmh ?? rec.speed_kmh ?? rec.speedKph;
  const rawSpeedField = rec.speed ?? rec.velocity;
  let speedKmh: number | undefined;
  if (rawSpeedKmhField !== undefined && Number.isFinite(Number(rawSpeedKmhField))) {
    speedKmh = Math.max(0, Number(rawSpeedKmhField));
  } else if (rawSpeedField !== undefined && Number.isFinite(Number(rawSpeedField))) {
    const sp = Number(rawSpeedField);
    // MAGIC 1.7.1 `speed` in `/api/rails?mode=core-vehicles` is blocks/ms -> multiply by 3600 for km/h
    speedKmh = sp > 0 && sp < 0.25 ? Math.round(sp * 3600 * 10) / 10 : Math.max(0, sp);
  }

  const rawSpeedLimit = rec.speedLimitKmh ?? rec.speedLimit;
  const speedLimitKmh =
    rawSpeedLimit !== undefined && Number.isFinite(Number(rawSpeedLimit))
      ? Number(rawSpeedLimit)
      : undefined;

  const rawId = rec.id ?? rec.vehicleId ?? rec.trainId ?? fallbackId;
  const id = rawId !== undefined && rawId !== null && String(rawId).trim() ? String(rawId) : undefined;

  const rawRouteNumber = rec.lineNumber ?? rec.routeNumber ?? rec.number;
  const routeNumber =
    rawRouteNumber !== undefined && rawRouteNumber !== null && String(rawRouteNumber).trim()
      ? String(rawRouteNumber).trim()
      : undefined;

  const rawColor = rec.lineColor ?? rec.color;
  let color: string | undefined;
  if (typeof rawColor === 'number' && Number.isFinite(rawColor) && rawColor > 0) {
    color = `#${Math.round(rawColor).toString(16).padStart(6, '0')}`;
  } else if (typeof rawColor === 'string' && /^#[0-9a-f]{3,6}$/i.test(rawColor.trim())) {
    color = rawColor.trim();
  }

  const rawNextStop = rec.nextStation ?? rec.nextStop ?? rec.nextStationName;
  const nextStop =
    typeof rawNextStop === 'string' && rawNextStop.trim() ? rawNextStop.trim() : undefined;

  const rawDest = rec.destination;
  const destination =
    typeof rawDest === 'string' && rawDest.trim() ? rawDest.trim() : undefined;

  const rawCarCount = rec.carCount ?? rec.carsCount ?? rec.numCars;
  const carCount =
    cars.length > 0
      ? cars.length
      : rawCarCount !== undefined && Number.isFinite(Number(rawCarCount))
      ? Math.max(1, Math.round(Number(rawCarCount)))
      : undefined;

  return {
    id,
    routeId: routeId || undefined,
    routeNumber,
    color,
    nextStop,
    destination,
    x: posPt.x,
    y: posPt.y !== null ? posPt.y : SERVER_GROUND_Y,
    z: posPt.z,
    angle,
    speedKmh,
    speedLimitKmh,
    carCount,
    cars: cars.length > 0 ? cars : undefined,
    updatedAtMs: nowMs,
  };
}

/**
 * Parses MAGIC 1.7.1 `/api/livemap/lines` (raw nested segments or server-simplified single segments).
 */
export function parseMagicLivemapLinesPayload(raw: unknown): MagicLivemapLine[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const inner =
    obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : obj;
  const rawLines = Array.isArray(inner.lines) ? inner.lines : Array.isArray(raw) ? raw : [];
  const result: MagicLivemapLine[] = [];

  for (const item of rawLines) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    const rawStops: MagicStopCoord[] = [];
    if (Array.isArray(rec.stops)) {
      for (const s of rec.stops) {
        if (!s || typeof s !== 'object') continue;
        const sr = s as Record<string, unknown>;
        const x = Number(sr.x);
        const z = Number(sr.z);
        if (Number.isFinite(x) && Number.isFinite(z)) {
          rawStops.push({
            x,
            y: Number.isFinite(Number(sr.y)) ? Number(sr.y) : undefined,
            z,
          });
        }
      }
    }
    const bestSeg = pickBestLivemapSegment(rec.path, rawStops.length >= 2 ? rawStops : undefined);
    if (bestSeg.length < 2) continue;
    const rawColor = rec.color;
    const color =
      typeof rawColor === 'number' && Number.isFinite(rawColor) && rawColor > 0
        ? `#${Math.round(rawColor).toString(16).padStart(6, '0')}`
        : typeof rawColor === 'string' && /^#[0-9a-f]{3,6}$/i.test(rawColor.trim())
        ? rawColor.trim()
        : undefined;
    result.push({
      id,
      name: typeof rec.name === 'string' ? rec.name : undefined,
      number: rec.number !== undefined ? String(rec.number) : undefined,
      color,
      circular: Boolean(rec.circular),
      path: bestSeg,
    });
  }
  return result;
}

/**
 * Applies exact MAGIC 1.7.1 `/api/livemap/lines` polylines onto matching MTR routes,
 * interpolating true 3D elevation `y` from the route's real platform coordinates.
 */
export function applyMagicLivemapLinesToRoutes(
  routes: MtrRoute[],
  lines: MagicLivemapLine[]
): { routes: MtrRoute[]; matchedCount: number } {
  if (lines.length === 0) return { routes, matchedCount: 0 };
  const lineById = new Map<string, MagicLivemapLine>();
  for (const line of lines) {
    const key = normalizeMagicId(line.id);
    if (key) lineById.set(key, line);
  }

  let matchedCount = 0;
  const nextRoutes = routes.map((route) => {
    const matched = lineById.get(normalizeMagicId(route.id));
    if (!matched || matched.path.length < 2) return route;
    matchedCount++;

    // Sample stop Y elevations along nearest vertices of the exact MAGIC polyline
    const pts2D: WorldPoint[] = matched.path.map(([x, z]) => ({ x, z }));
    const cumLen = new Float64Array(pts2D.length);
    for (let i = 1; i < pts2D.length; i++) {
      cumLen[i] =
        cumLen[i - 1] + Math.hypot(pts2D[i].x - pts2D[i - 1].x, pts2D[i].z - pts2D[i - 1].z);
    }

    const anchors: Array<{ dist: number; y: number }> = [];
    if (route.stops.length > 0) {
      let searchFrom = 0;
      for (const stop of route.stops) {
        const sy = Number.isFinite(stop.y) ? stop.y : SERVER_GROUND_Y;
        let bestIdx = searchFrom;
        let bestD2 = Infinity;
        for (let i = searchFrom; i < pts2D.length; i++) {
          const dx = pts2D[i].x - stop.x;
          const dz = pts2D[i].z - stop.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = i;
          }
        }
        if (bestD2 <= 220 * 220) {
          anchors.push({ dist: cumLen[bestIdx], y: sy });
          searchFrom = bestIdx;
        }
      }
    }

    const pts3D: WorldPoint3D[] = pts2D.map((p, idx) => {
      let y = route.stops[0]?.y ?? SERVER_GROUND_Y;
      if (anchors.length === 1) {
        y = anchors[0].y;
      } else if (anchors.length >= 2) {
        const d = cumLen[idx];
        if (d <= anchors[0].dist) {
          y = anchors[0].y;
        } else if (d >= anchors[anchors.length - 1].dist) {
          y = anchors[anchors.length - 1].y;
        } else {
          for (let a = 1; a < anchors.length; a++) {
            if (d <= anchors[a].dist) {
              const span = anchors[a].dist - anchors[a - 1].dist;
              const u = span > 0.01 ? (d - anchors[a - 1].dist) / span : 0;
              y = anchors[a - 1].y + (anchors[a].y - anchors[a - 1].y) * u;
              break;
            }
          }
        }
      }
      return { x: p.x, y: Math.round(y * 10) / 10, z: p.z };
    });

    return {
      ...route,
      tracedPath: pts2D,
      tracedPath3D: pts3D,
      magicTraced: true,
      magicSmoothed: true,
      corridorOffset: 0,
    };
  });

  return { routes: nextRoutes, matchedCount };
}

/**
 * Parses a raw MAGIC 1.7.x live vehicles JSON payload (`/api/rails?mode=core-vehicles`,
 * `/api/vehicles`, `/api/trains`, `/mtr/api/map/vehicles`, or vehicles embedded in `/api/rails`).
 */
export function parseMagicVehiclesPayload(raw: unknown, nowMs = Date.now()): MagicVehicleLive[] {
  if (!raw) return [];
  let entries: Array<[string | undefined, unknown]> = [];
  if (Array.isArray(raw)) {
    entries = raw.map((item, idx) => [String(idx), item]);
  } else if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const inner =
      obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
        ? (obj.data as Record<string, unknown>)
        : obj;
    const rawList = Array.isArray(obj.data)
      ? obj.data
      : extractRecordArray(inner, ['vehicles', 'trains']);
    if (rawList.length > 0) {
      entries = rawList.map((item, idx) => [String(idx), item]);
    } else if (inner.vehicles && typeof inner.vehicles === 'object' && !Array.isArray(inner.vehicles)) {
      entries = Object.entries(inner.vehicles as Record<string, unknown>);
    } else if (inner.trains && typeof inner.trains === 'object' && !Array.isArray(inner.trains)) {
      entries = Object.entries(inner.trains as Record<string, unknown>);
    }
  }

  const vehicles: MagicVehicleLive[] = [];
  for (const [key, item] of entries) {
    const parsed = parseSingleMagicVehicle(item, key, nowMs);
    if (parsed) vehicles.push(parsed);
  }
  return vehicles;
}

/**
 * Parses a raw MAGIC API 1.7.x `/api/rails` or `/api/livemap/lines` JSON payload
 * (array, direct object, or `{ data: ... }`).
 */
export function parseMagicRailsPayload(raw: unknown, nowMs = Date.now()): {
  rails: MagicRailSegment[];
  lines: MagicLivemapLine[];
  vehicles: MagicVehicleLive[];
} {
  if (!raw) {
    return { rails: [], lines: [], vehicles: [] };
  }
  const rawRails: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === 'object'
    ? (() => {
        const obj = raw as Record<string, unknown>;
        const inner =
          obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
            ? (obj.data as Record<string, unknown>)
            : obj;
        return Array.isArray(obj.data)
          ? obj.data
          : extractRecordArray(inner, ['rails', 'tracks']);
      })()
    : [];

  const rails: MagicRailSegment[] = [];
  for (const r of rawRails) {
    if (!r || typeof r !== 'object') continue;
    const seg = r as MagicRailSegment;
    if (extractMagicRailPoints3D(seg).length >= 2) {
      rails.push(seg);
    }
  }

  const lines = parseMagicLivemapLinesPayload(raw);
  const vehicles = parseMagicVehiclesPayload(raw, nowMs);
  return { rails, lines, vehicles };
}

/**
 * Smoothly interpolates live MAGIC vehicle positions between polling snapshots so trains,
 * trams, trolleybuses, and buses glide continuously along their real trajectories.
 * Large jumps (> 240 blocks) snap immediately to avoid warping across the map.
 */
export function interpolateMagicVehiclePosition(
  prev: { x: number; y: number; z: number; angle?: number } | undefined,
  next: MagicVehicleLive,
  t01: number
): { x: number; y: number; z: number; angle?: number } {
  const clamped = Math.max(0, Math.min(1, t01));
  if (!prev) return { x: next.x, y: next.y, z: next.z, angle: next.angle };
  const jump = Math.hypot(next.x - prev.x, next.z - prev.z);
  if (jump > 240) {
    return { x: next.x, y: next.y, z: next.z, angle: next.angle };
  }
  let angle = next.angle;
  if (prev.angle !== undefined && next.angle !== undefined) {
    let diff = next.angle - prev.angle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    angle = prev.angle + diff * clamped;
  }
  return {
    x: prev.x + (next.x - prev.x) * clamped,
    y: prev.y + (next.y - prev.y) * clamped,
    z: prev.z + (next.z - prev.z) * clamped,
    angle,
  };
}

interface RailEdge {
  to: number;
  length: number;
  points3D: WorldPoint3D[];
  routeIds: Set<string>;
  startDirX: number;
  startDirZ: number;
  endDirX: number;
  endDirZ: number;
}

interface RailNode {
  id: number;
  x: number;
  y: number;
  z: number;
  edges: RailEdge[];
}

/**
 * Traces public transport lines directly from MAGIC API 3D rail segments (`curvePoints` + `connectedNodes`).
 *
 * Strategy per consecutive station pair `stops[i] -> stops[i+1]`:
 * 1. Build a 3D spatial rail graph from all MAGIC rail segments, preserving each rail's exact `curvePoints` (X/Y/Z)
 *    and its tagged `connectedNodes[].routes` route IDs.
 * 2. Run A* preferring rails explicitly tagged with `normalizeMagicId(route.id)` (0.25x cost preference vs untagged rails)
 *    so the traced line follows the exact physical tracks & curves reported by MAGIC API.
 * 3. Stitch exact 3D rail curves across all stops and apply gentle Catmull-Rom 3D smoothing where stations connect.
 * 4. If no MAGIC rails exist for a route (e.g. port 8088 unavailable or unmapped segment), preserve the exact
 *    MAGIC/JME 3D station platform coordinates `(x, y, z)` smoothed with `smoothMagic3DPath`.
 */
export function traceRoutesFromMagicRails(
  routes: MtrRoute[],
  rails: MagicRailSegment[],
  liveVehiclesCount = 0
): MagicTraceResult {
  if (rails.length === 0) {
    // Fallback when port 8088 rail curves are unreachable: use real MTR/JME 3D station coordinates
    const smoothedRoutes = routes.map((route) => {
      if (route.stops.length < 2) return route;
      const raw3D: WorldPoint3D[] = route.stops.map((s) => ({
        x: s.x,
        y: Number.isFinite(s.y) ? s.y : SERVER_GROUND_Y,
        z: s.z,
      }));
      const smoothed3D = smoothMagic3DPath(raw3D, 3);
      return {
        ...route,
        tracedPath: smoothed3D.map((p): WorldPoint => ({ x: p.x, z: p.z })),
        tracedPath3D: smoothed3D,
        magicSmoothed: true,
        magicTraced: false,
      };
    });

    const connectedRoutes = connectBidirectionalRouteTermini(smoothedRoutes);

    return {
      routes: connectedRoutes,
      railsLoaded: 0,
      routesTracedFromMagicRails: 0,
      routesSmoothedFromMagic3D: connectedRoutes.length,
      totalRoutes: routes.length,
      liveVehiclesCount,
    };
  }

  // Build spatial hash for rail endpoint merging (tolerance 3 blocks in X/Z, 4 blocks in Y)
  const nodes: RailNode[] = [];
  const CELL = 16;
  const spatial = new Map<string, number[]>();

  const cellKey = (cx: number, cz: number) => `${cx}_${cz}`;
  const addSpatial = (id: number, x: number, z: number) => {
    const k = cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
    const bucket = spatial.get(k);
    if (bucket) bucket.push(id);
    else spatial.set(k, [id]);
  };

  const nearbyNodes = (x: number, z: number, radius: number): number[] => {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    const span = Math.ceil(radius / CELL);
    const out: number[] = [];
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        const b = spatial.get(cellKey(cx + dx, cz + dz));
        if (b) {
          for (let i = 0; i < b.length; i++) out.push(b[i]);
        }
      }
    }
    return out;
  };

  const pointHasExplicitY = (p?: MagicRailPointRaw): boolean => {
    if (!p) return false;
    if (Array.isArray(p)) {
      return p.length >= 3 && Number.isFinite(Number(p[1]));
    }
    return p.y !== undefined && Number.isFinite(Number(p.y));
  };

  const railHasExplicitY = (rail: MagicRailSegment): boolean => {
    if (pointHasExplicitY(rail.position1)) return true;
    if (pointHasExplicitY(rail.position2)) return true;
    if (Array.isArray(rail.curvePoints) && rail.curvePoints.some(pointHasExplicitY)) {
      return true;
    }
    return false;
  };

  const nodeHasExplicitY: boolean[] = [];

  const findOrCreateNode = (pt: WorldPoint3D, explicitY: boolean): number => {
    const cands = nearbyNodes(pt.x, pt.z, 2.8);
    let bestId = -1;
    let bestDist = 2.25;
    for (const id of cands) {
      const n = nodes[id];
      const d = Math.hypot(n.x - pt.x, n.z - pt.z);
      // Only enforce Y-level separation when BOTH rails carry explicit Y coordinates;
      // otherwise MAGIC curvePoints without `y` fail to stitch to position1/2 rails!
      const yOk =
        !explicitY || !nodeHasExplicitY[id] || Math.abs(n.y - pt.y) <= 5.0;
      if (d <= bestDist && yOk) {
        bestDist = d;
        bestId = id;
      }
    }
    if (bestId !== -1) {
      if (explicitY && !nodeHasExplicitY[bestId]) {
        nodes[bestId].y = pt.y;
        nodeHasExplicitY[bestId] = true;
      }
      return bestId;
    }
    const id = nodes.length;
    nodes.push({ id, x: pt.x, y: pt.y, z: pt.z, edges: [] });
    nodeHasExplicitY.push(explicitY);
    addSpatial(id, pt.x, pt.z);
    return id;
  };

  const computeEdgeDirections = (pts: WorldPoint3D[]) => {
    const first = pts[0];
    let second = pts[1];
    for (let i = 1; i < pts.length; i++) {
      if (Math.hypot(pts[i].x - first.x, pts[i].z - first.z) >= 1.2) {
        second = pts[i];
        break;
      }
    }
    const last = pts[pts.length - 1];
    let prev = pts[pts.length - 2];
    for (let i = pts.length - 2; i >= 0; i--) {
      if (Math.hypot(last.x - pts[i].x, last.z - pts[i].z) >= 1.2) {
        prev = pts[i];
        break;
      }
    }
    const sLen = Math.hypot(second.x - first.x, second.z - first.z) || 1;
    const eLen = Math.hypot(last.x - prev.x, last.z - prev.z) || 1;
    return {
      startDirX: (second.x - first.x) / sLen,
      startDirZ: (second.z - first.z) / sLen,
      endDirX: (last.x - prev.x) / eLen,
      endDirZ: (last.z - prev.z) / eLen,
    };
  };

  // Track which nodes belong to each route for ultra-fast start/end snapping
  const routeNodeSet = new Map<string, Set<number>>();

  for (const rail of rails) {
    const pts = extractMagicRailPoints3D(rail);
    if (pts.length < 2) continue;
    const hasY = railHasExplicitY(rail);
    const startId = findOrCreateNode(pts[0], hasY);
    const endId = findOrCreateNode(pts[pts.length - 1], hasY);
    if (startId === endId) continue;

    let length = 0;
    for (let i = 1; i < pts.length; i++) {
      length += Math.hypot(
        pts[i].x - pts[i - 1].x,
        pts[i].z - pts[i - 1].z,
        (pts[i].y - pts[i - 1].y) * 0.5
      );
    }
    const routeIds = new Set(getRouteIdsForMagicRail(rail));
    for (const rId of routeIds) {
      let s = routeNodeSet.get(rId);
      if (!s) {
        s = new Set<number>();
        routeNodeSet.set(rId, s);
      }
      s.add(startId);
      s.add(endId);
    }

    const fwdDirs = computeEdgeDirections(pts);
    const revPts = [...pts].reverse();
    const revDirs = computeEdgeDirections(revPts);

    nodes[startId].edges.push({ to: endId, length, points3D: pts, routeIds, ...fwdDirs });
    nodes[endId].edges.push({
      to: startId,
      length,
      points3D: revPts,
      routeIds,
      ...revDirs,
    });
  }

  const findClosestRailNode = (
    x: number,
    y: number,
    z: number,
    normRouteId: string,
    maxRadius = 140
  ): number | null => {
    const preferredSet = routeNodeSet.get(normRouteId);
    const cands = nearbyNodes(x, z, maxRadius);
    let bestPref: number | null = null;
    let bestPrefScore = maxRadius;
    let bestAny: number | null = null;
    let bestAnyScore = maxRadius;

    for (const id of cands) {
      const n = nodes[id];
      const yPenalty = nodeHasExplicitY[id] ? Math.abs(n.y - y) * 0.25 : 0;
      const d = Math.hypot(n.x - x, n.z - z) + yPenalty;
      if (d < bestAnyScore) {
        bestAnyScore = d;
        bestAny = id;
      }
      if (preferredSet?.has(id) && d < bestPrefScore) {
        bestPrefScore = d;
        bestPref = id;
      }
    }
    return bestPref ?? bestAny;
  };

  const traceRailSegmentAStar = (
    startId: number,
    goalId: number,
    normRouteId: string,
    maxDistBudget: number,
    routeTaggedOnly = false
  ): { pts3D: WorldPoint3D[]; edgeCount: number } | null => {
    if (startId === goalId) {
      const n = nodes[startId];
      return { pts3D: [{ x: n.x, y: n.y, z: n.z }], edgeCount: 0 };
    }

    const goal = nodes[goalId];
    const gScore = new Map<number, number>();
    const prev = new Map<number, { fromId: number; edge: RailEdge }>();
    const closed = new Set<number>();

    const hScale = routeTaggedOnly ? 0.5 : 0.08;
    const heap: Array<{ id: number; f: number }> = [
      { id: startId, f: Math.hypot(goal.x - nodes[startId].x, goal.z - nodes[startId].z) * hScale },
    ];
    gScore.set(startId, 0);

    const pushHeap = (item: { id: number; f: number }) => {
      heap.push(item);
      let idx = heap.length - 1;
      while (idx > 0) {
        const p = (idx - 1) >> 1;
        if (heap[p].f <= heap[idx].f) break;
        [heap[p], heap[idx]] = [heap[idx], heap[p]];
        idx = p;
      }
    };

    const popHeap = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let idx = 0;
        while (true) {
          let sm = idx;
          const l = 2 * idx + 1;
          const r = 2 * idx + 2;
          if (l < heap.length && heap[l].f < heap[sm].f) sm = l;
          if (r < heap.length && heap[r].f < heap[sm].f) sm = r;
          if (sm === idx) break;
          [heap[idx], heap[sm]] = [heap[sm], heap[idx]];
          idx = sm;
        }
      }
      return top;
    };

    let iters = 0;
    const maxIters = routeTaggedOnly ? 16000 : 24000;
    while (heap.length > 0 && iters < maxIters) {
      iters++;
      const cur = popHeap();
      if (cur.id === goalId) break;
      if (closed.has(cur.id)) continue;
      closed.add(cur.id);

      const curG = gScore.get(cur.id) ?? Infinity;
      if (curG > maxDistBudget) continue;

      const prevStep = prev.get(cur.id);
      const node = nodes[cur.id];
      for (const edge of node.edges) {
        if (closed.has(edge.to)) continue;
        const matchesRoute = edge.routeIds.has(normRouteId);
        if (routeTaggedOnly && !matchesRoute) continue;

        // Strongly lock onto rails explicitly tagged with this routeId from MAGIC connectedNodes
        let weight = routeTaggedOnly
          ? 1.0
          : matchesRoute
          ? 0.08
          : edge.routeIds.size === 0
          ? 1.0
          : 5.5;

        // Enforce rail switch heading continuity (trains cannot execute sharp reverse switches mid-track!)
        let turnPenalty = 0;
        if (prevStep) {
          const dot =
            prevStep.edge.endDirX * edge.startDirX + prevStep.edge.endDirZ * edge.startDirZ;
          if (dot < -0.35) {
            turnPenalty = 240;
            weight *= 2.5;
          } else if (dot < 0.25) {
            turnPenalty = 24;
          }
        }

        const nextG = curG + edge.length * weight + turnPenalty;
        if (nextG < (gScore.get(edge.to) ?? Infinity)) {
          gScore.set(edge.to, nextG);
          prev.set(edge.to, { fromId: cur.id, edge });
          const h = Math.hypot(goal.x - nodes[edge.to].x, goal.z - nodes[edge.to].z) * hScale;
          pushHeap({ id: edge.to, f: nextG + h });
        }
      }
    }

    if (!prev.has(goalId)) return null;

    const chainEdges: RailEdge[] = [];
    let cur: number | undefined = goalId;
    while (cur !== undefined && cur !== startId) {
      const step = prev.get(cur);
      if (!step) break;
      chainEdges.push(step.edge);
      cur = step.fromId;
    }
    chainEdges.reverse();

    const pts3D: WorldPoint3D[] = [];
    for (const edge of chainEdges) {
      for (const pt of edge.points3D) {
        const last = pts3D[pts3D.length - 1];
        // Preserve near block-for-block resolution (0.6 blocks) from MAGIC curvePoints
        if (!last || Math.hypot(pt.x - last.x, pt.z - last.z) >= 0.6 || Math.abs(pt.y - last.y) >= 0.4) {
          pts3D.push({
            x: Math.round(pt.x * 10) / 10,
            y: Math.round(pt.y * 10) / 10,
            z: Math.round(pt.z * 10) / 10,
          });
        }
      }
    }

    return { pts3D, edgeCount: chainEdges.length };
  };

  let routesTracedFromMagicRails = 0;
  let routesSmoothedFromMagic3D = 0;

  const tracedRoutes = routes.map((route) => {
    if (route.stops.length < 2) return route;
    const normRouteId = normalizeMagicId(route.id);
    const hasTaggedRails = (routeNodeSet.get(normRouteId)?.size ?? 0) >= 2;

    const stitched3D: WorldPoint3D[] = [];
    let magicSegmentsUsed = 0;

    for (let i = 0; i < route.stops.length - 1; i++) {
      const a = route.stops[i];
      const b = route.stops[i + 1];
      const ay = Number.isFinite(a.y) ? a.y : SERVER_GROUND_Y;
      const by = Number.isFinite(b.y) ? b.y : SERVER_GROUND_Y;
      const directDist = Math.hypot(b.x - a.x, b.z - a.z);

      if (i === 0) stitched3D.push({ x: a.x, y: ay, z: a.z });

      const startNode = findClosestRailNode(a.x, ay, a.z, normRouteId, 140);
      const goalNode = findClosestRailNode(b.x, by, b.z, normRouteId, 140);

      let segmentTraced = false;
      if (startNode !== null && goalNode !== null) {
        // Stage 1: Exact route-tagged subgraph A* (100% locked to this route's MAGIC rails!)
        let res = hasTaggedRails
          ? traceRailSegmentAStar(
              startNode,
              goalNode,
              normRouteId,
              Math.max(1200, directDist * 4.5),
              true
            )
          : null;

        // Stage 2: Full-network A* fallback (bridges any untagged switch/platform rail)
        if (!res) {
          res = traceRailSegmentAStar(
            startNode,
            goalNode,
            normRouteId,
            Math.max(900, directDist * 3.8),
            false
          );
        }

        if (res && res.pts3D.length >= 2) {
          for (const pt of res.pts3D) {
            const last = stitched3D[stitched3D.length - 1];
            if (!last || Math.hypot(pt.x - last.x, pt.z - last.z) >= 0.65) {
              stitched3D.push(pt);
            }
          }
          magicSegmentsUsed += Math.max(1, res.edgeCount);
          segmentTraced = true;
        }
      }

      if (!segmentTraced) {
        const last = stitched3D[stitched3D.length - 1];
        if (!last || Math.hypot(b.x - last.x, b.z - last.z) > 2) {
          stitched3D.push({ x: b.x, y: by, z: b.z });
        }
      } else {
        const last = stitched3D[stitched3D.length - 1];
        if (!last || Math.hypot(b.x - last.x, b.z - last.z) > 14) {
          stitched3D.push({ x: b.x, y: by, z: b.z });
        }
      }
    }

    const cleaned3D = removePathVortices3D(stitched3D, { minPointGap: 0.65 });
    const final3D =
      magicSegmentsUsed > 0
        ? smoothMagicBlockExact3D(cleaned3D, 0.35)
        : smoothMagic3DPath(cleaned3D, 3);

    if (magicSegmentsUsed > 0) {
      routesTracedFromMagicRails++;
    } else {
      routesSmoothedFromMagic3D++;
    }

    return {
      ...route,
      tracedPath: final3D.map((p): WorldPoint => ({ x: p.x, z: p.z })),
      tracedPath3D: final3D,
      magicSmoothed: true,
      magicTraced: magicSegmentsUsed > 0,
      magicRailSegments: magicSegmentsUsed,
      snappedToStreets: false,
      corridorOffset: 0,
    };
  });

  const connectedRoutes = connectBidirectionalRouteTermini(
    tracedRoutes,
    (fromPt, toPt, routeId, maxBudget) => {
      const normId = normalizeMagicId(routeId);
      const startNode = findClosestRailNode(fromPt.x, fromPt.y, fromPt.z, normId, 90);
      const goalNode = findClosestRailNode(toPt.x, toPt.y, toPt.z, normId, 90);
      if (startNode === null || goalNode === null || startNode === goalNode) return null;
      const res = traceRailSegmentAStar(startNode, goalNode, normId, maxBudget);
      return res && res.pts3D.length >= 2 ? res.pts3D : null;
    }
  );

  return {
    routes: connectedRoutes,
    railsLoaded: rails.length,
    routesTracedFromMagicRails,
    routesSmoothedFromMagic3D,
    totalRoutes: routes.length,
    liveVehiclesCount,
  };
}

function getRoutePath3D(route: MtrRoute): WorldPoint3D[] {
  if (route.tracedPath3D && route.tracedPath3D.length >= 2) {
    return route.tracedPath3D;
  }
  if (route.tracedPath && route.tracedPath.length >= 2) {
    const baseY = route.stops[0]?.y ?? SERVER_GROUND_Y;
    return route.tracedPath.map((p) => ({ x: p.x, y: baseY, z: p.z }));
  }
  return route.stops.map((s) => ({
    x: s.x,
    y: Number.isFinite(s.y) ? s.y : SERVER_GROUND_Y,
    z: s.z,
  }));
}

function polylineLength2D(pts: WorldPoint3D[]): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) {
    sum += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  return sum;
}

function getLineGroupKey(route: MtrRoute): string {
  const num = route.number?.trim().toLowerCase();
  if (num && num !== '•') {
    return `${route.kind}|${num}`;
  }
  return `${route.kind}|${(route.shortName || route.name).trim().toLowerCase()}`;
}

/**
 * Connects broken depot / turnaround gaps where the terminus of one direction
 * sits right next to the start of its paired reverse direction (e.g. Т5 at Вакса depot,
 * Т2, Т12, Т7, Тр5, Автобус 52/60/61/62), and closes ring/circular lines whose end
 * approaches their start.
 *
 * Preserves all original stops, schedules, and durations — only extends the visual/traced
 * 3D geometry smoothly across the terminal loop.
 */
export function connectBidirectionalRouteTermini(
  routes: MtrRoute[],
  railSegmentTracer?: (
    from: WorldPoint3D,
    to: WorldPoint3D,
    routeId: string,
    maxBudget: number
  ) => WorldPoint3D[] | null,
  maxTerminusGapBlocks = 360
): MtrRoute[] {
  if (routes.length === 0) return routes;

  const paths = routes.map(getRoutePath3D);
  const groups = new Map<string, number[]>();
  routes.forEach((rt, idx) => {
    if (rt.stops.length < 2 || paths[idx].length < 2) return;
    const key = getLineGroupKey(rt);
    const list = groups.get(key);
    if (list) list.push(idx);
    else groups.set(key, [idx]);
  });

  const appendConnector = (
    base: WorldPoint3D[],
    connector: WorldPoint3D[],
    targetEnd: WorldPoint3D
  ): WorldPoint3D[] => {
    const out = [...base];
    for (const pt of connector) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.z - last.z) > 1.5) {
        out.push(pt);
      }
    }
    const last = out[out.length - 1];
    if (!last || Math.hypot(targetEnd.x - last.x, targetEnd.z - last.z) > 2) {
      out.push(targetEnd);
    }
    return out;
  };

  return routes.map((route, idx) => {
    const pathA = paths[idx];
    if (route.stops.length < 2 || pathA.length < 2) return route;

    const aFirst = pathA[0];
    const aLast = pathA[pathA.length - 1];
    const routeSpan = Math.hypot(aLast.x - aFirst.x, aLast.z - aFirst.z);
    const totalLen = polylineLength2D(pathA);

    // 1. Ring / circular route whose end approaches its own start (e.g. кольцевой автобус К)
    const selfGap = routeSpan;
    const looksCircular =
      route.circular ||
      /кольц/i.test(route.name) ||
      (route.stops.length >= 6 && totalLen > 1200 && selfGap < totalLen * 0.16);

    if (looksCircular && selfGap > 4 && selfGap <= maxTerminusGapBlocks) {
      const railPts =
        railSegmentTracer?.(aLast, aFirst, route.id, Math.max(260, selfGap * 2.4)) ?? null;
      const connector =
        railPts && railPts.length >= 2
          ? railPts.slice(1)
          : buildTurnaroundConnector3D(pathA, pathA);
      if (connector.length > 0) {
        const merged3D = appendConnector(pathA, connector, aFirst);
        return {
          ...route,
          tracedPath: merged3D.map((p): WorldPoint => ({ x: p.x, z: p.z })),
          tracedPath3D: merged3D,
        };
      }
    }

    // 2. Paired opposite-direction route of the same line (depot / terminal turnaround loop)
    if (routeSpan < 160) return route;
    const peers = groups.get(getLineGroupKey(route)) ?? [];
    if (peers.length < 2) return route;

    let bestPartnerIdx = -1;
    let bestScore = Infinity;

    for (const pIdx of peers) {
      if (pIdx === idx) continue;
      const partner = routes[pIdx];
      const pathB = paths[pIdx];
      if (partner.stops.length < 2 || pathB.length < 2) continue;

      const bFirst = pathB[0];
      const bLast = pathB[pathB.length - 1];

      const gapEndToStart = Math.hypot(aLast.x - bFirst.x, aLast.z - bFirst.z);
      if (gapEndToStart <= 4 || gapEndToStart > maxTerminusGapBlocks) continue;
      if (gapEndToStart > routeSpan * 0.45) continue;

      const gapBackEndToStart = Math.hypot(bLast.x - aFirst.x, bLast.z - aFirst.z);
      const oppDirDist = gapEndToStart + gapBackEndToStart;
      const sameDirDist =
        Math.hypot(aFirst.x - bFirst.x, aFirst.z - bFirst.z) +
        Math.hypot(aLast.x - bLast.x, aLast.z - bLast.z);

      // Must genuinely be an opposite-direction return trip (not a parallel same-direction variant)
      if (oppDirDist >= sameDirDist * 0.72) continue;

      // Prefer the partner that matches both termini most tightly
      const score = gapEndToStart + gapBackEndToStart * 0.35;
      if (score < bestScore) {
        bestScore = score;
        bestPartnerIdx = pIdx;
      }
    }

    if (bestPartnerIdx === -1) return route;

    const pathB = paths[bestPartnerIdx];
    const bFirst = pathB[0];
    const gap = Math.hypot(aLast.x - bFirst.x, aLast.z - bFirst.z);

    const railPts =
      railSegmentTracer?.(aLast, bFirst, route.id, Math.max(260, gap * 2.5)) ?? null;
    const connector =
      railPts && railPts.length >= 2
        ? railPts.slice(1)
        : buildTurnaroundConnector3D(pathA, pathB);

    if (connector.length === 0) return route;

    const merged3D = appendConnector(pathA, connector, bFirst);
    return {
      ...route,
      tracedPath: merged3D.map((p): WorldPoint => ({ x: p.x, z: p.z })),
      tracedPath3D: merged3D,
    };
  });
}

/**
 * Detects outdated, sparse stop-to-stop route overrides saved before full
 * MAGIC / core-rails tracks were available so they never mask exact server geometry.
 * Legitimate manual edits to dense real tracks are preserved.
 */
export function isStaleCoarseRouteOverride(
  overridePoints: readonly WorldPoint[],
  route: Pick<MtrRoute, 'magicTraced' | 'tracedPath' | 'stops'>
): boolean {
  if (!route.magicTraced || !route.tracedPath || route.tracedPath.length < 2) {
    return false;
  }
  const ovLen = overridePoints.length;
  const stopsLen = route.stops.length;
  const realLen = route.tracedPath.length;
  if (ovLen > stopsLen + 4) {
    return false;
  }
  return realLen >= Math.max(Math.ceil(ovLen * 1.6), Math.ceil(stopsLen * 1.5));
}
