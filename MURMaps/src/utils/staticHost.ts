import type { MapEditsPayload } from '../types/map';

/**
 * Helpers for running MURMaps seamlessly with the local Express backend,
 * as a static site on GitHub Pages (https://tringoli.github.io/MURStack/),
 * and inside the Android APK wrapper (Capacitor).
 */

const STATIC_HOST_RE = /\.github\.io$/i;

export const GITHUB_RAW_EDITS_URL =
  'https://raw.githubusercontent.com/tringoli/MURStack/main/MURMaps/data/murs-edits.json';

export const GITHUB_RAW_EDITS_LEGACY_URL =
  'https://raw.githubusercontent.com/tringoli/MURStack/main/data/murs-edits.json';

let apiUnavailableDetected = false;

export function isStaticHostMode(): boolean {
  if (apiUnavailableDetected) return true;
  if (import.meta.env?.VITE_STATIC_MODE === 'true') return true;
  if (typeof window !== 'undefined') {
    if (STATIC_HOST_RE.test(window.location.hostname)) return true;
    if (/^capacitor:/i.test(window.location.protocol)) return true;
  }
  return false;
}

export function markApiUnavailable(): void {
  apiUnavailableDetected = true;
}

/** Resolves a public/ asset path respecting Vite `base` (e.g. `/MURStack/` on GitHub Pages or `./` in APK). */
export function resolvePublicAssetUrl(relativePath: string): string {
  const base = import.meta.env?.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanRel = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}${cleanRel}`;
}

/**
 * Fetches JSON from an `/api/*` backend endpoint safely.
 * Returns `null` (and remembers static mode) when the host serves a 404 or HTML fallback instead of JSON.
 */
export async function fetchBackendJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  if (isStaticHostMode()) return null;
  try {
    const resp = await fetch(url, init);
    if (!resp.ok) {
      if (resp.status === 404 || resp.status === 405) {
        markApiUnavailable();
      }
      return null;
    }
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      markApiUnavailable();
      return null;
    }
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

export function hasEditsData(payload: Partial<MapEditsPayload> | null | undefined): boolean {
  if (!payload || typeof payload !== 'object') return false;
  return (
    (payload.buildings?.length || 0) > 0 ||
    (payload.streets?.length || 0) > 0 ||
    (payload.landFeatures?.length || 0) > 0 ||
    (payload.pois?.length || 0) > 0 ||
    (payload.places?.length || 0) > 0 ||
    Object.keys(payload.stationOverrides || {}).length > 0 ||
    Object.keys(payload.routeOverrides || {}).length > 0 ||
    (payload.deletedBuildingIds?.length || 0) > 0 ||
    (payload.deletedStreetIds?.length || 0) > 0 ||
    (payload.deletedLandIds?.length || 0) > 0 ||
    (payload.deletedPoiIds?.length || 0) > 0 ||
    (payload.deletedPlaceIds?.length || 0) > 0
  );
}

export function parseEditsTimestamp(value: string | number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Decides whether a fetched repository/server save should replace the local browser edits.
 * Prefers populated remote data when local storage is empty, otherwise picks the newer `updatedAt`.
 */
export function shouldApplyRemoteEdits(
  local: Partial<MapEditsPayload> | null | undefined,
  remote: Partial<MapEditsPayload> | null | undefined
): boolean {
  if (!hasEditsData(remote)) return false;
  if (!hasEditsData(local)) return true;
  return parseEditsTimestamp(remote?.updatedAt) > parseEditsTimestamp(local?.updatedAt);
}

async function fetchJsonCandidate(url: string, timeoutMs = 6000): Promise<MapEditsPayload | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    window.clearTimeout(timer);
    if (!resp.ok) return null;
    const text = await resp.text();
    const trimmed = text.trim();
    if (!trimmed.startsWith('{')) return null;
    const parsed = JSON.parse(trimmed) as Partial<MapEditsPayload>;
    if (!hasEditsData(parsed)) return null;
    return parsed as MapEditsPayload;
  } catch {
    return null;
  }
}

/**
 * Loads the most up-to-date map save from:
 * 1. Local Express backend (`/api/edits`) when available.
 * 2. Bundled static save (`./data/murs-edits.json`) shipped with GitHub Pages / APK.
 * 3. Live repository save (`raw.githubusercontent.com/tringoli/MURStack/main/MURMaps/data/murs-edits.json`)
 *    so commits updating `MURMaps/data/murs-edits.json` sync immediately to Pages and Android APK.
 */
