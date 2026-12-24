# Auto-Record by Streamer Nickname Implementation Plan

> **For agentic workers:** Execution skill (choose one): subagent-driven-development (recommended) or executing-plans. Implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пользователь вписывает ник одного стримера и включает автозапись; расширение в фоне ждёт эфир, само начинает HLS-запись без вкладки, а по окончании стрима сохраняет файл.

**Architecture:** `chrome.alarms` (раз в 30 с) будит service worker; `checkChannelLive` проверяет `PlaybackAccessToken`; чистая функция `decideAutoRecord` решает, стартовать ли существующую HLS-запись (`startHlsRecording`), с защитой от дублей (`recordedLive`) и паузой после ошибки (`retryAfter`). Popup хранит настройку в `chrome.storage.local` и отправляет `SET_AUTO_RECORD`.

**Tech Stack:** Chrome MV3, TypeScript, esbuild, Vitest (happy-dom), Playwright E2E.

**Spec:** `docs/superpowers/specs/2026-12-24-auto-record-design.md`

## Global Constraints

- Chrome 120+: `minimum_chrome_version` поднять с `116` до `120`; в `permissions` добавить `alarms`.
- Один отслеживаемый канал; одна активная запись (существующая односессионная модель).
- Опрос каждые 30 с (`periodInMinutes: 0.5`, `AUTO_RECORD_POLL_MINUTES = 0.5`), имя alarm `auto-record-check`, пауза после ошибки старта `AUTO_RECORD_RETRY_MS = 60_000`.
- Ключи storage: `chrome.storage.local` → `autoRecord`; `chrome.storage.session` → `autoRecordRuntime`.
- Ник нормализуется через `channelFromUrl('https://www.twitch.tv/' + raw.trim().toLowerCase())`.
- Дефолты качества/чата: `high` / `auto`; использовать сохранённые `quality` и `chatPlacement`.
- Правило версий: каждый коммит с изменением расширения поднимает `src/manifest.json` на `0.0.1` и пересобирает `dist` (`npm run build`). Задачи 1–4: версии `1.1.4`, `1.1.5`, `1.1.6`, `1.1.7`. Задача 5 (только README) версию не меняет.
- После каждой задачи: `npm run typecheck`, `npx vitest run`, `npm run build` — всё зелёное перед коммитом.
- В отчёте после изменений указывать скиллы и использование Context7.

## Review Focus

1. Service worker уснул/Chrome перезапустился при включённой автозаписи → alarm восстанавливается и тик сразу проверяет эфир (Task 3).
2. Проверка эфира падает по сети/HTTP 5xx → `unknown`: автостарт не происходит, `recordedLive` не сбрасывается (Task 2, Task 3).
3. Запись закончилась, а Twitch ещё отвечает `live` → повторный автостарт не происходит, пока не увидим `offline` (Task 3).
4. Одновременные тик alarm и действие пользователя / активная запись → очередь `enqueue` и проверка статуса не дают запустить вторую запись (Task 1, Task 3).
5. Невалидный ник или выключение автозаписи во время записи → ошибка без изменения настроек; выключение не останавливает текущую запись (Task 3, Task 4).

## File Structure

- `src/shared/channel.ts` (modify): `ChannelLiveness`, `normalizeAutoRecordChannel` живёт в watcher-модуле.
- `src/watcher/autoRecord.ts` (create): константы, парсинг конфига/runtime, `decideAutoRecord`.
- `src/recorder/hlsSource.ts` (modify): `requestPlaybackTokenAttempt`, `checkChannelLive`; `resolveHlsSource` использует attempt-хелпер.
- `src/shared/messages.ts` (modify): `SetAutoRecordRequest`.
- `src/background.ts` (modify): storage helpers, alarm sync, `SET_AUTO_RECORD`, `tickAutoRecord`, `restoreAutoRecord`, пометка ручной записи отслеживаемого канала, рефактор `startHlsRecording`.
- `src/popup/popup.html`, `popup.css`, `popup.ts` (modify): секция автозаписи.
- `src/manifest.json`, `README.md` (modify).
- `tests/autoRecord.test.ts` (create), `tests/hlsSource.test.ts`, `tests/background.test.ts`, `tests/manifest.test.ts` (modify).

---

### Task 1: Auto-record config, decision logic, manifest permission

