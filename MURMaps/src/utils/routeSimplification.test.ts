import assert from 'node:assert/strict';
import test from 'node:test';
import type { MtrRoute, WorldPoint3D } from '../types/map';
import {
  buildMergedTransitCorridors,
  getTransitRouteLod,
  simplifyRoutePoints3DRdp,
  type RoutePolylineSource,
} from './routeSimplification';

function makeSource(
  id: string,
  number: string,
  kind: MtrRoute['kind'],
  pts: WorldPoint3D[],
  color = '#00AA55'
): RoutePolylineSource {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumY = 0;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
    sumY += p.y;
  }
  return {
    route: {
      id,
      name: `${number} (${id})`,
      shortName: number,
      number,
      kind,
      color,
      circular: false,
      headwaySec: 300,
      stops: [
        { stationId: `${id}-a`, name: 'A', x: pts[0].x, y: pts[0].y, z: pts[0].z, dwellMs: 10000 },
        {
          stationId: `${id}-b`,
          name: 'B',
          x: pts[pts.length - 1].x,
          y: pts[pts.length - 1].y,
          z: pts[pts.length - 1].z,
          dwellMs: 10000,
        },
      ],
      segmentDurationsMs: [60000],
      snappedToStreets: true,
    },
    aabb: { minX: minX - 24, maxX: maxX + 24, minZ: minZ - 24, maxZ: maxZ + 24 },
    rank: kind === 'metro' ? 1 : kind === 'rail' ? 2 : 3,
    offsetPts3D: pts,
    avgY: sumY / pts.length,
  };
}

test('getTransitRouteLod merges at far/mid zoom, crossfades, and shows exact tracks up close', () => {
  const far = getTransitRouteLod(0.08);
  assert.equal(far.mergedAlpha, 1);
  assert.equal(far.detailAlpha, 0);
  assert.equal(far.useFarSimplified, true);

  const mid = getTransitRouteLod(0.42);
  assert.equal(mid.mergedAlpha, 1);
  assert.equal(mid.detailAlpha, 0);
  assert.equal(mid.useFarSimplified, false);

  const cross = getTransitRouteLod(0.58);
  assert.ok(cross.mergedAlpha > 0 && cross.mergedAlpha < 1);
  assert.ok(cross.detailAlpha > 0 && cross.detailAlpha < 1);
  assert.ok(cross.mergedAlpha + cross.detailAlpha >= 1);

  const close = getTransitRouteLod(0.75);
  assert.equal(close.mergedAlpha, 0);
  assert.equal(close.detailAlpha, 1);
  assert.equal(close.useFarSimplified, false);
});

test('opposing tracks with matching endpoints merge into one centered corridor', () => {
  const fwd: WorldPoint3D[] = [];
  const rev: WorldPoint3D[] = [];
  for (let i = 0; i <= 10; i++) {
    fwd.push({ x: i * 100, y: 66, z: -6 });
    rev.push({ x: (10 - i) * 100, y: 66, z: 6 });
  }

  const corridors = buildMergedTransitCorridors([
    makeSource('m1-ab', 'М1', 'metro', fwd, '#D63031'),
    makeSource('m1-ba', 'М1', 'metro', rev, '#D63031'),
  ]);

  assert.equal(corridors.length, 1);
  assert.deepEqual(corridors[0].routeIds.sort(), ['m1-ab', 'm1-ba']);
  for (const pt of corridors[0].midPts3D) {
    assert.ok(Math.abs(pt.z) < 0.01, `expected centerline z≈0, got ${pt.z}`);
  }
});

test('divergent branches with same route number stay separate', () => {
  const branchA = makeSource('m2-br-ls', 'М2', 'metro', [
    { x: 0, y: 50, z: 0 },
    { x: 500, y: 50, z: 0 },
    { x: 1000, y: 50, z: 0 },
  ]);
  const branchARev = makeSource('m2-ls-br', 'М2', 'metro', [
    { x: 1000, y: 50, z: 10 },
    { x: 500, y: 50, z: 10 },
    { x: 0, y: 50, z: 10 },
  ]);
  const branchB = makeSource('m2-ts-ls', 'М2', 'metro', [
    { x: -600, y: 50, z: 900 },
    { x: 200, y: 50, z: 450 },
    { x: 1000, y: 50, z: 0 },
  ]);
  const branchBRev = makeSource('m2-ls-ts', 'М2', 'metro', [
    { x: 1000, y: 50, z: 10 },
    { x: 200, y: 50, z: 460 },
    { x: -600, y: 50, z: 910 },
  ]);

  const corridors = buildMergedTransitCorridors([branchA, branchARev, branchB, branchBRev]);
  assert.equal(corridors.length, 2);
  const sizes = corridors.map((c) => c.routeIds.length).sort();
  assert.deepEqual(sizes, [2, 2]);
});

test('wide one-way detour (> 110 blocks apart for most of route) stays separate without losing either street', () => {
  const outbound: WorldPoint3D[] = [
    { x: 0, y: 66, z: 0 },
    { x: 300, y: 66, z: 0 },
    { x: 600, y: 66, z: 0 },
    { x: 900, y: 66, z: 0 },
  ];
  const inboundDetour: WorldPoint3D[] = [
    { x: 900, y: 66, z: 6 },
    { x: 600, y: 66, z: 220 },
    { x: 300, y: 66, z: 220 },
    { x: 0, y: 66, z: 6 },
  ];

  const corridors = buildMergedTransitCorridors([
    makeSource('bus-out', '58', 'bus', outbound, '#E67E22'),
    makeSource('bus-in', '58', 'bus', inboundDetour, '#E67E22'),
  ]);

  assert.equal(corridors.length, 2);
});

