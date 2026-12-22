# Twitch Recorder (Chrome MV3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Расширение Chrome, которое записывает live-трансляцию Twitch с вкладки в WebM с вожжённым чатом в правом нижнем углу.

**Architecture:** Popup получает `streamId` через `tabCapture.getMediaStreamId` и шлёт `START` service worker'у. SW ведёт состояние сессии (`sessionReducer`, `chrome.storage.session`), создаёт offscreen-документ и пересылает команды. Offscreen захватывает вкладку, рисует видео + чат на canvas, пишет `MediaRecorder`-чанки в OPFS и отдаёт готовый файл через blob URL в `chrome.downloads`. Content script парсит DOM чата Twitch и шлёт сообщения в offscreen.

**Tech Stack:** TypeScript, esbuild, Vitest + happy-dom, Chrome Extensions MV3 (Chrome ≥ 116, Windows), без UI-фреймворков.

**Spec:** `docs/superpowers/specs/2026-12-22-twitch-recorder-design.md`

## Global Constraints

- Chrome только, `minimum_chrome_version: "116"`, Windows.
- Одна активная запись; только live-трансляции Twitch.
- WebM: порядок кандидатов `video/webm;codecs=vp9,opus`, `video/webm;codecs=vp8,opus`, `video/webm`; битрейты 6 000 000 / 128 000; `FPS = 30`; `TIMESLICE_MS = 2000`.
- Состояние сессии — только в `chrome.storage.session` (не в глобальных переменных SW).
- Offscreen-документ: только `reasons: ['USER_MEDIA']`, использует только `chrome.runtime`.
- Никакого `eval`, `innerHTML` с внешними данными, удалённого кода.
- Файл сохраняется в `Downloads/twitch/<channel>-<YYYYMMDD-HHmmss>.webm`.
- Весь пользовательский текст UI — на русском.
- Тесты: `npx vitest run <file>`; проверка: `npm run typecheck && npm run build && npm test`.

## Review Focus

1. Вкладка закрыта/ушла со страницы во время записи — запись должна финализироваться и сохраниться (не зависнуть в `recording`). Покрытие: reducer `TRACK_ENDED` + E2E шаг 4 (Task 10), `track.onended` в Task 8.
2. Service worker остановлен во время записи — popup должен показывать `recording` и Stop должен работать. Покрытие: хранение в `storage.session` (Task 7) + E2E шаг 5 (Task 10).
3. Рейд/длинное сообщение — буфер чата ограничен 200 сообщениями, длинный текст переносится по ширине. Покрытие: `ChatBuffer` (Task 8), `layoutOverlay` (Task 5).
4. Недоступный emote (сеть/неизвестный URL) — рисуется `alt`-текст, повторов запроса нет, запись не падает. Покрытие: `EmoteCache` (Task 5) + fallback в `drawOverlay` (Task 5), E2E шаг 7.
5. Ошибка/прерывание скачивания — файл в OPFS остаётся, состояние `save_failed`, доступны Retry и Discard. Покрытие: reducer-тесты (Task 7).
6. Повторный START во время активной записи — отклоняется, состояние не меняется. Покрытие: reducer-тест (Task 7).

---

### Task 1: Каркас проекта, манифест, сборка

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `build.mjs`, `.gitignore`
- Create: `src/manifest.json`
- Create: `tests/manifest.test.ts`
- Create: `src/background.ts`, `src/content.ts`, `src/popup/popup.ts`, `src/offscreen/offscreen.ts` (заглушки)
- Create: `src/popup/popup.html`, `src/popup/popup.css`, `src/offscreen/offscreen.html`

**Interfaces:**
- Produces: `npm run build` → `dist/` с `manifest.json`, `background.js`, `content.js`, `popup.js`, `popup.html`, `popup.css`, `offscreen.js`, `offscreen.html`; `npm test`, `npm run typecheck`.

- [ ] **Step 1: Написать падающий тест манифеста**

`tests/manifest.test.ts`:
```ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('manifest', () => {
  const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
  it('is MV3 for Chrome 116+', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe('116');
  });
  it('declares permissions and hosts', () => {
    expect(manifest.permissions).toEqual(expect.arrayContaining([
      'tabCapture', 'offscreen', 'storage', 'unlimitedStorage', 'downloads',
    ]));
    expect(manifest.host_permissions).toEqual(expect.arrayContaining([
      'https://www.twitch.tv/*',
      'https://static-cdn.jtvnw.net/*',
      'https://cdn.7tv.app/*',
      'https://cdn.betterttv.net/*',
      'https://cdn.frankerfacez.com/*',
    ]));
  });
  it('wires entries', () => {
    expect(manifest.background).toEqual({ service_worker: 'background.js', type: 'module' });
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(manifest.content_scripts[0].matches).toEqual(['https://www.twitch.tv/*']);
    expect(manifest.content_scripts[0].js).toEqual(['content.js']);
  });
});
```

- [ ] **Step 2: Запустить тест и убедиться, что он падает**

Run: `npx vitest run tests/manifest.test.ts`
Expected: FAIL — `ENOENT: no such file or directory, open 'src/manifest.json'`.

- [ ] **Step 3: Создать каркас**

`src/manifest.json`:
```json
{
  "manifest_version": 3,
  "name": "Twitch Recorder",
  "version": "0.1.0",
  "minimum_chrome_version": "116",
  "action": { "default_popup": "popup.html" },
  "background": { "service_worker": "background.js", "type": "module" },
  "permissions": ["tabCapture", "offscreen", "storage", "unlimitedStorage", "downloads"],
  "host_permissions": [
    "https://www.twitch.tv/*",
    "https://static-cdn.jtvnw.net/*",
    "https://cdn.7tv.app/*",
    "https://cdn.betterttv.net/*",
    "https://cdn.frankerfacez.com/*"
  ],
  "content_scripts": [
    { "matches": ["https://www.twitch.tv/*"], "js": ["content.js"], "run_at": "document_idle" }
  ]
}
```

`package.json` (зависимости установить командой, версии не пинить вручную):
```json
{
  "name": "twitch-recorder",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "node build.mjs",
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  }
}
```
Run: `npm install -D typescript esbuild vitest @types/chrome happy-dom`

