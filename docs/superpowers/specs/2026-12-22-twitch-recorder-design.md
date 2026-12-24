# Twitch Recorder — дизайн (спецификация)

Дата: 2026-12-22. Основано на ответах пользователя на уточняющие вопросы.

## Цель

Расширение Chrome (MV3) записывает текущую live-трансляцию Twitch с вкладки
браузера в WebM и вжигает чат поверх видео.

## Подтверждённые требования

| Решение | Значение |
| --- | --- |
| Источник видео | `chrome.tabCapture` (то, что играет в плеере) |
| Контейнер | WebM (`video/webm;codecs=h264,opus` → `vp8,opus` → `vp9,opus` → `video/webm`) |
| Чат | Только вжигание в видео; отдельные файлы чата не сохраняются |
| Контент | Только live-трансляции (без VOD и клипов) |
| UI | Popup + offscreen-документ |
| Платформа | Windows + Chrome (минимум Chrome 116) |
| Параллельность | Одна активная запись |
| Режим без вкладки | HLS-поток Twitch + IRC-чат в offscreen (без вкладки Twitch) |

## Вне рамок (MVP)

VOD/клипы, source-качество, native host, несколько одновременных записей,
sidecar-файлы чата (JSONL/SRT/ASS), восстановление после падения браузера,
экспорт в MP4.

## Архитектура

Компоненты:

- **Popup** (`popup.html`, `src/popup/popup.ts`) — активная вкладка, кнопки
  Start/Stop/Retry/Discard, статус и таймер. Вызывает
  `chrome.tabCapture.getMediaStreamId({ targetTabId })` по клику Start.
- **Service worker** (`background.js`) — оркестратор: чистая машина состояний
  `sessionReducer`, создание offscreen-документа, пересылка команд, запуск
  `chrome.downloads.download` и обработка `chrome.downloads.onChanged`.
  `first-msg=1` → `ChatMessage.firstMessage`; в DOM-режиме Twitch не отдаёт
  этот тег, поэтому `ChatWatcher` помечает `firstMessage` первое сообщение
  каждого автора (`data-a-user`/логин в нижнем регистре, иначе ник) за
  текущую запись. `layoutOverlay` переносит флаг в `OverlayBlock.firstMessage`;
  рендерер перед текстом блока рисует янтарную плашку
  `rgba(255,190,92,0.16)` с рамкой `rgba(255,202,112,0.34)` и внутренней
  акцентной полосой `rgba(255,196,84,0.95)` (слева для правых углов, справа
  для левых; прозрачность плашки следует `block.opacity` при TTL-затухании;
  геометрия панели не меняется).
- **Offscreen-документ** (`offscreen.html`, `reasons: ['USER_MEDIA']`) —
  захват потока вкладки ИЛИ воспроизведение HLS-потока канала через `hls.js`
  (режим без вкладки: токен через GQL, playlist usher, звук через
  `MediaElementAudioSourceNode` → `MediaStreamDestination`, не в динамики; чат
  через IrcChatClient), отрисовка кадров видео + чата на `<canvas>`,
  `MediaRecorder`, запись чанков в OPFS. В режиме вкладки звук не
  воспроизводится пользователю (`AudioContext` не создаётся): Chrome мьютит
  захваченную вкладку, а аудиодорожка потока пишется в файл. Запись идёт в
  фоне, пока вкладка открыта (режим вкладки) или вообще без вкладки Twitch
  (HLS-режим); popup можно закрыть.
- **Content script** (`content.js` на `https://www.twitch.tv/*`) —
  `ChatWatcher`: `MutationObserver` по `document.body` (не по корню чата, чтобы
  перемонтирование/layout-изменения Twitch не ломали захват), парсинг новых
  строк в `ChatMessage`, отправка в offscreen. На старте последние 6 видимых
  строк сразу попадают в оверлей (чат виден сразу даже на тихом канале);
  строка, вставленная до заполнения содержимого, парсится повторно.

