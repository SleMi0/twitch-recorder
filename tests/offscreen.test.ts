import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overlayConfigFor } from '../src/overlay/config';
import { panelRect } from '../src/overlay/placement';
import type { ChatMessage } from '../src/shared/types';
import { buildRawWebm } from './webmFixture';

const hlsMock = vi.hoisted(() => ({
  instances: [] as any[],
  events: {
    ERROR: 'hlsError',
    MANIFEST_PARSED: 'hlsManifestParsed',
    LEVEL_LOADED: 'hlsLevelLoaded',
    MEDIA_ENDED: 'hlsMediaEnded',
  },
}));

vi.mock('hls.js', () => {
  class FakeHls {
    static Events = hlsMock.events;
    handlers = new Map<string, Array<(...args: any[]) => void>>();
    levels = [{ height: 1080, width: 1920, frameRate: 60, bitrate: 6_000_000 }];
    currentLevel = -1;
    destroyed = false;
    url = '';
    constructor(public config: any) {
      hlsMock.instances.push(this);
    }
    on(event: string, cb: (...args: any[]) => void): void {
      const list = this.handlers.get(event) ?? [];
      list.push(cb);
      this.handlers.set(event, list);
    }
    emit(event: string, data: any): void {
      for (const cb of [...(this.handlers.get(event) ?? [])]) cb(event, data);
    }
    loadSource(url: string): void {
      this.url = url;
      queueMicrotask(() => this.emit(FakeHls.Events.MANIFEST_PARSED, {}));
    }
    attachMedia(): void {}
    destroy(): void {
      this.destroyed = true;
    }
  }
  return { default: FakeHls };
});

type Listener = (msg: any, sender: any, sendResponse: (v: any) => void) => any;

class FakeTrack extends EventTarget {
  kind: 'video' | 'audio';
  readyState: 'live' | 'ended' = 'live';
  constructor(kind: 'video' | 'audio') {
    super();
    this.kind = kind;
  }
  stop(): void {
    this.readyState = 'ended';
  }
}

class FakeStream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = tracks;
  }
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
}

function makeFakeStorage() {
  const files = new Map<string, Map<number, Blob>>();
  let failWrite = false;
  const recordings = {
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!opts?.create) throw new Error('NotFound');
        files.set(name, new Map());
      }
      const parts = files.get(name)!;
      return {
        async createWritable() {
          if (failWrite) throw new Error('write boom');
          let offset = 0;
          return {
            async seek(p: number) {
              offset = p;
            },
            async write(blob: Blob) {
              if (failWrite) throw new Error('write boom');
              const buf = new Uint8Array(await blob.arrayBuffer());
              parts.set(offset, new Blob([buf]));
              offset += buf.byteLength;
            },
            async close() {},
            async abort() {},
          };
        },
        async getFile() {
          const sorted = [...parts.entries()].sort((a, b) => a[0] - b[0]);
          return new File(sorted.map(([, b]) => b), name);
        },
      };
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
    async *entries() {
      for (const [name, parts] of files) {
        yield [
          name,
          {
            kind: 'file',
            async getFile() {
              const sorted = [...parts.entries()].sort((a, b) => a[0] - b[0]);
              return new File(sorted.map(([, b]) => b), name);
            },
          },
        ];
      }
    },
  };
  const root = {
    async getDirectoryHandle(name: string) {
      if (name !== 'recordings') throw new Error(`unexpected dir ${name}`);
      return recordings;
    },
  };
  return {
    root,
    files,
    setFailWrite(value: boolean) {
      failWrite = value;
    },
  };
}

const waitFor = async (pred: () => boolean | Promise<boolean>, timeout = 1500): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error('waitFor timed out');
};

const microtasks = () => new Promise((r) => setTimeout(r, 0));

interface Setup {
  send: (msg: Record<string, unknown>) => Promise<any>;
  sent: any[];
  storage: ReturnType<typeof makeFakeStorage>;
  recorders: any[];
  sourceStreams: FakeStream[];
  revokedUrls: string[];
  setEndTrackOnPlay: (v: boolean) => void;
  setStartError: (err: Error | null) => void;
  audioContextCreated: () => number;
  ctxOptions: () => unknown;
  canvasCtx: any;
  fillTextOps: Array<{ text: string; style: unknown }>;
}