`tsconfig.json`: `strict: true`, `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `lib: ["ES2022", "DOM", "DOM.Iterable"]`, `types: ["chrome"]`, `skipLibCheck: true`, `noEmit: true`, `include: ["src", "tests"]`.

`vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { environment: 'happy-dom', include: ['tests/**/*.test.ts'] } });
```

`build.mjs`: через `esbuild.build` собрать `src/background.ts`, `src/offscreen/offscreen.ts`, `src/popup/popup.ts` в `dist/` (`bundle: true`, `format: 'esm'`, `target: 'chrome116'`), `src/content.ts` (`format: 'iife'`), скопировать `src/manifest.json`, `src/popup/popup.html`, `src/popup/popup.css`, `src/offscreen/offscreen.html` в `dist/`; в конце печатать `Build OK` и список файлов. `src/popup/popup.html` и `offscreen.html` подключают `<script type="module" src="popup.js"></script>` и `offscreen.js`; в offscreen.html внутри body: `<canvas id="stage"></canvas><video id="capture" muted playsinline></video>`. Заглушки TS-файлов: пустой `export {}` или минимальный listener.

`.gitignore`: `node_modules/`, `dist/`.

- [ ] **Step 4: Проверить сборку, типы и тесты**

Run: `npm run typecheck && npm run build && npx vitest run tests/manifest.test.ts`
Expected: PASS (3 теста), `Build OK`.

- [ ] **Step 5: Коммит**

```bash
git init
git add -A
git commit -m "chore: scaffold MV3 extension with esbuild and vitest"
```

---

### Task 2: Имя канала, имя файла, выбор MIME

**Files:**
- Create: `src/shared/channel.ts`, `src/recorder/mime.ts`
- Test: `tests/channel.test.ts`, `tests/mime.test.ts`

**Interfaces:**
- Produces:
  - `channelFromUrl(url: string | undefined): string | null` — для `https://www.twitch.tv/<channel>`, `/popout/<channel>/chat`, с query/слэшем; нижний регистр; `null` для не-Twitch, служебных путей (`directory`, `videos`, `settings`, `downloads`, `search`, `p`, `turbo`, `subscriptions`, `inventory`, `wallet`, `jobs`, `moderator`) и невалидных имён (`/^[a-z0-9_]{1,25}$/`).
  - `buildDownloadFilename(channel: string, startedAt: number): string` → `twitch/<channel>-<YYYYMMDD-HHmmss>.webm` в локальном времени.
  - `pickMimeType(isSupported: (mime: string) => boolean): string | null` — первый поддерживаемый из `MIME_CANDIDATES`.

- [ ] **Step 1: Написать падающие тесты**

`tests/channel.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { buildDownloadFilename, channelFromUrl } from '../src/shared/channel';

describe('channelFromUrl', () => {
  it('extracts channel from channel and popout URLs', () => {
    expect(channelFromUrl('https://www.twitch.tv/Shroud?x=1')).toBe('shroud');
    expect(channelFromUrl('https://www.twitch.tv/popout/shroud/chat')).toBe('shroud');
    expect(channelFromUrl('https://www.twitch.tv/shroud/')).toBe('shroud');
  });
  it('rejects non-Twitch, reserved paths and bad names', () => {
    expect(channelFromUrl('https://example.com/shroud')).toBeNull();
    expect(channelFromUrl('https://www.twitch.tv/directory/game/x')).toBeNull();
    expect(channelFromUrl('https://www.twitch.tv/settings')).toBeNull();
    expect(channelFromUrl('https://www.twitch.tv/bad-name!')).toBeNull();
    expect(channelFromUrl(undefined)).toBeNull();
  });
});

describe('buildDownloadFilename', () => {
  it('formats local time and channel folder', () => {
    expect(buildDownloadFilename('shroud', new Date(2026, 11, 22, 9, 5, 7).getTime()))
      .toBe('twitch/shroud-20261222-090507.webm');
  });
});
```

`tests/mime.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { MIME_CANDIDATES, pickMimeType } from '../src/recorder/mime';

describe('pickMimeType', () => {
  it('uses the documented candidate order', () => {
    expect(MIME_CANDIDATES).toEqual([
      'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
    ]);
    expect(pickMimeType(() => true)).toBe('video/webm;codecs=vp9,opus');
    expect(pickMimeType((m) => m === 'video/webm')).toBe('video/webm');
    expect(pickMimeType(() => false)).toBeNull();
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тесты падают**

Run: `npx vitest run tests/channel.test.ts tests/mime.test.ts`
Expected: FAIL — модули не найдены.

- [ ] **Step 3: Реализовать**

`src/shared/channel.ts`: `RESERVED_PATHS: Set<string>`, `parse URL` с проверкой `hostname === 'www.twitch.tv' || hostname === 'twitch.tv'` и `protocol === 'https:'`; сегменты `pathname.split('/').filter(Boolean).map(s => s.toLowerCase())`; если первый сегмент `popout`, взять второй, иначе первый; проверить reserved и regex.
`buildDownloadFilename`: `pad2` для месяца/дня/часов/минут/секунд; шаблон `` `twitch/${channel}-${y}${m}${d}-${hh}${mm}${ss}.webm` ``.
`src/recorder/mime.ts`: экспортировать `MIME_CANDIDATES` (readonly массив) и `pickMimeType`.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/channel.test.ts tests/mime.test.ts && npm run typecheck`
Expected: PASS (4 теста, ошибок типов нет).

- [ ] **Step 5: Коммит**

```bash
git add src/shared/channel.ts src/recorder/mime.ts tests/channel.test.ts tests/mime.test.ts
git commit -m "feat: add channel parsing, filename builder and mime picker"
```

---

### Task 3: Типы чата и парсер строки DOM

**Files:**
- Create: `src/shared/types.ts`, `src/chat/selectors.ts`, `src/chat/parseChatLine.ts`
- Test: `tests/parseChatLine.test.ts`, `tests/fixtures/chat-lines.html`

**Interfaces:**
- Produces:
  - `src/shared/types.ts`: `ChatPart`, `ChatMessage` — точно как в спеке.
  - `src/chat/selectors.ts`: `CHAT_SELECTORS = { root, line, username, body, emote, text }`; значения: `root: '[data-test-selector="chat-scroller"], .chat-scroller'`, `line: '[data-a-target="chat-line-message"], .chat-line__message'`, `username: '[data-a-target="chat-message-username"]'`, `body: '.chat-line__message-body, [data-a-target="chat-line-message-body"]'`, `emote: 'img.chat-image, img.chat-line__message--emote'`, `text: 'span.text-fragment, [data-a-target="chat-message-text"]'`. При проверке на живом Twitch (Task 10) правится только этот файл.
  - `parseChatLine(line: Element, id: string, ts: number): ChatMessage | null`.

- [ ] **Step 1: Написать фикстуру и падающие тесты**

`tests/fixtures/chat-lines.html` — три строки: текстовая, с emote между текстом, и строка без ника.
```html
<div id="chat" class="chat-scroller">
  <div class="chat-line__message" data-a-target="chat-line-message">
    <button data-a-target="chat-message-username" style="color: rgb(0, 255, 0)">Alice</button>
    <span class="chat-line__message-body"><span class="text-fragment">hello world</span></span>
  </div>
  <div class="chat-line__message" data-a-target="chat-line-message">
    <button data-a-target="chat-message-username">Bob</button>
    <span class="chat-line__message-body">
      <span class="text-fragment">hi </span>
      <img class="chat-image chat-line__message--emote" alt="Kappa" src="https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0">
      <span class="text-fragment">!</span>
    </span>
  </div>
  <div class="chat-line__message"><span class="chat-line__message-body"><span class="text-fragment">orphan</span></span></div>
</div>
```