**Files:**
- Modify: `src/shared/channel.ts`
- Create: `src/watcher/autoRecord.ts`
- Modify: `src/manifest.json` (`version` → `1.1.4`, `minimum_chrome_version` → `120`, `permissions` += `alarms`)
- Test: `tests/autoRecord.test.ts`, `tests/manifest.test.ts`

**Interfaces:**
- Consumes: `channelFromUrl(url: string | undefined): string | null` из `src/shared/channel.ts`; `SessionState` из `src/shared/session.ts`.
- Produces (для Tasks 3–4):
  - `src/shared/channel.ts`: `export type ChannelLiveness = 'live' | 'offline' | 'unknown';`
  - `src/watcher/autoRecord.ts`:
    - `AUTO_RECORD_ALARM = 'auto-record-check'`, `AUTO_RECORD_POLL_MINUTES = 0.5`, `AUTO_RECORD_RETRY_MS = 60_000`, `AUTO_RECORD_STORAGE_KEY = 'autoRecord'`, `AUTO_RECORD_RUNTIME_STORAGE_KEY = 'autoRecordRuntime'`
    - `export interface AutoRecordConfig { enabled: boolean; channel: string }`
    - `export interface AutoRecordRuntime { recordedLive: boolean; retryAfter?: number }`
    - `DEFAULT_AUTO_RECORD_CONFIG`, `DEFAULT_AUTO_RECORD_RUNTIME`
    - `normalizeAutoRecordChannel(raw: string): string | null`
    - `parseAutoRecordConfig(value: unknown): AutoRecordConfig`
    - `parseAutoRecordRuntime(value: unknown): AutoRecordRuntime`
    - `decideAutoRecord(input: { config: AutoRecordConfig; session: Pick<SessionState, 'status' | 'channel'>; runtime: AutoRecordRuntime; liveness: ChannelLiveness; now: number }): { start: boolean; runtime: AutoRecordRuntime }`

- [ ] **Step 1: Write failing tests** in `tests/autoRecord.test.ts` (импорт `../src/watcher/autoRecord`):
  - `parseAutoRecordConfig`: `{enabled:true, channel:' Shroud '}` → `{enabled:true, channel:'shroud'}`; `{enabled:true, channel:'bad name!'}` → `{enabled:false, channel:''}`; `{enabled:false, channel:'shroud'}` → `{enabled:false, channel:'shroud'}`; `null`/`'x'` → `{enabled:false, channel:''}`.
  - `normalizeAutoRecordChannel(' Shroud ')` → `'shroud'`; `'bad name!'` → `null`; `''` → `null`.
  - `parseAutoRecordRuntime`: `undefined`/`{}` → `{recordedLive:false}`; `{recordedLive:true, retryAfter:123}` → `{recordedLive:true, retryAfter:123}`; `{recordedLive:'yes', retryAfter:-5}` → `{recordedLive:false}`.
  - `decideAutoRecord` cases (config `{enabled:true, channel:'shroud'}`, except disabled case):
    - disabled config → `{start:false}`;
    - session `recording` channel `shroud`, runtime default → `{start:false, runtime:{recordedLive:true}}`;
    - session `recording` channel `other`, runtime default → runtime остаётся `{recordedLive:false}`;
    - статусы `starting`/`stopping`/`saving` с каналом `shroud` → `recordedLive:true`;
    - статус `save_failed` → no start, runtime без изменений;
    - статус `idle` (и `saved`), `liveness:'offline'`, runtime `{recordedLive:true, retryAfter:999}` → `{start:false, runtime:{recordedLive:false}}` (без `retryAfter`);
    - `liveness:'unknown'` с `{recordedLive:true}` → no start, runtime без изменений;
    - `liveness:'live'`, default runtime, `now:1000` → `{start:true}`;
    - `liveness:'live'`, runtime `{recordedLive:true}` → `{start:false}`;
    - `liveness:'live'`, runtime `{recordedLive:false, retryAfter:5000}`, `now:4999` → `{start:false}`; `now:5000` → `{start:true}`.
