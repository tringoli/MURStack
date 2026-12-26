import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMagicLivemapLinesToRoutes,
  interpolateMagicVehiclePosition,
  isStaleCoarseRouteOverride,
  parseMagicLivemapLinesPayload,
  parseMagicVehiclesPayload,
} from './magicTracks.ts';
import type { MtrRoute } from '../types/map.ts';

test('parseMagicVehiclesPayload parses real MAGIC 1.7.1 core-vehicles format and skips depot vehicles', () => {
  const payload = {
    cachedResponseTime: 1798233913223,
    rails: [],
    vehicles: [
      {
        id: 'DEPOT-1',
        routeId: '0000000000000000',
        speed: 0,
        position: { x: -2000, y: 64, z: -100 },
      },
      {
        id: '6B61D2340CE68C98',
        routeId: 'DE0CC12796210713',
        lineName: '(Тр1) Парк Встреч - Метро Ауктува',
        lineNumber: '1',
        lineColor: 940233,
        destination: 'Ауктува',
        nextStation: 'Скандинавская улица - Больница',
        speed: 0.01, // 36 km/h
        speedLimitKmh: 60,
        bearing: 180, // intentionally flipped vs track vector!
        position: { x: 9289.5, y: 68, z: -37.6 },
        cars: [{ position: { x: 9289.5, y: 68, z: -31.6 } }],
        track: [
          [9289.5, -37.6],
          [9289.5, -39.6],
        ],
      },
    ],
  };

  const vehicles = parseMagicVehiclesPayload(payload, 5000);
  assert.equal(vehicles.length, 1);
  const v = vehicles[0];
  assert.equal(v.id, '6B61D2340CE68C98');
  assert.equal(v.routeId, 'de0cc12796210713');
  assert.equal(v.routeNumber, '1');
  assert.equal(v.color, '#0e58c9');
  assert.equal(v.speedKmh, 36);
  assert.equal(v.speedLimitKmh, 60);
  assert.equal(v.nextStop, 'Скандинавская улица - Больница');
  // Forward heading comes from track vector (0, -2) -> -PI/2
  assert.ok(v.angle !== undefined && Math.abs(v.angle - (-Math.PI / 2)) < 0.01);
});

test('parseMagicLivemapLinesPayload picks longest segment when MAGIC duplicates route paths', () => {
  const payload = {
    lines: [
      {
        id: '9F0CB396F008BA3B',
        name: 'Автобус 64',
        number: '64',
        color: 16711680,
        circular: false,
        path: [
          [
            [10, 10],
            [20, 10],
          ],
          [
            [10, 10],
            [20, 10],
            [30, 10],
            [40, 20],
          ],
        ],
      },
    ],
  };

  const lines = parseMagicLivemapLinesPayload(payload);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].path.length, 4);
  assert.equal(lines[0].color, '#ff0000');
});

test('applyMagicLivemapLinesToRoutes attaches exact MAGIC geometry and interpolates elevation', () => {
  const routes: MtrRoute[] = [
    {
      id: '1C93A2C5EBD3D401',
      name: '(Т5) Тест',
      shortName: '5',
      number: '5',
      color: '#2563EB',
      kind: 'tram',
      circular: false,
      stops: [
        { stationId: 'st1', name: 'Start', x: 0, y: 60, z: 0, dwellMs: 10000 },
        { stationId: 'st2', name: 'End', x: 100, y: 80, z: 0, dwellMs: 10000 },
      ],
      segmentDurationsMs: [10000],
      headwaySec: 300,
      corridorOffset: 2,
    },
  ];

  const lines = [
    {
      id: '1c93a2c5ebd3d401',
      path: [
        [0, 0],
        [50, 10],
        [100, 0],
      ] as Array<[number, number]>,
    },
  ];

  const res = applyMagicLivemapLinesToRoutes(routes, lines);
  assert.equal(res.matchedCount, 1);
  const rt = res.routes[0];
  assert.equal(rt.magicTraced, true);
  assert.equal(rt.tracedPath?.length, 3);
  assert.equal(rt.tracedPath3D?.[0].y, 60);
  assert.ok((rt.tracedPath3D?.[1].y ?? 0) > 65 && (rt.tracedPath3D?.[1].y ?? 0) < 75);
  assert.equal(rt.tracedPath3D?.[2].y, 80);
  assert.equal(rt.corridorOffset, 0);
});

test('interpolateMagicVehiclePosition smoothly interpolates short moves and snaps large jumps', () => {
  const mid = interpolateMagicVehiclePosition(
    { x: 0, y: 67, z: 0, angle: 0 },
    { id: 'v1', x: 100, y: 67, z: 0, angle: Math.PI / 2 },
    0.5
  );
  assert.equal(mid.x, 50);
  assert.ok(mid.angle !== undefined && Math.abs(mid.angle - Math.PI / 4) < 0.01);

  const snap = interpolateMagicVehiclePosition(
    { x: 0, y: 67, z: 0, angle: 0 },
    { id: 'v1', x: 1000, y: 67, z: 0, angle: 0 },
    0.2
  );
  assert.equal(snap.x, 1000);
});

test('isStaleCoarseRouteOverride rejects outdated sparse overrides when dense live track exists', () => {
  const mkPts = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i * 10, z: 0 }));
  const mkStops = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      stationId: `s${i}`,
      name: `Stop ${i}`,
      x: i * 10,
      y: 64,
      z: 0,
      dwellMs: 10000,
    }));

  // Real cases from data/murs-edits.json (bus 55: 26 ov vs 23 stops vs 121 real)
  assert.equal(
    isStaleCoarseRouteOverride(mkPts(26), {
      magicTraced: true,
      stops: mkStops(23),
      tracedPath: mkPts(121),
    }),
    true
  );
  // Real case bus 61: 20 ov vs 26 stops vs 144 real
  assert.equal(
    isStaleCoarseRouteOverride(mkPts(20), {
      magicTraced: true,
      stops: mkStops(26),
      tracedPath: mkPts(144),
    }),
    true
  );
  // Legitimate manual vertex edit on the real 121-point track must be preserved
  assert.equal(
    isStaleCoarseRouteOverride(mkPts(121), {
      magicTraced: true,
      stops: mkStops(23),
      tracedPath: mkPts(121),
    }),
    false
  );
  // Manual override on a non-magic fallback route must be preserved
  assert.equal(
    isStaleCoarseRouteOverride(mkPts(20), {
      magicTraced: false,
      stops: mkStops(20),
      tracedPath: mkPts(80),
    }),
    false
  );
});