`tests/parseChatLine.test.ts`:
```ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseChatLine } from '../src/chat/parseChatLine';
import { CHAT_SELECTORS } from '../src/chat/selectors';

const doc = new DOMParser().parseFromString(
  readFileSync('tests/fixtures/chat-lines.html', 'utf8'), 'text/html');
const lines = doc.querySelectorAll(CHAT_SELECTORS.line);

describe('parseChatLine', () => {
  it('parses author, color and text', () => {
    expect(parseChatLine(lines[0], 'm1', 1000)).toEqual({
      id: 'm1', ts: 1000, author: 'Alice', color: 'rgb(0, 255, 0)',
      parts: [{ type: 'text', text: 'hello world' }],
    });
  });
  it('parses mixed text and emotes in order', () => {
    const msg = parseChatLine(lines[1], 'm2', 2000);
    expect(msg?.color).toBe('#ffffff');
    expect(msg?.parts).toEqual([
      { type: 'text', text: 'hi ' },
      { type: 'emote', alt: 'Kappa', src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' },
      { type: 'text', text: '!' },
    ]);
  });
  it('returns null when username or body is missing', () => {
    expect(parseChatLine(lines[2], 'm3', 3000)).toBeNull();
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тест падает**

Run: `npx vitest run tests/parseChatLine.test.ts`
Expected: FAIL — не найдены `parseChatLine`/`selectors`.

- [ ] **Step 3: Реализовать**

`parseChatLine`: `usernameEl = line.querySelector(CHAT_SELECTORS.username)`; нет или пустой `textContent.trim()` → `null`. `color = (usernameEl as HTMLElement).style.color || '#ffffff'`. `bodyEl = line.querySelector(CHAT_SELECTORS.body) ?? line`. Пройти `bodyEl.querySelectorAll(`${CHAT_SELECTORS.emote}, ${CHAT_SELECTORS.text}`)` в порядке документа: `IMG` → `src = img.getAttribute('src')`; если `src` пуст — пропустить; иначе `{ type: 'emote', alt: img.getAttribute('alt') ?? '', src }`; элемент текста → `text = el.textContent` (не пустой) → `{ type: 'text', text }`. Пустой `parts` → `null`.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/parseChatLine.test.ts && npm run typecheck`
Expected: PASS (3 теста).

- [ ] **Step 5: Коммит**

```bash
git add src/shared/types.ts src/chat/selectors.ts src/chat/parseChatLine.ts tests/parseChatLine.test.ts tests/fixtures/chat-lines.html
git commit -m "feat: parse Twitch chat lines from DOM"
```

---

### Task 4: ChatWatcher и content script

**Files:**
- Create: `src/chat/watcher.ts`, `src/content.ts` (заменить заглушку)
- Test: `tests/chatWatcher.test.ts`

**Interfaces:**
- Consumes: `parseChatLine`, `CHAT_SELECTORS`, `ChatMessage` из Task 3.
- Produces: `class ChatWatcher { constructor(root: Element, onMessage: (m: ChatMessage) => void, deps?: { now?: () => number; nextId?: () => string }); start(): void; stop(): void }`.
  - `start()`: существующие строки помечает виденными (не эмитит), вешает `MutationObserver` на `root` (`childList: true, subtree: true`).
  - Новая строка (добавленный элемент, который сам является строкой, содержит строки или лежит внутри строки) → один раз (WeakSet) → `parseChatLine(line, id, now())` → `onMessage`.
  - `content.ts`: слушает `runtime.onMessage`: `CHAT_START { sessionId }` → остановить прежний watcher, найти root (`CHAT_SELECTORS.root`, при отсутствии ждать появления до 15 с через `MutationObserver` на `document.documentElement`, затем сдаться), запустить watcher, который шлёт `chrome.runtime.sendMessage({ target: 'offscreen', type: 'CHAT_MESSAGE', sessionId, message })` с `catch(() => {})`. `CHAT_STOP` → `stop()`.

- [ ] **Step 1: Написать падающий тест**

`tests/chatWatcher.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { ChatWatcher } from '../src/chat/watcher';

const line = (id: string, text: string) =>
  `<div class="chat-line__message" data-a-target="chat-line-message" data-id="${id}">` +
  `<button data-a-target="chat-message-username">u${id}</button>` +
  `<span class="chat-line__message-body"><span class="text-fragment">${text}</span></span></div>`;
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  document.body.innerHTML = `<div class="chat-scroller">${line('old', 'old')}</div>`;
  const root = document.querySelector('.chat-scroller')!;
  const got: string[] = [];
  let n = 0;
  const w = new ChatWatcher(root, (m) => got.push(`${m.id}:${m.author}:${(m.parts[0] as any).text}`), {
    now: () => 1000, nextId: () => `id${++n}`,
  });
  return { root, got, w };
}

describe('ChatWatcher', () => {
  it('ignores pre-existing lines and emits appended lines once', async () => {
    const { root, got, w } = setup();
    w.start();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    root.insertAdjacentHTML('beforeend', line('2', 'yo'));
    await tick();
    expect(got).toEqual(['id1:u1:hi', 'id2:u2:yo']);
  });
  it('does not re-emit when a mutated node is inside an already seen line', async () => {
    const { root, got, w } = setup();
    w.start();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    document.querySelector('[data-id="1"] .chat-line__message-body')!
      .insertAdjacentHTML('beforeend', '<span class="text-fragment">!</span>');
    await tick();
    expect(got).toEqual(['id1:u1:hi']);
  });
  it('stop disconnects the observer', async () => {
    const { root, got, w } = setup();
    w.start();
    w.stop();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    expect(got).toEqual([]);
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тест падает**

Run: `npx vitest run tests/chatWatcher.test.ts`
Expected: FAIL — модуль `watcher` не найден.

- [ ] **Step 3: Реализовать `ChatWatcher` и `src/content.ts`**

В `content.ts` не использовать `innerHTML`; `findChatRoot` через `querySelector(CHAT_SELECTORS.root)` и наблюдатель до таймаута. Отправка сообщений — только при активном watcher.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/chatWatcher.test.ts && npm run typecheck && npm run build`
Expected: PASS (3 теста), `Build OK`.

- [ ] **Step 5: Коммит**

```bash
git add src/chat/watcher.ts src/content.ts tests/chatWatcher.test.ts
git commit -m "feat: watch Twitch chat DOM and forward messages to offscreen"
```

---

### Task 5: Оверлей чата, рендерер, кэш emote

**Files:**
- Create: `src/overlay/config.ts`, `src/overlay/layout.ts`, `src/overlay/renderer.ts`, `src/overlay/emoteCache.ts`
- Test: `tests/overlayLayout.test.ts`, `tests/emoteCache.test.ts`

