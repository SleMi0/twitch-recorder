import { drawFrame } from '../recorder/compositor';
import { overlayConfigFor, type OverlayConfig } from '../overlay/config';
import { EmoteCache } from '../overlay/emoteCache';
import { layoutOverlay } from '../overlay/layout';
import { ChatBuffer } from '../recorder/chatBuffer';
import {
  AUDIO_BPS,
  CHAT_BUFFER_LIMIT,
  FPS,
  TIMESLICE_MS,
  VIDEO_BPS,
} from '../recorder/constants';
import { pickMimeType } from '../recorder/mime';
import { buildDownloadFilename } from '../shared/channel';
import type {
  OffscreenIncoming,
  OffscreenStartMessage,
  OkResponse,
} from '../shared/messages';
import { ChunkStore } from '../storage/chunkStore';

const canvas = document.getElementById('stage') as HTMLCanvasElement | null;
const video = document.getElementById('capture') as HTMLVideoElement | null;

if (!canvas || !video) {
  throw new Error('Offscreen document is missing #stage/#capture');
}

const canvasEl: HTMLCanvasElement = canvas;
const videoEl: HTMLVideoElement = video;
const ctx = canvasEl.getContext('2d');
if (!ctx) {
  throw new Error('Canvas 2D context is unavailable');
}
const context: CanvasRenderingContext2D = ctx;

const emoteCache = new EmoteCache();
const buffer = new ChatBuffer(CHAT_BUFFER_LIMIT);

type SessionPhase = 'recording' | 'finalizing' | 'pending';

interface Session {
  sessionId: string;
  channel: string;
  startedAt: number;
  filename: string;
  phase: SessionPhase;
  stream: MediaStream | null;
  outputStream: MediaStream | null;
  audioContext: AudioContext | null;
  recorder: MediaRecorder | null;
  store: ChunkStore | null;
  drawTimer: ReturnType<typeof setInterval> | null;
  cfg: OverlayConfig | null;
  writeChain: Promise<void>;
  writeError: unknown;
  pendingFile: File | null;
  blobUrl: string | null;
}

let current: Session | null = null;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function waitForVideoDimensions(v: HTMLVideoElement, timeoutMs = 10000): Promise<void> {
  if (v.videoWidth > 0 && v.videoHeight > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      v.removeEventListener('loadedmetadata', onDimensions);
      v.removeEventListener('resize', onDimensions);
    };
    const onDimensions = () => {
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        cleanup();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Не удалось получить видео с вкладки'));
    }, timeoutMs);
    v.addEventListener('loadedmetadata', onDimensions);
    v.addEventListener('resize', onDimensions);
  });
}

function drawTick(session: Session): void {
  try {
    if (!session.cfg) return;
    if (
      videoEl.videoWidth > 0 &&
      videoEl.videoHeight > 0 &&
      (canvasEl.width !== videoEl.videoWidth || canvasEl.height !== videoEl.videoHeight)
    ) {
      canvasEl.width = videoEl.videoWidth;
      canvasEl.height = videoEl.videoHeight;
      session.cfg = overlayConfigFor(canvasEl.width, canvasEl.height);
    }
    const cfg = session.cfg;
    const measure = (text: string, fontSize: number): number => {
      context.font = `${fontSize}px "Segoe UI", sans-serif`;
      return context.measureText(text).width;
    };
    const blocks = layoutOverlay(buffer.snapshot(), Date.now(), cfg, measure);
    drawFrame(context, videoEl, cfg, blocks, (src) => emoteCache.get(src));
  } catch (err) {
    console.error('drawTick failed', err);
  }
}