Поток записи:

1. Popup: `tabCapture.getMediaStreamId` → `START` в background.
2. Background: `sessionReducer` (idle/saved → starting), создать offscreen,
   `CHAT_START` во вкладку, `OFFSCREEN_START` в offscreen.
3. Offscreen: `getUserMedia` с `chromeMediaSource: "tab"` (звук пользователю не
   возвращается — вкладка заглушена), `video.play()`, canvas размером с видео,
   `captureStream(30)` + аудиодорожка → `MediaRecorder` (timeslice 2000 мс).
   Каждый чанк — `ChunkStore.append` в один открытый на всю запись
   `FileSystemWritableFileStream` (см. «Хранение»); цикл отрисовки `setInterval` ~33 мс:
   кадр видео, затем оверлей чата (`layoutOverlay` + `drawOverlay`).
4. Stop (кнопка, событие `ended` у видеодорожки вкладки или окончание
   HLS-стрима: `#EXT-X-ENDLIST`/`MEDIA_ENDED`, 60 с без новых сегментов в
   live-плейлисте, фатальная ошибка HLS после старта записи): `recorder.stop()` →
   дождаться очереди записи чанков → `ChunkStore.finalize()` → blob URL →
   `REC_SAVE_READY`. При окончании стрима/ошибке HLS запись сохраняется, а не
   удаляется (раньше фатальная ошибка HLS вызывала `failSession` с удалением
   частичного файла).
5. Background: `chrome.downloads.download({ url: blobUrl, filename,
   conflictAction: 'uniquify', saveAs: false })`; по `complete` —
   `OFFSCREEN_SAVE_DONE` (offscreen удаляет файл OPFS и отзывает URL), закрыть
   offscreen, состояние `saved`. По ошибке/`interrupted` — `save_failed`,
   файл в OPFS сохраняется для Retry/Discard.

## Протокол сообщений

Все `chrome.runtime.sendMessage` имеют поле `target`; получатель обрабатывает
только свои сообщения.

- Popup → background: `{ target: 'background', type: 'GET_STATE' }` →
  `{ state: SessionState }`; `START` (`streamId`, `tabId`, `channel`,
  `quality?`) → `{ ok: true } | { ok: false, error: string }`; `START_HLS`
  (`channel`, `quality?`) — запись без вкладки через GQL/HLS/IRC →
  `{ ok: true } | { ok: false, error: string }`; `STOP`, `RETRY_SAVE`,
  `DISCARD` → `{ ok: boolean }`. `quality`: `'high'` (1080p/30, по умолчанию)
  или `'low'` (720p/24, экономный режим).
- Background → offscreen: `OFFSCREEN_START` (`sessionId`, `streamId`, `tabId`,
  `channel`, `startedAt`) → `{ ok: true } | { ok: false, error }` (ответ после
  старта `MediaRecorder`); `OFFSCREEN_START_HLS` (`sessionId`, `channel`,
  `startedAt`, `quality?`) — запуск записи без вкладки (GQL PlaybackAccessToken
  → usher m3u8 → hls.js → video → AudioContext→MediaStreamDestination без
  подключения к динамикам + IrcChatClient); `OFFSCREEN_STOP`; `OFFSCREEN_RETRY_SAVE`;
  `OFFSCREEN_SAVE_DONE` (ответ после очистки); `OFFSCREEN_SAVE_FAILED`;
  `OFFSCREEN_DISCARD` (ответ после удаления файла).
- Background → content: `chrome.tabs.sendMessage(tabId, { type: 'CHAT_START',
  sessionId })` и `{ type: 'CHAT_STOP' }`.
- Content → offscreen: `{ target: 'offscreen', type: 'CHAT_MESSAGE',
  sessionId, message: ChatMessage }`.
