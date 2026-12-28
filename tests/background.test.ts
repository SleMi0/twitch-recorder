import { describe, expect, it, vi } from 'vitest';

type Listener = (...args: any[]) => any;

interface Harness {
  sentToTabs: { tabId: number; message: any }[];
  downloads: { url: string; filename: string; conflictAction: string; saveAs: boolean }[];
  offscreenMessages: any[];
  offscreenClosed: () => number;
  emitDownloadChanged: (delta: any) => void;
  emitTabUpdated: (tabId: number, change: Record<string, unknown>) => void;
  emitTabRemoved: (tabId: number) => void;
  sendPopup: (msg: Record<string, unknown>) => Promise<any>;
  sendRuntime: (msg: Record<string, unknown>) => Promise<any>;
  setOffscreenResponder: (fn: (msg: any) => any) => void;
  setDownloadFailure: (err: Error | null) => void;
  state: () => Promise<any>;
  startRecording: (tabId?: number, channel?: string, extra?: Record<string, unknown>) => Promise<any>;
  setTwitchAuthToken: (token: string | null) => void;
  setChannelLive: (mode: 'live' | 'offline' | 'error' | 'slow') => void;
  emitAlarm: (name: string) => void;
  emitStartup: () => void;
  gqlCalls: () => number;
  localStorage: () => Record<string, any>;
  setLocal: (obj: Record<string, any>) => void;
  alarms: () => Map<string, any>;
  sessionStorage: () => Record<string, any>;
  setEmitDownloadCreated: (value: boolean) => void;
}

const waitFor = async (pred: () => boolean | Promise<boolean>, timeout = 2000): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
};