test('twin corridor with brief local detour averages shared avenue without pulling across empty space', () => {
  const outbound: WorldPoint3D[] = [];
  const inbound: WorldPoint3D[] = [];
  for (let i = 0; i <= 10; i++) {
    outbound.push({ x: i * 100, y: 66, z: -4 });
    // Single mid-block bulge 150 blocks away while 90% shares the avenue
    inbound.push({ x: (10 - i) * 100, y: 66, z: i === 5 ? 150 : 4 });
  }

  const corridors = buildMergedTransitCorridors([
    makeSource('tram-out', '8', 'tram', outbound, '#C0392B'),
    makeSource('tram-in', '8', 'tram', inbound, '#C0392B'),
  ]);

  assert.equal(corridors.length, 1);
  // Shared segments should sit near z = 0, never pulled halfway to 75 across empty blocks.
  for (const pt of corridors[0].midPts3D) {
    assert.ok(pt.z >= -8 && pt.z <= 8, `unexpected midpoint z=${pt.z}`);
  }
});

test('multi-scale RDP keeps farPts3D <= midPts3D <= input vertex count', () => {
  const noisy: WorldPoint3D[] = [];
  for (let i = 0; i <= 40; i++) {
    const wave = Math.sin(i * 0.6) * 4 + (i === 20 ? 60 : 0);
    noisy.push({ x: i * 25, y: 66, z: wave });
  }
  const mid = simplifyRoutePoints3DRdp(noisy, 9);
  const far = simplifyRoutePoints3DRdp(mid, 26);
  assert.ok(mid.length < noisy.length);
  assert.ok(far.length <= mid.length);
  assert.ok(far.length >= 3, 'major bend should survive far simplification');
});

test('MAGIC metro lines with empty number merge partial reverse track onto full line', () => {
  const full = makeSource('d2ce62', '', 'metro', [
    { x: 0, y: 40, z: 0 },
    { x: 1000, y: 40, z: 0 },
    { x: 2000, y: 40, z: 0 },
    { x: 3000, y: 40, z: 0 },
  ]);
  full.route.name = 'Линия 1|Line 1||ВЛ - МШ';

  const partialRev = makeSource('1fe903', '', 'metro', [
    { x: 2100, y: 40, z: 12 },
    { x: 1000, y: 40, z: 12 },
    { x: 0, y: 40, z: 12 },
  ]);
  partialRev.route.name = 'Линия 1|Line 1||МШ - ВЛ';

  const corridors = buildMergedTransitCorridors([full, partialRev]);
  assert.equal(corridors.length, 1);
  assert.equal(corridors[0].primaryRoute.id, 'd2ce62');
  assert.equal(corridors[0].routeIds.length, 2);
});

test('regional rail express/local and ЖД variants sharing the same blue corridor merge into one line', () => {
  const rail1 = makeSource(
    'r1',
    '1',
    'rail',
    [
      { x: 0, y: 70, z: 0 },
      { x: 1000, y: 70, z: 0 },
      { x: 2000, y: 70, z: 0 },
    ],
    '#1C43C6'
  );
  const rail4 = makeSource(
    'r4',
    '4',
    'rail',
    [
      { x: 2000, y: 70, z: 10 },
      { x: 1000, y: 70, z: 10 },
      { x: 0, y: 70, z: 10 },
    ],
    '#2547B9'
  );
  const railGeneric = makeSource(
    'rjd',
    'ЖД',
    'rail',
    [
      { x: 0, y: 70, z: 5 },
      { x: 1000, y: 70, z: 5 },
      { x: 2000, y: 70, z: 5 },
    ],
    '#1748A2'
  );
  const railOtherColor = makeSource(
    'rg',
    '4',
    'rail',
    [
      { x: 0, y: 70, z: 0 },
      { x: 1000, y: 70, z: 0 },
      { x: 2000, y: 70, z: 0 },
    ],
    '#2CA05A'
  );

  const corridors = buildMergedTransitCorridors([rail1, rail4, railGeneric, railOtherColor]);
  assert.equal(corridors.length, 2);
  const sizes = corridors.map((c) => c.routeIds.length).sort();
  assert.deepEqual(sizes, [1, 3]);
});

test('truncated 86% sibling (e.g. stopping at Финково short of Красноградск) never clips full corridor', () => {
  const full = makeSource(
    'krg-full',
    'ЖД',
    'rail',
    [
      { x: 12400, y: 70, z: -3410 },
      { x: 20000, y: 70, z: -10000 },
      { x: 29958, y: 70, z: -17213 },
      { x: 31511, y: 70, z: -19387 },
      { x: 32942, y: 70, z: -20283 },
    ],
    '#1C43C6'
  );
  const truncated = makeSource(
    'krg-short',
    'ЖД',
    'rail',
    [
      { x: 29958, y: 70, z: -17213 },
      { x: 20000, y: 70, z: -10000 },
      { x: 12400, y: 70, z: -3410 },
    ],
    '#1C43C6'
  );

  const corridors = buildMergedTransitCorridors([truncated, full]);
  assert.equal(corridors.length, 1);
  assert.equal(corridors[0].primaryRoute.id, 'krg-full');
  const maxX = Math.max(...corridors[0].midPts3D.map((p) => p.x));
  assert.ok(maxX >= 32900, `expected merged corridor to reach Красноградск (32942), got ${maxX}`);
});
