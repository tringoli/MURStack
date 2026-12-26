import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compactCoreRailsPayload,
  compactLivemapLines,
  parseCoreRailsTextPreservingIds,
  reconcileRoutesWithCoreRails,
  recoverMissingMagicLines,
  type MagicRouteCandidate,
  type MagicStopCoord,
} from '../src/utils/magicRailGraph.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const MTR_STATIONS_URL = 'https://map.murs-mc.ru/mtr/api/map/stations-and-routes?dimension=0';
const MTR_DEPARTURES_URL = 'https://map.murs-mc.ru/mtr/api/map/departures';
const MTR_JME_CONFIG_URL = 'https://map.murs-mc.ru/mtr/api/map/jme-config?dimension=0';
const MAGIC_HOSTS = ['http://murs-mc.ru:8088', 'http://map.murs-mc.ru:8088'];

const STATIONS_FILE = path.join(DATA_DIR, 'mtr-stations-and-routes.json');
const DEPARTURES_FILE = path.join(DATA_DIR, 'mtr-departures.json');
const MAGIC_FILE = path.join(DATA_DIR, 'magic-tracks.json');

function normRouteKey(raw: string): string {
  return raw.trim().toUpperCase().replace(/^0+/, '') || '0';
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 15_000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'MURS-Maps-Snapshot/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = 30_000): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'MURS-Maps-Snapshot/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function buildSrRouteCandidates(srPayload: unknown): {
  candidates: MagicRouteCandidate[];
  stopsByRouteId: Map<string, MagicStopCoord[]>;
} {
  const rawRoutes = (srPayload as { data?: { routes?: unknown[] } })?.data?.routes;
  const candidates: MagicRouteCandidate[] = [];
  const stopsByRouteId = new Map<string, MagicStopCoord[]>();
  if (!Array.isArray(rawRoutes)) return { candidates, stopsByRouteId };

  for (const r of rawRoutes) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id || rec.hidden) continue;
    const rawStations = Array.isArray(rec.stations) ? rec.stations : [];
    const stops: MagicStopCoord[] = [];
    for (const s of rawStations) {
      if (!s || typeof s !== 'object') continue;
      const sr = s as Record<string, unknown>;
      const x = Number(sr.x);
      const z = Number(sr.z);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        stops.push({
          x,
          y: Number.isFinite(Number(sr.y)) ? Number(sr.y) : undefined,
          z,
        });
      }
    }
    if (stops.length >= 2) {
      stopsByRouteId.set(normRouteKey(id), stops);
    }
    candidates.push({
      id,
      name: typeof rec.name === 'string' ? rec.name : undefined,
      number: rec.number !== undefined ? String(rec.number) : undefined,
      color: typeof rec.color === 'number' ? rec.color : undefined,
      circular: Boolean(rec.circular),
      stops,
    });
  }
  return { candidates, stopsByRouteId };
}

function readExistingJson<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): number {
  const json = JSON.stringify(data);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, json, 'utf-8');
  fs.renameSync(tmpPath, filePath);
  return Buffer.byteLength(json, 'utf-8');
}

async function fetchFirstMagicJson<T>(suffix: string, timeoutMs: number): Promise<{ url: string; json: T } | null> {
  for (const host of MAGIC_HOSTS) {
    const url = `${host}${suffix}`;
    try {
      const json = await fetchJsonWithTimeout<T>(url, timeoutMs);
      return { url, json };
    } catch {
      // try next host
    }
  }
  return null;
}