- Content → background: `{ target: 'background', type: 'CHAT_PAGE_LEAVING',
  sessionId }` при `pagehide` (уход со страницы). Background также слушает
  `chrome.tabs.onUpdated` (смена URL/канала у записываемой вкладки) и
  `chrome.tabs.onRemoved`; в этих случаях запись финализируется через
  `OFFSCREEN_STOP`, потому что поток `tabCapture` переживает навигацию внутри
  вкладки и событие `ended` у дорожки не приходит.
- Offscreen → background: `REC_TRACK_ENDED { sessionId }`,
  `REC_SAVE_READY { sessionId, blobUrl, filename, size }`,
  `REC_ERROR { sessionId, message }`. При `REC_ERROR` offscreen уже удалил
  частичный файл OPFS, поэтому background переводит активную сессию в
  `idle` с текстом ошибки (а не в `stopping`/`save_failed`).

## Данные

```ts
type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'emote'; alt: string; src: string };

interface ChatMessage {
  id: string;
  ts: number;          // Date.now() в момент получения строки
  author: string;
  color: string;       // CSS-цвет ника, по умолчанию '#ffffff'
  parts: ChatPart[];
}
```

- Состояние сессии: `SessionState` (`status`: `idle | starting | recording |
  stopping | saving | saved | save_failed`) хранится в `chrome.storage.session`
  вместе с `downloadId`; переживает перезапуск service worker, но не браузера.
- Чанки записи: OPFS `recordings/<sessionId>.webm` — **один**
  `FileSystemWritableFileStream` (`createWritable({ keepExistingData: false })`),
  открытый на всю запись; `append(chunk)` пишет чанк подряд (O(размер чанка)),
  `finalize()` закрывает поток (атомарная замена `.crswap` → `.webm`) и
  возвращает `File`. Нельзя открывать/закрывать `createWritable` на каждый
  чанк: каждый такой вызов копирует весь существующий файл в `.crswap`, из-за
  чего дозапись становится O(размер файла) и длинные записи (гигабайты)
  отстают, занимают диск вдвое больше и не успевают сохраниться
  (подтверждено замером: 16×8 МБ — 606 мс на чанк при переоткрытии против
  ~20 мс при одном открытом потоке). При ошибке/отмене записи поток
  прерывается (`abort()`), файл удаляется.
- Готовый файл: `Downloads/twitch/<channel>-<YYYYMMDD-HHmmss>.webm` (локальное
  время старта).

## Плеер записей (`src/player/`)

Отдельная вкладка расширения `player.html` (`player.ts`, `player.css`,
бандлится в `dist/player.js`; в popup кнопка `#open-player` открывает
`chrome.runtime.getURL('player.html')` через `chrome.tabs.create`; новых
разрешений не требуется). Плеер локальный: CSP extension-страниц
`script-src 'self'` соблюдается, внешних CDN нет.

- **Выбор файлов:** `showOpenFilePicker({ multiple: true, types: [...] })` с
  фильтром `.webm`/`.mkv`; при недоступности/ошибке (кроме `AbortError`) —
  скрытый `<input type=file multiple>`; drag-and-drop на всё окно. Файлы
  каждый раз выбираются заново, недавние не сохраняются; `File` не копируется.
- **Плейлист:** `Playlist` (`src/player/playlist.ts`) — in-memory список
  открытых файлов сессии с уникальными id, выбором, `next/prev` по кругу,
  удалением; поддерживаются `.webm`, `.mkv` (по расширению или MIME).
- **WebM-ремюкс:** `remuxWebm` (`src/player/webmRemux.ts`) читает `File`
  последовательным `BlobReader` (чанки 512 КБ, без загрузки файла в память),
  парсит EBML/Matroska: Info (TimecodeScale/Duration), Tracks (видео-трек),
  Clusters (unknown-size, SimpleBlock: track/timecode/keyframe). Если Duration
  и Cues уже есть — возвращает исходный `File`; иначе собирает новый `Blob`
  из срезов исходного файла: Info с `Duration`, кластеры с известными
  размерами, Cues с CuePoint на первый видеокейфрейм каждого кластера
  (`CueTime`, `CueClusterPosition`, `CueRelativePosition`). Без перекодирования
  и без копирования payload; прогресс сканирования отдаётся в UI. Это чинит
  перемотку: сырой MediaRecorder WebM в Chrome имеет `duration=Infinity` и
  seek завершается `PIPELINE_ERROR_DECODE`.
