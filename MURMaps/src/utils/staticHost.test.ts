import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasEditsData,
  parseEditsTimestamp,
  shouldApplyRemoteEdits,
} from './staticHost.ts';

test('hasEditsData detects empty vs populated save payloads', () => {
  assert.equal(hasEditsData(null), false);
  assert.equal(hasEditsData({}), false);
  assert.equal(hasEditsData({ buildings: [], streets: [] }), false);
  assert.equal(hasEditsData({ deletedBuildingIds: ['b-1'] }), true);
  assert.equal(
    hasEditsData({
      buildings: [{ id: 'b-1' } as never],
    }),
    true
  );
  assert.equal(
    hasEditsData({
      stationOverrides: { st1: { x: 1, z: 2 } },
    }),
    true
  );
});

test('parseEditsTimestamp handles ISO strings, numbers, and invalid values', () => {
  assert.equal(parseEditsTimestamp(undefined), 0);
  assert.equal(parseEditsTimestamp('not-a-date'), 0);
  assert.equal(parseEditsTimestamp(12345), 12345);
  assert.ok(parseEditsTimestamp('2026-12-25T10:00:00.000Z') > parseEditsTimestamp('2026-12-24T10:00:00.000Z'));
});

test('shouldApplyRemoteEdits prefers populated repo save over empty local and newer timestamps', () => {
  const emptyLocal = { buildings: [], streets: [], updatedAt: '2026-12-25T12:00:00.000Z' };
  const olderRemote = { buildings: [{ id: 'b1' } as never], updatedAt: '2026-12-24T12:00:00.000Z' };
  const newerRemote = { buildings: [{ id: 'b2' } as never], updatedAt: '2026-12-26T12:00:00.000Z' };

  assert.equal(shouldApplyRemoteEdits(emptyLocal, olderRemote), true);
  assert.equal(shouldApplyRemoteEdits(olderRemote, emptyLocal), false);
  assert.equal(shouldApplyRemoteEdits(olderRemote, newerRemote), true);
  assert.equal(shouldApplyRemoteEdits(newerRemote, olderRemote), false);
});