**Interfaces:**
- Consumes: `ChatMessage`, `ChatPart`.
- Produces:
  - `OverlayConfig` и `overlayConfigFor(width: number, height: number): OverlayConfig` со значениями: `fontSize = round(height * 0.024)`, `lineHeight = round(fontSize * 1.35)`, `maxWidth = round(width * 0.34)`, `marginRight = round(width * 0.01)`, `marginBottom = round(height * 0.02)`, `padding = round(fontSize * 0.4)`, `ttlMs = 20000`, `fadeMs = 1500`, `maxLines = min(16, max(1, floor(height * 0.6 / lineHeight)))`.
  - `OverlayToken = { type: 'text'; text: string; color: string } | { type: 'emote'; alt: string; src: string }`.
  - `OverlayLine = { tokens: OverlayToken[]; width: number; height: number }`.
  - `OverlayBlock = { id: string; lines: OverlayLine[]; width: number; opacity: number }`.
  - `layoutOverlay(messages: ChatMessage[], now: number, cfg: OverlayConfig, measureText: (text: string, fontSize: number) => number): OverlayBlock[]` — блоки сверху вниз (старые первыми), новые снизу. Текст сообщения: первый токен `{ type: 'text', text: `${author}: `, color }`, затем части сообщения (`text` — цвет `#ffffff`, `emote`). Ширина emote = `fontSize`, высота строки = `cfg.lineHeight`. Перенос по словам и посимвольно для слов шире `cfg.maxWidth`. Сообщения с `now - ts > cfg.ttlMs` отбрасываются; `opacity = clamp((cfg.ttlMs - (now - ts)) / cfg.fadeMs, 0, 1)`; при `now < ts` возраст считается 0. Если строк больше `cfg.maxLines`, отбрасываются строки старых сообщений (сообщение либо влезает целиком, либо не показывается). `width` блока = максимум `line.width + 2 * cfg.padding`.
  - `drawOverlay(ctx: CanvasRenderingContext2D, cfg: OverlayConfig, blocks: OverlayBlock[], getEmote: (src: string) => ImageBitmap | null, canvasWidth: number, canvasHeight: number): void` — рисует блоки у правого нижнего угла: полупрозрачный фон `rgba(0,0,0,0.5)` на блок, текст с обводкой `rgba(0,0,0,0.85)` (`lineWidth = max(2, round(cfg.fontSize / 9))`), цвет токена; для emote — `getEmote(src)` или `alt`-текст, если `null`; `ctx.globalAlpha = block.opacity`; в конце сбросить `globalAlpha = 1`.
  - `class EmoteCache { constructor(opts?: { fetch?: typeof fetch; createBitmap?: (blob: Blob) => Promise<ImageBitmap>; maxEntries?: number }); get(src: string): ImageBitmap | null; load(src: string): Promise<ImageBitmap | null>; clear(): void }` — `load` дедуплицирует параллельные запросы, кэширует успех, при ошибке/не-ok запоминает провал (повторный `load` возвращает `null` без нового `fetch`); `get` возвращает кэш или `null` и при промахе запускает `load` в фоне без unhandled rejection; лимит записей по умолчанию 500, вытесняется самая старая (Map: первая вставленная).

- [ ] **Step 1: Написать падающие тесты**

`tests/overlayLayout.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/shared/types';
import { overlayConfigFor, type OverlayConfig } from '../src/overlay/config';
import { layoutOverlay } from '../src/overlay/layout';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 10, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 4,
};
const measure = (t: string, fs: number) => t.length * fs * 0.6;
const msg = (id: string, ts: number, text: string, author = 'a', color = '#ff0000'): ChatMessage =>
  ({ id, ts, author, color, parts: [{ type: 'text', text }] });

describe('overlayConfigFor', () => {
  it('scales with 1920x1080', () => {
    expect(overlayConfigFor(1920, 1080)).toEqual({
      fontSize: 26, lineHeight: 35, maxWidth: 653, marginRight: 19, marginBottom: 22,
      padding: 10, ttlMs: 20000, fadeMs: 1500, maxLines: 16,
    });
  });
});

describe('layoutOverlay', () => {
  it('drops expired messages and fades the last fadeMs', () => {
    const now = 100000;
    expect(layoutOverlay([msg('a', now - 20001, 'x')], now, cfg, measure)).toEqual([]);
    expect(layoutOverlay([msg('a', now - 10000, 'x')], now, cfg, measure)[0].opacity).toBe(1);
    expect(layoutOverlay([msg('a', now - 19500, 'x')], now, cfg, measure)[0].opacity).toBeCloseTo(1 / 3);
    expect(layoutOverlay([msg('a', now + 50, 'x')], now, cfg, measure)[0].opacity).toBe(1);
  });

  it('wraps long text and keeps author token with message color', () => {
    const blocks = layoutOverlay([msg('a', 1000, 'abcdefghijklmnopqrst', 'bob')], 1000, cfg, measure);
    expect(blocks[0].lines.length).toBeGreaterThan(1);
    for (const l of blocks[0].lines) expect(l.width).toBeLessThanOrEqual(100);
    expect(blocks[0].lines[0].tokens[0]).toEqual({ type: 'text', text: 'bob: ', color: '#ff0000' });
  });

  it('keeps only the newest messages within maxLines', () => {
    const msgs = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5'].map((id) => msg(id, 1000, id));
    const blocks = layoutOverlay(msgs, 1000, { ...cfg, maxLines: 3 }, measure);
    expect(blocks.map((b) => b.id)).toEqual(['m3', 'm4', 'm5']);
    expect(blocks.reduce((n, b) => n + b.lines.length, 0)).toBe(3);
  });

  it('measures emotes as fontSize squares', () => {
    const m: ChatMessage = { id: 'e', ts: 1, author: 'a', color: '#fff', parts: [{ type: 'emote', alt: 'Kappa', src: 'https://x/k' }] };
    const [block] = layoutOverlay([m], 1, cfg, measure);
    expect(block.lines[0].width).toBe(measure('a: ', 10) + 10);
  });
});
```

`tests/emoteCache.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { EmoteCache } from '../src/overlay/emoteCache';

const bitmap = { width: 28 } as unknown as ImageBitmap;
const okFetch = (n: { count: number }) => (async () => {
  n.count++;
  return { ok: true, blob: async () => new Blob(['x']) } as Response;
}) as unknown as typeof fetch;

describe('EmoteCache', () => {
  it('dedupes concurrent loads and caches the bitmap', async () => {
    const n = { count: 0 };
    const cache = new EmoteCache({ fetch: okFetch(n), createBitmap: async () => bitmap });
    const [a, b] = await Promise.all([cache.load('u'), cache.load('u')]);
    expect([a, b]).toEqual([bitmap, bitmap]);
    expect(n.count).toBe(1);
    expect(cache.get('u')).toBe(bitmap);
    expect(n.count).toBe(1);
  });
  it('remembers failures without refetching', async () => {
    const n = { count: 0 };
    const failFetch = (async () => { n.count++; throw new Error('offline'); }) as unknown as typeof fetch;
    const cache = new EmoteCache({ fetch: failFetch, createBitmap: async () => bitmap });
    expect(await cache.load('u')).toBeNull();
    expect(await cache.load('u')).toBeNull();
    expect(cache.get('u')).toBeNull();
    expect(n.count).toBe(1);
  });
  it('evicts the oldest entry above maxEntries', async () => {
    const n = { count: 0 };
    const cache = new EmoteCache({ fetch: okFetch(n), createBitmap: async () => bitmap, maxEntries: 2 });
    await Promise.all([cache.load('a'), cache.load('b'), cache.load('c')]);
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).toBe(bitmap);
    await cache.load('a');
    expect(n.count).toBe(4);
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тесты падают**

Run: `npx vitest run tests/overlayLayout.test.ts tests/emoteCache.test.ts`
Expected: FAIL — модули не найдены.

- [ ] **Step 3: Реализовать `config.ts`, `layout.ts`, `renderer.ts`, `emoteCache.ts`**

`renderer.ts`: `ctx.textBaseline = 'top'`, `ctx.textAlign = 'left'`; фон блока — `fillRect(x, y, block.width, block.lines.length * cfg.lineHeight)`; `getEmote` вызывать для каждого emote-токена (он же запускает загрузку при промахе); для `drawImage` использовать `cfg.fontSize` как сторону. `layout.ts` — чистая функция без DOM, вся арифметика от `measureText` и `cfg`.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/overlayLayout.test.ts tests/emoteCache.test.ts && npm run typecheck`
Expected: PASS (8 тестов).