- **Управление:** кастомные контролы (`#seek` range 0..1000 с CSS
  `--played/--buffered`, `#volume`, `#speed`, play/pause, ±5 с, prev/next,
  PiP, fullscreen на `#video-shell`), клик по видео/центр-кнопке —
  play/pause, двойной клик — fullscreen; превью при наведении/перетаскивании
  по таймлайну (`src/player/preview.ts`, `computePreviewPlacement`): над
  полоской показывается тултип 176×99 с отдельным скрытым `<video>` на том же
  remux-URL (muted, paused), временем `formatTime` и позицией, зажатой внутри
  полосы; быстрые движения мыши коалесцируются — seek к последней цели
  выполняется после завершения текущего (`pumpPreviewSeek`), превью не влияет
  на воспроизведение основного видео; авто-скрытие всего интерфейса через
  5 с бездействия при воспроизведении (`IDLE_HIDE_MS = 5000`,
  `src/player/idle.ts`): `body.ui-idle` плавно скрывает только панель
  контролов видео (`opacity`/`transform`, `pointer-events: none`) и курсор
  над видео; шапка, плейлист, футер и размер видео не меняются. Любое
  движение мыши/клавиша/фокус снимают `ui-idle`; на паузе и в пустом
  состоянии контролы не скрываются; toast для ошибок.
- **Горячие клавиши:** `shortcutAction` (`src/player/shortcuts.ts`):
  `Space/K` toggle, `←/→` ±5 с, `J/L` ±10 с, `↑/↓` ±5% громкости, `M` mute,
  `F` fullscreen, `I` PiP, `N/P` next/prev, `0–9` — доля длительности;
  игнорируются `Ctrl/Meta/Alt`, поля ввода/select/textarea/contenteditable.
- **Формат времени/размера:** `formatTime`/`formatBytes`
  (`src/player/format.ts`): `m:ss` / `h:mm:ss`, `--:--` для
  NaN/Infinity, русские единицы `Б/КБ/МБ/ГБ/ТБ`.
- Ограничения: файлы не запоминаются и не копируются; одновременно
  воспроизводится один файл; ремюкс требует последовательного сканирования
  файла (для очень больших записей — с индикатором прогресса); `.mp4` не
  поддерживается (только WebM/MKV).

## Ключевые решения

- **Автосохранение при завершении стрима (HLS):** `HlsStreamEndTracker`
  (`src/recorder/streamEnd.ts`) следит за `Hls.Events.LEVEL_LOADED`: пока
  `details.live !== false` и `details.endSN` растёт — стрим идёт; если `endSN`
  не меняется 60 с (`HLS_STALL_TIMEOUT_MS`) — стрим считается остановленным
  (Twitch не всегда добавляет `#EXT-X-ENDLIST`). При `live === false`
  (`#EXT-X-ENDLIST`) даём доиграть буфер и финализируем по
  `Hls.Events.MEDIA_ENDED`, с запасным таймаутом 30 с
  (`HLS_ENDLIST_DRAIN_TIMEOUT_MS`). Периодическая проверка stall — в `drawTick`.
  Фатальная ошибка HLS после старта записи (`phase === 'recording'`) также
  вызывает `finalizeSession(session, true)`: запись останавливается, файл
  сохраняется через обычный `REC_SAVE_READY`/`chrome.downloads`, background
  переходит `recording → stopping → saving → saved`. Ошибки до старта записи
  по-прежнему отклоняют запуск.