async function createHarness(): Promise<Harness> {
  const runtimeListeners: Listener[] = [];
  const downloadListeners: Listener[] = [];
  const createdListeners: Listener[] = [];
  const tabUpdatedListeners: Listener[] = [];
  const tabRemovedListeners: Listener[] = [];
  const storage: Record<string, any> = {};
  const localStorage: Record<string, any> = {};
  const alarms = new Map<string, any>();
  const alarmListeners: Listener[] = [];
  const installedListeners: Listener[] = [];
  const startupListeners: Listener[] = [];
  let liveMode: 'live' | 'offline' | 'error' | 'slow' = 'offline';
  let gqlCallCount = 0;
  const sentToTabs: Harness['sentToTabs'] = [];
  const downloads: Harness['downloads'] = [];
  const offscreenMessages: any[] = [];
  let twitchAuthToken: string | null = null;

  let offscreenExists = false;
  let closedCount = 0;
  let nextDownloadId = 1;
  let downloadFailure: Error | null = null;
  let emitDownloadCreated = true;
  let offscreenResponder: (msg: any) => any = () => ({ ok: true });

  const fakeChrome = {
    storage: {
      session: {
        get: async (keys: string[]) => {
          const out: Record<string, any> = {};
          for (const key of keys) if (key in storage) out[key] = storage[key];
          return out;
        },
        set: async (obj: Record<string, any>) => {
          Object.assign(storage, obj);
        },
        remove: async (key: string) => {
          delete storage[key];
        },
      },
      local: {
        get: async (keys: string | string[]) => {
          const out: Record<string, any> = {};
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            if (key in localStorage) out[key] = localStorage[key];
          }
          return out;
        },
        set: async (obj: Record<string, any>) => {
          Object.assign(localStorage, obj);
        },
        remove: async (key: string) => {
          delete localStorage[key];
        },
      },
    },
    alarms: {
      get: async (name: string) => alarms.get(name),
      create: (name: string, info: Record<string, unknown>) => {
        alarms.set(name, { name, ...info });
      },
      clear: async (name: string) => {
        return alarms.delete(name);
      },
      onAlarm: { addListener: (cb: Listener) => alarmListeners.push(cb) },
    },
    runtime: {
      getContexts: async () =>
        offscreenExists ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : [],
      sendMessage: async (msg: any) => {
        if (msg?.target === 'offscreen') {
          offscreenMessages.push(msg);
          if (!offscreenExists) {
            throw new Error('Could not establish connection. Receiving end does not exist.');
          }
          if (msg.type === 'OFFSCREEN_TRIGGER_DOWNLOAD') {
            if (downloadFailure) return { ok: false, error: downloadFailure.message };
            const response = await offscreenResponder(msg);
            if (response?.ok) {
              const session = storage.session;
              const item = {
                id: nextDownloadId++,
                url: session?.blobUrl,
                filename: session?.filename,
                state: 'in_progress',
              };
              downloads.push({
                url: session?.blobUrl,
                filename: session?.filename,
                conflictAction: 'uniquify',
                saveAs: false,
              });
              if (emitDownloadCreated) {
                for (const cb of [...createdListeners]) cb(item);
              }
            }
            return response;
          }
          return await offscreenResponder(msg);
        }
        return undefined;
      },
      onMessage: { addListener: (cb: Listener) => runtimeListeners.push(cb) },
      onInstalled: { addListener: (cb: Listener) => installedListeners.push(cb) },
      onStartup: { addListener: (cb: Listener) => startupListeners.push(cb) },
    },
    offscreen: {
      createDocument: async () => {
        offscreenExists = true;
      },
      closeDocument: async () => {
        offscreenExists = false;
        closedCount++;
      },
    },
    tabs: {
      sendMessage: async (tabId: number, message: any) => {
        sentToTabs.push({ tabId, message });
      },
      onUpdated: { addListener: (cb: Listener) => tabUpdatedListeners.push(cb) },
      onRemoved: { addListener: (cb: Listener) => tabRemovedListeners.push(cb) },
    },
    downloads: {
      download: async () => {
        throw new Error('chrome.downloads.download must not be used for blob recordings');
      },
      onCreated: { addListener: (cb: Listener) => createdListeners.push(cb) },
      onChanged: { addListener: (cb: Listener) => downloadListeners.push(cb) },
    },
    cookies: {
      get: async (details: { url: string; name: string }) => {
        if (details.name === 'auth-token' && twitchAuthToken) return { value: twitchAuthToken };
        return null;
      },
    },
  };
  (globalThis as any).chrome = fakeChrome;
  (globalThis as any).fetch = async (input: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    if (url === 'https://gql.twitch.tv/gql') {
      gqlCallCount++;
      if (liveMode === 'error') throw new Error('network down');
      if (liveMode === 'slow') await new Promise((r) => setTimeout(r, 150));
      if (liveMode === 'live' || liveMode === 'slow') {
        return new Response(
          JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'sig', value: '{}' } } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  vi.resetModules();
  await import('../src/background');

  const dispatch = (msg: Record<string, unknown>): Promise<any> =>
    new Promise((resolve) => {
      let settled = false;
      const respond = (value: any) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      for (const cb of [...runtimeListeners]) {
        const ret = cb(msg, {}, respond);
        if (ret === true) return;
      }
      respond(undefined);
    });

  const h: Harness = {
    sentToTabs,
    downloads,
    offscreenMessages,
    offscreenClosed: () => closedCount,
    emitDownloadChanged: (delta) => {
      for (const cb of [...downloadListeners]) cb(delta);
    },
    emitTabUpdated: (tabId, change) => {
      for (const cb of [...tabUpdatedListeners]) cb(tabId, change, {});
    },
    emitTabRemoved: (tabId) => {
      for (const cb of [...tabRemovedListeners]) cb(tabId, {});
    },
    sendPopup: (msg) => dispatch({ target: 'background', ...msg }),
    sendRuntime: (msg) => dispatch(msg),
    setOffscreenResponder: (fn) => {
      offscreenResponder = fn;
    },
    setDownloadFailure: (err) => {
      downloadFailure = err;
    },
    state: async () => (await dispatch({ target: 'background', type: 'GET_STATE' })).state,
    startRecording: async (tabId = 7, channel = 'caedrel', extra = {}) =>
      dispatch({ target: 'background', type: 'START', streamId: 'stream-1', tabId, channel, ...extra }),
    setTwitchAuthToken: (token) => {
      twitchAuthToken = token;
    },
    setChannelLive: (mode) => {
      liveMode = mode;
    },
    emitAlarm: (name) => {
      for (const cb of [...alarmListeners]) cb({ name });
    },
    emitStartup: () => {
      for (const cb of [...startupListeners]) cb();
    },
    gqlCalls: () => gqlCallCount,
    localStorage: () => localStorage,
    setLocal: (obj) => {
      Object.assign(localStorage, obj);
    },
    alarms: () => alarms,
    sessionStorage: () => storage,
    setEmitDownloadCreated: (value) => {
      emitDownloadCreated = value;
    },
  };
  return h;
}

async function reachSaveReady(h: Harness, sessionId: string, filename = 'twitch/caedrel-20261222-120000.webm'): Promise<void> {
  await h.sendRuntime({
    target: 'background',
    type: 'REC_SAVE_READY',
    sessionId,
    blobUrl: 'blob:first',
    filename,
    size: 1234,
  });
  await waitFor(() => h.downloads.length === 1);
}

describe('background orchestration', () => {
  it('finalizes when the recorded tab navigates to another channel and saves the download', async () => {
    const h = await createHarness();
    expect(await h.startRecording()).toEqual({ ok: true });
    const started = await h.state();
    expect(started).toMatchObject({ status: 'recording', channel: 'caedrel', tabId: 7 });
    expect(h.sentToTabs.some((x) => x.message.type === 'CHAT_START')).toBe(true);

    h.emitTabUpdated(7, { url: 'https://www.twitch.tv/another_channel' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    expect(h.sentToTabs.some((x) => x.message.type === 'CHAT_STOP')).toBe(true);
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_STOP')).toBe(true);

    await reachSaveReady(h, started.sessionId);
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_TRIGGER_DOWNLOAD')).toBe(true);
    expect(h.downloads[0]).toMatchObject({
      url: 'blob:first',
      filename: 'twitch/caedrel-20261222-120000.webm',
      conflictAction: 'uniquify',
      saveAs: false,
    });
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_SAVE_DONE')).toBe(true);
    expect(h.offscreenClosed()).toBe(1);
  });

  it('keeps recording when the recorded tab URL changes within the same channel', async () => {
    const h = await createHarness();
    await h.startRecording();
    h.emitTabUpdated(7, { url: 'https://www.twitch.tv/caedrel?foo=1' });
    expect((await h.state()).status).toBe('recording');
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_STOP')).toBe(false);
  });

  it('stops recording when the recorded tab is removed', async () => {
    const h = await createHarness();
    await h.startRecording();
    h.emitTabRemoved(7);
    await waitFor(async () => (await h.state()).status === 'stopping');
    expect(h.sentToTabs.some((x) => x.message.type === 'CHAT_STOP')).toBe(true);
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_STOP')).toBe(true);
  });

  it('stops only for CHAT_PAGE_LEAVING of the active session', async () => {
    const h = await createHarness();
    await h.startRecording();
    const { sessionId } = await h.state();
    await h.sendRuntime({ target: 'background', type: 'CHAT_PAGE_LEAVING', sessionId: 'other' });
    expect((await h.state()).status).toBe('recording');
    await h.sendRuntime({ target: 'background', type: 'CHAT_PAGE_LEAVING', sessionId });
    await waitFor(async () => (await h.state()).status === 'stopping');
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_STOP')).toBe(true);
  });

  it('handles REC_TRACK_ENDED from offscreen', async () => {
    const h = await createHarness();
    await h.startRecording();
    const { sessionId } = await h.state();
    await h.sendRuntime({ target: 'background', type: 'REC_TRACK_ENDED', sessionId });
    await waitFor(async () => (await h.state()).status === 'stopping');
    expect(h.sentToTabs.some((x) => x.message.type === 'CHAT_STOP')).toBe(true);
  });

  it('returns to idle with an error when REC_ERROR arrives while recording, and allows a new start', async () => {
    const h = await createHarness();
    await h.startRecording();
    const { sessionId } = await h.state();
    await h.sendRuntime({ target: 'background', type: 'REC_ERROR', sessionId, message: 'recorder failed' });
    await waitFor(async () => (await h.state()).status === 'idle');
    expect(await h.state()).toMatchObject({ status: 'idle', error: 'recorder failed' });
    expect(h.sentToTabs.some((x) => x.message.type === 'CHAT_STOP')).toBe(true);
    expect(await h.startRecording()).toEqual({ ok: true });
    expect((await h.state()).status).toBe('recording');
  });

  it('returns to idle with an error when REC_ERROR arrives while stopping', async () => {
    const h = await createHarness();
    await h.startRecording();
    const { sessionId } = await h.state();
    expect(await h.sendPopup({ type: 'STOP' })).toEqual({ ok: true });
    await waitFor(async () => (await h.state()).status === 'stopping');
    await h.sendRuntime({ target: 'background', type: 'REC_ERROR', sessionId, message: 'finalize failed' });
    await waitFor(async () => (await h.state()).status === 'idle');
    expect(await h.state()).toMatchObject({ status: 'idle', error: 'finalize failed' });
    expect(await h.sendPopup({ type: 'RETRY_SAVE' })).toEqual({ ok: false });
  });

  it('keeps save_failed on download failure and retries downloading after offscreen sends a new blob URL', async () => {
    const h = await createHarness();
    await h.startRecording();
    const { sessionId } = await h.state();
    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    h.setDownloadFailure(new Error('disk full'));
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId,
      blobUrl: 'blob:first',
      filename: 'twitch/caedrel-1.webm',
      size: 10,
    });
    await waitFor(async () => (await h.state()).status === 'save_failed');
    expect(await h.state()).toMatchObject({ status: 'save_failed', error: 'disk full', filename: 'twitch/caedrel-1.webm' });
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_SAVE_FAILED')).toBe(true);

    h.setDownloadFailure(null);
    expect(await h.sendPopup({ type: 'RETRY_SAVE' })).toEqual({ ok: true });
    await waitFor(async () => (await h.state()).status === 'saving');
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId,
      blobUrl: 'blob:second',
      filename: 'twitch/caedrel-1.webm',
      size: 10,
    });
    await waitFor(() => h.downloads.length === 1);
    expect(h.downloads[0].url).toBe('blob:second');
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');
    expect(h.offscreenMessages.filter((m) => m.type === 'OFFSCREEN_RETRY_SAVE')).toHaveLength(1);
  });

  it('discards a failed save and closes the offscreen document', async () => {
    const h = await createHarness();
    await h.startRecording();
    const { sessionId } = await h.state();
    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    h.setDownloadFailure(new Error('disk full'));
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId,
      blobUrl: 'blob:first',
      filename: 'twitch/caedrel-1.webm',
      size: 10,
    });
    await waitFor(async () => (await h.state()).status === 'save_failed');
    expect(await h.sendPopup({ type: 'DISCARD' })).toEqual({ ok: true });
    await waitFor(async () => (await h.state()).status === 'idle');
    expect(h.offscreenMessages.some((m) => m.type === 'OFFSCREEN_DISCARD')).toBe(true);
    expect(h.offscreenClosed()).toBe(1);
  });

  it('rejects a second START while recording', async () => {
    const h = await createHarness();
    await h.startRecording();
    const rec = await h.state();
    expect(await h.startRecording(8, 'other')).toEqual({ ok: false, error: 'Уже идёт запись' });
    expect(await h.state()).toEqual(rec);
  });

  it('starts tabless HLS recording via offscreen without any tab or content script', async () => {
    const h = await createHarness();
    const seen: any[] = [];
    h.setOffscreenResponder((msg) => {
      seen.push(msg);
      return { ok: true };
    });
    const res = await h.sendPopup({ type: 'START_HLS', channel: ' Shroud ', quality: 'low' });
    expect(res).toEqual({ ok: true });
    const recording = await h.state();
    expect(recording).toMatchObject({ status: 'recording', channel: 'shroud' });
    expect(recording.tabId).toBeUndefined();
    const startMsg = seen.find((m) => m.type === 'OFFSCREEN_START_HLS');
    expect(startMsg).toMatchObject({ target: 'offscreen', type: 'OFFSCREEN_START_HLS', channel: 'shroud', quality: 'low' });
    expect(seen.some((m) => m.type === 'OFFSCREEN_START')).toBe(false);
    expect(h.sentToTabs).toEqual([]);
    expect(await h.sendPopup({ type: 'STOP' })).toEqual({ ok: true });
    expect(seen.some((m) => m.type === 'OFFSCREEN_STOP')).toBe(true);
    await waitFor(async () => (await h.state()).status === 'stopping');
    const { sessionId } = await h.state();
    await reachSaveReady(h, sessionId, 'twitch/shroud-20261223-010203.webm');
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');
    expect(h.downloads[0].filename).toMatch(/^twitch\/shroud-\d{8}-\d{6}\.webm$/);
  });

  it('fails cleanly and stops the content-script chat watcher when offscreen start fails', async () => {
    const h = await createHarness();
    h.setOffscreenResponder((msg) => (msg.type === 'OFFSCREEN_START' ? { ok: false, error: 'boom' } : { ok: true }));
    expect(await h.startRecording()).toEqual({ ok: false, error: 'boom' });
    expect(await h.state()).toMatchObject({ status: 'idle', error: 'boom' });
    await waitFor(() => h.sentToTabs.some((x) => x.message.type === 'CHAT_STOP'));
  });

  it('fails the save when the anchor download never starts', async () => {
    const h = await createHarness();
    expect(await h.startRecording()).toEqual({ ok: true });
    const { sessionId } = await h.state();
    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    h.setEmitDownloadCreated(false);
    let watchdog: (() => void) | null = null;
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: (...args: any[]) => void,
      ms?: number,
      ...args: any[]
    ) => {
      if (ms === 15_000) {
        watchdog = () => fn(...args);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);
    try {
      await h.sendRuntime({
        target: 'background',
        type: 'REC_SAVE_READY',
        sessionId,
        blobUrl: 'blob:never-created',
        filename: 'caedrel-test.webm',
        size: 10,
      });
      await waitFor(() => watchdog !== null);
      expect((await h.state()).status).toBe('saving');
      watchdog!();
      await waitFor(async () => (await h.state()).status === 'save_failed');
      expect(await h.state()).toMatchObject({
        status: 'save_failed',
        error: 'Скачивание не началось',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects START_HLS with an invalid channel or while busy', async () => {
    const h = await createHarness();
    expect(await h.sendPopup({ type: 'START_HLS', channel: 'bad name!' })).toEqual({
      ok: false,
      error: 'Укажите имя канала Twitch (латиница, цифры, _)',
    });
    expect(await h.sendPopup({ type: 'START_HLS', channel: 'shroud' })).toEqual({ ok: true });
    expect(await h.sendPopup({ type: 'START_HLS', channel: 'other' })).toEqual({ ok: false, error: 'Уже идёт запись' });
  });

  it('forwards the local Twitch auth-token cookie to offscreen for Turbo playback', async () => {
    const h = await createHarness();
    const seen: any[] = [];
    h.setOffscreenResponder((msg) => {
      seen.push(msg);
      return { ok: true };
    });
    h.setTwitchAuthToken('oauth-token-1234567890');
    expect(await h.sendPopup({ type: 'START_HLS', channel: 'shroud' })).toEqual({ ok: true });
    expect(seen.find((m) => m.type === 'OFFSCREEN_START_HLS')).toMatchObject({
      oauthToken: 'oauth-token-1234567890',
    });
  });

  it('forwards the chosen chat placement to offscreen in both recording modes', async () => {
    const h = await createHarness();
    expect(
      await h.startRecording(7, 'caedrel', { chatPlacement: 'bottom-left' }),
    ).toEqual({ ok: true });
    expect(h.offscreenMessages.find((m) => m.type === 'OFFSCREEN_START')).toMatchObject({
      chatPlacement: 'bottom-left',
    });
    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    const { sessionId } = await h.state();
    await reachSaveReady(h, sessionId);
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');
    expect(
      await h.sendPopup({ type: 'START_HLS', channel: 'shroud', chatPlacement: 'top-left' }),
    ).toEqual({ ok: true });
    expect(h.offscreenMessages.find((m) => m.type === 'OFFSCREEN_START_HLS')).toMatchObject({
      chatPlacement: 'top-left',
    });
  });

  it('omits oauthToken when Twitch auth cookie is missing', async () => {
    const h = await createHarness();
    const seen: any[] = [];
    h.setOffscreenResponder((msg) => {
      seen.push(msg);
      return { ok: true };
    });
    expect(await h.sendPopup({ type: 'START_HLS', channel: 'shroud' })).toEqual({ ok: true });
    const startMsg = seen.find((m) => m.type === 'OFFSCREEN_START_HLS');
    expect(startMsg).toBeTruthy();
    expect('oauthToken' in startMsg).toBe(false);
  });
});

describe('auto-record orchestration', () => {
  const hlsStarts = (h: Harness) =>
    h.offscreenMessages.filter((m) => m.type === 'OFFSCREEN_START_HLS');

  it('starts tabless recording when auto-record is enabled for a live channel', async () => {
    const h = await createHarness();
    h.setLocal({ quality: 'low', chatPlacement: 'bottom-left' });
    h.setChannelLive('live');
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: ' Shroud ' }),
    ).toEqual({ ok: true });
    await waitFor(async () => (await h.state()).status === 'recording');
    expect(await h.state()).toMatchObject({ status: 'recording', channel: 'shroud' });
    expect(h.offscreenMessages.find((m) => m.type === 'OFFSCREEN_START_HLS')).toMatchObject({
      target: 'offscreen',
      channel: 'shroud',
      quality: 'low',
      chatPlacement: 'bottom-left',
    });
    expect(h.localStorage().autoRecord).toEqual({ enabled: true, channel: 'shroud' });
    expect(h.alarms().get('auto-record-check')).toMatchObject({ periodInMinutes: 0.5 });
  });

  it('waits while offline and starts on a later alarm when the channel goes live', async () => {
    const h = await createHarness();
    h.setChannelLive('offline');
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' }),
    ).toEqual({ ok: true });
    await waitFor(() => h.gqlCalls() > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect((await h.state()).status).toBe('idle');
    expect(hlsStarts(h)).toHaveLength(0);
    h.setChannelLive('live');
    h.emitAlarm('auto-record-check');
    await waitFor(async () => (await h.state()).status === 'recording');
    expect(hlsStarts(h)).toHaveLength(1);
  });

  it('does not restart while live after a recording until the channel is seen offline', async () => {
    const h = await createHarness();
    h.setChannelLive('live');
    await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' });
    await waitFor(async () => (await h.state()).status === 'recording');
    const first = await h.state();
    expect(hlsStarts(h)).toHaveLength(1);

    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId: first.sessionId,
      blobUrl: 'blob:auto-1',
      filename: 'twitch/shroud-20261224-120000-1h00m00s.webm',
      size: 10,
    });
    await waitFor(() => h.downloads.length === 1);
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');

    let before = h.gqlCalls();
    h.emitAlarm('auto-record-check');
    await waitFor(() => h.gqlCalls() > before);
    await new Promise((r) => setTimeout(r, 20));
    expect(hlsStarts(h)).toHaveLength(1);

    h.setChannelLive('offline');
    before = h.gqlCalls();
    h.emitAlarm('auto-record-check');
    await waitFor(() => h.gqlCalls() > before);
    await new Promise((r) => setTimeout(r, 20));
    h.setChannelLive('live');
    h.emitAlarm('auto-record-check');
    await waitFor(() => hlsStarts(h).length === 2);
    await waitFor(async () => (await h.state()).status === 'recording');
  });

  it('does not auto-start while a previous save has failed', async () => {
    const h = await createHarness();
    expect(await h.sendPopup({ type: 'START_HLS', channel: 'shroud' })).toEqual({ ok: true });
    const { sessionId } = await h.state();
    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    h.setDownloadFailure(new Error('disk full'));
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId,
      blobUrl: 'blob:manual-1',
      filename: 'twitch/shroud-1.webm',
      size: 10,
    });
    await waitFor(async () => (await h.state()).status === 'save_failed');
    h.setChannelLive('live');
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' }),
    ).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 20));
    expect((await h.state()).status).toBe('save_failed');
    expect(hlsStarts(h)).toHaveLength(1);
  });

  it('cools down for 60s after a failed auto-start attempt', async () => {
    const h = await createHarness();
    h.setChannelLive('live');
    h.setOffscreenResponder((msg) =>
      msg.type === 'OFFSCREEN_START_HLS' ? { ok: false, error: 'boom' } : { ok: true },
    );
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' }),
    ).toEqual({ ok: true });
    await waitFor(async () => {
      const state = await h.state();
      return state.status === 'idle' && state.error === 'boom';
    });
    expect(await h.state()).toMatchObject({ status: 'idle', error: 'boom' });
    expect(hlsStarts(h)).toHaveLength(1);
    const runtime = h.sessionStorage().autoRecordRuntime;
    expect(runtime.recordedLive).toBe(false);
    expect(runtime.retryAfter).toBeGreaterThan(Date.now());

    h.setOffscreenResponder(() => ({ ok: true }));
    let before = h.gqlCalls();
    h.emitAlarm('auto-record-check');
    await waitFor(() => h.gqlCalls() > before);
    await new Promise((r) => setTimeout(r, 20));
    expect((await h.state()).status).toBe('idle');
    expect(hlsStarts(h)).toHaveLength(1);

    const realNow = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    try {
      h.emitAlarm('auto-record-check');
      await waitFor(async () => (await h.state()).status === 'recording');
    } finally {
      spy.mockRestore();
    }
    expect(hlsStarts(h)).toHaveLength(2);
  });

  it('rejects an invalid nickname, and disabling clears the alarm without stopping a recording', async () => {
    const h = await createHarness();
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'bad name!' }),
    ).toEqual({ ok: false, error: 'Укажите имя канала Twitch (латиница, цифры, _)' });
    expect(h.localStorage().autoRecord).toBeUndefined();
    expect(h.alarms().size).toBe(0);

    h.setChannelLive('live');
    await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' });
    await waitFor(async () => (await h.state()).status === 'recording');
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: false, channel: 'shroud' }),
    ).toEqual({ ok: true });
    expect((await h.state()).status).toBe('recording');
    expect(h.alarms().has('auto-record-check')).toBe(false);
    h.emitAlarm('auto-record-check');
    await new Promise((r) => setTimeout(r, 20));
    expect(hlsStarts(h)).toHaveLength(1);
  });

  it('restores the alarm and checks live on browser startup', async () => {
    const h = await createHarness();
    h.setChannelLive('offline');
    await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' });
    h.alarms().delete('auto-record-check');
    h.emitStartup();
    await waitFor(() => h.alarms().has('auto-record-check'));
    expect((await h.state()).status).toBe('idle');

    h.setChannelLive('live');
    h.emitStartup();
    await waitFor(async () => (await h.state()).status === 'recording');
    expect(hlsStarts(h)).toHaveLength(1);
  });

  it('restarts auto-record after a transient HLS error once the cooldown passes', async () => {
    const h = await createHarness();
    h.setChannelLive('live');
    await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' });
    await waitFor(async () => (await h.state()).status === 'recording');
    const first = await h.state();
    await h.sendRuntime({
      target: 'background',
      type: 'REC_TRACK_ENDED',
      sessionId: first.sessionId,
      reason: 'error',
    });
    await waitFor(async () => (await h.state()).status === 'stopping');
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId: first.sessionId,
      blobUrl: 'blob:error-1',
      filename: 'shroud-error.webm',
      size: 10,
    });
    await waitFor(() => h.downloads.length === 1);
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');
    expect(h.sessionStorage().autoRecordRuntime).toMatchObject({ recordedLive: false });
    expect(h.sessionStorage().autoRecordRuntime.retryAfter).toBeGreaterThan(Date.now());

    let before = h.gqlCalls();
    h.emitAlarm('auto-record-check');
    await waitFor(() => h.gqlCalls() > before);
    await new Promise((r) => setTimeout(r, 20));
    expect(
      h.offscreenMessages.filter((m) => m.type === 'OFFSCREEN_START_HLS'),
    ).toHaveLength(1);

    const realNow = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    try {
      h.emitAlarm('auto-record-check');
      await waitFor(async () => (await h.state()).status === 'recording');
    } finally {
      spy.mockRestore();
    }
    expect(
      h.offscreenMessages.filter((m) => m.type === 'OFFSCREEN_START_HLS'),
    ).toHaveLength(2);
  });

  it('keeps recordedLive and starts no duplicate when liveness is unknown', async () => {
    const h = await createHarness();
    h.setChannelLive('live');
    await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' });
    await waitFor(async () => (await h.state()).status === 'recording');
    const first = await h.state();
    await h.sendPopup({ type: 'STOP' });
    await waitFor(async () => (await h.state()).status === 'stopping');
    await h.sendRuntime({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId: first.sessionId,
      blobUrl: 'blob:unknown-1',
      filename: 'twitch/shroud-unknown.webm',
      size: 10,
    });
    await waitFor(() => h.downloads.length === 1);
    h.emitDownloadChanged({ id: 1, state: { current: 'complete' } });
    await waitFor(async () => (await h.state()).status === 'saved');

    h.setChannelLive('error');
    let before = h.gqlCalls();
    h.emitAlarm('auto-record-check');
    await waitFor(() => h.gqlCalls() > before);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sessionStorage().autoRecordRuntime).toMatchObject({ recordedLive: true });

    h.setChannelLive('live');
    before = h.gqlCalls();
    h.emitAlarm('auto-record-check');
    await waitFor(() => h.gqlCalls() > before);
    await new Promise((r) => setTimeout(r, 20));
    expect(hlsStarts(h)).toHaveLength(1);
    expect((await h.state()).status).toBe('saved');
  });

  it('does not block state reads while a live check is in flight', async () => {
    const h = await createHarness();
    h.setChannelLive('slow');
    expect(
      await h.sendPopup({ type: 'SET_AUTO_RECORD', enabled: true, channel: 'shroud' }),
    ).toEqual({ ok: true });
    await waitFor(() => h.gqlCalls() > 0);
    const started = Date.now();
    const state = await h.state();
    expect(Date.now() - started).toBeLessThan(100);
    expect(state.status).toBe('idle');
    await waitFor(async () => (await h.state()).status === 'recording');
    expect(hlsStarts(h)).toHaveLength(1);
  });
});