- [ ] **Step 5: Коммит**

```bash
git add src/overlay tests/overlayLayout.test.ts tests/emoteCache.test.ts
git commit -m "feat: chat overlay layout, renderer and emote cache"
```

---

### Task 6: Хранилище чанков в OPFS

**Files:**
- Create: `src/storage/chunkStore.ts`
- Test: `tests/chunkStore.test.ts`

**Interfaces:**
- Produces: `class ChunkStore`:
  - `constructor(dirProvider?: () => Promise<FileSystemDirectoryHandle>)` — по умолчанию `navigator.storage.getDirectory()` → `getDirectoryHandle('recordings', { create: true })`.
  - `open(sessionId: string): Promise<void>` — файл `<sessionId>.webm`, `offset = 0`.
  - `append(chunk: Blob): Promise<void>` — `createWritable({ keepExistingData: true })`, `seek(offset)`, `write(chunk)`, `close()`, `offset += chunk.size`.
  - `finalize(): Promise<File>` — `getFile()`.
  - `delete(): Promise<void>` — `removeEntry(name)`.
  - `static list(dirProvider?): Promise<Array<{ sessionId: string; size: number }>>` — по файлам `*.webm` в `recordings/`.

- [ ] **Step 1: Написать падающий тест с фейковым `FileSystemDirectoryHandle`**

`tests/chunkStore.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { ChunkStore } from '../src/storage/chunkStore';

function fakeDir() {
  const files = new Map<string, Map<number, Blob>>();
  const calls: { keepExistingData?: boolean; seeks: number[] }[] = [];
  const dir = {
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!opts?.create) throw new Error('NotFound');
        files.set(name, new Map());
      }
      const parts = files.get(name)!;
      return {
        async createWritable(options?: { keepExistingData?: boolean }) {
          const call = { keepExistingData: options?.keepExistingData, seeks: [] as number[] };
          calls.push(call);
          let pos = 0;
          let offset = 0;
          return {
            async seek(p: number) { pos = p; offset = p; call.seeks.push(p); },
            async write(blob: Blob) {
              const buf = new Uint8Array(await blob.arrayBuffer());
              parts.set(offset, new Blob([buf]));
              offset += buf.byteLength;
              void pos;
            },
            async close() {},
          };
        },
        async getFile() {
          const entries = [...parts.entries()].sort((a, b) => a[0] - b[0]);
          return new File(entries.map(([, b]) => b), name);
        },
      };
    },
    async removeEntry(name: string) { files.delete(name); },
    async *entries() { for (const [name, parts] of files) yield [name, { getFile: async () => new File([...parts.values()], name) }]; },
  };
  return { dir: dir as unknown as FileSystemDirectoryHandle, calls, files };
}

describe('ChunkStore', () => {
  it('appends chunks at increasing offsets with keepExistingData', async () => {
    const { dir, calls } = fakeDir();
    const store = new ChunkStore(async () => dir);
    await store.open('s1');
    await store.append(new Blob(['abc']));
    await store.append(new Blob(['def']));
    await store.append(new Blob(['ghi']));
    const file = await store.finalize();
    expect(await file.text()).toBe('abcdefghi');
    expect(calls.every((c) => c.keepExistingData === true)).toBe(true);
    expect(calls.flatMap((c) => c.seeks)).toEqual([0, 3, 6]);
  });

  it('deletes the file and lists finished recordings', async () => {
    const { dir } = fakeDir();
    const a = new ChunkStore(async () => dir);
    await a.open('a');
    await a.append(new Blob(['1234']));
    const b = new ChunkStore(async () => dir);
    await b.open('b');
    await b.delete();
    expect(await ChunkStore.list(async () => dir)).toEqual([{ sessionId: 'a', size: 4 }]);
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тест падает**

Run: `npx vitest run tests/chunkStore.test.ts`
Expected: FAIL — модуль не найден.

- [ ] **Step 3: Реализовать `ChunkStore`**

`append` до `open` или после `finalize` бросает `Error('ChunkStore is not open')`; `delete`/`finalize` без открытого файла — то же. `list`: перебрать `dir.entries()` (async iterator), отфильтровать `name.endsWith('.webm')`, размер из `entry.getFile()`; результат отсортировать по `sessionId`.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/chunkStore.test.ts && npm run typecheck`
Expected: PASS (2 теста).

- [ ] **Step 5: Коммит**

```bash
git add src/storage/chunkStore.ts tests/chunkStore.test.ts
git commit -m "feat: OPFS chunk store for recording parts"
```

---

### Task 7: Машина состояний сессии и service worker

**Files:**
- Create: `src/shared/session.ts`, `src/shared/messages.ts`
- Modify: `src/background.ts`
- Test: `tests/session.test.ts`

**Interfaces:**
- Produces:
  - `SessionStatus = 'idle' | 'starting' | 'recording' | 'stopping' | 'saving' | 'saved' | 'save_failed'`.
  - `SessionState = { status: SessionStatus; sessionId?: string; tabId?: number; channel?: string; startedAt?: number; blobUrl?: string; filename?: string; error?: string }`.
  - `SessionEvent` — объединение: `START { sessionId, tabId, channel, startedAt }`, `START_FAILED { error? }`, `REC_STARTED`, `STOP`, `TRACK_ENDED`, `SAVE_READY { blobUrl, filename }`, `SAVE_DONE`, `SAVE_FAILED { error? }`, `RETRY`, `DISCARD`.
  - `IDLE_SESSION: SessionState = { status: 'idle' }`.
  - `sessionReducer(state: SessionState, event: SessionEvent): SessionState`, `canStart(state: SessionState): boolean` (`idle` или `saved`).
  - `src/shared/messages.ts` — типы сообщений из спеки (`target: 'background' | 'offscreen'`, `ChatStart/Stop`, `Offscreen*`, `Rec*`).

Переходы `sessionReducer`:

| Состояние | Событие | Результат |
| --- | --- | --- |
| `idle`, `saved` | `START` | `starting` + поля сессии, `blobUrl/filename/error` очищены |
| любое другое | `START` | без изменений |
| `starting` | `START_FAILED` | `idle` с `error` |
| `starting` | `REC_STARTED` | `recording` |
| `starting` | `TRACK_ENDED` | `idle` |
| `recording` | `STOP` / `TRACK_ENDED` | `stopping` |
| `stopping`, `saving`, `recording` | `SAVE_READY` | `saving` + `blobUrl`, `filename`, `error` очищен |
| `stopping`, `saving` | `SAVE_FAILED` | `save_failed` с `error`, `blobUrl` удалён, `filename` сохранён |
| `saving` | `SAVE_DONE` | `saved`, `blobUrl` и `error` удалены |
| `save_failed` | `RETRY` | `saving`, `error` очищен |
| `save_failed` | `DISCARD` | `IDLE_SESSION` |
| остальное | любое | без изменений (тот же объект) |