- **Чат через DOM, не IRC.** Вжигание требует того же вида, что на экране
  (7TV/BTTV/FFZ, badges); IRC их не содержит. Селекторы изолированы в
  `src/chat/selectors.ts`; при изменении вёрстки Twitch правится один файл.
- **Композиция на canvas.** `MediaRecorder` не умеет накладывать оверлей;
  рисуем видео и чат в один canvas и кодируем `canvas.captureStream()` +
  аудиодорожка исходного потока.
- **Цикл отрисовки через `setInterval`.** `requestAnimationFrame` в скрытом
  offscreen-документе не гарантирован; `drawImage(video)` работает.
- **Буфер чата ограничен** последними 200 сообщениями (защита от рейдов).
- **Оверлей:** правый нижний угол, ширина до 34% кадра, шрифт ~2.4% высоты,
  TTL 20 с, затухание 1.5 с, не более 16 строк; emote — квадрат со стороной
  `fontSize`, при недоступности картинки рисуется `alt`.
- **Сохранение через `chrome.downloads`** с blob URL, созданным в offscreen:
  offscreen не имеет доступа к `chrome.downloads`, а service worker не может
  создать blob URL; передача URL строкой между ними работает, пока offscreen
  жив.
- **Звук:** без `AudioContext` — во время записи звук вкладки не слышен
  пользователю, но пишется в файл (Opus); после остановки звук вкладки
  возвращается.
- `tests/offscreen.test.ts` …; профили качества в `src/recorder/quality.ts`:
  `high` — 1080p/30, 6 Мбит/с; `low` — 720p/24, 4 Мбит/с; `high60` —
  1080p/60, 10 Мбит/с; `source60` — исходное разрешение (без даунскейла,
  `maxHeight: null`), 60 fps, 12 Мбит/с. В HLS-режиме уровень выбирается
  `selectHlsLevelIndex` (в пределах cap — максимальная высота, затем fps,
  затем битрейт; для `source60` — самый высокий уровень потока).
- **Оптимизация 60 fps:** оверлей рендерится в отдельный прозрачный
  canvas-слой ~10 Гц (обновление при новых сообщениях/затухании/загрузке
  emote), а каждый кадр видео композитится с ним одним `drawImage` вместо
  перерисовки текста и emote на каждом из 60 кадров
  (`drawCompositedFrame`); layout/ширины токенов кэшируются; canvas
  фиксируется на старте; `setInterval` и `captureStream` работают на
  `profile.fps` (60 для `high60`/`source60`).
