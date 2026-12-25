/**
 * Layout-independent keyboard shortcut definitions for the MURMaps editor.
 * Matches `KeyboardEvent.code` so shortcuts work identically on English and Russian layouts.
 */

export type EditorHotkeyId =
  | 'tool-select'
  | 'tool-building'
  | 'tool-street'
  | 'tool-poi'
  | 'tool-place'
  | 'tool-land'
  | 'tool-transit'
  | 'tool-synthesis'
  | 'tool-eraser'
  | 'action-exit'
  | 'action-undo'
  | 'action-redo'
  | 'action-hybrid'
  | 'action-relief'
  | 'action-toggle-drawer'
  | 'action-toggle-multi'
  | 'action-save'
  | 'action-delete'
  | 'action-export'
  | 'action-reset-view'
  | 'street-elev-up'
  | 'street-elev-down'
  | 'street-elev-ground'
  | 'street-elev-mode'
  | 'street-pop-point'
  | 'street-reverse'
  | 'building-draw-wing'
  | 'building-merge'
  | 'building-split'
  | 'building-rotate-left'
  | 'building-rotate-right'
  | 'building-shape-freeform'
  | 'building-snap-road'
  | 'building-snap-building'
  | 'land-snap'
  | 'land-kind-park'
  | 'land-kind-water'
  | 'land-kind-square'
  | 'finish-draft';