- [ ] **Step 1: Написать падающий тест**

`tests/session.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { canStart, IDLE_SESSION, sessionReducer, type SessionState } from '../src/shared/session';

const start = { type: 'START', sessionId: 's1', tabId: 7, channel: 'shroud', startedAt: 1000 } as const;
const recording = (): SessionState => sessionReducer(sessionReducer(IDLE_SESSION, start), { type: 'REC_STARTED' });

describe('sessionReducer', () => {
  it('happy path: idle -> starting -> recording -> stopping -> saving -> saved', () => {
    const s0 = sessionReducer(IDLE_SESSION, start);
    expect(s0).toMatchObject({ status: 'starting', sessionId: 's1', channel: 'shroud' });
    const s1 = sessionReducer(s0, { type: 'REC_STARTED' });
    const s2 = sessionReducer(s1, { type: 'STOP' });
    expect(s2.status).toBe('stopping');
    const s3 = sessionReducer(s2, { type: 'SAVE_READY', blobUrl: 'blob:x', filename: 'twitch/shroud-20261222-090507.webm' });
    expect(s3).toMatchObject({ status: 'saving', blobUrl: 'blob:x', filename: 'twitch/shroud-20261222-090507.webm' });
    const s4 = sessionReducer(s3, { type: 'SAVE_DONE' });
    expect(s4).toEqual({
      status: 'saved', sessionId: 's1', tabId: 7, channel: 'shroud', startedAt: 1000,
      filename: 'twitch/shroud-20261222-090507.webm',
    });
    expect(canStart(s4)).toBe(true);
  });

  it('rejects START while busy and keeps the same object', () => {
    const rec = recording();
    expect(sessionReducer(rec, start)).toBe(rec);
    expect(canStart(rec)).toBe(false);
  });

  it('track ended finalizes from recording and returns to idle from starting', () => {
    expect(sessionReducer(recording(), { type: 'TRACK_ENDED' }).status).toBe('stopping');
    expect(sessionReducer(sessionReducer(IDLE_SESSION, start), { type: 'TRACK_ENDED' }).status).toBe('idle');
  });

  it('failed save keeps filename, drops blobUrl and supports RETRY and DISCARD', () => {
    let s = recording();
    s = sessionReducer(s, { type: 'TRACK_ENDED' });
    s = sessionReducer(s, { type: 'SAVE_READY', blobUrl: 'blob:x', filename: 'twitch/a-1.webm' });
    s = sessionReducer(s, { type: 'SAVE_FAILED', error: 'disk full' });
    expect(s).toMatchObject({ status: 'save_failed', filename: 'twitch/a-1.webm', error: 'disk full' });
    expect(s.blobUrl).toBeUndefined();
    expect(sessionReducer(s, { type: 'RETRY' })).toMatchObject({ status: 'saving' });
    expect(sessionReducer(s, { type: 'DISCARD' })).toEqual(IDLE_SESSION);
  });

  it('START_FAILED from starting returns to idle with error', () => {
    const s = sessionReducer(sessionReducer(IDLE_SESSION, start), { type: 'START_FAILED', error: 'no stream' });
    expect(s).toMatchObject({ status: 'idle', error: 'no stream' });
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тест падает**

Run: `npx vitest run tests/session.test.ts`
Expected: FAIL — модуль не найден.

- [ ] **Step 3: Реализовать редьюсер и service worker**

`src/shared/session.ts` — чистая функция по таблице (неизвестные события возвращают исходный объект).

`src/background.ts` — маршрутизация по протоколу из спеки:
- Состояние: `load()` = `(await chrome.storage.session.get(['session', 'downloadId']))`, `save(state, downloadId?)` = `chrome.storage.session.set(...)`; все обработчики сообщений выполнять последовательно через цепочку промисов (`let queue = Promise.resolve()`), чтобы не гонять состояние.
- `GET_STATE` → `{ state }`.
- `START`: `next = sessionReducer(state, { type:'START', ... })`; если `next.status !== 'starting'` → `{ ok:false, error:'Уже идёт запись' }`; `ensureOffscreen()` (`chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })`, при отсутствии `chrome.offscreen.createDocument({ url:'offscreen.html', reasons:['USER_MEDIA'], justification:'Запись вкладки Twitch с чатом' })`); сохранить `starting`; `chrome.tabs.sendMessage(tabId, { type:'CHAT_START', sessionId }).catch(() => {})`; `chrome.runtime.sendMessage({ target:'offscreen', type:'OFFSCREEN_START', sessionId, streamId, tabId, channel, startedAt })` → при `{ ok:true }` применить `REC_STARTED`, при ошибке/исключении — `START_FAILED` и вернуть `{ ok:false, error }`. Ответ popup `{ ok:true }` отправлять после `OFFSCREEN_START`.
- `STOP`: если `status === 'recording'` → применить `STOP`, `chrome.tabs.sendMessage(tabId, { type:'CHAT_STOP' }).catch(() => {})` без await, отправить `OFFSCREEN_STOP` без await, `{ ok:true }`; иначе `{ ok:false }`.
- `RETRY_SAVE`: только в `save_failed` → применить `RETRY`, `OFFSCREEN_RETRY_SAVE`, `{ ok:true }`.
- `DISCARD`: только в `save_failed` → `OFFSCREEN_DISCARD`, закрыть offscreen, `IDLE_SESSION`, `{ ok:true }`.
- `REC_TRACK_ENDED` (target background, `sessionId` совпадает): применить `TRACK_ENDED`, отправить `CHAT_STOP` в `state.tabId`.
- `REC_SAVE_READY`: применить `SAVE_READY`; вызвать `chrome.downloads.download({ url: blobUrl, filename, conflictAction: 'uniquify', saveAs: false })`, сохранить `downloadId` в `storage.session`; при исключении — `SAVE_FAILED`, отправить offscreen `OFFSCREEN_SAVE_FAILED`.
- `chrome.downloads.onChanged`: если `status === 'saving'` и `delta.id === downloadId`: `complete` → `await chrome.runtime.sendMessage({ target:'offscreen', type:'OFFSCREEN_SAVE_DONE' }).catch(() => {})`, `SAVE_DONE`, `chrome.offscreen.closeDocument().catch(() => {})`; `interrupted` → `SAVE_FAILED`, `OFFSCREEN_SAVE_FAILED`.
- `REC_ERROR`: `starting` → `START_FAILED`; `recording` → `TRACK_ENDED`; `stopping`/`saving` → `SAVE_FAILED`.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/session.test.ts && npm run typecheck`
Expected: PASS (5 тестов).

- [ ] **Step 5: Коммит**

```bash
git add src/shared/session.ts src/shared/messages.ts src/background.ts tests/session.test.ts
git commit -m "feat: session state machine and background orchestration"
```

---

