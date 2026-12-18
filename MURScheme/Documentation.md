# MURScheme — Техническая документация для разработчиков

> *Актуально на 18 декабря 2026 года*
>
> Версия кода: **beta 7**. Документ описывает архитектуру моно-файла, модель состояния `STATE`, конвейер рендеринга SVG, алгоритм пучкования по общим нодам, расширенные стили линий/станций/пересадок/бейджей, систему ввода и мультивыделения, локализацию, библиотеку векторных иконок, многослойный экспорт, точки расширения и известные особенности кодовой базы.

---

## Оглавление

1. [Архитектура и философия](#1-архитектура-и-философия)
2. [Карта модулей и порядок загрузки](#2-карта-модулей-и-порядок-загрузки)
3. [Модель состояния `STATE`](#3-модель-состояния-state)
4. [История изменений `HISTORY`](#4-история-изменений-history)
5. [Конвейер рендеринга SVG, слои и авто-контраст](#5-конвейер-рендеринга-svg-слои-и-авто-контраст)
6. [Координаты, трансформации и LOD](#6-координаты-трансформации-и-lod)
7. [Математические утилиты](#7-математические-утилиты)
8. [Пучки линий и приоритизация (`recalculateBundlesBySharedNodes`)](#8-пучки-линий-и-приоритизация-recalculatebundlesbysharednodes)
9. [Геометрия станций, стилей линий, пересадок и подписей](#9-геометрия-станций-стилей-линий-пересадок-и-подписей)
10. [Терминалы: генерация, раскладка и связь с подписями](#10-терминалы-генерация-раскладка-и-связь-с-подписями)
11. [Система ввода, навигация и мультивыделение](#11-система-ввода-навигация-и-мультивыделение)
12. [Инструменты (`tools`), стрелки и номера на линиях (UX 2.0)](#12-инструменты-tools-стрелки-и-номера-на-линиях-ux-20)
13. [Выделение, панели свойств, свободный текст и POI](#13-выделение-панели-свойств-свободный-текст-и-poi)
14. [Контекстное меню](#14-контекстное-меню)
15. [Экспорт (SVG, Растр, PDF, PdfCraft, VectorCraft, FigCraft, PhotoCraft .ora)](#15-экспорт-svg-растр-pdf-pdfcraft-vectorcraft-figcraft-photocraft-ora)
16. [Share / Read-Only](#16-share--read-only)
17. [I18N — двунаправленная локализация и авто-наблюдатель](#17-i18n--двунаправленная-локализация-и-авто-наблюдатель)
18. [DBG — консоль отладки](#18-dbg--консоль-отладки)
19. [Публичный API `MURSchemeAPI` и библиотека иконок](#19-публичный-api-murschemeapi-и-библиотека-иконок)
20. [Рецепты расширения](#20-рецепты-расширения)
21. [Производительность и LOD](#21-производительность-и-lod)
22. [Известные особенности и подводные камни](#22-известные-особенности-и-подводные-камни)
23. [Справочник DOM-идентификаторов](#23-справочник-dom-идентификаторов)
24. [Справочник клавиш и жестов](#24-справочник-клавиш-и-жестов)

---

## 1. Архитектура и философия

MURScheme построен как **моно-файл** без сборщика: единственный HTML-документ (`MURScheme.html`) с inline-CSS (адаптация темы **GTK Adwaita Dark**) и inline-JS. Такой подход обеспечивает:

- **Автономность** — достаточно открыть `MURScheme.html` в любом современном браузере без сервера и установки. Опциональные CDN-библиотеки (`JSZip 3.10.1` и `pako 2.1.0`) используются только для сборки послойных архивов `.ora` (PhotoCraft) и сжатых послойных `.pdf` (PdfCraft).
- **Простой шаринг** — проект сохраняется в `.json`, упаковывается в автономный HTML-файл режима просмотра (`MURScheme_view.html`) или передаётся в URL-хэше `#data=...`.
- **Прозрачность кода** — отсутствие транспиляции, бандлеров и `node_modules`.

Ключевые архитектурные принципы:

| Принцип | Реализация |
|---|---|
| **Единое состояние** | Все данные схемы и служебные флаги интерфейса хранятся в одном объекте `STATE`. |
| **Императивный рендер** | Функции `render*()` полностью пересобирают свои SVG-слои (`innerHTML = ''`), исключая рассинхронизацию DOM и модели данных. |
| **Ручной SVG DOM** | Прямое создание примитивов через `document.createElementNS('http://www.w3.org/2000/svg', ...)`. |
| **Логическое разделение через объекты** | `I18N`, `DBG`, `STATE`, `HISTORY`, `SMOOTH_NAV`, `MURSchemeAPI` находятся в области видимости основного скрипта и обмениваются данными через `STATE`. |
| **Снимки истории** | `HISTORY` хранит JSON-снимки `STATE` (стеки `undoStack` / `redoStack`). |
| **Read-only режим** | Класс `body.read-only-mode` и флаг `STATE.isReadOnly` скрывают панели редактирования и переводят холст в режим просмотра. |
| **Изолированные слои SVG** | Каждый тип объектов рисуется в отдельной группе `<g>` внутри `#world-layer`, что напрямую транслируется в слои при экспорте в Inkscape / Figma / OpenRaster / PDF OCG. |

---

## 2. Карта модулей и порядок загрузки

Структура `MURScheme.html` сверху вниз:

1. `<style>` (строки ~10–1008) — стили GTK Adwaita Dark, адаптивная верстка, мобильная панель-шторка, стили `read-only-mode`.
2. `<body>` (строки ~1010–3029) — верхняя панель `<header>`, рабочая область `#viewport` с `<svg id="canvas-svg">`, правая аккордеон-панель свойств и списков, контекстное меню `#ctx-menu`, консоль отладки `#debug-console-drawer`.
3. `<script>` (строки ~3030–3044) — изолированный перехватчик критических ошибок загрузки/парсинга.
4. Внешние библиотеки (строки ~3047–3048): `jszip.min.js` (`3.10.1`) и `pako.min.js` (`2.1.0`).
5. Основной `<script>` (строки ~3073–20775).

### Логические модули основного скрипта (в порядке объявления)

| Модуль | Диапазон / ключевые символы | Ответственность |
|---|---|---|
| **I18N** | ~3073–4358 (`I18N`) | Двунаправленные словари RU/EN, шаблоны `patterns`, обратный словарь `_reverseLookup`, `t()`, `applyToDOM()`, `MutationObserver` и загрузка `.json`-локалей |
| **DBG** | ~4359–4567 (`DBG`, `window.onerror`) | Логирование, перевод логов при смене языка, счётчик ошибок, тесты диагностики DOM и рендера (`runDiagnosticsTest`, `dumpStateToLog`, `runRenderTest`, `triggerTestError`) |
| **STATE & HISTORY** | ~4568–4797 (`STATE`, `HISTORY`) | Единое состояние схемы, `createStateSnapshot()`, `getUsedPalette()`, `pushHistory()`, `applyUndo()`, `applyRedo()` |
| **Трансформации и геометрия** | ~4798–6166 | `bind()`, `applyTransform()`, `updateCanvasFrameOverlayFast()`, `screenToWorld()`, `snapToGrid()`, `snapAngle()`, `getOffsetPoints()`, `buildSmoothPath()`, `buildSmoothClosedPath()`, `getLineAllPaths()`, `getLinesAtStation()`, `getStationVisualGeometry()`, `computeTerminalBadgesLayout()`, `computeBestCircle()`, `sanitizePathPoints()` |
| **Авто-контраст и рендереры** | ~6167–11661 | `getContrastColor()`, `applyTextAutoOutline()`, `updateSubstrate()`, `renderGrid()`, `renderTerrain()`, `renderTerrainLabels()`, `renderDecorations()`, `createArrowSvgElement()`, `appendPortalBrackets()`, `renderLines()`, `renderHandles()`, `generateAutoTerminals()`, `computeTerminalBadgeLayout()`, `computeLabelPlacementAroundBox()`, `renderTerminals()`, `renderStations()`, `renderStationLabel()`, `renderTransfers()`, `renderLegend()`, `renderTempLine()`, `renderMapInfo()`, `renderCanvasFrame()`, `refreshCanvas()` |
| **Выделение и UI свойств** | ~11662–13624 | Аккордеоны (`toggleAccordion`, `initDynamicAccordions`), панели `selectLine`, `selectStation`, `selectTerminal`, `selectTransfer`, `selectDecoration`, `selectTariffZone`, `selectTerrainLabel`, `selectPoiObject`, приоритизация линий (`moveLineBasePriority`), списки сайдбара, синхронизация форм терминалов и легенды |
| **Перевод карты, пучки и кисть** | ~13625–14654 | `translateText()`, `autoTranslateAllMap()`, `autoPlaceStationsOnActiveLine()`, `finishCurrentLine()`, `recalculateBundlesBySharedNodes()`, `autoBundleLines()`, `resetAllBundles()`, `syncBundleCorridorPoints()`, `applyTerrainBrush()`, `floodFillTerrain()` |
| **Конвейер экспорта** | ~14655–15785 | `getExportFraming()`, `prepareExportClone()`, `ensureAllProjectIconsLoaded()`, `buildCleanExportSvg()`, `createCleanSvgCloneForExport()`, `exportSvg()`, `exportCleanRaster()`, `exportPdf()`, `exportOpenRaster()`, `getEmbeddedFontCss()`, `buildLayeredPdfWithAlpha()`, `exportLayeredPdfCraft()`, `exportPdfOrCraft()` |
| **Инструменты, события, навигация и Share** | ~15786–19096 | `setTool()`, `setupEventListeners()`, `SMOOTH_NAV`, буфер обмена (`copySelectedItems`, `pasteClipboardItems`, `deleteSelectedItems`), `generateShareLink()`, `downloadStandaloneShare()`, `copyOnlineShareLink()`, `checkReadOnlyUrl()`, `init()` |
| **Мультивыделение и `MURSchemeAPI`** | ~19097–19491 | `normalizeMultiItem()`, `toggleMultiSelectionItem()`, `startMultiSelectionDrag()`, `startWholeLineDrag()`, `updateGroupDrag()`, `finishGroupDrag()`, `window.MURSchemeAPI` |
| **UX 2.0 стрелок/бейджей, Marquee, мобильная панель и Iconify** | ~19492–20775 | `switchLineFeatureSubtab()`, `syncLineArrowsAndBadgesModernUI()`, `createBadgeShapeSVG()`, `drawInteractiveBadgeNode()`, `DOMContentLoaded` (рамка выделения `Shift + ЛКМ`, Ghost Preview, шторка мобильной панели), библиотека иконок (`COMMON_MATERIAL_ICONS`, `ICON_SEARCH_SYNONYMS`, `ensureIconLoaded`, `searchMaterialIconsApi`, `refreshPoiMaterialPickerUI`) |

---

## 3. Модель состояния `STATE`

```javascript
const STATE = {
  // --- Параметры сетки и инструментария ---
  gridStep: 24,
  angleSnap: 45,               // 45 | 15 | 30 | 60 | 75 | 90 | 0
  smoothCurve: true,
  syncFontSize: true,
  currentTool: 'select',
  pinnedSections: ['acc-sec-selected'],

  // --- Навигация и детализация ---
  zoom: 1,
  panX: 400,
  panY: 250,
  lodLevel: 3,                 // 1..5

  // --- Инфо карты и рамка кадра ---
  mapInfo: {
    title: '',
    attribution: '',
    showTitle: true,
    showAttribution: true,
    titleSize: 16,
    attributionSize: 11
  },
  canvasFrame: {
    enabled: false,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080
  },

  // --- Выделение, API и режим просмотра ---
  multiSelection: [],
  marqueeBox: null,
  groupDrag: null,
  clipboard: null,
  isReadOnly: false,
  customLayers: {},

  // --- Подложка, сетка и фон ---
  bgColor: '#1e1e1e',
  showGrid: true,
  gridOpacity: 0.25,
  substrate: {
    url: null,
    x: 0,
    y: 0,
    scale: 1,
    opacity: 0.35,
    visible: true
  },

  // --- Глобальные настройки стиля ---
  fontFamily: "'Inter', sans-serif",
  globalFontSize: 12,
  stationStyle: 'circle',      // 'circle' | 'tick' | 'pill' | 'square' | 'diamond' | 'minimal'
  lineWidth: 6,
  stationRadius: 6,
  bundleGap: 1.5,
  autoContrast: true,
  textOutline: true,

  // --- Терминалы и легенда ---
  terminals: {
    enabled: true,
    autoGenerate: true,
    items: []                  // [{ id, lineId, pointIdx, branchIdx, text, x, y, shape, size, manualPos, ... }]
  },
  legend: {
    enabled: true,
    x: 40,
    y: 40,
    title: 'Легенда',
    columns: 1,
    bgOpacity: 0.85,
    showEmpty: false,
    items: []
  },

  // --- Данные схемы ---
  lines: [],                   // [{ id, name, color, width, style, dash, casing, points, branches, arrows, badges, ... }]
  stations: [],                // [{ id, name, nameEn, x, y, lineIds, style, radius, labelPos, labelOffset, ... }]
  transfers: [],               // [{ id, stationIds, style, color, width, manualShape, ... }]
  decorations: [],             // [{ id, type, points, color, width, fill, opacity, text, ... }]
  tariffZones: [],             // [{ id, name, points, color, opacity, borderStyle, ... }]
  terrain: {                   // Карта рельефа/воды/парков (сетка ячеек или полигоны)
    cellSize: 24,
    cells: {},                 // "gx,gy": 'water' | 'park' | 'urban' | ...
    opacity: 0.5,
    smooth: true
  },
  terrainLabels: [],           // [{ id, text, x, y, angle, size, color, type }]
  poiObjects: [],              // [{ id, icon, label, x, y, size, color, bgColor, shape }]

  // --- Текущие активные выделения ---
  selectedLineId: null,
  selectedStationId: null,
  selectedTerminalId: null,
  selectedTransferId: null,
  selectedDecorationId: null,
  selectedTariffZoneId: null,
  selectedTerrainLabelId: null,
  selectedPoiId: null,

  // --- Временное состояние рисования ---
  drawingLine: null,
  drawingBranch: null,
  drawingDeco: null,
  drawingZone: null
};
```

---

## 4. История изменений `HISTORY`

Объект `HISTORY` реализует стек Undo/Redo через сериализацию состояния:

- `HISTORY.undoStack` / `HISTORY.redoStack` — массивы JSON-строк (лимит глубины: 50–100 шагов).
- `createStateSnapshot()` — сериализует только персистентные данные схемы (исключая временные флаги вроде `groupDrag`, `marqueeBox`, `drawingLine`).
- `pushHistory(reason)` — сохраняет снимок в `undoStack`, очищает `redoStack`, обновляет состояние кнопок в `<header>`.
- `applyUndo()` / `applyRedo()` — восстанавливает `STATE`, перепривязывает выделения (сбрасывая несуществующие ID) и вызывает `refreshCanvas()` + обновление сайдбара.

---

## 5. Конвейер рендеринга SVG, слои и авто-контраст

Внутри `<svg id="canvas-svg">` находится единая трансформируемая группа `<g id="world-layer">`. Порядок дочерних слоёв (снизу вверх по Z-индексу):

1. `#layer-substrate` — растровая подложка (карта-референс).
2. `#layer-grid` — координатная сетка (с шагом `STATE.gridStep`).
3. `#layer-terrain` — слои местности (вода, парки, районы).
4. `#layer-tariff-zones` — тарифные зоны (полупрозрачные полигоны с контуром).
5. `#layer-decorations` — декоративные элементы (реки, дороги, рамки, свободный текст).
6. `#layer-terrain-labels` — подписи объектов местности.
7. `#layer-lines` — линии транспорта, обводки (casing), стрелки направления, номера/бейджи на линиях и порталы.
8. `#layer-transfers` — контуры и соединители пересадочных узлов.
9. `#layer-stations` — маркеры станций и их подписи.
10. `#layer-terminals` — конечные бейджи/терминалы линий.
11. `#layer-poi` — объекты интереса (POI) с векторными иконками Material Icons / Iconify.
12. `#layer-handles` — интерактивные узлы редактирования (вершины линий, контрольные точки, ручки перетаскивания).
13. `#layer-temp` — превью строящейся линии, Ghost Preview, рамка выделения Marquee.
14. `#layer-legend` — блок легенды схемы.
15. `#layer-map-info` — заголовок и атрибуция карты.
16. `#layer-canvas-frame` — визуальная рамка области кадра/экспорта.

### Авто-контраст и обводка текста

- `getContrastColor(hex)` вычисляет относительную яркость (luminance) цвета и возвращает `#ffffff` или `#111111`.
- `applyTextAutoOutline(textEl)` при включённом `STATE.textOutline` добавляет SVG-атрибут `paint-order: stroke` и `stroke` цветом фона `STATE.bgColor`, чтобы подписи читались поверх линий и подложки.

---

## 6. Координаты, трансформации и LOD

- **Экран $\leftrightarrow$ Мир**: `screenToWorld(clientX, clientY)` переводит координаты события мыши в мировые координаты SVG с учётом `getBoundingClientRect()`, `STATE.panX`, `STATE.panY` и `STATE.zoom`.
- **Трансформация мира**: `applyTransform()` задаёт `transform="translate(panX, panY) scale(zoom)"` на `#world-layer` и обновляет быстрый оверлей рамки кадра (`updateCanvasFrameOverlayFast()`).
- **LOD (`STATE.lodLevel`)**: уровни детализации от `1` до `5` управляют видимостью мелких подписей, второстепенных узлов и плотностью сетки при сильном отдалении камеры.

---

## 7. Математические утилиты

- `snapToGrid(x, y)` — привязка координат к ближайшему узлу сетки `STATE.gridStep`.
- `snapAngle(p0, p1, stepDeg)` — привязка сегмента к октолинеарным (45°) или произвольным угловым шагам (15°/30°/60°/90°).
- `getOffsetPoints(points, offset)` — построение эквидистантной (смещённой) полилинии для параллельных линий в пучках с корректной обработкой острых углов (miter limit).
- `buildSmoothPath(points, radius)` и `buildSmoothClosedPath(points, radius)` — скругление углов полилиний квадратичными кривыми Безье (`Q`) с адаптивным радиусом, не превышающим половину длины прилегающего сегмента.
- `computeBestCircle(points)` — вычисление описанной окружности для групповых пересадок.
- `sanitizePathPoints(points)` — удаление дублирующихся и коллинеарных точек перед рендером и пучкованием.

---

## 8. Пучки линий и приоритизация (`recalculateBundlesBySharedNodes`)

Алгоритм автоматического пучкования (bundling) разводит параллельно идущие линии, разделяющие общие сегменты (по совпадающим парам узлов):

1. Для каждого сегмента `(A, B)` собираются все линии, проходящие через него (в прямом или обратном направлении).
2. Линии сортируются по базовому приоритету (`basePriority`, управляемому через `moveLineBasePriority()`).
3. Вычисляется боковое смещение (`offset`) каждой линии относительно оси коридора с учётом ширин линий и `STATE.bundleGap`.
4. `syncBundleCorridorPoints()` синхронизирует геометрию при перетаскивании общих узлов, чтобы пучок двигался как единое целое.
5. `autoBundleLines()` и `resetAllBundles()` позволяют пересчитать или сбросить все смещения пучков.

---

## 9. Геометрия станций, стилей линий, пересадок и подписей

- **Стили линий**: сплошная (`solid`), пунктирная (`dashed`), штрих-пунктирная, двойная/железнодорожная с обводкой (`casing`), строящаяся, а также декоративные порталы (`appendPortalBrackets()`).
- **Стили станций**: `circle`, `tick` (засечка), `pill` (капсула для пересадок), `square`, `diamond`, `minimal`.
- **Геометрия станций**: `getStationVisualGeometry(st)` определяет реальную позицию маркера с учётом смещения линии в пучке (`getLinesAtStation()`).
- **Пересадки**: автоматический и ручной расчёт соединителей между станциями (`renderTransfers()`): капсулы, соединительные линии, круговые хабы.
- **Подписи станций**: `renderStationLabel()` поддерживает двуязычные подписи (`name` + `nameEn`), 8 направлений привязки, ручное смещение (`labelOffset`) и перенос строк.

---

## 10. Терминалы: генерация, раскладка и связь с подписями

- `generateAutoTerminals()` автоматически находит конечные точки всех линий и ответвлений и создаёт для них бейджи (номера/буквы маршрутов).
- `computeTerminalBadgeLayout()` и `computeTerminalBadgesLayout()` предотвращают наложение бейджей, если несколько линий заканчиваются в одном узле.
- `computeLabelPlacementAroundBox()` подбирает оптимальное положение подписи конечной станции относительно габаритов терминального бейджа.

---

## 11. Система ввода, навигация и мультивыделение

- **Плавная навигация (`SMOOTH_NAV`)**: инерционное панорамирование (СКМ, `Space + ЛКМ` или инструмент «Рука») и плавный зум к курсору колесом мыши / тачпадом.
- **Мультивыделение**:
  - `Shift + клик` — добавление/удаление элемента из `STATE.multiSelection` (`toggleMultiSelectionItem()`).
  - `Shift + ЛКМ + перетаскивание` на пустом месте — рамка выделения (**Marquee**).
  - Групповое перетаскивание (`startMultiSelectionDrag()`, `updateGroupDrag()`, `finishGroupDrag()`) синхронно перемещает станции, узлы линий, декорации, POI и подписи с единой записью в `HISTORY`.
- **Буфер обмена**: `Ctrl+C` / `Ctrl+V` (`copySelectedItems`, `pasteClipboardItems`) и `Delete` / `Backspace` (`deleteSelectedItems`).

---

## 12. Инструменты (`tools`), стрелки и номера на линиях (UX 2.0)

Переключение инструментов выполняется через `setTool(toolName)`:

- `select` — выделение и редактирование объектов/узлов.
- `pan` — перемещение холста.
- `line` / `branch` — рисование основной линии или ответвления от существующего узла (с Ghost Preview).
- `station` — расстановка станций на линиях или свободно.
- `transfer` — создание пересадочных связей между станциями.
- `decoration` / `text` — рисование декоративных линий, полигонов и свободного текста.
- `tariff` — рисование полигонов тарифных зон.
- `terrain` / `terrain-fill` — кисть и заливка местности (`applyTerrainBrush`, `floodFillTerrain`).
- `poi` — размещение иконок POI.

### Стрелки и номера (бейджи) на линиях (UX 2.0)

В панели выбранной линии выделены подвкладки (`switchLineFeatureSubtab()`, `syncLineArrowsAndBadgesModernUI()`):
- **Стрелки направления** (`createArrowSvgElement()`) — размещаются вдоль сегментов с настраиваемым направлением, стилем и шагом.
- **Интерактивные бейджи/номера** (`createBadgeShapeSVG()`, `drawInteractiveBadgeNode()`) — круглые, квадратные, ромбовидные или шестиугольные маркеры с номером линии, которые можно перетаскивать прямо вдоль траектории линии.

---

## 13. Выделение, панели свойств, свободный текст и POI

Правая панель построена на динамических аккордеонах (`toggleAccordion()`, `initDynamicAccordions()`) с возможностью закрепления секций (`STATE.pinnedSections`). При выборе объекта открывается соответствующий инспектор:

- `selectLine` — цвет, ширина, стиль, приоритет в пучке, стрелки, бейджи, авто-расстановка станций (`autoPlaceStationsOnActiveLine()`).
- `selectStation` — названия (основное + EN), стиль маркера, радиус, положение подписи.
- `selectTerminal` — форма, размер, текст и позиция конечного бейджа.
- `selectTransfer` — стиль и состав пересадочного узла.
- `selectDecoration` — геометрия, заливка, обводка, типографика для свободного текста.
- `selectTariffZone` — название, цвет, прозрачность, тип границы.
- `selectTerrainLabel` — текст, угол поворота, размер.
- `selectPoiObject` — выбор векторной иконки из встроенного каталога или поиска Iconify, размер, цвет, форма подложки.

---

## 14. Контекстное меню

Элемент `#ctx-menu` вызывается по ПКМ на холсте или объекте. Содержимое динамически адаптируется под тип цели:
- для узла линии — добавить станцию, начать ответвление, удалить узел;
- для станции — переименовать, создать пересадку, удалить;
- для пустого места — вставить из буфера, сбросить зум, добавить текст/POI.

---

## 15. Экспорт (SVG, Растр, PDF, PdfCraft, VectorCraft, FigCraft, PhotoCraft .ora)

Конвейер экспорта опирается на `getExportFraming()` (границы всех объектов или активная рамка `STATE.canvasFrame`) и `ensureAllProjectIconsLoaded()` (подгрузка всех внешних SVG-иконок перед сборкой):

| Формат | Функция | Особенности |
|---|---|---|
| **SVG** | `exportSvg()` | Чистый самодостаточный SVG с встроенными шрифтами (`getEmbeddedFontCss()`). |
| **VectorCraft / FigCraft** | `buildCleanExportSvg()` | SVG с сохранением иерархии именованных групп `<g>` для корректного импорта слоёв в Inkscape и Figma. |
| **PNG / WebP (Растр)** | `exportCleanRaster()` | Рендер SVG через `Image` $\rightarrow$ `<canvas>` с настраиваемым масштабом (`scale` 1x–4x) и прозрачным или цветным фоном. |
| **PDF (базовый)** | `exportPdf()` | Печать / экспорт векторного документа. |
| **PdfCraft (Послойный PDF)** | `exportLayeredPdfCraft()` / `buildLayeredPdfWithAlpha()` | Генерация многослойного PDF с поддержкой OCG-слоёв (Optional Content Groups), прозрачности (ExtGState) и zlib-сжатия через `pako`. |
| **PhotoCraft (.ora)** | `exportOpenRaster()` | Сборка архива OpenRaster (`.ora`) через `JSZip` с раздельными растровыми PNG-слоями и `stack.xml` для Krita / GIMP. |

---

## 16. Share / Read-Only

- **Онлайн-ссылка (`copyOnlineShareLink()` / `generateShareLink()`)** — сжимает состояние схемы и кодирует его в URL-хэш `#data=...`.
- **Автономный HTML (`downloadStandaloneShare()`)** — встраивает текущий `STATE` в копию `MURScheme.html` с флагом `isReadOnly = true` и скачивает готовый файл `MURScheme_view.html`.
- **Инициализация (`checkReadOnlyUrl()`)** — при открытии ссылки с `#data=...` или встроенного JSON активирует `body.read-only-mode`, оставляя пользователю только панорамирование, зум и просмотр легенды.

---

## 17. I18N — двунаправленная локализация и авто-наблюдатель

Модуль `I18N` поддерживает мгновенное переключение между русским (`ru`) и английским (`en`), а также загрузку пользовательских `.json`-словарей:

- `I18N.t(key, ...args)` — перевод строк и шаблонов из `I18N.patterns`.
- `_reverseLookup` — обратный индекс для перевода динамических текстов, уже вставленных в DOM.
- `applyToDOM()` — обход элементов с `data-i18n`, `title`, `placeholder`.
- `MutationObserver` — автоматический перевод вновь создаваемых элементов интерфейса.
- Встроенный переводчик карты (`translateText()`, `autoTranslateAllMap()`) — транслитерация и перевод названий станций на английский.

---

## 18. DBG — консоль отладки

Выдвижная панель `#debug-console-drawer` предоставляет инструменты для разработчиков:
- перехват `window.onerror` и подсчёт ошибок;
- логирование с уровнями (`info`, `warn`, `error`) и авто-переводом сообщений;
- `runDiagnosticsTest()` — проверка целостности DOM-элементов и слоёв SVG;
- `dumpStateToLog()` — выгрузка текущего `STATE` в консоль;
- `runRenderTest()` — замер времени полного цикла `refreshCanvas()`.

---

## 19. Публичный API `MURSchemeAPI` и библиотека иконок

### `window.MURSchemeAPI`

Предоставляет программный доступ к редактору из консоли браузера или пользовательских скриптов:
- чтение и модификация `STATE`;
- программное добавление линий, станций, POI и пользовательских SVG-слоёв (`STATE.customLayers`);
- вызов `refreshCanvas()`, `pushHistory()`, экспортных функций и управления камерой.

### Библиотека иконок (Material Icons / Iconify)

- `COMMON_MATERIAL_ICONS` — встроенный набор часто используемых транспортных и городских иконок (доступны офлайн).
- `ICON_SEARCH_SYNONYMS` — словарь синонимов (RU/EN) для удобного поиска.
- `searchMaterialIconsApi(query)` и `ensureIconLoaded(name)` — асинхронный поиск и кеширование векторных SVG-путей через Iconify API.
- `refreshPoiMaterialPickerUI()` — обновление галереи выбора иконок в панели POI.

---

## 20. Рецепты расширения

1. **Добавление нового типа объекта**:
   - Добавить массив в `STATE` и включить его в `createStateSnapshot()`.
   - Создать группу `<g id="layer-my-type">` в `#world-layer`.
   - Написать `renderMyType()` и вызвать её в `refreshCanvas()`.
   - Добавить инструмент в `setTool()`, обработчики в `setupEventListeners()` и панель свойств `selectMyType()`.
2. **Добавление нового стиля линии или станции**:
   - Расширить `<select>` в правой панели свойств.
   - Добавить ветку рендера в `renderLines()` или `renderStations()`.
3. **Пользовательский слой через API**:
   - Зарегистрировать callback в `STATE.customLayers['myLayer']` и вызвать `refreshCanvas()`.

---

## 21. Производительность и LOD

- При панорамировании и зуме перерендер SVG **не выполняется** — обновляется только CSS/SVG-атрибут `transform` на `#world-layer`.
- Во время перетаскивания узлов перерисовываются преимущественно затронутые слои, а тяжёлые операции (запись в `HISTORY`, полный пересчёт легенды) выполняются по `pointerup`.
- Уровень детализации `STATE.lodLevel` скрывает избыточные элементы на малых масштабах.

---

## 22. Известные особенности и подводные камни

- **Офлайн-ограничения**: без интернета недоступны `JSZip` (`.ora`), `pako` (сжатый `PdfCraft`) и внешний поиск Iconify (встроенные иконки из `COMMON_MATERIAL_ICONS` продолжают работать).
- **Снимки `HISTORY`**: хранят глубокие JSON-копии; на очень больших схемах с плотной сеткой `terrain.cells` размер стека может расти.
- **Экспорт шрифтов**: для точного совпадения метрик текста в SVG/PDF желательно наличие используемого шрифта в системе или его встраивание через `getEmbeddedFontCss()`.

---

## 23. Справочник DOM-идентификаторов

| ID | Назначение |
|---|---|
| `#viewport` | Контейнер рабочей области |
| `#canvas-svg` | Основной SVG-холст |
| `#world-layer` | Корневая трансформируемая группа мира |
| `#layer-substrate`, `#layer-grid`, `#layer-terrain`, `#layer-tariff-zones`, `#layer-decorations`, `#layer-terrain-labels`, `#layer-lines`, `#layer-transfers`, `#layer-stations`, `#layer-terminals`, `#layer-poi`, `#layer-handles`, `#layer-temp`, `#layer-legend`, `#layer-map-info`, `#layer-canvas-frame` | Слои рендеринга SVG |
| `#ctx-menu` | Контекстное меню |
| `#debug-console-drawer` | Выдвижная консоль отладки |
| `#acc-sec-selected` | Аккордеон свойств выделенного объекта |

---

## 24. Справочник клавиш и жестов

| Клавиша / Жест | Действие |
|---|---|
| `Колесо мыши` / `Pinch` | Масштабирование к курсору |
| `СКМ` / `Space + ЛКМ` | Панорамирование холста |
| `Shift + клик` | Добавить/убрать объект из мультивыделения |
| `Shift + ЛКМ + тащить` | Рамка выделения (Marquee) |
| `Ctrl + Z` / `Ctrl + Y` (`Ctrl + Shift + Z`) | Отменить / Повторить |
| `Ctrl + C` / `Ctrl + V` | Копировать / Вставить выделенное |
| `Delete` / `Backspace` | Удалить выделенные объекты |
| `Enter` / `Esc` | Завершить рисование текущей линии / отменить действие |
| `ПКМ` | Открыть контекстное меню |
