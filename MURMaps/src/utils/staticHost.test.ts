import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStaticSnapshotCandidates,
  isValidDeparturesSnapshot,
  isValidMagicTracksSnapshot,
  isValidMtrStationsSnapshot,
  resolvePublicAssetUrl,
} from './staticHost.ts';

test('resolvePublicAssetUrl normalizes leading slashes', () => {
  const url = resolvePublicAssetUrl('/murmaps-logo.png');
  assert.ok(url.endsWith('/murmaps-logo.png') || url === './murmaps-logo.png');
});

test('buildStaticSnapshotCandidates prioritizes bundled data/ file before raw GitHub fallback', () => {
  const candidates = buildStaticSnapshotCandidates('magic-tracks.json');
  assert.equal(candidates.length, 3);
  assert.ok(candidates[0].endsWith('data/magic-tracks.json'));
  assert.ok(candidates[1].startsWith('https://raw.githubusercontent.com/tringoli/MURStack/main/MURMaps/data/'));
  assert.ok(candidates[2].startsWith('https://raw.githubusercontent.com/tringoli/MURStack/main/data/'));
});

test('isValidMtrStationsSnapshot accepts full snapshots and rejects empty payloads', () => {
  const valid = {
    source: 'static-snapshot',
    payload: {
      data: {
        stations: Array.from({ length: 12 }, (_, i) => ({ id: String(i) })),
        routes: Array.from({ length: 6 }, (_, i) => ({ id: String(i) })),
      },
    },
  };
  assert.equal(isValidMtrStationsSnapshot(valid), true);
  assert.equal(isValidMtrStationsSnapshot({ payload: { data: { stations: [], routes: [] } } }), false);
  assert.equal(isValidMtrStationsSnapshot(null), false);
});

test('isValidMagicTracksSnapshot accepts populated lines or rails and rejects empty envelopes', () => {
  assert.equal(isValidMagicTracksSnapshot({ payload: { lines: [{ id: '1' }] } }), true);
  assert.equal(isValidMagicTracksSnapshot({ payload: { rails: [{ id: 'r1' }] } }), true);
  assert.equal(isValidMagicTracksSnapshot({ payload: { lines: [], rails: [] } }), false);
  assert.equal(isValidMagicTracksSnapshot({}), false);
});

test('isValidDeparturesSnapshot checks for object payload', () => {
  assert.equal(isValidDeparturesSnapshot({ payload: { data: { departures: [] } } }), true);
  assert.equal(isValidDeparturesSnapshot({ payload: null }), false);
  assert.equal(isValidDeparturesSnapshot('bad'), false);
});
