import {
  IDLE_SESSION,
  sessionReducer,
  type SessionEvent,
  type SessionState,
} from './shared/session';
import { channelFromUrl, type ChannelLiveness } from './shared/channel';
import { withTimeout } from './shared/timeout';
import { checkChannelLive } from './recorder/hlsSource';
import { isRecordingQuality, type RecordingQuality } from './recorder/quality';
import { isChatPlacementMode, type ChatPlacementMode } from './overlay/placement';
import {
  AUTO_RECORD_ALARM,
  AUTO_RECORD_POLL_MINUTES,
  AUTO_RECORD_RETRY_MS,
  AUTO_RECORD_RUNTIME_STORAGE_KEY,
  AUTO_RECORD_STORAGE_KEY,
  DEFAULT_AUTO_RECORD_RUNTIME,
  decideAutoRecord,
  parseAutoRecordConfig,
  parseAutoRecordRuntime,
  type AutoRecordConfig,
  type AutoRecordRuntime,
} from './watcher/autoRecord';
import type {
  BackgroundRequest,
  GetStateResponse,
  OffscreenIncoming,
  OffscreenNotification,
  OkResponse,
} from './shared/messages';

interface StoredState {
  session: SessionState;
  downloadId?: number;
}

const OFFSCREEN_JUSTIFICATION = 'Запись вкладки Twitch с чатом';
const START_TIMEOUT_MS = 35_000;
const TRIGGER_DOWNLOAD_TIMEOUT_MS = 5000;
const SAVE_DOWNLOAD_TIMEOUT_MS = 15_000;
let downloadWatchdog: ReturnType<typeof setTimeout> | null = null;

function clearDownloadWatchdog(): void {
  if (downloadWatchdog !== null) {
    clearTimeout(downloadWatchdog);
    downloadWatchdog = null;
  }
}

function armDownloadWatchdog(sessionId: string): void {
  clearDownloadWatchdog();
  downloadWatchdog = setTimeout(() => {
    downloadWatchdog = null;
    void enqueue(async () => {
      const stored = await load();
      if (
        stored.session.sessionId !== sessionId ||
        stored.session.status !== 'saving' ||
        stored.downloadId !== undefined
      ) {
        return;
      }
      apply(stored, { type: 'SAVE_FAILED', error: 'Скачивание не началось' });
      await persist(stored);
      await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_SAVE_FAILED' }).catch(() => {});
    });
  }, SAVE_DOWNLOAD_TIMEOUT_MS);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function load(): Promise<StoredState> {
  const data = await chrome.storage.session.get(['session', 'downloadId']);
  const session = (data.session as SessionState | undefined) ?? IDLE_SESSION;
  const downloadId = typeof data.downloadId === 'number' ? data.downloadId : undefined;
  return { session, downloadId };
}

async function persist(stored: StoredState): Promise<void> {
  await chrome.storage.session.set({
    session: stored.session,
    downloadId: stored.downloadId ?? null,
  });
}

async function loadAutoRecordConfig(): Promise<AutoRecordConfig> {
  const data = (await chrome.storage.local
    .get([AUTO_RECORD_STORAGE_KEY])
    .catch(() => ({}))) as Record<string, unknown>;
  return parseAutoRecordConfig(data[AUTO_RECORD_STORAGE_KEY]);
}

async function saveAutoRecordConfig(config: AutoRecordConfig): Promise<void> {
  await chrome.storage.local.set({ [AUTO_RECORD_STORAGE_KEY]: config });
}

async function loadAutoRecordRuntime(): Promise<AutoRecordRuntime> {
  const data = (await chrome.storage.session
    .get([AUTO_RECORD_RUNTIME_STORAGE_KEY])
    .catch(() => ({}))) as Record<string, unknown>;
  return parseAutoRecordRuntime(data[AUTO_RECORD_RUNTIME_STORAGE_KEY]);
}

async function saveAutoRecordRuntime(runtime: AutoRecordRuntime): Promise<void> {
  await chrome.storage.session.set({ [AUTO_RECORD_RUNTIME_STORAGE_KEY]: runtime });
}

async function syncAutoRecordAlarm(config: AutoRecordConfig): Promise<void> {
  if (config.enabled && config.channel) {
    const existing = await chrome.alarms.get(AUTO_RECORD_ALARM);
    if (!existing) {
      chrome.alarms.create(AUTO_RECORD_ALARM, {
        delayInMinutes: AUTO_RECORD_POLL_MINUTES,
        periodInMinutes: AUTO_RECORD_POLL_MINUTES,
      });
    }
  } else {
    await chrome.alarms.clear(AUTO_RECORD_ALARM);
  }
}

async function loadSavedRecordingOptions(): Promise<{
  quality: RecordingQuality;
  chatPlacement: ChatPlacementMode;
}> {
  const data = (await chrome.storage.local
    .get(['quality', 'chatPlacement'])
    .catch(() => ({}))) as Record<string, unknown>;
  return {
    quality: isRecordingQuality(data.quality) ? data.quality : 'high',
    chatPlacement: isChatPlacementMode(data.chatPlacement) ? data.chatPlacement : 'auto',
  };
}

async function markAutoRecordError(channel: string | undefined): Promise<void> {
  if (!channel) return;
  const config = await loadAutoRecordConfig();
  if (!config.enabled || config.channel !== channel.trim().toLowerCase()) return;
  await saveAutoRecordRuntime({
    recordedLive: false,
    retryAfter: Date.now() + AUTO_RECORD_RETRY_MS,
  });
}

async function markAutoRecordRecording(channel: string): Promise<void> {
  const config = await loadAutoRecordConfig();
  if (!config.enabled || config.channel !== channel.trim().toLowerCase()) return;
  const runtime = await loadAutoRecordRuntime();
  if (runtime.recordedLive) return;
  await saveAutoRecordRuntime({ ...runtime, recordedLive: true });
}

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function ensureOffscreen(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length > 0) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: OFFSCREEN_JUSTIFICATION,
  });
}

