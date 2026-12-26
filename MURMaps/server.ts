import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  compactCoreRailsPayload,
  compactLivemapLines,
  parseCoreRailsTextPreservingIds,
  reconcileRoutesWithCoreRails,
  recoverMissingMagicLines,
  type CompactCoreRailsData,
  type MagicRouteCandidate,
  type MagicStopCoord,
} from './src/utils/magicRailGraph.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isBundledDist = path.basename(__dirname) === 'dist';
const APP_ROOT = isBundledDist ? path.resolve(__dirname, '..') : __dirname;

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production' || isBundledDist;

const MTR_STATIONS_URL = 'https://map.murs-mc.ru/mtr/api/map/stations-and-routes';
const MTR_DEPARTURES_URL = 'https://map.murs-mc.ru/mtr/api/map/departures';
const BLUEMAP_SETTINGS_URL = 'https://bluemap.murs-mc.ru/maps/world/settings.json';

const DATA_DIR = path.resolve(APP_ROOT, 'data');
const EDITS_FILE = path.join(DATA_DIR, 'murs-edits.json');

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

let stationsCache: CacheEntry<unknown> | null = null;
let departuresCache: CacheEntry<unknown> | null = null;
let bluemapCache: CacheEntry<unknown> | null = null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readEditsFile() {
  ensureDataDir();
  const emptyPayload = {
    buildings: [],
    deletedBuildingIds: [],
    streets: [],
    deletedStreetIds: [],
    landFeatures: [],
    deletedLandIds: [],
    pois: [],
    deletedPoiIds: [],
    stationOverrides: {},
    routeOverrides: {},
    updatedAt: new Date().toISOString(),
  };
  if (!fs.existsSync(EDITS_FILE)) {
    return emptyPayload;
  }
  try {
    const raw = fs.readFileSync(EDITS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      ...emptyPayload,
      ...parsed,
      buildings: Array.isArray(parsed?.buildings) ? parsed.buildings : [],
      deletedBuildingIds: Array.isArray(parsed?.deletedBuildingIds) ? parsed.deletedBuildingIds : [],
      streets: Array.isArray(parsed?.streets) ? parsed.streets : [],
      deletedStreetIds: Array.isArray(parsed?.deletedStreetIds) ? parsed.deletedStreetIds : [],
      landFeatures: Array.isArray(parsed?.landFeatures) ? parsed.landFeatures : [],
      deletedLandIds: Array.isArray(parsed?.deletedLandIds) ? parsed.deletedLandIds : [],
      pois: Array.isArray(parsed?.pois) ? parsed.pois : [],
      deletedPoiIds: Array.isArray(parsed?.deletedPoiIds) ? parsed.deletedPoiIds : [],
      stationOverrides:
        parsed?.stationOverrides && typeof parsed.stationOverrides === 'object'
          ? parsed.stationOverrides
          : {},
      routeOverrides:
        parsed?.routeOverrides && typeof parsed.routeOverrides === 'object'
          ? parsed.routeOverrides
          : {},
    };
  } catch {
    return emptyPayload;
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'MURS-Maps-Navigator/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = 25_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'MURS-Maps-Navigator/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '64mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'murmaps',
      mode: isProduction ? 'production' : 'development',
    });
  });

  app.get('/api/mtr/stations-and-routes', async (_req, res) => {
    const now = Date.now();
    if (stationsCache && now - stationsCache.fetchedAt < 60_000) {
      res.json({ source: 'live-cache', payload: stationsCache.data });
      return;
    }
    try {
      const data = await fetchJsonWithTimeout(MTR_STATIONS_URL, 6000);
      stationsCache = { data, fetchedAt: now };
      res.json({ source: 'live', payload: data });
    } catch (err) {
      if (stationsCache) {
        res.json({ source: 'stale-cache', payload: stationsCache.data });
        return;
      }
      res.status(200).json({
        source: 'fallback',
        error: err instanceof Error ? err.message : 'Upstream unavailable',
        payload: null,
      });
    }
  });

  app.get('/api/mtr/departures', async (_req, res) => {
    const now = Date.now();
    if (departuresCache && now - departuresCache.fetchedAt < 15_000) {
      res.json({ source: 'live-cache', payload: departuresCache.data });
      return;
    }
    try {
      const data = await fetchJsonWithTimeout(MTR_DEPARTURES_URL, 5000);
      departuresCache = { data, fetchedAt: now };
      res.json({ source: 'live', payload: data });
    } catch (err) {
      if (departuresCache) {
        res.json({ source: 'stale-cache', payload: departuresCache.data });
        return;
      }
      res.status(200).json({
        source: 'fallback',
        error: err instanceof Error ? err.message : 'Upstream unavailable',
        payload: null,
      });
    }
  });

  app.get('/api/bluemap/settings', async (_req, res) => {
    const now = Date.now();
    if (bluemapCache && now - bluemapCache.fetchedAt < 300_000) {
      res.json({ source: 'live-cache', payload: bluemapCache.data });
      return;
    }
    try {
      const data = await fetchJsonWithTimeout(BLUEMAP_SETTINGS_URL, 5000);
      bluemapCache = { data, fetchedAt: now };
      res.json({ source: 'live', payload: data });
    } catch {
      res.json({
        source: 'fallback',
        payload: { name: 'world (overworld)', startPos: [9215, -1] },
      });
    }
  });

  const tileCache = new Map<string, { buf: Buffer; fetchedAt: number }>();

  const serveBlueMapTile = async (
    lod: number,
    tx: number,
    tz: number,
    res: express.Response
  ) => {
    if (
      ![1, 2, 3].includes(lod) ||
      !Number.isFinite(tx) ||
      !Number.isFinite(tz) ||
      Math.abs(tx) > 500 ||
      Math.abs(tz) > 500
    ) {
      res.status(400).json({ error: 'Invalid tile coordinates or LOD' });
      return;
    }

    const key = `lod${lod}_${tx}_${tz}`;
    const cached = tileCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < 600_000) {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(cached.buf);
      return;
    }

    const tileUrl = `https://bluemap.murs-mc.ru/maps/world/tiles/${lod}/x${tx}/z${tz}.png`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const upstream = await fetch(tileUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'MURS-Maps-Navigator/1.0' },
      });
      if (!upstream.ok) {
        res.status(404).json({ error: 'Tile not found' });
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (tileCache.size > 180) {
        const firstKey = tileCache.keys().next().value;
        if (firstKey) tileCache.delete(firstKey);
      }
      tileCache.set(key, { buf, fetchedAt: Date.now() });
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'Upstream BlueMap tile unavailable' });
    } finally {
      clearTimeout(timer);
    }
  };

  app.get('/api/bluemap/tile/:tx/:tz', async (req, res) => {
    const tx = Number.parseInt(req.params.tx, 10);
    const tz = Number.parseInt(req.params.tz, 10);
    await serveBlueMapTile(1, tx, tz, res);
  });

  app.get('/api/bluemap/tile/:lod/:tx/:tz', async (req, res) => {
    const lod = Number.parseInt(req.params.lod, 10);
    const tx = Number.parseInt(req.params.tx, 10);
    const tz = Number.parseInt(req.params.tz, 10);
    await serveBlueMapTile(lod, tx, tz, res);
  });

  // MAGIC API 1.7.1 (http://murs-mc.ru:8088/) live route polylines & real-time vehicles proxy
  const MAGIC_BASE_URL = (process.env.MAGIC_API_URL?.trim() || 'http://murs-mc.ru:8088').replace(/\/$/, '');
  let magicTracksCache: CacheEntry<unknown> | null = null;
  let magicVehiclesCache: CacheEntry<unknown> | null = null;
  let magicRailRoutesCache: CacheEntry<Record<string, string[]>> | null = null;
  let magicWorldRailsCache: CacheEntry<string[]> | null = null;
  let magicCoreRailsCache: CacheEntry<CompactCoreRailsData> | null = null;

  const isAllowedMagicUrl = (rawUrl: string): boolean => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      return host === 'murs-mc.ru' || host.endsWith('.murs-mc.ru');
    } catch {
      return false;
    }
  };

  const normRouteKey = (id: string): string => id.trim().toUpperCase().replace(/^0+/, '') || '0';

  const normalizeMagicVehiclesForProxy = (rawVehicles: unknown[]): unknown[] => {
    const out: unknown[] = [];
    for (const v of rawVehicles) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      const routeId = typeof rec.routeId === 'string' ? rec.routeId : '';
      // Skip idle depot vehicles with zero routeId
      if (routeId && /^0+$/.test(routeId)) continue;
      out.push({
        id: rec.id,
        routeId: rec.routeId,
        lineName: rec.lineName,
        lineNumber: rec.lineNumber,
        lineColor: rec.lineColor,
        destination: rec.destination,
        nextStation: rec.nextStation,
        speed: rec.speed,
        speedLimitKmh: rec.speedLimitKmh,
        bearing: rec.bearing,
        position: rec.position,
        cars: Array.isArray(rec.cars) ? rec.cars.slice(0, 6) : undefined,
        track: Array.isArray(rec.track) ? rec.track.slice(0, 4) : undefined,
      });
    }
    return out;
  };

  const buildMagicCandidates = (rawCustomUrl: string, paths: string[]): string[] => {
    const customCandidates: string[] = [];
    const customBase = rawCustomUrl.replace(/\/$/, '');
    for (const base of [customBase, MAGIC_BASE_URL]) {
      if (base && isAllowedMagicUrl(base)) {
        if (base.includes('/api/')) {
          customCandidates.push(base);
        } else {
          for (const p of paths) {
            customCandidates.push(`${base}${p}`);
          }
        }
      }
    }
    const defaults: string[] = [];
    for (const h of ['http://murs-mc.ru:8088', 'http://map.murs-mc.ru:8088']) {
      for (const p of paths) {
        defaults.push(`${h}${p}`);
      }
    }
    return [...customCandidates, ...defaults].filter(
      (u, idx, arr) => isAllowedMagicUrl(u) && arr.indexOf(u) === idx
    );
  };

  const buildSrRouteCandidates = (srPayload: unknown): {
    candidates: MagicRouteCandidate[];
    stopsByRouteId: Map<string, MagicStopCoord[]>;
  } => {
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
  };

  app.get('/api/magic/tracks', async (req, res) => {
    const forceRefresh = req.query.refresh === '1';
    const rawCustomUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const now = Date.now();
    if (!forceRefresh && !rawCustomUrl && magicTracksCache && now - magicTracksCache.fetchedAt < 120_000) {
      res.json({ source: 'magic-cache', payload: magicTracksCache.data });
      return;
    }

    const lineCandidates = buildMagicCandidates(rawCustomUrl, ['/api/livemap/lines']);
    const vehCandidates = buildMagicCandidates(rawCustomUrl, ['/api/rails?mode=core-vehicles']);
    const railRouteCandidates = buildMagicCandidates(rawCustomUrl, ['/api/rail-routes']);
    const areaCandidates = buildMagicCandidates(rawCustomUrl, [
      '/api/rail-tiles/area?x1=-50000&z1=-60000&x2=65000&z2=35000',
    ]);

    const fetchRawLines = async () => {
      for (const url of lineCandidates) {
        try {
          const json = (await fetchJsonWithTimeout(url, 15_000)) as {
            lines?: unknown[];
            stations?: unknown[];
          };
          if (Array.isArray(json?.lines) && json.lines.length > 0) {
            return {
              url,
              rawLines: json.lines,
              stationsCount: Array.isArray(json.stations) ? json.stations.length : 0,
            };
          }
        } catch {
          // try next candidate
        }
      }
      return null;
    };

    const fetchVehicles = async () => {
      for (const url of vehCandidates) {
        try {
          const json = (await fetchJsonWithTimeout(url, 8_000)) as {
            vehicles?: unknown[];
          };
          if (Array.isArray(json?.vehicles)) {
            return {
              url,
              vehicles: normalizeMagicVehiclesForProxy(json.vehicles),
            };
          }
        } catch {
          // try next candidate
        }
      }
      return null;
    };

    const fetchRailRoutesMap = async (): Promise<Record<string, string[]>> => {
      if (!forceRefresh && !rawCustomUrl && magicRailRoutesCache && now - magicRailRoutesCache.fetchedAt < 300_000) {
        return magicRailRoutesCache.data;
      }
      for (const url of railRouteCandidates) {
        try {
          const json = (await fetchJsonWithTimeout(url, 12_000)) as {
            rails?: Record<string, string[]>;
          };
          if (json?.rails && typeof json.rails === 'object') {
            magicRailRoutesCache = { data: json.rails, fetchedAt: now };
            return json.rails;
          }
        } catch {
          // try next candidate
        }
      }
      return magicRailRoutesCache?.data ?? {};
    };

    const fetchWorldRailIds = async (): Promise<string[]> => {
      if (!forceRefresh && !rawCustomUrl && magicWorldRailsCache && now - magicWorldRailsCache.fetchedAt < 600_000) {
        return magicWorldRailsCache.data;
      }
      for (const url of areaCandidates) {
        try {
          const json = (await fetchJsonWithTimeout(url, 12_000)) as {
            ids?: string[];
          };
          if (Array.isArray(json?.ids) && json.ids.length > 0) {
            magicWorldRailsCache = { data: json.ids, fetchedAt: now };
            return json.ids;
          }
        } catch {
          // try next candidate
        }
      }
      return magicWorldRailsCache?.data ?? [];
    };

    const coreRailsCandidates = buildMagicCandidates(rawCustomUrl, [
      '/api/rails?mode=core-rails',
    ]);

    const fetchCoreRailsCompact = async (): Promise<CompactCoreRailsData | null> => {
      if (
        !forceRefresh &&
        !rawCustomUrl &&
        magicCoreRailsCache &&
        now - magicCoreRailsCache.fetchedAt < 600_000
      ) {
        return magicCoreRailsCache.data;
      }
      for (const url of coreRailsCandidates) {
        try {
          const rawText = await fetchTextWithTimeout(url, 25_000);
          if (!rawText || rawText.length < 100) continue;
          const parsed = parseCoreRailsTextPreservingIds(rawText);
          const compact = compactCoreRailsPayload(parsed, 0.85);
          if (compact.rails.length > 0 && compact.routes.length > 0) {
            magicCoreRailsCache = { data: compact, fetchedAt: now };
            return compact;
          }
        } catch {
          // try next candidate or fall back to cached / Tier 2-3 recovery
        }
      }
      return magicCoreRailsCache?.data ?? null;
    };

    const fetchStationsAndRoutes = async () => {
      if (!forceRefresh && stationsCache && now - stationsCache.fetchedAt < 60_000) {
        return stationsCache.data;
      }
      try {
        const data = await fetchJsonWithTimeout(`${MTR_STATIONS_URL}?dimension=0`, 6_500);
        stationsCache = { data, fetchedAt: now };
        return data;
      } catch {
        return stationsCache?.data ?? null;
      }
    };

    const [linesHit, vehiclesHit, railRoutesMap, worldRailIds, coreRailsCompact, srData, jmeConfig] =
      await Promise.all([
        fetchRawLines(),
        fetchVehicles(),
        fetchRailRoutesMap(),
        fetchWorldRailIds(),
        fetchCoreRailsCompact(),
        fetchStationsAndRoutes(),
        fetchJsonWithTimeout('https://map.murs-mc.ru/mtr/api/map/jme-config?dimension=0', 4000)
          .then((cfg) => ((cfg as { data?: { config?: unknown } })?.data?.config ?? null))
          .catch(() => null),
      ]);

    if (
      linesHit ||
      coreRailsCompact ||
      Object.keys(railRoutesMap).length > 0 ||
      worldRailIds.length > 0 ||
      (vehiclesHit && vehiclesHit.vehicles.length > 0)
    ) {
      const { candidates: routeCandidates, stopsByRouteId } = buildSrRouteCandidates(srData);
      const livemapLines = linesHit
        ? compactLivemapLines(linesHit.rawLines, stopsByRouteId, 1.2)
        : [];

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

      const payload = {
        mode: 'magic-rails-live',
        magicVersion: '1.7.1',
        endpoint: linesHit?.url ?? vehiclesHit?.url ?? `${MAGIC_BASE_URL}/api/livemap/lines`,
        lines: reconciled.lines,
        rails: [],
        vehicles: vehiclesHit?.vehicles ?? [],
        jmeConfig,
        stats: {
          livemapMatched: livemapLines.length,
          coreRailsReconciled: reconciled.coreRailsReconciled,
          railRoutesRecovered: reconciled.railRoutesRecovered,
          graphTraced: reconciled.graphTraced,
          totalLines: reconciled.lines.length,
          totalVehicles: vehiclesHit?.vehicles.length ?? 0,
          totalCurvedRails: reconciled.totalCurvedRails,
          totalPhysicalRails: reconciled.totalPhysicalRails,
          missingCoreRailRoutes: reconciled.missingRouteIds.length,
        },
        updatedAt: new Date(now).toISOString(),
      };
      magicTracksCache = { data: payload, fetchedAt: now };
      res.json({ source: 'magic-rails-live', payload });
      return;
    }

    // Fallback: MURS JME/MTR stations-and-routes
    try {
      const sr = (await fetchJsonWithTimeout(`${MTR_STATIONS_URL}?dimension=0`, 5500)) as {
        data?: Record<string, unknown>;
      };
      const payload = {
        mode: 'magic-jme-3d',
        magicVersion: '1.7.1',
        endpoint: `${MAGIC_BASE_URL}/api/livemap/lines`,
        diagnostic:
          'Порт 8088 (http://murs-mc.ru:8088/) временно недоступен — используются расписание и 3D-координаты станций MURS',
        lines: [],
        rails: [],
        vehicles: [],
        jmeConfig,
        data: sr?.data ?? null,
      };
      // Short cache on fallback so recovery happens quickly once port 8088 returns
      magicTracksCache = { data: payload, fetchedAt: now - 105_000 };
      res.json({ source: 'magic-jme-3d', payload });
    } catch {
      res.json({
        source: 'magic-fallback',
        payload: {
          mode: 'magic-fallback',
          magicVersion: '1.7.1',
          endpoint: `${MAGIC_BASE_URL}/api/livemap/lines`,
          lines: [],
          rails: [],
          vehicles: [],
          jmeConfig,
          data: null,
        },
      });
    }
  });

  // Dedicated short-cache MAGIC 1.7.1 live vehicle positions endpoint (http://murs-mc.ru:8088/api/rails?mode=core-vehicles)
  app.get('/api/magic/vehicles', async (req, res) => {
    const forceRefresh = req.query.refresh === '1';
    const rawCustomUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const now = Date.now();
    if (
      !forceRefresh &&
      !rawCustomUrl &&
      magicVehiclesCache &&
      now - magicVehiclesCache.fetchedAt < 3_000
    ) {
      res.json(magicVehiclesCache.data);
      return;
    }

    const candidates = buildMagicCandidates(rawCustomUrl, [
      '/api/rails?mode=core-vehicles',
    ]);

    for (const url of candidates) {
      try {
        const json = (await fetchJsonWithTimeout(url, 6_000)) as {
          vehicles?: unknown[];
          cachedResponseTime?: number;
        };
        if (Array.isArray(json?.vehicles)) {
          const vehicles = normalizeMagicVehiclesForProxy(json.vehicles);
          const payload = {
            source: 'magic-vehicles-live',
            endpoint: url,
            vehicles,
            cachedResponseTime: json.cachedResponseTime,
            updatedAt: new Date(now).toISOString(),
          };
          magicVehiclesCache = { data: payload, fetchedAt: now };
          res.json(payload);
          return;
        }
      } catch {
        // try next candidate
      }
    }

    const payload = {
      source: 'magic-vehicles-unavailable',
      endpoint: null,
      vehicles: [],
      updatedAt: new Date(now).toISOString(),
    };
    magicVehiclesCache = { data: payload, fetchedAt: now };
    res.json(payload);
  });

  app.get('/api/edits', (_req, res) => {
    res.json(readEditsFile());
  });

  app.post('/api/edits', async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Invalid edits payload' });
        return;
      }
      ensureDataDir();
      const payload = {
        buildings: Array.isArray(body.buildings) ? body.buildings : [],
        deletedBuildingIds: Array.isArray(body.deletedBuildingIds) ? body.deletedBuildingIds : [],
        streets: Array.isArray(body.streets) ? body.streets : [],
        deletedStreetIds: Array.isArray(body.deletedStreetIds) ? body.deletedStreetIds : [],
        landFeatures: Array.isArray(body.landFeatures) ? body.landFeatures : [],
        deletedLandIds: Array.isArray(body.deletedLandIds) ? body.deletedLandIds : [],
        pois: Array.isArray(body.pois) ? body.pois : [],
        deletedPoiIds: Array.isArray(body.deletedPoiIds) ? body.deletedPoiIds : [],
        stationOverrides:
          body.stationOverrides && typeof body.stationOverrides === 'object'
            ? body.stationOverrides
            : {},
        routeOverrides:
          body.routeOverrides && typeof body.routeOverrides === 'object'
            ? body.routeOverrides
            : {},
        updatedAt: new Date().toISOString(),
      };
      await fs.promises.writeFile(EDITS_FILE, JSON.stringify(payload), 'utf-8');
      res.json({ ok: true, updatedAt: payload.updatedAt });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save edits',
      });
    }
  });

  const httpServer = http.createServer(app);

  // Explicit cache-reset request from the recovery card clears browser HTTP disk cache too.
  app.use((req, res, next) => {
    if (req.query && req.query.murs_reset !== undefined) {
      res.setHeader('Clear-Site-Data', '"cache"');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    }
    next();
  });

  if (!isProduction) {
    // Kill-switch for browsers that still hold an active dev-sw.js / sw.js from earlier sessions.
    const killSwitchSw = `
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {}
    try {
      await self.registration.unregister();
    } catch {}
  })());
});
`;
    const sendKillSwitchSw = (_req: express.Request, res: express.Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Service-Worker-Allowed', '/');
      res.status(200).send(killSwitchSw);
    };
    app.get('/dev-sw.js', sendKillSwitchSw);
    app.get('/sw.js', sendKillSwitchSw);

    const disableHmr = process.env.DISABLE_HMR === 'true';
    if (disableHmr) {
      const noWsViteClient = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const hashIndex = url.indexOf('#');
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const urlWithoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const qIndex = urlWithoutHash.indexOf('?');
  const pathPart = qIndex >= 0 ? urlWithoutHash.slice(0, qIndex) : urlWithoutHash;
  const searchPart = qIndex >= 0 ? urlWithoutHash.slice(qIndex + 1) : '';
  return pathPart + '?' + queryToInject + (searchPart ? '&' + searchPart : '') + hash;
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`;
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).send(noWsViteClient);
      });
    }

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ...(disableHmr
          ? { hmr: false, ws: false, watch: null }
          : { ws: { server: httpServer } }),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(APP_ROOT, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html') || filePath.endsWith('sw.js') || filePath.endsWith('registerSW.js')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      const reqPath = req.path || '';
      if (
        reqPath.startsWith('/api/') ||
        reqPath.startsWith('/assets/') ||
        /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|json|webmanifest)$/i.test(
          reqPath
        )
      ) {
        res.status(404).end();
        return;
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res
          .status(503)
          .send('MURMaps client bundle is missing. Run "npm run build" first.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(indexHtmlPath);
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `MURMaps server listening on http://localhost:${PORT} (${isProduction ? 'production' : 'development'})`
    );
  });
}

createServer().catch((err) => {
  console.error('Failed to start MURMaps server:', err);
  process.exit(1);
});