async function cleanupCapture(session: Session): Promise<void> {
  if (session.drawTimer !== null) {
    clearInterval(session.drawTimer);
    session.drawTimer = null;
  }
  if (session.audioContext) {
    const audioContext = session.audioContext;
    session.audioContext = null;
    await audioContext.close().catch(() => {});
  }
  if (session.stream) {
    session.stream.getTracks().forEach((t) => t.stop());
    session.stream = null;
  }
  if (session.outputStream) {
    session.outputStream.getTracks().forEach((t) => t.stop());
    session.outputStream = null;
  }
  session.recorder = null;
  try {
    videoEl.pause();
  } catch {
    // ignore
  }
  videoEl.srcObject = null;
}

async function startSession(msg: OffscreenStartMessage): Promise<OkResponse> {
  if (current) return { ok: false, error: 'Уже идёт запись' };

  const session: Session = {
    sessionId: msg.sessionId,
    channel: msg.channel,
    startedAt: msg.startedAt,
    filename: buildDownloadFilename(msg.channel, msg.startedAt),
    phase: 'recording',
    stream: null,
    outputStream: null,
    audioContext: null,
    recorder: null,
    store: null,
    drawTimer: null,
    cfg: null,
    writeChain: Promise.resolve(),
    writeError: null,
    pendingFile: null,
    blobUrl: null,
  };
  current = session;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
      video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
    } as unknown as MediaStreamConstraints);
    session.stream = stream;

    const audioContext = new AudioContext();
    session.audioContext = audioContext;
    audioContext.createMediaStreamSource(stream).connect(audioContext.destination);
    void audioContext.resume().catch(() => {});

    videoEl.srcObject = stream;
    await videoEl.play();
    await waitForVideoDimensions(videoEl);

    canvasEl.width = videoEl.videoWidth;
    canvasEl.height = videoEl.videoHeight;
    session.cfg = overlayConfigFor(canvasEl.width, canvasEl.height);

    const canvasStream = canvasEl.captureStream(FPS);
    const tracks: MediaStreamTrack[] = [canvasStream.getVideoTracks()[0]];
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) tracks.push(audioTrack);
    const outputStream = new MediaStream(tracks);
    session.outputStream = outputStream;

    const mimeType = pickMimeType((mime) => MediaRecorder.isTypeSupported(mime));
    if (!mimeType) throw new Error('MediaRecorder не поддерживает WebM');

    const recorder = new MediaRecorder(outputStream, {
      mimeType,
      videoBitsPerSecond: VIDEO_BPS,
      audioBitsPerSecond: AUDIO_BPS,
    });
    session.recorder = recorder;

    const store = new ChunkStore();
    await store.open(msg.sessionId);
    session.store = store;

    buffer.clear();
    recorder.ondataavailable = (event: BlobEvent) => {
      if (!event.data || event.data.size === 0) return;
      const chunk = event.data;
      session.writeChain = session.writeChain
        .then(() => store.append(chunk))
        .catch((err: unknown) => {
          if (session.writeError === null) session.writeError = err;
        });
    };

    recorder.start(TIMESLICE_MS);

    const sourceVideoTrack = stream.getVideoTracks()[0];
    sourceVideoTrack?.addEventListener('ended', () => {
      void finalizeSession(session, true);
    });

    drawTick(session);
    session.drawTimer = setInterval(() => drawTick(session), 1000 / FPS);
    return { ok: true };
  } catch (err) {
    await cleanupCapture(session);
    if (session.store) {
      await session.store.delete().catch(() => {});
    }
    if (current === session) current = null;
    return { ok: false, error: errorText(err) };
  }
}