function sendChatStop(tabId: number | undefined): void {
  if (tabId === undefined) return;
  void chrome.tabs.sendMessage(tabId, { type: 'CHAT_STOP' }).catch(() => {});
}

async function sendToOffscreen(message: OffscreenIncoming): Promise<OkResponse | undefined> {
  return (await chrome.runtime.sendMessage(message)) as OkResponse | undefined;
}

function apply(stored: StoredState, event: SessionEvent): SessionState {
  stored.session = sessionReducer(stored.session, event);
  return stored.session;
}

async function handleStart(req: Extract<BackgroundRequest, { type: 'START' }>): Promise<OkResponse> {
  const stored = await load();
  const next = sessionReducer(stored.session, {
    type: 'START',
    sessionId: crypto.randomUUID(),
    tabId: req.tabId,
    channel: req.channel,
    startedAt: Date.now(),
  });
  if (next.status !== 'starting' || !next.sessionId || next.startedAt === undefined) {
    return { ok: false, error: 'Уже идёт запись' };
  }
  const sessionId = next.sessionId;
  stored.session = next;
  stored.downloadId = undefined;
  await persist(stored);

  try {
    await ensureOffscreen();
    void chrome.tabs.sendMessage(req.tabId, { type: 'CHAT_START', sessionId }).catch(() => {});
    const res = await withTimeout(
      sendToOffscreen({
        target: 'offscreen',
        type: 'OFFSCREEN_START',
        sessionId,
        streamId: req.streamId,
        tabId: req.tabId,
        channel: req.channel,
        startedAt: next.startedAt,
        quality: req.quality,
        ...(req.chatPlacement ? { chatPlacement: req.chatPlacement } : {}),
      }),
      START_TIMEOUT_MS,
      'Превышено время запуска записи',
    );
    if (res?.ok) {
      apply(stored, { type: 'REC_STARTED' });
      await persist(stored);
      await markAutoRecordRecording(req.channel);
      return { ok: true };
    }
    const error = res?.error ?? 'Не удалось запустить запись';
    apply(stored, { type: 'START_FAILED', error });
    await persist(stored);
    sendChatStop(req.tabId);
    void sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
    return { ok: false, error };
  } catch (err) {
    const error = errorText(err);
    apply(stored, { type: 'START_FAILED', error });
    await persist(stored);
    sendChatStop(req.tabId);
    void sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
    return { ok: false, error };
  }
}

