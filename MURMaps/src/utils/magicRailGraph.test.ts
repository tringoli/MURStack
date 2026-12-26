import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMagicRailGraph,
  compactCoreRailsPayload,
  compactLivemapLines,
  decIdToHex64,
  parseCoreRailsTextPreservingIds,
  parseMagicRailId,
  pickBestLivemapSegment,
  reconcileRoutesWithCoreRails,
  recoverMissingMagicLines,
} from './magicRailGraph';

const enc64 = (n: number): string => {
  const u = BigInt.asUintN(64, BigInt(Math.round(n)));
  return u.toString(16).toUpperCase().padStart(16, '0');
};
const makeRailId = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): string =>
  `${enc64(x1)}-${enc64(y1)}-${enc64(z1)}-${enc64(x2)}-${enc64(y2)}-${enc64(z2)}`;

test('parseMagicRailId decodes positive and negative 64-bit signed hex block coordinates', () => {
  const id = makeRailId(11588, 68, -3244, 11593, -1, 1610);
  const parsed = parseMagicRailId(id);
  assert.deepEqual(parsed, { x1: 11588, y1: 68, z1: -3244, x2: 11593, y2: -1, z2: 1610 });
  assert.equal(parseMagicRailId('invalid-id'), null);
});

test('pickBestLivemapSegment chooses the passenger route over a longer depot run', () => {
  const realSeg: Array<[number, number]> = [
    [15185, 3614],
    [12000, 1000],
    [9615, -1797],
  ];
  const wrongDepotSeg: Array<[number, number]> = [
    [12502, 810],
    [12400, 500],
    [12200, 0],
    [12000, -1000],
    [11963, -2278],
  ];
  const chosen = pickBestLivemapSegment([realSeg, wrongDepotSeg], [
    { x: 15172, z: 3601 },
    { x: 9498, z: -1736 },
  ]);
  assert.deepEqual(chosen, realSeg);
});

test('compactLivemapLines uses route stops override map when inline stops are absent', () => {
  const stopsMap = new Map([
    [
      'E4FA4AEC2B0CC41D',
      [
        { x: 15172, z: 3601 },
        { x: 9498, z: -1736 },
      ],
    ],
  ]);
  const compacted = compactLivemapLines(
    [
      {
        id: 'E4FA4AEC2B0CC41D',
        name: '(T8) 7-й мкр->МорЗастава',
        path: [
          [
            [15185, 3614],
            [12000, 1000],
            [9615, -1797],
          ],
          [
            [12502, 810],
            [12400, 500],
            [12200, 0],
            [12000, -1000],
            [11963, -2278],
          ],
        ],
      },
    ],
    stopsMap
  );
  assert.equal(compacted.length, 1);
  assert.deepEqual(compacted[0].path[0], [15185, 3614]);
  assert.deepEqual(compacted[0].path[compacted[0].path.length - 1], [9615, -1797]);
});

test('buildMagicRailGraph keeps underground metro Y-levels disconnected from surface streets', () => {
  const g = buildMagicRailGraph([
    makeRailId(0, 68, 0, 100, 68, 0),
    makeRailId(0, 30, 0, 100, 30, 0),
  ]);
  // 2 disconnected components -> 4 distinct nodes
  assert.equal(g.nodes.length, 4);
  assert.equal(g.adj[0].length, 1);
  assert.equal(g.adj[2].length, 1);
});

test('recoverMissingMagicLines recovers Tier 2 rail-routes and Tier 3 untagged rail-graph routes', () => {
  const rTurn = makeRailId(100, 53, 0, 150, 53, 0);
  const rTurn2 = makeRailId(150, 53, 0, 150, 53, 40);
  const rM2a = makeRailId(0, 30, 0, 50, 30, 0);
  const rM2b = makeRailId(50, 30, 0, 80, 30, 40);
  const rM2c = makeRailId(80, 30, 40, 120, 30, 40);

  const res = recoverMissingMagicLines(
    [{ id: 'EXISTING1', path: [[0, 0], [10, 0]], sourceKind: 'livemap' }],
    [
      {
        id: 'TURN1',
        name: 'Линия 1 Оборот Влад',
        stops: [
          { x: 100, y: 53, z: 0 },
          { x: 150, y: 53, z: 40 },
        ],
      },
      {
        id: 'METRO2',
        name: 'Линия 2|Line 2||БР-ЛС',
        stops: [
          { x: 0, y: 30, z: 0 },
          { x: 80, y: 30, z: 40 },
          { x: 120, y: 30, z: 40 },
        ],
      },
    ],
    {
      [rTurn]: ['TURN1'],
      [rTurn2]: ['TURN1'],
    },
    [rTurn, rTurn2, rM2a, rM2b, rM2c]
  );

  assert.equal(res.railRoutesRecovered, 1);
  assert.equal(res.graphTraced, 1);
  assert.equal(res.lines.length, 3);
  const m2 = res.lines.find((l) => l.id === 'METRO2');
  assert.ok(m2);
  assert.equal(m2!.sourceKind, 'rail-graph');
  assert.ok(m2!.path.length >= 3);
});