async function finalizeSession(session: Session, notifyTrackEnded: boolean): Promise<void> {
  if (session !== current || session.phase !== 'recording') return;
  session.phase = 'finalizing';

  if (notifyTrackEnded) {
    void chrome.runtime
      .sendMessage({
        target: 'background',
        type: 'REC_TRACK_ENDED',
        sessionId: session.sessionId,
      })
      .catch(() => {});
  }

  try {
    if (session.drawTimer !== null) {
      clearInterval(session.drawTimer);
      session.drawTimer = null;
    }
    const recorder = session.recorder;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.stop();
      });
    }
    await session.writeChain;
    if (session.writeError !== null) throw session.writeError;

    const store = session.store;
    if (!store) throw new Error('Хранилище не открыто');
    const file = await store.finalize();
    session.pendingFile = file;
    const blobUrl = URL.createObjectURL(file);
    session.blobUrl = blobUrl;
    session.phase = 'pending';
    await cleanupCapture(session);

    void chrome.runtime
      .sendMessage({
        target: 'background',
        type: 'REC_SAVE_READY',
        sessionId: session.sessionId,
        blobUrl,
        filename: session.filename,
        size: file.size,
      })
      .catch(() => {});
  } catch (err) {
    await cleanupCapture(session);
    if (current === session) current = null;
    void chrome.runtime
      .sendMessage({
        target: 'background',
        type: 'REC_ERROR',
        sessionId: session.sessionId,
        message: errorText(err),
      })
      .catch(() => {});
  }
}

function handleRetrySave(): OkResponse {
  const session = current;
  if (!session || session.phase !== 'pending' || !session.pendingFile) {
    return { ok: false, error: 'Нет несохранённой записи' };
  }
  if (session.blobUrl) {
    try {
      URL.revokeObjectURL(session.blobUrl);
    } catch {
      // ignore
    }
  }
  const blobUrl = URL.createObjectURL(session.pendingFile);
  session.blobUrl = blobUrl;
  const size = session.pendingFile.size;
  void chrome.runtime
    .sendMessage({
      target: 'background',
      type: 'REC_SAVE_READY',
      sessionId: session.sessionId,
      blobUrl,
      filename: session.filename,
      size,
    })
    .catch(() => {});
  return { ok: true };
}

function handleSaveFailed(): OkResponse {
  const session = current;
  if (session?.blobUrl) {
    try {
      URL.revokeObjectURL(session.blobUrl);
    } catch {
      // ignore
    }
    session.blobUrl = null;
  }
  return { ok: true };
}

async function handleFinalizedCleanup(): Promise<OkResponse> {
  const session = current;
  if (!session) return { ok: true };
  if (session.blobUrl) {
    try {
      URL.revokeObjectURL(session.blobUrl);
    } catch {
      // ignore
    }
    session.blobUrl = null;
  }
  session.pendingFile = null;
  const store = session.store;
  if (store) {
    try {
      await store.delete();
    } catch {
      // The file may already be gone; nothing else to clean.
    }
  }
  if (current === session) current = null;
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  const incoming = msg as Partial<OffscreenIncoming> & { target?: string; type?: string };
  if (incoming.target !== 'offscreen') return;

  switch (incoming.type) {
    case 'OFFSCREEN_START': {
      void startSession(incoming as OffscreenStartMessage).then(
        (res) => sendResponse(res),
        (err) => sendResponse({ ok: false, error: errorText(err) }),
      );
      return true;
    }
    case 'OFFSCREEN_STOP': {
      if (current) void finalizeSession(current, false).catch(() => {});
      sendResponse({ ok: true });
      return;
    }
    case 'CHAT_MESSAGE': {
      const session = current;
      if (
        session &&
        session.phase === 'recording' &&
        session.sessionId === incoming.sessionId &&
        'message' in incoming &&
        incoming.message
      ) {
        buffer.push(incoming.message);
      }
      return;
    }
    case 'OFFSCREEN_RETRY_SAVE': {
      sendResponse(handleRetrySave());
      return;
    }
    case 'OFFSCREEN_SAVE_FAILED': {
      sendResponse(handleSaveFailed());
      return;
    }
    case 'OFFSCREEN_SAVE_DONE':
    case 'OFFSCREEN_DISCARD': {
      void handleFinalizedCleanup().then(
        (res) => sendResponse(res),
        (err) => sendResponse({ ok: false, error: errorText(err) }),
      );
      return true;
    }
    default:
      return;
  }
});