/**
 * Reads the logged-in Twitch web session token from the local browser cookie.
 * It is only forwarded to the offscreen document for the PlaybackAccessToken
 * request (Twitch Turbo/subscriptions) and is never persisted or logged.
 */
async function readTwitchAuthToken(): Promise<string | undefined> {
  try {
    const cookie = await chrome.cookies.get({
      url: 'https://www.twitch.tv',
      name: 'auth-token',
    });
    const token = cookie?.value?.trim();
    return token && token.length >= 20 ? token : undefined;
  } catch {
    return undefined;
  }
}

async function handleStartHls(
  req: Extract<BackgroundRequest, { type: 'START_HLS' }>,
): Promise<OkResponse> {
  const channel = channelFromUrl(`https://www.twitch.tv/${req.channel.trim().toLowerCase()}`);
  if (!channel) return { ok: false, error: 'Укажите имя канала Twitch (латиница, цифры, _)' };
  return startHlsRecording(channel, req.quality, req.chatPlacement);
}

async function startHlsRecording(
  channel: string,
  quality?: RecordingQuality,
  chatPlacement?: ChatPlacementMode,
): Promise<OkResponse> {
  const stored = await load();
  const next = sessionReducer(stored.session, {
    type: 'START',
    sessionId: crypto.randomUUID(),
    channel,
    startedAt: Date.now(),
  });
  if (next.status !== 'starting' || !next.sessionId || next.startedAt === undefined) {
    return { ok: false, error: 'Уже идёт запись' };
  }
  const sessionId = next.sessionId;
  stored.session = next;
  stored.downloadId = undefined;
  await persist(stored);

  try {
    await ensureOffscreen();
    const oauthToken = await readTwitchAuthToken();
    const res = await withTimeout(
      sendToOffscreen({
        target: 'offscreen',
        type: 'OFFSCREEN_START_HLS',
        sessionId,
        channel,
        startedAt: next.startedAt,
        quality,
        ...(chatPlacement ? { chatPlacement } : {}),
        ...(oauthToken ? { oauthToken } : {}),
      }),
      START_TIMEOUT_MS,
      'Превышено время запуска записи',
    );
    if (res?.ok) {
      apply(stored, { type: 'REC_STARTED' });
      await persist(stored);
      await markAutoRecordRecording(channel);
      return { ok: true };
    }
    const error = res?.error ?? 'Не удалось запустить запись без вкладки';
    apply(stored, { type: 'START_FAILED', error });
    await persist(stored);
    void sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
    return { ok: false, error };
  } catch (err) {
    const error = errorText(err);
    apply(stored, { type: 'START_FAILED', error });
    await persist(stored);
    void sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
    return { ok: false, error };
  }
}

async function applyAutoRecordTick(channel: string, liveness: ChannelLiveness): Promise<void> {
  const config = await loadAutoRecordConfig();
  if (!config.enabled || config.channel !== channel) return;
  const stored = await load();
  const runtime = await loadAutoRecordRuntime();
  const status = stored.session.status;
  if (status !== 'idle' && status !== 'saved') {
    const decision = decideAutoRecord({
      config,
      session: stored.session,
      runtime,
      liveness: 'unknown',
      now: Date.now(),
    });
    if (decision.runtime !== runtime) await saveAutoRecordRuntime(decision.runtime);
    return;
  }
  const now = Date.now();
  const decision = decideAutoRecord({ config, session: stored.session, runtime, liveness, now });
  if (decision.start) {
    const options = await loadSavedRecordingOptions();
    const res = await startHlsRecording(config.channel, options.quality, options.chatPlacement);
    if (res.ok) {
      await saveAutoRecordRuntime({ recordedLive: true });
    } else {
      await saveAutoRecordRuntime({
        recordedLive: runtime.recordedLive,
        retryAfter: now + AUTO_RECORD_RETRY_MS,
      });
    }
    return;
  }
  if (decision.runtime !== runtime) await saveAutoRecordRuntime(decision.runtime);
}

