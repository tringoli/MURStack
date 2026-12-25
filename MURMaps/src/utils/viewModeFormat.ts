/**
 * Formatting helpers that keep View Mode cards clean and free of technical editor metadata
 * (block coordinates, Y levels, roof measurements, road widths, vertex counts, priority scores).
 */

/** Strips auto-synthesized dimension suffixes like ` (30×60 м)` or ` (87x273 м)` from building names. */
export function cleanBuildingTitleForViewMode(name: string): string {
  return name
    .replace(/\s*\(\s*\d+(?:[.,]\d+)?\s*[×xхXХ]\s*\d+(?:[.,]\d+)?\s*м\s*\)\s*$/i, '')
    .trim();
}

/**
 * Strips auto-generated technical description fragments (e.g. `Крыша: плоская (Y=100, земля Y=66).
 * Габариты 30×60 м, высота 34 м (9 эт.).`) while preserving human-written descriptions.
 */
export function cleanBuildingDescriptionForViewMode(description?: string): string | undefined {
  if (!description) return undefined;
  const cleaned = description
    .replace(/Крыша:\s*[^.]*\(Y\s*=\s*-?\d+[^)]*\)\.?/gi, '')
    .replace(/Габариты\s+\d+(?:[.,]\d+)?\s*[×xхXХ]\s*\d+(?:[.,]\d+)?\s*м(?:,\s*высота\s+\d+(?:[.,]\d+)?\s*м)?(?:\s*\(\d+\s*эт\.\))?\.?/gi, '')
    .replace(/\(Y\s*=\s*-?\d+(?:,\s*земля\s+Y\s*=\s*-?\d+)?\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s·.,;:-]+|[\s·.,;:-]+$/g, '')
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Aligns ground-level building/street elevation deltas cleanly so minor ±1–2 block differences
 * between synthesized building `baseY` (e.g. 66) and `SERVER_GROUND_Y` (67) do not cause visible
 * vertical separation when the map is tilted in 3D view.
 * Genuine bridges/overpasses (`|delta| > tolerance`) and tunnels preserve exact vertical height.
 */
export function alignGroundElevationOffset(
  rawY: number,
  groundY: number,
  minClamp = -22,
  maxClamp = 82,
  groundSnapTolerance = 2.1
): number {
  if (!Number.isFinite(rawY)) return 0;
  const delta = rawY - groundY;
  if (Math.abs(delta) <= groundSnapTolerance) return 0;
  return Math.max(minClamp, Math.min(maxClamp, delta));
}