### Task 8: Offscreen-рекордер

**Files:**
- Create: `src/recorder/constants.ts`, `src/recorder/chatBuffer.ts`, `src/recorder/compositor.ts`
- Modify: `src/offscreen/offscreen.ts`
- Test: `tests/chatBuffer.test.ts`

**Interfaces:**
- Consumes: `ChunkStore` (Task 6), `layoutOverlay`, `overlayConfigFor`, `drawOverlay`, `EmoteCache` (Task 5), `pickMimeType` (Task 2), `buildDownloadFilename` (Task 2), `ChatMessage` (Task 3), сообщения из `src/shared/messages.ts` (Task 7).
- Produces:
  - `src/recorder/constants.ts`: `FPS = 30`, `VIDEO_BPS = 6_000_000`, `AUDIO_BPS = 128_000`, `TIMESLICE_MS = 2000`, `CHAT_BUFFER_LIMIT = 200`.
  - `class ChatBuffer { constructor(limit?: number); push(m: ChatMessage): void; snapshot(): ChatMessage[]; clear(): void }` — хранит последние `limit` сообщений, `snapshot` возвращает копию массива в хронологическом порядке.
  - `src/recorder/compositor.ts`: `drawFrame(ctx, video, cfg, blocks, getEmote)` — заполнить canvas фоном `#000`, `drawImage(video, 0, 0, canvas.width, canvas.height)`, затем `drawOverlay(...)`; размеры брать из `ctx.canvas`.

Поведение offscreen (`src/offscreen/offscreen.ts`) — обрабатывает только сообщения с `target === 'offscreen'`:
- `OFFSCREEN_START`: защита от повторного старта (`{ ok:false, error:'Уже идёт запись' }`); `getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } } } as MediaStreamConstraints)`; вернуть звук: `AudioContext` + `createMediaStreamSource(stream).connect(ctx.destination)`; `video.srcObject = stream; await video.play()`; дождаться `loadedmetadata` и `videoWidth > 0`; canvas = `videoWidth × videoHeight`; `const com = new MediaStream([canvas.captureStream(FPS).getVideoTracks()[0], stream.getAudioTracks()[0]])`; `mimeType = pickMimeType((m) => MediaRecorder.isTypeSupported(m))` (если `null` — ошибка); `new MediaRecorder(com, { mimeType, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS })`; `store.open(sessionId)`; `recorder.ondataavailable = (e) => { if (e.data.size) writeChain = writeChain.then(() => store.append(e.data)); }`; `recorder.start(TIMESLICE_MS)`; цикл `setInterval(drawTick, 1000 / FPS)`: при изменении `video.videoWidth/Height` обновить размер canvas и `cfg`; `blocks = layoutOverlay(buffer.snapshot(), Date.now(), cfg, (t, fs) => { ctx.font = `${fs}px "Segoe UI", sans-serif`; return ctx.measureText(t).width; })`; `drawFrame(...)` с `emoteCache.get`. Слушатель `stream.getVideoTracks()[0].addEventListener('ended', () => void finalize())`. Ответ `{ ok:true }` — после `recorder.start`.
- `CHAT_MESSAGE`: если `sessionId` текущей сессии и идёт запись → `buffer.push(message)` (предзагружать emote через `emoteCache.get(part.src)` не обязательно — делает рендер).
- `OFFSCREEN_STOP`: `void finalize()` (идемпотентно, повторный вызов во время финализации игнорируется).
- `finalize()`: остановить interval, `await new Promise((r) => { recorder.onstop = r; recorder.stop(); })`, дождаться `writeChain`, `file = await store.finalize()`, `blobUrl = URL.createObjectURL(file)`, сохранить `pendingFile = file`, `blobUrl`, `filename = buildDownloadFilename(channel, startedAt)`, `chrome.runtime.sendMessage({ target:'background', type:'REC_SAVE_READY', sessionId, blobUrl, filename, size: file.size })`. Ошибки → `REC_ERROR`.
- `OFFSCREEN_RETRY_SAVE`: `blobUrl = URL.createObjectURL(pendingFile)`, снова `REC_SAVE_READY` с тем же `filename`, ответ `{ ok:true }`.
- `OFFSCREEN_SAVE_FAILED`: `URL.revokeObjectURL(blobUrl)`, `blobUrl = undefined`, `pendingFile` и файл OPFS оставить.
- `OFFSCREEN_SAVE_DONE`: `revokeObjectURL`, `await store.delete()`, сбросить состояние, `{ ok:true }`.
- `OFFSCREEN_DISCARD`: `revokeObjectURL`, `await store.delete()`, сбросить состояние, `{ ok:true }`.
- `REC_TRACK_ENDED`: отправить `{ target:'background', type:'REC_TRACK_ENDED', sessionId }` в начале `finalize()` (только если сессия активна), затем финализировать.

- [ ] **Step 1: Написать падающий тест `ChatBuffer`**

`tests/chatBuffer.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { ChatBuffer } from '../src/recorder/chatBuffer';
import type { ChatMessage } from '../src/shared/types';

const m = (id: string): ChatMessage => ({ id, ts: 0, author: 'a', color: '#fff', parts: [{ type: 'text', text: id }] });

describe('ChatBuffer', () => {
  it('keeps the newest messages up to the limit', () => {
    const buf = new ChatBuffer(200);
    for (let i = 0; i < 205; i++) buf.push(m(`m${i}`));
    const snap = buf.snapshot();
    expect(snap).toHaveLength(200);
    expect(snap[0].id).toBe('m5');
    expect(snap[199].id).toBe('m204');
    snap.pop();
    expect(buf.snapshot()).toHaveLength(200);
  });
  it('clear empties the buffer', () => {
    const buf = new ChatBuffer(2);
    buf.push(m('a'));
    buf.push(m('b'));
    buf.push(m('c'));
    expect(buf.snapshot().map((x) => x.id)).toEqual(['b', 'c']);
    buf.clear();
    expect(buf.snapshot()).toEqual([]);
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тест падает**

Run: `npx vitest run tests/chatBuffer.test.ts`
Expected: FAIL — модуль не найден.

- [ ] **Step 3: Реализовать константы, буфер, компоновщик и offscreen**

`drawImage` вызывать только при `video.readyState >= 2`; в `try/catch` вокруг `drawTick` не ронять цикл. При старте сбросить `buffer.clear()`, при закрытии/ошибке освободить `AudioContext.close()`, остановить дорожки потока, отвязать `srcObject`. Не использовать `innerHTML`.

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/chatBuffer.test.ts && npm run typecheck && npm run build`
Expected: PASS (2 теста), `Build OK`.

- [ ] **Step 5: Коммит**

```bash
git add src/recorder/constants.ts src/recorder/chatBuffer.ts src/recorder/compositor.ts src/offscreen/offscreen.ts tests/chatBuffer.test.ts
git commit -m "feat: offscreen recorder with canvas chat overlay and OPFS storage"
```

---

### Task 9: Popup

**Files:**
- Create: `src/popup/view.ts`
- Modify: `src/popup/popup.ts`, `src/popup/popup.html`, `src/popup/popup.css` (заменить заглушки)
- Test: `tests/popupView.test.ts`