/**
 * Network liveness check runs outside the global command queue so a stalled
 * Twitch request cannot block STOP / GET_STATE; only the decision and session
 * start are serialized through enqueue.
 */
async function runAutoRecordCheck(): Promise<void> {
  const config = await loadAutoRecordConfig();
  if (!config.enabled || !config.channel) return;
  const channel = config.channel;
  const stored = await load();
  const status = stored.session.status;
  if (status !== 'idle' && status !== 'saved') {
    await enqueue(() => applyAutoRecordTick(channel, 'unknown'));
    return;
  }
  const oauthToken = await readTwitchAuthToken();
  const liveness = await checkChannelLive(channel, fetch, oauthToken).catch(
    () => 'unknown' as const,
  );
  await enqueue(() => applyAutoRecordTick(channel, liveness));
}

async function handleSetAutoRecord(
  req: Extract<BackgroundRequest, { type: 'SET_AUTO_RECORD' }>,
): Promise<OkResponse> {
  const trimmed = req.channel.trim();
  const normalized = trimmed
    ? channelFromUrl(`https://www.twitch.tv/${trimmed.toLowerCase()}`)
    : null;
  if (req.enabled && !normalized) {
    return { ok: false, error: 'Укажите имя канала Twitch (латиница, цифры, _)' };
  }
  const config: AutoRecordConfig = {
    enabled: req.enabled && normalized !== null,
    channel: normalized ?? '',
  };
  await saveAutoRecordConfig(config);
  await saveAutoRecordRuntime({ ...DEFAULT_AUTO_RECORD_RUNTIME });
  await syncAutoRecordAlarm(config);
  if (config.enabled) void runAutoRecordCheck();
  return { ok: true };
}

async function restoreAutoRecord(): Promise<void> {
  const config = await loadAutoRecordConfig();
  await syncAutoRecordAlarm(config);
  if (config.enabled) void runAutoRecordCheck();
}

async function handleStop(): Promise<OkResponse> {
  const stored = await load();
  if (stored.session.status !== 'recording') return { ok: false };
  apply(stored, { type: 'STOP' });
  await persist(stored);
  sendChatStop(stored.session.tabId);
  void sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
  return { ok: true };
}

async function handleRetrySave(): Promise<OkResponse> {
  const stored = await load();
  if (stored.session.status !== 'save_failed') return { ok: false };
  apply(stored, { type: 'RETRY' });
  await persist(stored);
  try {
    const res = await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_RETRY_SAVE' });
    if (res?.ok) return { ok: true };
    const error = res?.error ?? 'Не удалось повторить сохранение';
    apply(stored, { type: 'SAVE_FAILED', error });
    await persist(stored);
    return { ok: false, error };
  } catch (err) {
    const error = errorText(err);
    apply(stored, { type: 'SAVE_FAILED', error });
    await persist(stored);
    return { ok: false, error };
  }
}

async function handleDiscard(): Promise<OkResponse> {
  const stored = await load();
  if (stored.session.status !== 'save_failed') return { ok: false };
  clearDownloadWatchdog();
  await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_DISCARD' }).catch(() => {});
  await chrome.offscreen.closeDocument().catch(() => {});
  stored.session = IDLE_SESSION;
  stored.downloadId = undefined;
  await persist(stored);
  return { ok: true };
}