export async function loadRepositoryEdits(): Promise<MapEditsPayload | null> {
  let best: MapEditsPayload | null = null;

  if (!isStaticHostMode()) {
    const serverEdits = await fetchBackendJson<MapEditsPayload>('/api/edits');
    if (hasEditsData(serverEdits)) {
      best = serverEdits;
    }
  }

  const primaryCandidates = [
    resolvePublicAssetUrl('data/murs-edits.json'),
    ...(isStaticHostMode() ? [GITHUB_RAW_EDITS_URL] : []),
  ];

  const results = await Promise.all(primaryCandidates.map((url) => fetchJsonCandidate(url)));
  for (const candidate of results) {
    if (candidate && shouldApplyRemoteEdits(best, candidate)) {
      best = candidate;
    }
  }

  if (!best && isStaticHostMode()) {
    const legacy = await fetchJsonCandidate(GITHUB_RAW_EDITS_LEGACY_URL);
    if (legacy && shouldApplyRemoteEdits(best, legacy)) {
      best = legacy;
    }
  }

  return best;
}

/** Returns the BlueMap tile image URL (Express proxy in server mode, direct HTTPS on GitHub Pages / APK). */
export function resolveBlueMapTileUrl(lod: number, tx: number, tz: number): string {
  if (isStaticHostMode()) {
    return `https://bluemap.murs-mc.ru/maps/world/tiles/${lod}/x${tx}/z${tz}.png`;
  }
  return `/api/bluemap/tile/${lod}/${tx}/${tz}`;
}

/**
 * Attempts a direct browser fetch of live MTR data when no backend proxy is available
 * (works if the remote server allows CORS; silently returns null otherwise).
 */
export async function fetchDirectMtrJson(url: string, timeoutMs = 4500): Promise<unknown | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    const resp = await fetch(url, { signal: ctrl.signal });
    window.clearTimeout(timer);
    if (!resp.ok) return null;
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

export type StaticTransitFileName =
  | 'mtr-stations-and-routes.json'
  | 'mtr-departures.json'
  | 'magic-tracks.json';

export interface StaticTransitEnvelope<T = unknown> {
  source?: string;
  updatedAt?: string;
  payload: T;
}

export function buildStaticSnapshotCandidates(fileName: StaticTransitFileName): string[] {
  return [
    resolvePublicAssetUrl(`data/${fileName}`),
    `https://raw.githubusercontent.com/tringoli/MURStack/main/MURMaps/data/${fileName}`,
    `https://raw.githubusercontent.com/tringoli/MURStack/main/data/${fileName}`,
  ];
}

export function isValidMtrStationsSnapshot(
  value: unknown
): value is StaticTransitEnvelope<{ data: { stations: unknown[]; routes: unknown[] } }> {
  if (!value || typeof value !== 'object') return false;
  const env = value as { payload?: { data?: { stations?: unknown; routes?: unknown } } };
  const stations = env.payload?.data?.stations;
  const routes = env.payload?.data?.routes;
  return Array.isArray(stations) && stations.length >= 10 && Array.isArray(routes) && routes.length >= 5;
}

export function isValidDeparturesSnapshot(
  value: unknown
): value is StaticTransitEnvelope<Record<string, unknown>> {
  if (!value || typeof value !== 'object') return false;
  const env = value as { payload?: unknown };
  return Boolean(env.payload && typeof env.payload === 'object');
}

export function isValidMagicTracksSnapshot(
  value: unknown
): value is StaticTransitEnvelope<{ lines?: unknown[]; rails?: unknown[]; mode?: string }> {
  if (!value || typeof value !== 'object') return false;
  const env = value as { payload?: { lines?: unknown; rails?: unknown } };
  const lines = env.payload?.lines;
  const rails = env.payload?.rails;
  return (Array.isArray(lines) && lines.length > 0) || (Array.isArray(rails) && rails.length > 0);
}

/**
 * Loads a static transit JSON snapshot sequentially from bundled `./data/<fileName>` first,
 * falling back to GitHub raw URLs only if the bundled copy is missing or invalid.
 */
export async function loadStaticTransitSnapshot<T>(
  fileName: StaticTransitFileName,
  validator: (value: unknown) => value is StaticTransitEnvelope<T>,
  timeoutMs = 8000
): Promise<StaticTransitEnvelope<T> | null> {
  const candidates = buildStaticSnapshotCandidates(fileName);
  for (const url of candidates) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
      const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      window.clearTimeout(timer);
      if (!resp.ok) continue;
      const text = await resp.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith('{')) continue;
      const parsed: unknown = JSON.parse(trimmed);
      if (validator(parsed)) {
        return parsed;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

