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
  const tabUpdatedListeners: Listener[] = [];
  const tabRemovedListeners: Listener[] = [];
  const storage: Record<string, any> = {};
  const sentToTabs: Harness['sentToTabs'] = [];
  const downloads: Harness['downloads'] = [];
  const offscreenMessages: any[] = [];
  let twitchAuthToken: string | null = null;

  let offscreenExists = false;
  let closedCount = 0;
  let nextDownloadId = 1;
  let downloadFailure: Error | null = null;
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
          return await offscreenResponder(msg);
        }
        return undefined;
      },
      onMessage: { addListener: (cb: Listener) => runtimeListeners.push(cb) },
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
      download: async (opts: any) => {
        if (downloadFailure) throw downloadFailure;
        downloads.push(opts);
        return nextDownloadId++;
      },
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