- [ ] **Step 2: Run** `npx vitest run tests/autoRecord.test.ts tests/manifest.test.ts` → FAIL: модуль не найден / `minimum_chrome_version` 116 / нет `alarms`.
- [ ] **Step 3: Implement** `src/shared/channel.ts` (тип) и `src/watcher/autoRecord.ts` по интерфейсам выше. Правила `decideAutoRecord`: невалидный/выключенный конфиг → `start:false`; `save_failed` → без изменений; `starting|recording|stopping|saving` → пометить `recordedLive:true` только если `session.channel === config.channel` и уже не помечено, старт запрещён; для `idle|saved`: `offline` → `{recordedLive:false}` (сбросить `retryAfter`), `unknown` → без изменений, `live` → старт запрещён при `recordedLive` или `retryAfter !== undefined && now < retryAfter`, иначе `{start:true, runtime}`. Обновить `src/manifest.json` и `tests/manifest.test.ts` (ожидать `120`, `permissions` содержит `alarms`).
- [ ] **Step 4: Run** `npm run typecheck && npx vitest run && npm run build` → всё PASS, `dist/manifest.json` версии `1.1.4`.
- [ ] **Step 5: Commit**: `git add -A && git commit -m "feat: add auto-record decision logic and alarms permission (1.1.4)"`.

---

### Task 2: Live status check

**Files:**
- Modify: `src/recorder/hlsSource.ts`
- Modify: `src/manifest.json` (`version` → `1.1.5`)
- Test: `tests/hlsSource.test.ts`

**Interfaces:**
- Consumes: `ChannelLiveness` из `src/shared/channel.ts`.
- Produces:
  - `export type PlaybackTokenAttempt = { kind: 'token'; token: TokenResult } | { kind: 'offline' } | { kind: 'error' };`
  - `export async function requestPlaybackTokenAttempt(login: string, fetchFn: typeof fetch, oauthToken?: string): Promise<PlaybackTokenAttempt>`
  - `export async function checkChannelLive(channel: string, fetchFn?: typeof fetch, oauthToken?: string): Promise<ChannelLiveness>`

- [ ] **Step 1: Write failing tests** в `tests/hlsSource.test.ts` (`describe('checkChannelLive')`, импорт `checkChannelLive`):
  - токен в ответе → `'live'`;
  - `200 {data:{}}` без токена → `'offline'`;
  - OAuth-запрос `401`, затем анонимный с токеном → `'live'`, заголовки попыток `['OAuth expired', null]`;
  - `fetch` бросает → `'unknown'`; HTTP `503` → `'unknown'`;
  - OAuth `200 {data:{}}` и анонимный `200` с токеном → `'live'`.
- [ ] **Step 2: Run** `npx vitest run tests/hlsSource.test.ts` → FAIL (нет экспорта `checkChannelLive`).
- [ ] **Step 3: Implement** в `src/recorder/hlsSource.ts`: вынести `requestPlaybackTokenAttempt` (тот же URL/заголовки/тело persisted query; `!response.ok` или исключение → `error`, отсутствие токена → `offline`, валидный токен → `token`); `requestPlaybackToken` вызывает attempt и возвращает `token` или `null` (поведение `resolveHlsSource` и его тесты не меняются). `checkChannelLive`: login = `channel.trim().toLowerCase()`; попытки `[oauthToken, undefined]` (или `[undefined]` без OAuth); `token` → `'live'`; иначе после всех попыток: была `offline` → `'offline'`, иначе была `error` → `'unknown'`, иначе `'offline'`. Поднять версию до `1.1.5`.
- [ ] **Step 4: Run** `npm run typecheck && npx vitest run && npm run build` → PASS.
- [ ] **Step 5: Commit**: `git add -A && git commit -m "feat: add Twitch live status check for auto-record (1.1.5)"`.

---

### Task 3: Background alarm, SET_AUTO_RECORD, auto-start

**Files:**
- Modify: `src/shared/messages.ts` (добавить `SetAutoRecordRequest` в `BackgroundRequest`)
- Modify: `src/background.ts`
- Modify: `src/manifest.json` (`version` → `1.1.6`)
- Test: `tests/background.test.ts`

**Interfaces:**
- Consumes: всё из `src/watcher/autoRecord.ts`; `checkChannelLive(channel, fetchFn?, oauthToken?)`; `isRecordingQuality`, `isChatPlacementMode`.
- Produces:
  - `messages.ts`: `export interface SetAutoRecordRequest { target: 'background'; type: 'SET_AUTO_RECORD'; enabled: boolean; channel: string }`; добавить в union `BackgroundRequest`.
  - `background.ts` внутренние функции: `loadAutoRecordConfig()`, `saveAutoRecordConfig(config)`, `loadAutoRecordRuntime()`, `saveAutoRecordRuntime(runtime)`, `syncAutoRecordAlarm(config)`, `loadSavedRecordingOptions()`, `markAutoRecordRecording(channel: string)`, `startHlsRecording(channel, quality?, chatPlacement?): Promise<OkResponse>`, `tickAutoRecord(): Promise<void>`, `restoreAutoRecord(): Promise<void>`, `handleSetAutoRecord(req)`.