async function handleRequest(req: BackgroundRequest): Promise<unknown> {
  switch (req.type) {
    case 'GET_STATE': {
      const stored = await load();
      return { state: stored.session } satisfies GetStateResponse;
    }
    case 'START':
      return handleStart(req);
    case 'START_HLS':
      return handleStartHls(req);
    case 'STOP':
      return handleStop();
    case 'RETRY_SAVE':
      return handleRetrySave();
    case 'DISCARD':
      return handleDiscard();
    case 'SET_AUTO_RECORD':
      return handleSetAutoRecord(req);
    default:
      return undefined;
  }
}

async function handleTrackEnded(
  sessionId: string,
  reason?: 'ended' | 'error',
): Promise<void> {
  const stored = await load();
  if (stored.session.sessionId !== sessionId) return;
  const prevStatus = stored.session.status;
  const channel = stored.session.channel;
  apply(stored, { type: 'TRACK_ENDED' });
  await persist(stored);
  if (prevStatus === 'recording') sendChatStop(stored.session.tabId);
  if (reason === 'error') await markAutoRecordError(channel);
}

async function handleSaveReady(
  msg: Extract<OffscreenNotification, { type: 'REC_SAVE_READY' }>,
): Promise<void> {
  const stored = await load();
  if (stored.session.sessionId !== msg.sessionId) return;
  const next = apply(stored, {
    type: 'SAVE_READY',
    blobUrl: msg.blobUrl,
    filename: msg.filename,
  });
  if (next.status !== 'saving') return;
  stored.downloadId = undefined;
  await persist(stored);
  try {
    // The offscreen document triggers the download via an anchor so Chrome
    // keeps the exact filename; onCreated associates the download id.
    const res = await withTimeout(
      sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_TRIGGER_DOWNLOAD' }),
      TRIGGER_DOWNLOAD_TIMEOUT_MS,
      'Не удалось начать скачивание',
    );
    if (res?.ok) {
      armDownloadWatchdog(msg.sessionId);
      return;
    }
    const error = res?.error ?? 'Не удалось начать скачивание';
    stored.downloadId = undefined;
    apply(stored, { type: 'SAVE_FAILED', error });
    await persist(stored);
    await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_SAVE_FAILED' }).catch(() => {});
  } catch (err) {
    const error = errorText(err);
    stored.downloadId = undefined;
    apply(stored, { type: 'SAVE_FAILED', error });
    await persist(stored);
    await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_SAVE_FAILED' }).catch(() => {});
  }
}

async function handleDownloadCreated(item: chrome.downloads.DownloadItem): Promise<void> {
  const stored = await load();
  if (stored.session.status !== 'saving' || !stored.session.blobUrl) return;
  if (item.url !== stored.session.blobUrl) return;
  clearDownloadWatchdog();
  stored.downloadId = item.id;
  await persist(stored);
}

async function stopRecordingForTabLoss(stored: StoredState): Promise<void> {
  if (stored.session.status !== 'recording') return;
  apply(stored, { type: 'TRACK_ENDED' });
  await persist(stored);
  sendChatStop(stored.session.tabId);
  void sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
}

async function handleTabUrlChanged(tabId: number, url: string): Promise<void> {
  const stored = await load();
  if (stored.session.status !== 'recording' || stored.session.tabId !== tabId) return;
  if (channelFromUrl(url) === stored.session.channel) return;
  await stopRecordingForTabLoss(stored);
}

async function handleTabRemoved(tabId: number): Promise<void> {
  const stored = await load();
  if (stored.session.status !== 'recording' || stored.session.tabId !== tabId) return;
  await stopRecordingForTabLoss(stored);
}

async function handlePageLeaving(sessionId: string): Promise<void> {
  const stored = await load();
  if (stored.session.sessionId !== sessionId || stored.session.status !== 'recording') return;
  await stopRecordingForTabLoss(stored);
}