- **Режим без вкладки.** `resolveHlsSource` получает `PlaybackAccessToken`
  через GQL `streamPlaybackAccessToken` (публичный Client-ID web-клиента) и
  строит URL `usher.ttvnw.net/api/channel/hls/<login>.m3u8`. Offscreen играет
  поток через `hls.js` в скрытом `<video>`, звук маршрутизируется
  `MediaElementAudioSourceNode` → `MediaStreamAudioDestinationNode` (без
  `ctx.destination`, поэтому не слышен), чат — `IrcChatClient`
  (`wss://irc-ws.chat.twitch.tv:443`, анонимный justinfan, теги
  `twitch.tv/tags`, нативные emote по ID из тега `emotes`). `fetch7tvEmotes`
  получает ID канала через GQL `user(login)` и грузит глобальный набор
  `7tv.io/v3/emote-sets/global` + активный набор канала
  `7tv.io/v3/users/twitch/<id>` (2x.webp с CDN 7TV); IRC-слова, совпадающие с
  именами emote, заменяются на emote-части (`applyThirdPartyEmotes`).
  В режиме без вкладки: Twitch-бейджи (`GlobalBadges` + `ChatList_Badges`
  через GQL, картинки `image2x` → `static-cdn.jtvnw.net`), цвета ников из
  тега `color`; 7TV-косметика через `user-id` (v3 `users/twitch/<id>` →
  v4 GraphQL `style`: `activePaint` — solid, linear/radial gradient (включая
  `repeating`), image, все `shadows`; `activeBadge`). В запросе картинок
  запрашиваются `url frameCount mime scale`: маппер выбирает статичный
  fallback (`*_static.webp`, для покраски 1x, для бейджа 2x) и анимированный
  GIF-вариант (`*.gif`, `frameCount > 1`, 1x/2x). `SevenTvCosmeticsService`
  кэширует ответы (по Twitch id и по логину) и ограничивает параллельность (4).
  В режиме вкладки `parseChatLine` извлекает `data-a-user` (логин) →
  `lookupByLogin` делает GQL `user(login) { id }` (Client-ID web-клиента) и
  дальше резолвит 7TV-стиль; `CHAT_MESSAGE` в offscreen применяет paint/badge
  к сообщению и инвалидирует раскладку. Рендерер: единая ширина колонки
  для всех видимых сообщений (выровненные края), промежутки между блоками,
  скруглённый фон, бейджи 0.92×fontSize, emote 1.04×fontSize. Для ника:
  сначала рисуется каждый `shadow` (цвет, blur, offset — свечение/тень; значения
  используются как CSS-пиксели, как в официальном рендерере 7TV
  `drop-shadow(... ${offsetX}px ${offsetY}px ${blur}px)`, без умножения на
  `fontSize`), затем слои paint по порядку с учётом `opacity`; image-слои
  растягиваются одним тайлом на весь бокс токена (`CanvasPattern.setTransform`,
  аналог `background-size: 100% 100%`), gradient-слои — CanvasGradient (с
  развёрткой repeating-стопов). `AnimatedImageCache` (`src/overlay/animatedImageCache.ts`)
  + собственный GIF-декодер (`src/overlay/gif.ts`: LZW, прозрачность,
  interlace, disposal 0–3) декодируют анимированные GIF в кадры
  `ImageBitmap` (LRU-кэш до 32 записей, декодирование в очереди с yield между
  кадрами, чтобы не блокировать 60-fps цикл). `drawTick`: если в видимых
  блоках есть анимированный paint/badge (`overlayHasAnimatedAssets`),
  кэш-слой оверлея перерисовывается раз в ~65 мс (~15 fps), иначе только при
  изменении раскладки; композитинг основного кадра остаётся одним
  `drawImage` на кадр. Пока GIF грузится/недоступен, рисуется статичный
  fallback. В режиме вкладки бейджи и emote-картинки из DOM (включая
  вставленные 7TV/BTTV/FFZ-расширениями) по-прежнему поддерживаются.
  Ограничения: BTTV/FFZ в IRC-режиме, zero-width 7TV-смайлы рисуются как
  обычные; 7TV-смайлы только по словам из IRC;
  панель чата фиксированного размера: ширина `maxWidth + 2*padding` (~35%
  кадра), высота `maxLines(10) * lineHeight + промежутки + отступы`;
  оформление: тёмная «стеклянная» панель с вертикальным градиентом
  `rgba(16,15,28,0.30) → rgba(6,7,13,0.52)` (прозрачность 70% → 57% → 48%,
  градиент 0 / 0.55 / 1: 0.30 / 0.43 / 0.52), тонкой рамкой
  `rgba(255,255,255,0.12)`, мягкой тенью и фиолетово-розовым акцентом сверху,
  скруглёнными внутренними углами (со стороны края углы прямые); текст
  `600 font`, с обводкой и мягкой тенью, ник — цветом/покраской 7TV,
  двоеточие после ника приглушённое (`#9aa3b8`), бейджи `0.92×fontSize`,
  emote: нативные Twitch `1×fontSize`, 7TV — `1.35×fontSize`
  (`SEVEN_TV_EMOTE_SCALE`, `src/overlay/emoteMetrics.ts`; размер и шаг
  раскладки совпадают, 7TV-смайл 35px при lineHeight 35px); сообщения прижаты к низу панели;
  размеры канваса и `cfg` фиксируются на старте записи и не меняются при
  изменении размера окна/потока, поэтому чат не «прыгает» по размеру.
  Панель появляется при первом сообщении (если чата нет — её нет).
  Отступ справа/слева равен 0 (`marginRight: 0`), панель прижата к краю
  кадра вплотную.