test('parseCoreRailsTextPreservingIds preserves exact 64-bit signed Java long IDs without float64 drift', () => {
  const rawJson = `{"routes":[{"id":2683134286259201542,"name":"Линия 2 БР-ЛС","routePlatformData":[{"platformId":-4612949938435692439}]}]}`;
  const parsed = parseCoreRailsTextPreservingIds(rawJson);
  assert.equal(parsed.routes?.[0].id, '2683134286259201542');
  assert.equal(parsed.routes?.[0].routePlatformData?.[0].platformId, '-4612949938435692439');
  assert.equal(decIdToHex64(parsed.routes?.[0].id), '253C686AE126A606');
  assert.equal(
    decIdToHex64(parsed.routes?.[0].routePlatformData?.[0].platformId),
    'BFFB8278B0E16869'
  );
});

test('reconcileRoutesWithCoreRails matches exact route/platform IDs and follows reversed curved curvePoints', () => {
  const rawJson = `{
    "platforms": [
      {"id": 1001, "position1": {"x": 0, "y": 40, "z": 0}, "position2": {"x": 20, "y": 40, "z": 0}},
      {"id": 1002, "position1": {"x": 100, "y": 40, "z": 60}, "position2": {"x": 120, "y": 40, "z": 60}}
    ],
    "routes": [
      {
        "id": 2683134286259201542,
        "name": "Линия 2|Line 2||БР-ЛС",
        "color": 39129,
        "circularState": "NONE",
        "routePlatformData": [{"platformId": 1001}, {"platformId": 1002}]
      }
    ],
    "rails": [
      {
        "position1": {"x": 0, "y": 40, "z": 0},
        "position2": {"x": 100, "y": 40, "z": 60},
        "length": 135,
        "canTravel1To2": true,
        "canTravel2To1": false,
        "curvePoints": [
          {"x": 100, "y": 40, "z": 60},
          {"x": 85, "y": 40, "z": 10},
          {"x": 55, "y": 40, "z": 0},
          {"x": 25, "y": 40, "z": 0},
          {"x": 0, "y": 40, "z": 0}
        ]
      }
    ]
  }`;
  const compact = compactCoreRailsPayload(parseCoreRailsTextPreservingIds(rawJson), 0.5);
  assert.equal(compact.curvedRailCount, 1);

  const res = reconcileRoutesWithCoreRails(
    [{ id: '253C686AE126A606', path: [[0, 0], [100, 60]], sourceKind: 'rail-graph' }],
    compact
  );

  assert.equal(res.coreRailsReconciled, 1);
  assert.equal(res.totalCurvedRails, 1);
  assert.equal(res.missingRouteIds.length, 0);
  const m2 = res.lines.find((l) => l.id === '253C686AE126A606');
  assert.ok(m2);
  assert.equal(m2!.sourceKind, 'core-rails-reconciled');
  assert.ok(m2!.path.length >= 4, `Expected curved polyline, got ${m2!.path.length} pts`);
  assert.deepEqual(m2!.path[0], [0, 0]);
  assert.ok(
    m2!.path.some(([x, z]) => Math.abs(x - 85) < 1 && Math.abs(z - 10) < 1),
    'Reconciled trace must preserve curved apex from curvePoints'
  );
  assert.deepEqual(m2!.path[m2!.path.length - 1], [100, 60]);
});

test('reconcileRoutesWithCoreRails replaces a truncated livemap line even when it has many vertices', () => {
  const rawJson = `{
    "platforms": [
      {"id": 2001, "position1": {"x": 0, "y": 40, "z": 0}, "position2": {"x": 10, "y": 40, "z": 0}},
      {"id": 2002, "position1": {"x": 2000, "y": 40, "z": 0}, "position2": {"x": 2010, "y": 40, "z": 0}},
      {"id": 2003, "position1": {"x": 5000, "y": 40, "z": 0}, "position2": {"x": 5010, "y": 40, "z": 0}}
    ],
    "routes": [
      {
        "id": 9001,
        "name": "КРГ - ММС",
        "color": 1852358,
        "circularState": "NONE",
        "routePlatformData": [{"platformId": 2001}, {"platformId": 2002}, {"platformId": 2003}]
      }
    ],
    "rails": [
      {
        "position1": {"x": 5, "y": 40, "z": 0},
        "position2": {"x": 2005, "y": 40, "z": 0},
        "length": 2000,
        "canTravel1To2": true,
        "canTravel2To1": true
      },
      {
        "position1": {"x": 2005, "y": 40, "z": 0},
        "position2": {"x": 5005, "y": 40, "z": 0},
        "length": 3000,
        "canTravel1To2": true,
        "canTravel2To1": true
      }
    ]
  }`;
  const compact = compactCoreRailsPayload(parseCoreRailsTextPreservingIds(rawJson), 0.5);
  const routeHex = decIdToHex64('9001');
  // Dense livemap path with 12 vertices that stops 3,000m short of platform 2003
  const truncatedLivemap: Array<[number, number]> = Array.from({ length: 12 }, (_, i) => [
    Math.round((i * 2005) / 11),
    0,
  ]);
  const res = reconcileRoutesWithCoreRails(
    [{ id: routeHex, name: 'КРГ - ММС', path: truncatedLivemap, sourceKind: 'livemap' }],
    compact
  );
  assert.equal(res.coreRailsReconciled, 1);
  const repaired = res.lines.find((l) => l.id === routeHex);
  assert.ok(repaired);
  assert.equal(repaired!.sourceKind, 'core-rails-reconciled');
  const maxX = Math.max(...repaired!.path.map((p) => p[0]));
  assert.ok(maxX >= 5000, `expected repaired line to reach 5005, got ${maxX}`);
});