async function handleRecError(sessionId: string, message: string): Promise<void> {
  const stored = await load();
  if (stored.session.sessionId !== sessionId) return;
  switch (stored.session.status) {
    case 'starting':
    case 'recording':
    case 'stopping':
    case 'saving': {
      // Offscreen already discarded its capture/file on REC_ERROR, so there is
      // nothing to finalize or retry: return to a startable idle state.
      const tabId = stored.session.tabId;
      const channel = stored.session.channel;
      clearDownloadWatchdog();
      apply(stored, { type: 'ERROR', error: message });
      await persist(stored);
      sendChatStop(tabId);
      await markAutoRecordError(channel);
      break;
    }
    default:
      return;
  }
}

async function handleNotification(msg: OffscreenNotification): Promise<void> {
  switch (msg.type) {
    case 'REC_TRACK_ENDED':
      await handleTrackEnded(msg.sessionId, msg.reason);
      break;
    case 'REC_SAVE_READY':
      await handleSaveReady(msg);
      break;
    case 'REC_ERROR':
      await handleRecError(msg.sessionId, msg.message);
      break;
    default:
      break;
  }
}

async function handleDownloadChanged(
  delta: chrome.downloads.DownloadDelta,
): Promise<void> {
  const state = delta.state?.current;
  if (!state) return;
  const stored = await load();
  if (
    stored.session.status !== 'saving' ||
    stored.downloadId === undefined ||
    delta.id !== stored.downloadId
  ) {
    return;
  }
  if (state === 'complete') {
    clearDownloadWatchdog();
    await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_SAVE_DONE' }).catch(() => {});
    apply(stored, { type: 'SAVE_DONE' });
    stored.downloadId = undefined;
    await persist(stored);
    await chrome.offscreen.closeDocument().catch(() => {});
  } else if (state === 'interrupted') {
    clearDownloadWatchdog();
    const error = delta.error?.current ?? 'Загрузка прервана';
    apply(stored, { type: 'SAVE_FAILED', error });
    stored.downloadId = undefined;
    await persist(stored);
    await sendToOffscreen({ target: 'offscreen', type: 'OFFSCREEN_SAVE_FAILED' }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  const candidate = msg as { target?: string; type?: string; sessionId?: string };
  if (candidate.target !== 'background') return;

  if (
    candidate.type === 'GET_STATE' ||
    candidate.type === 'START' ||
    candidate.type === 'START_HLS' ||
    candidate.type === 'STOP' ||
    candidate.type === 'RETRY_SAVE' ||
    candidate.type === 'DISCARD' ||
    candidate.type === 'SET_AUTO_RECORD'
  ) {
    void enqueue(() => handleRequest(candidate as BackgroundRequest)).then(
      (result) => sendResponse(result),
      (err) => sendResponse({ ok: false, error: errorText(err) }),
    );
    return true;
  }

  if (
    candidate.type === 'REC_TRACK_ENDED' ||
    candidate.type === 'REC_SAVE_READY' ||
    candidate.type === 'REC_ERROR'
  ) {
    void enqueue(() => handleNotification(candidate as OffscreenNotification));
  }
  if (candidate.type === 'CHAT_PAGE_LEAVING' && typeof candidate.sessionId === 'string') {
    const sessionId = candidate.sessionId;
    void enqueue(() => handlePageLeaving(sessionId));
  }
  return undefined;
});

chrome.downloads.onCreated.addListener((item) => {
  void enqueue(() => handleDownloadCreated(item));
});

chrome.downloads.onChanged.addListener((delta) => {
  void enqueue(() => handleDownloadChanged(delta));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  const url = changeInfo.url;
  void enqueue(() => handleTabUrlChanged(tabId, url));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void enqueue(() => handleTabRemoved(tabId));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_RECORD_ALARM) void runAutoRecordCheck();
});

chrome.runtime.onInstalled.addListener(() => {
  void restoreAutoRecord();
});

chrome.runtime.onStartup.addListener(() => {
  void restoreAutoRecord();
});