- [ ] **Step 1: Extend harness in `tests/background.test.ts`** (до новых тестов): `chrome.storage.local` (отдельная map; `get` принимает строку или массив ключей, `set`, `remove`); `chrome.alarms` (`get`, `create`, `clear`, `onAlarm.addListener`); `chrome.runtime.onInstalled`/`onStartup` `addListener`; глобальный `fetch` в harness: `POST https://gql.twitch.tv/gql` → при режиме `'live'` вернуть `{data:{streamPlaybackAccessToken:{signature:'sig',value:'{}'}}}`, `'offline'` → `{data:{}}`, `'error'` → бросить; методы harness: `setChannelLive(mode)`, `emitAlarm(name)`, `emitStartup()`, `localStorage()`, `alarms()`.
- [ ] **Step 2: Write failing tests** в `tests/background.test.ts` (`describe('auto-record orchestration')`):
  1. Включение при live: `localStorage` заранее `quality:'low', chatPlacement:'bottom-left'`; `setChannelLive('live')`; `sendPopup({type:'SET_AUTO_RECORD', enabled:true, channel:' Shroud '})` → `{ok:true}`; state `{status:'recording', channel:'shroud'}`; `offscreenMessages` содержит `OFFSCREEN_START_HLS` с `channel:'shroud', quality:'low', chatPlacement:'bottom-left'`; `chrome.storage.local.autoRecord` = `{enabled:true, channel:'shroud'}`; alarm `auto-record-check` создан с `periodInMinutes: 0.5`.
  2. Офлайн → позже live: включение при `offline` → state `idle`, нет `OFFSCREEN_START_HLS`; затем `setChannelLive('live')`, `emitAlarm('auto-record-check')` → `waitFor` state `recording` и ровно один `OFFSCREEN_START_HLS`.
  3. Защита от дублей: автостарт при live; `STOP` → save flow (`REC_SAVE_READY` + `emitDownloadChanged complete`) → state `saved`; при всё ещё `live` `emitAlarm` → число `OFFSCREEN_START_HLS` не растёт; `setChannelLive('offline')` + `emitAlarm`; затем `setChannelLive('live')` + `emitAlarm` → второй `OFFSCREEN_START_HLS`, state `recording`.
  4. `save_failed` блокирует: ручной `START_HLS` канал `shroud`, `STOP`, скачать с ошибкой (`setDownloadFailure(new Error('disk full'))`) → state `save_failed`; включить автозапись при `live` → state остаётся `save_failed`, второго старта нет.
  5. Cooldown после ошибки старта: `setOffscreenResponder` сначала `{ok:false, error:'boom'}`; включение при live → state `idle` с ошибкой `boom`, в `chrome.storage.session.autoRecordRuntime.retryAfter > Date.now()`; `setOffscreenResponder` снова `{ok:true}`; немедленный `emitAlarm` → старта нет; `vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)` (восстановить в `finally`) + `emitAlarm` → старт есть.
  6. Невалидный ник/выключение: `SET_AUTO_RECORD {enabled:true, channel:'bad name!'}` → `{ok:false, error:'Укажите имя канала Twitch (латиница, цифры, _)'}`, конфиг не включён; включить при live → recording; `SET_AUTO_RECORD {enabled:false, channel:'shroud'}` → `{ok:true}`, state всё ещё `recording`, alarm удалён; `emitAlarm` при live ничего не стартует.
  7. Восстановление alarm: включить при offline; удалить alarm из фейка; `emitStartup()` → alarm снова создан; при live `emitStartup()` → автостарт.