**Interfaces:**
- Produces: `type PopupAction = 'start' | 'stop' | 'retry' | 'discard' | null`; `interface PopupView { message: string; timer: boolean; actions: PopupAction[] }`; `popupView(state: SessionState, channel: string | null): PopupView`.
  - `idle`: `channel` есть → `message: 'Готов к записи канала <channel>'`, `actions: ['start']`; иначе `message: 'Откройте live-канал Twitch'`, `actions: []`.
  - `starting`: `message: 'Запуск…'`, `actions: []` (если `state.error` — показать ошибку в `message`? нет: ошибка старта возвращает состояние `idle` с `error`, поэтому `idle` с `error` → `message: state.error`, `actions` как у `idle`).
  - `recording`: `message: '<channel> — идёт запись'`, `timer: true`, `actions: ['stop']`.
  - `stopping`: `message: 'Сохранение…'`, `actions: []`; `saving`: то же.
  - `saved`: `message: 'Сохранено: <filename>'`, `actions: ['start']` при `channel`, иначе `[]`.
  - `save_failed`: `message: 'Ошибка сохранения: <error>'`, `actions: ['retry', 'discard']`.

Поведение popup:
- При открытии: активная вкладка `chrome.tabs.query({ active: true, currentWindow: true })`, `channel = channelFromUrl(tab.url)`; `GET_STATE` → `popupView` → отрисовать (`textContent`, кнопки создавать/показывать по `actions`); опрашивать `GET_STATE` каждые 500 мс, пока popup открыт; таймер — `mm:ss` от `state.startedAt`.
- `start`: `await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })` (ошибку показать в `message`), затем `START { streamId, tabId, channel }`; при `{ ok:false }` показать `error` до следующего опроса (локальная переменная `notice`).
- `stop` → `STOP`; `retry` → `RETRY_SAVE`; `discard` → `DISCARD`.
- Текст кнопок: «Начать запись», «Остановить», «Повторить сохранение», «Удалить».

- [ ] **Step 1: Написать падающий тест**

`tests/popupView.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { popupView } from '../src/popup/view';
import { IDLE_SESSION, type SessionState } from '../src/shared/session';

describe('popupView', () => {
  it('idle depends on channel and shows last error', () => {
    expect(popupView(IDLE_SESSION, 'shroud')).toMatchObject({ actions: ['start'] });
    expect(popupView(IDLE_SESSION, null)).toMatchObject({ actions: [] });
    expect(popupView({ ...IDLE_SESSION, error: 'boom' }, 'shroud').message).toBe('boom');
  });
  it('recording shows timer and stop', () => {
    const s: SessionState = { status: 'recording', sessionId: 's', tabId: 1, channel: 'shroud', startedAt: 1 };
    expect(popupView(s, 'shroud')).toMatchObject({ timer: true, actions: ['stop'] });
  });
  it('saved allows a new start and save_failed offers retry and discard', () => {
    expect(popupView({ status: 'saved', filename: 'twitch/a.webm' }, 'shroud').actions).toEqual(['start']);
    expect(popupView({ status: 'save_failed', filename: 'twitch/a.webm', error: 'disk' }, 'shroud').actions)
      .toEqual(['retry', 'discard']);
  });
  it('starting/stopping/saving expose no actions', () => {
    for (const status of ['starting', 'stopping', 'saving'] as const) {
      expect(popupView({ status }, 'shroud').actions).toEqual([]);
    }
  });
});
```

- [ ] **Step 2: Запустить и убедиться, что тест падает**

Run: `npx vitest run tests/popupView.test.ts`
Expected: FAIL — модуль не найден.

- [ ] **Step 3: Реализовать `view.ts` и popup**

`popup.html` — `lang="ru"`, кнопка/статус/таймер как отдельные элементы с `id` (`status`, `timer`, `actions`), без inline-скриптов. `popup.ts` — обработчики `click` на кнопки, `setInterval` для опроса и таймера, отправка сообщений с `target: 'background'`, игнорировать `chrome.runtime.lastError` через `.catch`. `popup.css` — минимальная вёрстка (ширина 320px, читаемый контраст).

- [ ] **Step 4: Проверить**

Run: `npx vitest run tests/popupView.test.ts && npm run typecheck && npm run build`
Expected: PASS (4 теста), `Build OK`.

- [ ] **Step 5: Коммит**

```bash
git add src/popup tests/popupView.test.ts
git commit -m "feat: popup UI with status, timer and start/stop controls"
```

---

### Task 10: E2E-проверка в Chrome, README, харденинг

**Files:**
- Create: `README.md`
- Modify: код по результатам ручной проверки (селекторы чата — `src/chat/selectors.ts`; прочие найденные дефекты)

**Interfaces:**
- Consumes: всё из Tasks 1–9.

- [ ] **Step 1: Написать `README.md`**

Разделы: требования (Windows, Chrome ≥ 116), установка (`npm install`, `npm run build`, `chrome://extensions` → «Загрузить распакованное расширение» → `dist/`), использование (открыть live-канал → иконка → «Начать запись» → «Остановить»; файл в `Downloads/twitch/`), ограничения из спеки, чек-лист ручной проверки (8 пунктов из спеки), команды проверки (`npm run typecheck && npm run build && npm test`).

- [ ] **Step 2: Автоматические проверки**

Run: `npm run typecheck && npm run build && npm test`
Expected: все тесты PASS, `Build OK`.

- [ ] **Step 3: Ручная E2E-проверка на живом Twitch**

Проверить по очереди и записать результат каждого пункта:
1. Загрузить `dist/` в Chrome, открыть live-канал Twitch в 1080p.
2. Start → вкладка показывает индикатор захвата, звук слышен, таймер идёт, в записи видны текст чата и Twitch-emote (7TV/BTTV, если установлены, тоже видны как на странице). Если чат не парсится — поправить `CHAT_SELECTORS` по реальному DOM (DevTools) и перепроверить.
3. Stop → файл в `Downloads/twitch/<channel>-<ts>.webm` открывается в Chrome/VLC, есть звук, чат в правом нижнем углу, emote — картинками; popup показывает «Сохранено: …».
4. Во время записи закрыть вкладку → файл всё равно сохраняется.
5. Во время записи открыть `chrome://extensions`, нажать «service worker» → «Остановить» (или подождать 30 с) → открыть popup: статус `recording`, таймер продолжается, Stop завершает запись и файл сохраняется.
6. Открыть канал, где чат не найден/скрыт (или временно сломать селектор) → запись идёт без оверлея, ошибок в консоли offscreen нет.
7. Во время записи отключить сеть → emote рисуется текстом (`alt`), запись продолжается.
8. Нажать Start ещё раз во время записи (popup переоткрыт) → сообщение об ошибке, вторая запись не создаётся.

- [ ] **Step 4: Исправить найденные дефекты и повторить проверки**

Для каждого дефекта: воспроизвести, исправить, повторить соответствующий пункт E2E; затем снова `npm run typecheck && npm run build && npm test` (PASS) и закоммитить.

- [ ] **Step 5: Коммит**

```bash
git add -A
git commit -m "docs: add README and verified E2E checklist"
```