async function fetchFirstMagicText(suffix: string, timeoutMs: number): Promise<string | null> {
  for (const host of MAGIC_HOSTS) {
    try {
      const text = await fetchTextWithTimeout(`${host}${suffix}`, timeoutMs);
      if (text && text.length >= 100) return text;
    } catch {
      // try next host
    }
  }
  return null;
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const nowIso = new Date().toISOString();

  const [srRes, depRes, jmeConfigRes, linesHit, railRoutesHit, areaHit, coreRailsText] =
    await Promise.all([
      fetchJsonWithTimeout<{ data?: { stations?: unknown[]; routes?: unknown[] } }>(
        MTR_STATIONS_URL,
        12_000
      ).catch((err) => {
        console.warn('[snapshot] MTR stations-and-routes unavailable:', err instanceof Error ? err.message : err);
        return null;
      }),
      fetchJsonWithTimeout<unknown>(MTR_DEPARTURES_URL, 10_000).catch((err) => {
        console.warn('[snapshot] MTR departures unavailable:', err instanceof Error ? err.message : err);
        return null;
      }),
      fetchJsonWithTimeout<{ data?: { config?: unknown } }>(MTR_JME_CONFIG_URL, 6_000)
        .then((cfg) => cfg?.data?.config ?? null)
        .catch(() => null),
      fetchFirstMagicJson<{ lines?: unknown[]; stations?: unknown[] }>('/api/livemap/lines', 18_000),
      fetchFirstMagicJson<{ rails?: Record<string, string[]> }>('/api/rail-routes', 15_000),
      fetchFirstMagicJson<{ ids?: string[] }>(
        '/api/rail-tiles/area?x1=-50000&z1=-60000&x2=65000&z2=35000',
        15_000
      ),
      fetchFirstMagicText('/api/rails?mode=core-rails', 30_000),
    ]);

  let srPayload: { data?: { stations?: unknown[]; routes?: unknown[] } } | null = srRes;
  if (
    srRes &&
    Array.isArray(srRes.data?.stations) &&
    srRes.data.stations.length >= 10 &&
    Array.isArray(srRes.data?.routes) &&
    srRes.data.routes.length >= 5
  ) {
    const bytes = writeJsonAtomic(STATIONS_FILE, {
      source: 'static-snapshot',
      updatedAt: nowIso,
      payload: srRes,
    });
    console.log(
      `[snapshot] Wrote data/mtr-stations-and-routes.json (${srRes.data.stations.length} stations, ${srRes.data.routes.length} routes, ${bytes} bytes)`
    );
  } else {
    const existing = readExistingJson<{ payload?: { data?: { stations?: unknown[]; routes?: unknown[] } } }>(
      STATIONS_FILE
    );
    if (existing?.payload?.data?.stations?.length) {
      srPayload = existing.payload;
      console.log('[snapshot] Kept existing data/mtr-stations-and-routes.json');
    } else {
      console.warn('[snapshot] No valid MTR stations-and-routes snapshot available.');
    }
  }

  if (depRes && typeof depRes === 'object') {
    const bytes = writeJsonAtomic(DEPARTURES_FILE, {
      source: 'static-snapshot',
      updatedAt: nowIso,
      payload: depRes,
    });
    console.log(`[snapshot] Wrote data/mtr-departures.json (${bytes} bytes)`);
  } else if (fs.existsSync(DEPARTURES_FILE)) {
    console.log('[snapshot] Kept existing data/mtr-departures.json');
  }

  const rawLines = Array.isArray(linesHit?.json?.lines) ? linesHit.json.lines : [];
  const railRoutesMap =
    railRoutesHit?.json?.rails && typeof railRoutesHit.json.rails === 'object'
      ? railRoutesHit.json.rails
      : {};
  const worldRailIds = Array.isArray(areaHit?.json?.ids) ? areaHit.json.ids : [];
  const coreRailsCompact = coreRailsText
    ? (() => {
        try {
          const parsed = parseCoreRailsTextPreservingIds(coreRailsText);
          const compact = compactCoreRailsPayload(parsed, 0.85);
          return compact.rails.length > 0 && compact.routes.length > 0 ? compact : null;
        } catch (err) {
          console.warn('[snapshot] Failed to parse core-rails:', err instanceof Error ? err.message : err);
          return null;
        }
      })()
    : null;

  if (
    rawLines.length > 0 ||
    coreRailsCompact ||
    Object.keys(railRoutesMap).length > 0 ||
    worldRailIds.length > 0
  ) {
    const { candidates: routeCandidates, stopsByRouteId } = buildSrRouteCandidates(srPayload);
    const livemapLines =
      rawLines.length > 0 ? compactLivemapLines(rawLines, stopsByRouteId, 1.2) : [];

    const reconciled = coreRailsCompact
      ? reconcileRoutesWithCoreRails(
          livemapLines,
          coreRailsCompact,
          routeCandidates,
          railRoutesMap,
          worldRailIds
        )
      : {
          ...recoverMissingMagicLines(livemapLines, routeCandidates, railRoutesMap, worldRailIds),
          coreRailsReconciled: 0,
          totalCurvedRails: 0,
          missingRouteIds: [] as string[],
        };

    if (reconciled.lines.length >= 10) {
      const magicSnapshot = {
        source: 'magic-rails-live',
        payload: {
          mode: 'magic-rails-live',
          magicVersion: '1.7.1',
          endpoint: linesHit?.url ?? 'http://murs-mc.ru:8088/api/livemap/lines',
          lines: reconciled.lines,
          rails: [],
          // Intentionally omit stale vehicle coordinates in static snapshots so schedule-synced
          // MTR departures animate smoothly without frozen ghost markers.
          vehicles: [],
          jmeConfig: jmeConfigRes,
          stats: {
            livemapMatched: livemapLines.length,
            coreRailsReconciled: reconciled.coreRailsReconciled,
            railRoutesRecovered: reconciled.railRoutesRecovered,
            graphTraced: reconciled.graphTraced,
            totalLines: reconciled.lines.length,
            totalVehicles: 0,
            totalCurvedRails: reconciled.totalCurvedRails,
            totalPhysicalRails: reconciled.totalPhysicalRails,
            missingCoreRailRoutes: reconciled.missingRouteIds.length,
          },
          updatedAt: nowIso,
        },
      };
      const bytes = writeJsonAtomic(MAGIC_FILE, magicSnapshot);
      console.log(
        `[snapshot] Wrote data/magic-tracks.json (${reconciled.lines.length} lines, coreRailsReconciled=${reconciled.coreRailsReconciled}, graphTraced=${reconciled.graphTraced}, ${bytes} bytes)`
      );
    } else {
      console.warn(`[snapshot] Too few reconciled lines (${reconciled.lines.length}); keeping existing snapshot.`);
    }
  } else if (fs.existsSync(MAGIC_FILE)) {
    console.log('[snapshot] MAGIC upstream unavailable; kept existing data/magic-tracks.json');
  } else {
    console.warn('[snapshot] No MAGIC tracks snapshot available.');
  }

  const hasStations = fs.existsSync(STATIONS_FILE);
  const hasMagic = fs.existsSync(MAGIC_FILE);
  if (!hasStations && !hasMagic) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[snapshot] Unexpected error:', err);
  process.exitCode = 1;
});