- [ ] **Step 3: Run** `npx vitest run tests/background.test.ts` → новые тесты FAIL (нет `SET_AUTO_RECORD`, нет `chrome.alarms` использования и т.п.).
- [ ] **Step 4: Implement** в `src/shared/messages.ts` и `src/background.ts`:
  - `startHlsRecording(channel, quality?, chatPlacement?)` — тело текущего `handleStartHls` после валидации (sessionReducer START без tabId, persist, ensureOffscreen, oauth cookie, `OFFSCREEN_START_HLS`); после `res.ok` пометить `markAutoRecordRecording(channel)` и вернуть `{ok:true}`; `handleStartHls` валидирует ник и делегирует. `handleStart` после `res.ok` тоже вызывает `markAutoRecordRecording(req.channel)`.
  - `markAutoRecordRecording(channel)`: если конфиг включён и `config.channel === channel.trim().toLowerCase()` и `!runtime.recordedLive` → сохранить runtime `{...runtime, recordedLive:true}` в `chrome.storage.session`.
  - `handleSetAutoRecord`: при `enabled` валидировать `channelFromUrl('https://www.twitch.tv/' + channel.trim().toLowerCase())`, иначе `{ok:false, error:'Укажите имя канала Twitch (латиница, цифры, _)'}`; сохранить конфиг в `chrome.storage.local`, сбросить runtime в `DEFAULT_AUTO_RECORD_RUNTIME` (storage.session), `syncAutoRecordAlarm(config)`, если enabled — `await tickAutoRecord()`; `{ok:true}`. Для `enabled:false` сохранить валидный ник или `''`, alarm очистить, запись не трогать.
  - `syncAutoRecordAlarm`: enabled+channel → если `chrome.alarms.get(AUTO_RECORD_ALARM)` пуст, `chrome.alarms.create(AUTO_RECORD_ALARM, { delayInMinutes: AUTO_RECORD_POLL_MINUTES, periodInMinutes: AUTO_RECORD_POLL_MINUTES })`; иначе `chrome.alarms.clear(AUTO_RECORD_ALARM)`.
  - `tickAutoRecord`: загрузить конфиг (если выключен/нет ника — выход), сессию, runtime; для статусов кроме `idle|saved` вызвать `decideAutoRecord(..., liveness:'unknown', now:Date.now())`, сохранить runtime если изменился, выйти. Для `idle|saved`: `oauth = await readTwitchAuthToken()`; `liveness = await checkChannelLive(config.channel, fetch, oauth).catch(() => 'unknown')`; `decision = decideAutoRecord({config, session, runtime, liveness, now})`; если `decision.start`: `options = await loadSavedRecordingOptions()`; `res = await startHlsRecording(config.channel, options.quality, options.chatPlacement)`; при `res.ok` сохранить runtime `{recordedLive:true}`, иначе `{recordedLive: runtime.recordedLive, retryAfter: now + AUTO_RECORD_RETRY_MS}`; иначе если `decision.runtime !== runtime` сохранить его.
  - `loadSavedRecordingOptions`: `chrome.storage.local.get(['quality','chatPlacement'])`; валидировать `isRecordingQuality`/`isChatPlacementMode`, дефолты `high`/`auto`.
  - В `handleRequest` добавить `SET_AUTO_RECORD`; в router добавить `candidate.type === 'SET_AUTO_RECORD'`.
  - Вверху (рядом с другими listeners): `chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === AUTO_RECORD_ALARM) void enqueue(() => tickAutoRecord()); })`; `restoreAutoRecord()` на `chrome.runtime.onInstalled` и `chrome.runtime.onStartup` (загрузить конфиг, `syncAutoRecordAlarm`, если enabled — `await tickAutoRecord()`).
  - Версия `1.1.6`.
- [ ] **Step 5: Run** `npm run typecheck && npx vitest run && npm run build` → PASS.
- [ ] **Step 6: Commit**: `git add -A && git commit -m "feat: auto-start and watch streamer live via background alarm (1.1.6)"`.

---

### Task 4: Popup UI for auto-record