- **Авто-размещение чата:** движение замеряется раз в секунду парой кадров
  `128×72` (~200 мс между ними, `drawImage` + `getImageData`); разница
  яркости копится в скользящей карте движения с затуханием 0.85 (движущаяся
  зона остаётся «горячей» ~10–15 с). `computeCornerAnalysis` считает
  `score = 4 × движение + пространственные границы`. Приоритет вебок:
  нижние углы — типичное место вебки, поэтому для них порог ниже
  (`движение ≥ max(1.2, 12% от максимума)`), верхние — строже
  (`≥ max(4, 55%)`). Дополнительно для нижних углов ловится маленькая
  вставка-вебка (например, камера стримера в углу): если ≥ 4% пикселей
  угла имеют устойчивое движение (`motionMap ≥ 3`) и среднее движение
  ≥ 0.25, угол тоже помечается `webcam` (иначе движение маленькой камеры
  размывается по большой области угла). Отслеживается движение/вставка в
  углах, а не семантическая личность «стример vs гость»; при необходимости
  угол фиксируется вручную в popup. `PlacementPicker` ранжирует углы: не-`webcam` всегда
  лучше `webcam`; если все углы помечены `webcam`, предпочитаются верхние
  (top-right/top-left) — так чат не попадает на нижние вебки даже в шумных
  сценах. Первые 10 с — прогрев без переносов, затем один раз выбирается
  лучший угол (по умолчанию `top-right`); далее решение принимается не чаще
  раза в 10 с. Обычный перенос — только если альтернатива лучше на ≥40% три
  проверки подряд, с прошлого переноса прошло ≥90 с, и перенос не идёт в
  помеченный `webcam` угол из чистого. Исключение для вебки: если текущий угол
  помечен `webcam` 3 проверки подряд, перенос в лучший не-`webcam` угол после
  ≥60 с с прошлого переноса; после любого переноса dwell 90 с начинается
  заново. Ручной режим: в popup «Положение чата» (`auto | top-right |
  top-left | bottom-right | bottom-left`), выбор хранится в
  `chrome.storage.local`, передаётся в `START`/`START_HLS` →
  `OFFSCREEN_START*`; при фиксированном угле анализ движения не запускается.
  Анализ best-effort в try/catch, при ошибке остаётся текущий угол. Синхронизация чата:
  IRC приходит почти в реальном времени, а HLS-воспроизведение отстаёт от
  эфира (в замере ~8.9 с). `ChatSyncQueue` держит сообщения до момента, когда
  медиа-таймлайн (`video.currentTime`) дойдёт до позиции `currentTime +
  оценка задержки`; задержка оценивается через `hls.playingDate` (Program
  Date Time) с fallback на `hls.latency` (`estimateChatDelaySeconds`).
  Поэтому в начале записи без вкладки оверлей пуст ~столько секунд, пока
  видео не догонит момент сообщения — это и есть согласованность со стримом.
  Режим вкладки берёт чат из DOM страницы Twitch и рисует его в том же
  кадре, что и плеер Twitch (синхронизация страницы).
- **Видео 60 fps** (`profile.fps`), битрейт по профилю (6/4/10/12 Мбит/с);
  вкладка «Качество записи» в popup: 1080p·30 (по умолчанию), 1080p·60,
  Исходное·60, 720p·24 (экономно). В режиме вкладки исходное разрешение и
  фактический fps ограничены размером окна/вкладки и потоком `tabCapture`.
- **Хранение emote-картинок:** `fetch` из offscreen с host permissions на
  `static-cdn.jtvnw.net`, `cdn.7tv.app`, `cdn.betterttv.net`,
  `cdn.frankerfacez.com`, затем `createImageBitmap`; кэш с дедупликацией и
  лимитом 500 записей.