async function setup(): Promise<Setup> {
  hlsMock.instances.length = 0;
  document.body.innerHTML = '<canvas id="stage"></canvas><video id="capture" muted></video>';
  const canvasEl = document.getElementById('stage') as HTMLCanvasElement;
  const videoEl = document.getElementById('capture') as HTMLVideoElement;

  const fillTextOps: Array<{ text: string; style: unknown }> = [];
  const ctx: any = {
    canvas: canvasEl,
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    textBaseline: 'top',
    textAlign: 'left',
    globalAlpha: 1,
    lineJoin: '',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 8 }),
    strokeText: vi.fn(),
    fillText: vi.fn((...args: any[]) => {
      fillTextOps.push({ text: String(args[0]), style: ctx.fillStyle });
    }),
  };
  let capturedCtxOptions: unknown = null;
  (HTMLCanvasElement.prototype as any).getContext = () => ctx;
  canvasEl.getContext = ((_type: string, options?: unknown) => {
    capturedCtxOptions = options;
    return ctx;
  }) as any;

  const outputTracks: FakeTrack[] = [];
  canvasEl.captureStream = (() => new FakeStream([new FakeTrack('video')])) as any;
  void outputTracks;

  Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 1280 });
  Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 720 });
  Object.defineProperty(videoEl, 'readyState', { configurable: true, value: 4 });
  Object.defineProperty(videoEl, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  });
  videoEl.pause = () => {};
  let endTrackOnPlay = false;
  const sourceStreams: FakeStream[] = [];
  videoEl.play = async () => {
    if (endTrackOnPlay) {
      const track = sourceStreams[sourceStreams.length - 1]?.getVideoTracks()[0];
      if (track) {
        track.readyState = 'ended';
        track.dispatchEvent(new Event('ended'));
      }
    }
  };

  const listeners: Listener[] = [];
  const sent: any[] = [];
  const chromeFake = {
    runtime: {
      onMessage: { addListener: (cb: Listener) => listeners.push(cb) },
      sendMessage: async (msg: any) => {
        sent.push(msg);
        return undefined;
      },
    },
  };
  (globalThis as any).chrome = chromeFake;

  (globalThis as any).MediaStream = FakeStream;

  let audioContextCount = 0;
  class FakeAudioContext {
    destination = {};
    constructor() {
      audioContextCount++;
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createMediaElementSource() {
      return { connect() {}, disconnect() {} };
    }
    createMediaStreamDestination() {
      return { stream: new FakeStream([new FakeTrack('audio')]) };
    }
    async close() {}
    async resume() {}
  }
  (globalThis as any).AudioContext = FakeAudioContext;

  (globalThis as any).fetch = async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    if (url.startsWith('https://gql.twitch.tv/gql')) {
      let operationName = '';
      try {
        operationName = JSON.parse(String(init?.body)).operationName;
      } catch {
        // ignore
      }
      if (operationName === 'PlaybackAccessToken') {
        return new Response(
          JSON.stringify({
            data: { streamPlaybackAccessToken: { signature: 'sig', value: '{"channel":"caedrel"}' } },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  (globalThis as any).WebSocket = class FakeWebSocket {
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    send(): void {}
    close(): void {}
  };

  let startError: Error | null = null;
  const recorders: any[] = [];
  class FakeMediaRecorder extends EventTarget {
    static isTypeSupported = () => true;
    state: 'inactive' | 'recording' = 'inactive';
    options: any;
    stream: FakeStream;
    ondataavailable: ((e: any) => void) | null = null;
    onerror: ((e: any) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(stream: FakeStream, options: any) {
      super();
      this.options = options;
      this.stream = stream;
      recorders.push(this);
    }
    start() {
      if (startError) throw startError;
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.onstop?.();
      });
    }
    emitData(data: string | Blob) {
      this.ondataavailable?.({ data: typeof data === 'string' ? new Blob([data]) : data });
    }
    emitError(message: string) {
      this.onerror?.({ error: { message } } as any);
    }
  }
  (globalThis as any).MediaRecorder = FakeMediaRecorder;

  const storage = makeFakeStorage();
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => storage.root },
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async () => {
        const stream = new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]);
        sourceStreams.push(stream);
        return stream;
      },
    },
  });

  let urlCounter = 0;
  const revokedUrls: string[] = [];
  (URL as any).createObjectURL = () => `blob:fake-${++urlCounter}`;
  (URL as any).revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };

  vi.resetModules();
  await import('../src/offscreen/offscreen');

  const send = (msg: Record<string, unknown>): Promise<any> =>
    new Promise((resolve) => {
      let settled = false;
      const respond = (v: any) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      const ret = listeners[0](msg, {}, respond);
      if (ret !== true) respond(undefined);
    });

  return {
    send,
    sent,
    storage,
    recorders,
    sourceStreams,
    revokedUrls,
    setEndTrackOnPlay: (v) => {
      endTrackOnPlay = v;
    },
    setStartError: (err) => {
      startError = err;
    },
    audioContextCreated: () => audioContextCount,
    ctxOptions: () => capturedCtxOptions,
    canvasCtx: ctx,
    fillTextOps,
  };
}