export interface EditorHotkeySpec {
  id: EditorHotkeyId;
  badge: string;
  label: string;
  /** Event.code values matched when no Ctrl/Meta/Alt modifier is pressed (unless specified). */
  codes?: readonly string[];
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export const EDITOR_HOTKEYS: Record<EditorHotkeyId, EditorHotkeySpec> = {
  'tool-select': { id: 'tool-select', badge: '1 / V', label: 'Выбор', codes: ['Digit1', 'KeyV'] },
  'tool-building': { id: 'tool-building', badge: '2 / B', label: 'Здание', codes: ['Digit2', 'KeyB'] },
  'tool-street': { id: 'tool-street', badge: '3 / R', label: 'Дорога / ЖД', codes: ['Digit3', 'KeyR'] },
  'tool-poi': { id: 'tool-poi', badge: '4 / P', label: 'Метка', codes: ['Digit4', 'KeyP'] },
  'tool-place': { id: 'tool-place', badge: '5 / T', label: 'Города / Районы', codes: ['Digit5', 'KeyT'] },
  'tool-land': { id: 'tool-land', badge: '6 / L', label: 'Территории', codes: ['Digit6', 'KeyL'] },
  'tool-transit': { id: 'tool-transit', badge: '7 / M', label: 'Линии и остановки', codes: ['Digit7', 'KeyM'] },
  'tool-synthesis': { id: 'tool-synthesis', badge: '8 / G', label: 'Синтез', codes: ['Digit8', 'KeyG'] },
  'tool-eraser': { id: 'tool-eraser', badge: '9 / E', label: 'Ластик', codes: ['Digit9', 'KeyE'] },

  'action-exit': { id: 'action-exit', badge: 'Q', label: 'На карту', codes: ['KeyQ'] },
  'action-undo': { id: 'action-undo', badge: 'Ctrl+Z', label: 'Отменить', codes: ['KeyZ'], ctrl: true },
  'action-redo': { id: 'action-redo', badge: 'Ctrl+Y', label: 'Вернуть', codes: ['KeyY'], ctrl: true },
  'action-hybrid': { id: 'action-hybrid', badge: 'H', label: 'Гибрид', codes: ['KeyH'] },
  'action-relief': { id: 'action-relief', badge: 'F', label: 'Рельеф', codes: ['KeyF'] },
  'action-toggle-drawer': { id: 'action-toggle-drawer', badge: 'I', label: 'Свойства', codes: ['KeyI', 'BracketLeft'] },
  'action-toggle-multi': { id: 'action-toggle-multi', badge: 'X', label: 'Мультивыделение', codes: ['KeyX'] },
  'action-save': { id: 'action-save', badge: 'Ctrl+S', label: 'Сохранить', codes: ['KeyS'], ctrl: true },
  'action-delete': { id: 'action-delete', badge: 'Del', label: 'Удалить', codes: ['Delete', 'Backspace'] },
  'action-export': { id: 'action-export', badge: 'Ctrl+E', label: 'Экспорт JSON', codes: ['KeyE'], ctrl: true },
  'action-reset-view': { id: 'action-reset-view', badge: '0', label: 'Сбросить вид', codes: ['Digit0'] },

  'street-elev-up': { id: 'street-elev-up', badge: 'Shift++', label: 'Выше +2 м', codes: ['Equal', 'NumpadAdd'], shift: true },
  'street-elev-down': { id: 'street-elev-down', badge: 'Shift+−', label: 'Ниже −2 м', codes: ['Minus', 'NumpadSubtract'], shift: true },
  'street-elev-ground': { id: 'street-elev-ground', badge: 'Z', label: 'Уровень земли', codes: ['KeyZ'] },
  'street-elev-mode': { id: 'street-elev-mode', badge: 'Y', label: 'Режим по высоте', codes: ['KeyY'] },
  'street-pop-point': { id: 'street-pop-point', badge: 'Bksp', label: 'Шаг назад', codes: ['Backspace'] },
  'street-reverse': { id: 'street-reverse', badge: 'Alt+D', label: 'Развернуть', codes: ['KeyD'], alt: true },

  'building-draw-wing': { id: 'building-draw-wing', badge: 'W', label: 'Нарисовать корпус', codes: ['KeyW'] },
  'building-merge': { id: 'building-merge', badge: 'U', label: 'Объединить', codes: ['KeyU'] },
  'building-split': { id: 'building-split', badge: 'K', label: 'Разделить', codes: ['KeyK'] },
  'building-rotate-left': { id: 'building-rotate-left', badge: 'Alt+←', label: 'Повернуть −15°', codes: ['ArrowLeft'], alt: true },
  'building-rotate-right': { id: 'building-rotate-right', badge: 'Alt+→', label: 'Повернуть +15°', codes: ['ArrowRight'], alt: true },
  'building-shape-freeform': { id: 'building-shape-freeform', badge: 'N', label: 'Лепить форму', codes: ['KeyN'] },
  'building-snap-road': { id: 'building-snap-road', badge: 'A', label: 'Выравнивание по дорогам', codes: ['KeyA'] },
  'building-snap-building': { id: 'building-snap-building', badge: 'S', label: 'Стык к зданиям', codes: ['KeyS'] },

  'land-snap': { id: 'land-snap', badge: 'S', label: 'Привязка к узлам', codes: ['KeyS'] },
  'land-kind-park': { id: 'land-kind-park', badge: 'J', label: 'Парк', codes: ['KeyJ'] },
  'land-kind-water': { id: 'land-kind-water', badge: 'W', label: 'Водоём', codes: ['KeyW'] },
  'land-kind-square': { id: 'land-kind-square', badge: 'K', label: 'Площадь', codes: ['KeyK'] },

  'finish-draft': { id: 'finish-draft', badge: 'Enter', label: 'Завершить / создать', codes: ['Enter'] },
};

export interface KeyEventLike {
  code: string;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/**
 * Resolves a pressed key event to a top-level editor hotkey action (or null).
 * Uses `code` so Russian/English layouts both work seamlessly.
 */
export function resolveEditorToolHotkey(
  e: KeyEventLike
):
  | 'select'
  | 'add-building'
  | 'add-street'
  | 'add-poi'
  | 'add-place'
  | 'add-land'
  | 'move-transit'
  | 'synthesis'
  | 'delete-area'
  | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  switch (e.code) {
    case 'Digit1':
    case 'KeyV':
      return 'select';
    case 'Digit2':
    case 'KeyB':
      return 'add-building';
    case 'Digit3':
    case 'KeyR':
      return 'add-street';
    case 'Digit4':
    case 'KeyP':
      return 'add-poi';
    case 'Digit5':
    case 'KeyT':
      return 'add-place';
    case 'Digit6':
    case 'KeyL':
      return 'add-land';
    case 'Digit7':
    case 'KeyM':
      return 'move-transit';
    case 'Digit8':
    case 'KeyG':
      return 'synthesis';
    case 'Digit9':
    case 'KeyE':
      return 'delete-area';
    default:
      return null;
  }
}

export function withHotkeyTitle(label: string, id: EditorHotkeyId): string {
  const spec = EDITOR_HOTKEYS[id];
  return spec ? `${label} (${spec.badge})` : label;
}
