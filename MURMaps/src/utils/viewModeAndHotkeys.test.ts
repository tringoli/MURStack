import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEditorToolHotkey, withHotkeyTitle } from './editorHotkeys';
import {
  alignGroundElevationOffset,
  cleanBuildingDescriptionForViewMode,
  cleanBuildingTitleForViewMode,
} from './viewModeFormat';

test('resolveEditorToolHotkey works with layout-independent key codes', () => {
  assert.equal(resolveEditorToolHotkey({ code: 'Digit1' }), 'select');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyV' }), 'select');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyB' }), 'add-building');
  assert.equal(resolveEditorToolHotkey({ code: 'Digit3' }), 'add-street');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyR' }), 'add-street');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyP' }), 'add-poi');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyT' }), 'add-place');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyL' }), 'add-land');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyM' }), 'move-transit');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyG' }), 'synthesis');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyE' }), 'delete-area');
  assert.equal(resolveEditorToolHotkey({ code: 'KeyB', ctrlKey: true }), null);
  assert.equal(resolveEditorToolHotkey({ code: 'KeyB', shiftKey: true }), null);
});

test('withHotkeyTitle appends hotkey badge cleanly', () => {
  assert.equal(withHotkeyTitle('Здание', 'tool-building'), 'Здание (2 / B)');
  assert.equal(withHotkeyTitle('Гибрид', 'action-hybrid'), 'Гибрид (H)');
});

test('cleanBuildingTitleForViewMode strips auto-measured dimensions suffix', () => {
  assert.equal(cleanBuildingTitleForViewMode('Строение 44 (30×60 м)'), 'Строение 44');
  assert.equal(cleanBuildingTitleForViewMode('Угловое строение 10 (78×69 м)'), 'Угловое строение 10');
  assert.equal(cleanBuildingTitleForViewMode('Центральный вокзал'), 'Центральный вокзал');
});

test('cleanBuildingDescriptionForViewMode strips technical Y and dimension lines', () => {
  const auto = 'Крыша: плоская (Y=100, земля Y=66). Габариты 30×60 м, высота 34 м (9 эт.).';
  assert.equal(cleanBuildingDescriptionForViewMode(auto), undefined);
  const mixed = 'Музей городского электротранспорта. Крыша: плоская (Y=90, земля Y=66).';
  assert.equal(
    cleanBuildingDescriptionForViewMode(mixed),
    'Музей городского электротранспорта'
  );
  assert.equal(cleanBuildingDescriptionForViewMode('Библиотека им. Чехова'), 'Библиотека им. Чехова');
});

test('alignGroundElevationOffset flattens tiny ground jitter while preserving bridges and tunnels', () => {
  assert.equal(alignGroundElevationOffset(66, 67), 0);
  assert.equal(alignGroundElevationOffset(67, 67), 0);
  assert.equal(alignGroundElevationOffset(68.5, 67), 0);
  assert.equal(alignGroundElevationOffset(75, 67), 8);
  assert.equal(alignGroundElevationOffset(55, 67), -12);
  assert.equal(alignGroundElevationOffset(200, 67), 82);
  assert.equal(alignGroundElevationOffset(10, 67), -22);
});