const startMsg = (sessionId: string) => ({
  target: 'offscreen',
  type: 'OFFSCREEN_START',
  sessionId,
  streamId: 'stream-1',
  tabId: 7,
  channel: 'caedrel',
  startedAt: new Date(2026, 11, 22, 12, 0, 0).getTime(),
});

const startHlsMsg = (sessionId: string, extra: Record<string, unknown> = {}) => ({
  target: 'offscreen',
  type: 'OFFSCREEN_START_HLS',
  sessionId,
  channel: 'caedrel',
  startedAt: new Date(2026, 11, 22, 12, 0, 0).getTime(),
  ...extra,
});

const chatMsg = (sessionId: string, id = 'm1'): ChatMessage => ({
  id,
  ts: Date.now(),
  author: 'Alice',
  color: '#ff0000',
  parts: [{ type: 'text', text: 'hello' }],
});

describe('offscreen recorder lifecycle', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    delete (URL as any).createObjectURL;
    delete (URL as any).revokeObjectURL;
  });

  it('aborts start when the captured track ends during setup', async () => {
    const h = await setup();
    h.setEndTrackOnPlay(true);
    const res = await h.send(startMsg('s1'));
    expect(res).toEqual({ ok: false, error: 'Захват вкладки завершился во время запуска' });
    expect(h.sent.some((m) => m.type === 'REC_TRACK_ENDED')).toBe(false);
    expect(h.storage.files.size).toBe(0);
    expect(h.recorders[0]?.state ?? 'inactive').toBe('inactive');
    // The failed session must not block a fresh start.
    h.setEndTrackOnPlay(false);
    const second = await h.send(startMsg('s2'));
    expect(second).toEqual({ ok: true });
    await h.send({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
  });

  it('deletes the partial OPFS file and returns an error when recorder.start fails', async () => {
    const h = await setup();
    h.setStartError(new Error('start failed'));
    const res = await h.send(startMsg('s1'));
    expect(res).toEqual({ ok: false, error: 'start failed' });
    expect(h.storage.files.size).toBe(0);
    expect(h.sent.some((m) => m.type === 'REC_ERROR')).toBe(false);
  });

  it('reports REC_ERROR on recorder error, deletes the partial file and allows restart', async () => {
    const h = await setup();
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    const recorder = h.recorders[0];
    recorder.emitData('abc');
    await microtasks();
    recorder.emitError('boom');
    await waitFor(() => h.sent.some((m) => m.type === 'REC_ERROR'));
    expect(h.sent.find((m) => m.type === 'REC_ERROR')).toMatchObject({
      target: 'background',
      type: 'REC_ERROR',
      sessionId: 's1',
      message: 'Ошибка записи: boom',
    });
    await waitFor(() => h.storage.files.size === 0);
    expect(h.sourceStreams[0].getTracks().every((t) => t.readyState === 'ended')).toBe(true);
    expect(await h.send(startMsg('s2'))).toEqual({ ok: true });
  });

  it('deletes the partial file and reports REC_ERROR when finalization fails', async () => {
    const h = await setup();
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    h.storage.setFailWrite(true);
    h.recorders[0].emitData('abc');
    await microtasks();
    await h.send({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_ERROR'));
    expect(h.sent.find((m) => m.type === 'REC_ERROR')?.sessionId).toBe('s1');
    expect(h.sent.some((m) => m.type === 'REC_SAVE_READY')).toBe(false);
    await waitFor(() => h.storage.files.size === 0);
    // A new recording can start after the failed finalization.
    h.storage.setFailWrite(false);
    expect(await h.send(startMsg('s2'))).toEqual({ ok: true });
  });

  it('finalizes to REC_SAVE_READY, keeps the file on SAVE_FAILED and supports retry and discard', async () => {
    const h = await setup();
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    await h.send({
      target: 'offscreen',
      type: 'CHAT_MESSAGE',
      sessionId: 's1',
      message: chatMsg('s1'),
    });
    h.recorders[0].emitData('abc');
    await microtasks();
    await h.send({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));

    const first = h.sent.find((m) => m.type === 'REC_SAVE_READY');
    expect(first).toMatchObject({
      target: 'background',
      sessionId: 's1',
      blobUrl: 'blob:fake-1',
      filename: 'caedrel-20261222-120000.webm',
      size: 3,
    });
    expect(h.storage.files.size).toBe(1);

    expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_SAVE_FAILED' })).toEqual({ ok: true });
    expect(h.revokedUrls).toContain('blob:fake-1');
    expect(h.storage.files.size).toBe(1);

    expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_RETRY_SAVE' })).toEqual({ ok: true });
    await waitFor(() => h.sent.filter((m) => m.type === 'REC_SAVE_READY').length === 2);
    const second = h.sent.filter((m) => m.type === 'REC_SAVE_READY')[1];
    expect(second).toMatchObject({ blobUrl: 'blob:fake-2', filename: first.filename, size: 3 });

    expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_DISCARD' })).toEqual({ ok: true });
    expect(h.storage.files.size).toBe(0);
    expect(h.revokedUrls).toContain('blob:fake-2');
  });

  it('records the captured audio track without playing it back to the user', async () => {
    const h = await setup();
    expect(h.ctxOptions()).toEqual({ alpha: false });
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    expect(h.audioContextCreated()).toBe(0);
    expect(h.recorders[0].stream.getAudioTracks()).toHaveLength(1);
    expect(h.storage.files.size).toBe(1);
    h.recorders[0].emitData('abc');
    await microtasks();
    await h.send({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
    expect(h.sent.find((m) => m.type === 'REC_SAVE_READY')).toMatchObject({ size: 3 });
    expect(h.audioContextCreated()).toBe(0);
  });

  it('adds the recording duration to the saved filename', async () => {
    const h = await setup();
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    h.recorders[0].emitData(
      new Blob([buildRawWebm() as unknown as BlobPart], { type: 'video/webm' }),
    );
    await microtasks();
    await h.send({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
    const ready = h.sent.find((m) => m.type === 'REC_SAVE_READY');
    expect(ready).toMatchObject({
      target: 'background',
      sessionId: 's1',
      filename: 'caedrel-20261222-120000-1s.webm',
    });
    expect(ready.size).toBeGreaterThan(3);
    const clicked: Array<{ href: string; download: string }> = [];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push({ href: this.href, download: this.download });
      });
    try {
      expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_TRIGGER_DOWNLOAD' })).toEqual({
        ok: true,
      });
    } finally {
      clickSpy.mockRestore();
    }
    expect(clicked).toEqual([{ href: 'blob:fake-1', download: 'caedrel-20261222-120000-1s.webm' }]);
    expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_SAVE_DONE' })).toEqual({ ok: true });
  });

  it('auto-finalizes and saves the recording when the HLS stream ends', async () => {
    const h = await setup();
    expect(await h.send(startHlsMsg('h1'))).toEqual({ ok: true });
    const hls = hlsMock.instances.at(-1)!;
    expect(hls.currentLevel).toBe(0);
    h.recorders[0].emitData('abc');
    await microtasks();

    // ENDLIST: let the remaining buffered segments play out first.
    hls.emit(hlsMock.events.LEVEL_LOADED, { details: { live: false, endSN: 10 } });
    await microtasks();
    expect(h.sent.some((m) => m.type === 'REC_TRACK_ENDED' || m.type === 'REC_SAVE_READY')).toBe(false);

    hls.emit(hlsMock.events.MEDIA_ENDED, { stalled: false });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
    expect(h.sent.some((m) => m.type === 'REC_TRACK_ENDED')).toBe(true);
    expect(h.sent.some((m) => m.type === 'REC_ERROR')).toBe(false);
    expect(h.sent.find((m) => m.type === 'REC_SAVE_READY')).toMatchObject({
      sessionId: 'h1',
      filename: 'caedrel-20261222-120000.webm',
      size: 3,
    });
    expect(h.recorders[0].state).toBe('inactive');
    expect(hls.destroyed).toBe(true);
    expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_SAVE_DONE' })).toEqual({ ok: true });
    expect(h.storage.files.size).toBe(0);
  });

  it('auto-saves the recording on a fatal HLS error after recording started', async () => {
    const h = await setup();
    expect(await h.send(startHlsMsg('h1'))).toEqual({ ok: true });
    const hls = hlsMock.instances.at(-1)!;
    h.recorders[0].emitData('abc');
    await microtasks();
    hls.emit(hlsMock.events.ERROR, { fatal: true, type: 'networkError', details: 'levelLoadError' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
    expect(h.sent.some((m) => m.type === 'REC_ERROR')).toBe(false);
    expect(h.sent.some((m) => m.type === 'REC_TRACK_ENDED')).toBe(true);
    expect(h.sent.find((m) => m.type === 'REC_SAVE_READY')).toMatchObject({ sessionId: 'h1', size: 3 });
    expect(h.storage.files.size).toBe(1);
  });

  it('auto-finalizes when the live HLS playlist stops advancing for 60s', async () => {
    const h = await setup();
    const realNow = Date.now.bind(Date);
    expect(await h.send(startHlsMsg('h1'))).toEqual({ ok: true });
    const hls = hlsMock.instances.at(-1)!;
    hls.emit(hlsMock.events.LEVEL_LOADED, { details: { live: true, endSN: 5 } });
    h.recorders[0].emitData('abc');
    await microtasks();
    await new Promise((r) => setTimeout(r, 40));
    expect(h.sent.some((m) => m.type === 'REC_SAVE_READY')).toBe(false);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    try {
      await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
    } finally {
      spy.mockRestore();
    }
    expect(h.sent.some((m) => m.type === 'REC_TRACK_ENDED')).toBe(true);
    expect(h.sent.some((m) => m.type === 'REC_ERROR')).toBe(false);
    expect(h.sent.find((m) => m.type === 'REC_SAVE_READY')).toMatchObject({ sessionId: 'h1', size: 3 });
  });

  it('applies 7TV paint to tab-mode chat messages via login lookup', async () => {
    const h = await setup();
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    const urls: string[] = [];
    (globalThis as any).fetch = async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : String(input?.url ?? input);
      urls.push(url);
      if (url === 'https://gql.twitch.tv/gql') {
        let body: any = {};
        try {
          body = JSON.parse(String(init?.body ?? '{}'));
        } catch {
          // ignore
        }
        if (String(body.query ?? '').includes('user(login')) {
          return new Response(JSON.stringify({ data: { user: { id: '42' } } }), { status: 200 });
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }
      if (url === 'https://7tv.io/v3/users/twitch/42') {
        return new Response(
          JSON.stringify({ user: { id: '7u', style: { paint_id: 'p1', badge_id: 'b1' } } }),
          { status: 200 },
        );
      }
      if (url === 'https://7tv.io/v4/gql') {
        return new Response(
          JSON.stringify({
            data: {
              users: {
                user: {
                  style: {
                    activeBadge: {
                      name: '7TV',
                      images: [{ url: 'https://cdn.7tv.app/badge/b/2x_static.webp', frameCount: 1, mime: 'image/webp', scale: 2 }],
                    },
                    activePaint: {
                      data: {
                        shadows: [],
                        layers: [{ opacity: 1, ty: { __typename: 'PaintLayerTypeSingleColor', color: { hex: '#ff00aa' } } }],
                      },
                    },
                  },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('no', { status: 404 });
    };
    await h.send({
      target: 'offscreen',
      type: 'CHAT_MESSAGE',
      sessionId: 's1',
      message: { ...chatMsg('s1', 'm1'), userLogin: 'Alice' },
    });
    await waitFor(() => h.fillTextOps.some((op) => op.text === 'Alice' && op.style === '#ff00aa'));
    expect(urls).toContain('https://7tv.io/v3/users/twitch/42');
  });

  it('keeps a manually selected chat corner instead of auto-placing', async () => {
    const h = await setup();
    expect(await h.send(startHlsMsg('h1', { chatPlacement: 'bottom-left' }))).toEqual({ ok: true });
    await h.send({
      target: 'offscreen',
      type: 'CHAT_MESSAGE',
      sessionId: 'h1',
      message: chatMsg('h1'),
    });
    const cfg = overlayConfigFor(1280, 720);
    const expected = panelRect(cfg, 'bottom-left', 1280, 720);
    await waitFor(() =>
      h.canvasCtx.fillRect.mock.calls.some(
        (c: any[]) => c[0] === expected.x && c[1] === expected.y && c[2] === expected.width && c[3] === expected.height,
      ),
    );
  });

  it('removes the OPFS file on SAVE_DONE', async () => {
    const h = await setup();
    expect(await h.send(startMsg('s1'))).toEqual({ ok: true });
    h.recorders[0].emitData('xyz');
    await microtasks();
    await h.send({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    await waitFor(() => h.sent.some((m) => m.type === 'REC_SAVE_READY'));
    expect(h.storage.files.size).toBe(1);
    expect(await h.send({ target: 'offscreen', type: 'OFFSCREEN_SAVE_DONE' })).toEqual({ ok: true });
    expect(h.storage.files.size).toBe(0);
    expect(h.revokedUrls).toContain('blob:fake-1');
  });
});