## Разрешения

`tabCapture`, `activeTab`, `cookies`, `offscreen`, `storage`, `unlimitedStorage`, `downloads`.

`cookies` + host permission `https://www.twitch.tv/*` нужны только чтобы
прочитать локальную cookie `auth-token` для запроса `PlaybackAccessToken` с
`Authorization: OAuth <token>`: Twitch Turbo и подписки на канал отдают
поток без рекламных вставок. Токен не сохраняется и не логируется, уходит
только в `gql.twitch.tv`; при ошибке/отсутствии входа используется анонимный
токен (реклама остаётся).

`activeTab` нужен для вызова `tabCapture.getMediaStreamId` из popup: Chrome
требует, чтобы расширение было вызвано пользователем (клик по иконке).

Иконки: PNG 16/32/48/128 (`icons/icon*.png`), исходник `src/icons/icon.svg`;
объявлены в manifest `icons` и `action.default_icon` (SVG в manifest не
поддерживается). Popup использует локальный шрифт Manrope Variable
(`src/fonts`, OFL) и тёмную «Ethereal Glass» тему с Double-Bezel карточками,
pill-кнопками и вложенными иконками; без внешних запросов и remote-кода.

Host permissions: `https://www.twitch.tv/*`,
`https://static-cdn.jtvnw.net/*`, `https://cdn.7tv.app/*`,
`https://cdn.betterttv.net/*`, `https://cdn.frankerfacez.com/*`,
`https://gql.twitch.tv/*`, `https://usher.ttvnw.net/*`,
`https://*.ttvnw.net/*`, `https://7tv.io/*` (последние четыре — для режима
без вкладки и 7TV).

## Известные ограничения

- Качество — как играет плеер; перекодирование, 30 fps, не выше 1080p
  (WebM: H.264/Opus, при недоступности — VP8/VP9).
- Во время записи звук вкладки не слышен (Chrome мьютит захваченную вкладку),
  но пишется в файл; после остановки звук возвращается.
- Запись идёт в фоне, пока вкладка Twitch открыта: popup можно закрыть,
  переключиться на другую вкладку или свернуть окно.
- В режиме вкладки вкладка должна оставаться открытой; закрытие/уход со
  страницы завершают запись и запускают автосохранение. Режим без вкладки
  (`START_HLS`) не требует вкладки Twitch: тянет HLS-поток и IRC-чат сам, но
  зависит от неофициальных GQL/IRC Twitch (при изменениях у Twitch может
  потребовать обновления), не показывает badges и BTTV/FFZ, включает
  рекламу из потока (обходить рекламу расширение не пытается — это
  официально возможно только через Twitch Turbo/аккаунт, сторонние
  ad-block прокси вне расширения).
- Оверлей чата работает, если чат открыт в этой же вкладке Twitch; при
  вынесенном popout-чате или закрытой панели чата источника сообщений нет.
- Реклама и DRM-контент: защищённое содержимое не захватывается.
- Запись чужих трансляций — только для личного использования.

## Ручная проверка (E2E)

1. Загрузка `dist/` распакованным расширением в Chrome ≥ 116.
2. Live-канал Twitch, 1080p: Start → звук вкладки не слышен, таймер идёт,
   в записи виден чат с текстом и emote; после Stop звук вкладки снова слышен.
3. Stop → файл в `Downloads/twitch/`, воспроизводится со звуком и чатом.
4. Закрыть вкладку во время записи → файл всё равно сохраняется.
5. Остановить service worker в `chrome://extensions` во время записи → popup
   показывает запись, Stop работает.
6. Чат отсутствует/не найден → запись идёт без оверлея.
7. Сеть пропала после старта → emote рисуется текстом (`alt`), запись не
   падает.
8. Повторный Start во время записи → ошибка «busy», вторая запись не стартует.