**Files:**
- Modify: `src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup.ts`
- Modify: `src/manifest.json` (`version` → `1.1.7`)
- Test: Chromium E2E popup (временный скрипт в `%LOCALAPPDATA%\Temp\opencode\twitch-e2e\`, в репозиторий не коммитить).

**Interfaces:**
- Consumes: `parseAutoRecordConfig`, `normalizeAutoRecordChannel` из `src/watcher/autoRecord.ts`; сообщение `SET_AUTO_RECORD` и `BackgroundRequest`.
- Produces: DOM ids `auto-channel` (`input[type=text]`), `auto-enabled` (`input[type=checkbox]`), `auto-status` (`p`); секция `.bezel` с `aria-label="Автозапись стрима"`.

- [ ] **Step 1: Add markup** в `popup.html` после секции «Параметры записи»: label поля «Ник стримера для автозаписи» (placeholder `например, shroud`, `autocomplete="off"`, `spellcheck="false"`), `label.toggle-row` с чекбоксом `auto-enabled` и текстом «Записывать, когда стример выйдет в эфир», `p#auto-status.field-hint`. Стили в `popup.css`: `.toggle-row` (flex, gap 8px, font-size 12px, cursor pointer), `.toggle-row input` (`accent-color: #8a45ff; width/height 14px`), `.field-hint` (`margin:0; font-size:10.5px; color:#9c93b5; line-height:1.4`).
- [ ] **Step 2: Wire logic** в `popup.ts`: 
  - элементы `autoChannelEl`, `autoEnabledEl`, `autoStatusEl`; состояние `let autoRecord: AutoRecordConfig = {enabled:false, channel:''}`; `let autoBusy = false`.
  - `renderAutoRecord()`: `autoEnabledEl.checked = autoRecord.enabled`; если `document.activeElement !== autoChannelEl`, `autoChannelEl.value = autoRecord.channel`; текст статуса: включено → `Включено: ${channel} — проверяю эфир раз в 30 с. Chrome должен быть запущен.`, выключено → `Выключено — запись не начнётся автоматически.`; класс `.is-on` на статусе по желанию.
  - `applyAutoRecord(enabled: boolean, rawChannel: string): Promise<boolean>`: при `enabled` `channel = normalizeAutoRecordChannel(rawChannel)`; если null → `notice = 'Укажите имя канала Twitch (латиница, цифры, _)'`, `render()`, вернуть false; при `!enabled` `channel = normalizeAutoRecordChannel(rawChannel) ?? autoRecord.channel`; отправить `SET_AUTO_RECORD {enabled, channel}`; если `!res?.ok` → `notice = res?.error ?? 'Не удалось сохранить автозапись'`, вернуть false; иначе `autoRecord = {enabled, channel}`, вернуть true.
  - Слушатели: `autoEnabledEl.change` → `applyAutoRecord(autoEnabledEl.checked, autoChannelEl.value)` с `autoBusy`-защитой, затем `renderAutoRecord()`/`render()`; при неуспехе вернуть чекбокс и поле к `autoRecord`. `autoChannelEl.change` → `applyAutoRecord(autoRecord.enabled, autoChannelEl.value)`, при неуспехе вернуть значение; `keydown` Enter → `autoChannelEl.blur()`.
  - В `init()`: в `chrome.storage.local.get([...])` добавить `'autoRecord'`; `autoRecord = parseAutoRecordConfig(saved.autoRecord)`; вызвать `renderAutoRecord()` до `refresh()`.
- [ ] **Step 3: Verify** `npm run typecheck && npx vitest run && npm run build`; затем E2E в Chromium на `dist`: открыть `popup.html` расширения, ввести `shroud` в `#auto-channel`, включить `#auto-enabled`, проверить `chrome.storage.local.get('autoRecord')` = `{enabled:true, channel:'shroud'}` и `chrome.alarms.get('auto-record-check')` существует; перезагрузить страницу — поле и чекбокс восстановлены; снять чекбокс — `enabled:false`, alarm удалён; ввести `bad name!` при включении — чекбокс возвращается в false, ошибка в `#status`.
- [ ] **Step 4: Commit** (версия `1.1.7`, `dist` пересобран): `git add -A && git commit -m "feat: auto-record controls in popup (1.1.7)"`.

---

### Task 5: Docs and final verification

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** Обновить `README.md`: Chrome 120+; в возможности/использование добавить автозапись (поле ника + переключатель, старт при выходе в эфир, авто-стоп и сохранение, работает пока Chrome запущен, проверка раз в 30 с, один канал); пример имени файла уже с длительностью.
- [ ] **Step 2: Run full checks** `npm run typecheck && npx vitest run && npm run build`; убедиться, что версия в `src/manifest.json` и `dist/manifest.json` — `1.1.7`.
- [ ] **Step 3: Commit** (только документация, версия не меняется): `git add -A && git commit -m "docs: document auto-record by streamer nickname"`.
