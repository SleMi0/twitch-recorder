import { IrcChatClient } from '../chat/irc';
import { fetch7tvEmotes } from '../chat/sevenTv';
import { ChatSyncClock, ChatSyncQueue } from '../chat/syncQueue';
import { SevenTvCosmeticsService, type CosmeticStyle } from '../chat/cosmetics';
import { fetchTwitchBadges, resolveBadge } from '../chat/twitchBadges';
import { drawCompositedFrame } from '../recorder/compositor';
import { prepareRecordingFile } from '../recorder/prepareRecordingFile';
import { createRemuxClient } from '../player/remuxClient';
import { overlayConfigFor, overlayFont, type OverlayConfig } from '../overlay/config';
import { AnimatedImageCache, isAnimatedGifUrl } from '../overlay/animatedImageCache';
import { EmoteCache } from '../overlay/emoteCache';
import {
  drawOverlay,
  overlayHasAnimatedAssets,
  type OverlayImage,
} from '../overlay/renderer';
import type { ChatMessage } from '../shared/types';
import {
  computeCornerAnalysis,
  panelDimensions,
  PlacementPicker,
  resolveInitialPlacement,
  updateMotionMap,
  type ChatPlacement,
  type ChatPlacementMode,
  type LumaFrame,
} from '../overlay/placement';
import { ChatBuffer } from '../recorder/chatBuffer';
import { targetCanvasSize } from '../recorder/captureSize';
import { resolveHlsSource } from '../recorder/hlsSource';
import { selectHlsLevelIndex } from '../recorder/hlsLevels';
import { OverlayLayoutCache } from '../recorder/overlayCache';
import {
  AUDIO_BPS,
  CHAT_BUFFER_LIMIT,
  TIMESLICE_MS,
} from '../recorder/constants';
import { pickMimeType } from '../recorder/mime';
import { qualityProfile } from '../recorder/quality';
import { HLS_STALL_TIMEOUT_MS, HlsStreamEndTracker } from '../recorder/streamEnd';
import { buildDownloadFilename } from '../shared/channel';
import { withTimeout } from '../shared/timeout';
import type {
  OffscreenIncoming,
  OffscreenStartHlsMessage,
  OffscreenStartMessage,
  OkResponse,
} from '../shared/messages';
import { ChunkStore } from '../storage/chunkStore';

type HlsInstance = import('hls.js').default;

const canvas = document.getElementById('stage') as HTMLCanvasElement | null;
const video = document.getElementById('capture') as HTMLVideoElement | null;

if (!canvas || !video) {
  throw new Error('Offscreen document is missing #stage/#capture');
}

const canvasEl: HTMLCanvasElement = canvas;
const videoEl: HTMLVideoElement = video;
// Opaque context: avoids a VP9/H.264 alpha plane in the recording and speeds up encoding.
const ctx = canvasEl.getContext('2d', { alpha: false });
if (!ctx) {
  throw new Error('Canvas 2D context is unavailable');
}
const context: CanvasRenderingContext2D = ctx;

const emoteCache = new EmoteCache();
const buffer = new ChatBuffer(CHAT_BUFFER_LIMIT);
const cosmeticsService = new SevenTvCosmeticsService((input, init) => fetch(input, init));
const animatedImages = new AnimatedImageCache({
  fetch: (input, init) => fetch(input, init),
  maxEntries: 128,
});
const remuxClient = createRemuxClient();
const ANIMATION_FRAME_MS = 30;
const START_STEP_TIMEOUT_MS = 20_000;

function assertStarting(session: Session): void {
  if (session !== current || session.sourceEnded) throw new Error('Запуск записи отменён');
}

function lookupImage(src: string): OverlayImage | null {
  // 7TV animated emotes/paints/badges are decoded frame-by-frame from GIF;
  // all other images (static emotes, static paints/badges) use the bitmap cache.
  if (isAnimatedGifUrl(src)) return animatedImages.get(src);
  return emoteCache.get(src);
}

// Created lazily for tabless HLS mode: routes the hidden <video> audio into a
// MediaStreamDestination only (never to ctx.destination), so it is recorded
// without being audible. Reused because createMediaElementSource is one-shot.
let mediaAudio: { ctx: AudioContext; source: MediaElementAudioSourceNode } | null = null;
function getMediaAudio(): { ctx: AudioContext; source: MediaElementAudioSourceNode } {
  if (!mediaAudio) {
    const ctx = new AudioContext();
    const source = ctx.createMediaElementSource(videoEl);
    mediaAudio = { ctx, source };
  }
  return mediaAudio;
}

type SessionMode = 'tab' | 'hls';
type SessionPhase = 'starting' | 'recording' | 'finalizing' | 'pending' | 'failed';

interface Session {
  sessionId: string;
  channel: string;
  startedAt: number;
  filename: string;
  mode: SessionMode;
  phase: SessionPhase;
  fps: number;
  maxHeight: number | null;
  stream: MediaStream | null;
  outputStream: MediaStream | null;
  recorder: MediaRecorder | null;
  store: ChunkStore | null;
  drawTimer: ReturnType<typeof setInterval> | null;
  cfg: OverlayConfig | null;
  layoutCache: OverlayLayoutCache;
  overlayCanvas: HTMLCanvasElement | null;
  overlayCtx: CanvasRenderingContext2D | null;
  overlayBlocks: unknown;
  overlayCfg: OverlayConfig | null;
  overlayActive: boolean;
  lastOverlayDrawAt: number;
  placement: ChatPlacement;
  placementMode: ChatPlacementMode;
  placementPicker: PlacementPicker;
  analysisCanvas: HTMLCanvasElement | null;
  analysisCtx: CanvasRenderingContext2D | null;
  motionMap: Float32Array | null;
  firstSample: LumaFrame | null;
  firstSampleAt: number;
  nextSampleAt: number;
  secondSampleAt: number;
  lastMotionAt: number;
  chatActive: boolean;
  hls: HlsInstance | null;
  irc: IrcChatClient | null;
  pendingChat: ChatSyncQueue | null;
  chatClock: ChatSyncClock | null;
  audioDest: MediaStreamAudioDestinationNode | null;
  writeChain: Promise<void>;
  writeError: unknown;
  pendingFile: Blob | null;
  blobUrl: string | null;
  sourceEnded: boolean;
  streamEnd: HlsStreamEndTracker | null;
  lastVideoTime: number;
  lastVideoAdvanceAt: number;
}

let current: Session | null = null;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function waitForVideoDimensions(
  v: HTMLVideoElement,
  track: MediaStreamTrack | undefined,
  timeoutMs = 10000,
): Promise<void> {
  if (v.videoWidth > 0 && v.videoHeight > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      v.removeEventListener('loadedmetadata', onDimensions);
      v.removeEventListener('resize', onDimensions);
      track?.removeEventListener('ended', onEnded);
    };
    const onDimensions = () => {
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        cleanup();
        resolve();
      }
    };
    const onEnded = () => {
      cleanup();
      reject(new Error('Захват вкладки завершился во время запуска'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Не удалось получить видео с вкладки'));
    }, timeoutMs);
    v.addEventListener('loadedmetadata', onDimensions);
    v.addEventListener('resize', onDimensions);
    track?.addEventListener('ended', onEnded);
    if (track?.readyState === 'ended') onEnded();
  });
}

function setupOverlayCanvas(session: Session, width: number, height: number): void {
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const layerCtx = layer.getContext('2d');
  if (!layerCtx) throw new Error('Overlay canvas 2D context is unavailable');
  session.overlayCanvas = layer;
  session.overlayCtx = layerCtx;
  session.overlayBlocks = null;
  session.overlayCfg = null;
  session.overlayActive = false;
}

function captureLumaFrame(session: Session): LumaFrame | null {
  if (!session.analysisCanvas) {
    const analysis = document.createElement('canvas');
    analysis.width = 128;
    analysis.height = 72;
    const analysisCtx = analysis.getContext('2d', { willReadFrequently: true });
    if (!analysisCtx) return null;
    session.analysisCanvas = analysis;
    session.analysisCtx = analysisCtx;
  }
  const analysis = session.analysisCanvas;
  const analysisCtx = session.analysisCtx;
  if (!analysis || !analysisCtx) return null;
  analysisCtx.drawImage(videoEl, 0, 0, analysis.width, analysis.height);
  const pixels = analysisCtx.getImageData(0, 0, analysis.width, analysis.height).data;
  const luma = new Float32Array(analysis.width * analysis.height);
  for (let i = 0, j = 0; i < pixels.length; i += 4, j++) {
    luma[j] = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
  }
  return { width: analysis.width, height: analysis.height, luma };
}

/**
 * Motion sampling every 1s: two frames ~200ms apart measure real movement
 * (webcam) rather than scene changes; the rolling motion heatmap keeps moving
 * regions flagged for ~10-15s. The picker itself only re-evaluates the
 * position every 10s (and moves at most once per 90s / 60s webcam exception).
 */
function resetAutoPlacement(session: Session, now: number): void {
  session.placementPicker = new PlacementPicker({ startedAt: now });
  session.placement = resolveInitialPlacement(session.placementMode).placement;
  session.motionMap = null;
  session.firstSample = null;
  session.firstSampleAt = 0;
  session.secondSampleAt = 0;
  session.nextSampleAt = now + 500;
  session.lastMotionAt = 0;
}

function analyzeOverlayPlacement(session: Session, now: number): void {
  const cfg = session.cfg;
  if (!cfg || session.phase !== 'recording') return;
  if (videoEl.readyState < 2 || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) {
    if (session.firstSample || session.secondSampleAt > 0) {
      session.firstSample = null;
      session.firstSampleAt = 0;
      session.secondSampleAt = 0;
      session.nextSampleAt = now + 500;
    }
    return;
  }
  try {
    if (session.secondSampleAt > 0 && session.firstSample) {
      const firstAge = now - session.firstSampleAt;
      if (firstAge < 0 || firstAge > 500) {
        // The first frame is stale (stall/readyState gap): discard the pair
        // instead of diffing against a much older frame.
        session.firstSample = null;
        session.firstSampleAt = 0;
        session.secondSampleAt = 0;
        session.nextSampleAt = now;
        return;
      }
      if (now < session.secondSampleAt) return;
      const second = captureLumaFrame(session);
      if (!second) return;
      const elapsedMs =
        session.lastMotionAt > 0
          ? Math.min(10_000, Math.max(50, now - session.lastMotionAt))
          : 1000;
      session.motionMap = updateMotionMap(
        session.firstSample,
        second,
        session.motionMap,
        0.85,
        elapsedMs,
      );
      session.lastMotionAt = now;
      session.firstSample = null;
      session.firstSampleAt = 0;
      session.secondSampleAt = 0;
      // Next pair starts ~800ms after this second frame: one pair per ~1s.
      session.nextSampleAt = now + 800;
      const panel = panelDimensions(cfg);
      const analysis = computeCornerAnalysis(
        second,
        session.motionMap,
        panel.width / canvasEl.width,
        panel.height / canvasEl.height,
        4,
        cfg.marginRight / canvasEl.width,
        cfg.marginBottom / canvasEl.height,
      );
      const before = session.placement;
      const next = session.placementPicker.update(analysis, now);
      if (next !== before) {
        session.placement = next;
        session.overlayBlocks = null;
      }
      return;
    }
    if (now < session.nextSampleAt) return;
    const first = captureLumaFrame(session);
    if (!first) return;
    session.firstSample = first;
    session.firstSampleAt = now;
    session.secondSampleAt = now + 200;
  } catch {
    // Placement analysis is best-effort; keep the current corner on failure.
    session.firstSample = null;
    session.firstSampleAt = 0;
    session.secondSampleAt = 0;
    session.nextSampleAt = now + 1000;
  }
}

function endHlsStream(session: Session, reason: 'ended' | 'error' = 'ended'): void {
  if (session !== current || session.phase !== 'recording') return;
  // ENDLIST / stalled live playlist / fatal HLS error while recording:
  // stop and save what was recorded instead of discarding the file.
  void finalizeSession(session, true, reason);
}

function applyCosmeticStyle(
  session: Session,
  message: ChatMessage,
  style: CosmeticStyle | null,
): void {
  if (!style) return;
  if (style.badge) message.badges = [style.badge, ...(message.badges ?? [])];
  if (style.paint) message.paint = style.paint;
  if (
    current === session &&
    (session.phase === 'recording' || session.phase === 'starting')
  ) {
    session.layoutCache.invalidate();
  }
}

function resolveSevenTvCosmetics(session: Session, message: ChatMessage): void {
  if (session.phase !== 'recording' && session.phase !== 'starting') return;
  if (message.userId) {
    void cosmeticsService
      .lookup(message.userId)
      .then((style) => applyCosmeticStyle(session, message, style));
  } else if (message.userLogin) {
    void cosmeticsService
      .lookupByLogin(message.userLogin)
      .then((style) => applyCosmeticStyle(session, message, style));
  }
}

function releasePendingChat(session: Session, now: number): void {
  const queue = session.pendingChat;
  if (!queue || !session.hls) return;
  const wall = session.chatClock?.update({
    playingDate: session.hls.playingDate ?? null,
    currentTime: videoEl.currentTime,
    latency: session.hls.latency,
    nowMs: now,
  });
  if (wall === null || wall === undefined) return;
  const released = queue.release(wall, now);
  if (released.length === 0) return;
  for (const message of released) buffer.push(message);
  session.chatActive = true;
  session.layoutCache.invalidate();
}

function drawTick(session: Session): void {
  try {
    if (!session.cfg) return;
    const now = Date.now();
    if (session.mode === 'hls' && session.phase === 'recording') {
      if (videoEl.currentTime > session.lastVideoTime + 0.01) {
        session.lastVideoTime = videoEl.currentTime;
        session.lastVideoAdvanceAt = now;
      }
      if (now - session.lastVideoAdvanceAt >= HLS_STALL_TIMEOUT_MS) {
        endHlsStream(session, 'error');
        return;
      }
      if (session.streamEnd?.isStalled(now)) {
        endHlsStream(session, session.streamEnd.playlistEnded ? 'ended' : 'error');
        return;
      }
    }
    // Canvas resolution is fixed for the whole recording so the chat overlay
    // keeps exactly the same size even if the source video changes size.
    if (session.placementMode === 'auto' && session.phase === 'recording') {
      analyzeOverlayPlacement(session, now);
    }
    releasePendingChat(session, now);
    const cfg = session.cfg;
    const measure = (text: string, fontSize: number): number => {
      context.font = overlayFont(fontSize);
      return context.measureText(text).width;
    };
    // Layout refreshes at 10Hz (fade/TTL/emote cache updates); at 60fps the
    // text overlay itself is rendered into a cached transparent layer and
    // composited with a single drawImage instead of redrawing every glyph.
    const blocks = session.layoutCache.get(
      buffer.snapshot(),
      Date.now(),
      cfg,
      measure,
      (src) => lookupImage(src) !== null,
      100,
      100,
    );
    const overlay = session.overlayCanvas;
    const overlayCtx = session.overlayCtx;
    if (overlay && overlayCtx) {
      const animated = overlayHasAnimatedAssets(blocks);
      const needsRedraw =
        blocks !== session.overlayBlocks ||
        session.overlayActive !== session.chatActive ||
        session.overlayCfg !== cfg ||
        (animated && now - session.lastOverlayDrawAt >= ANIMATION_FRAME_MS);
      if (needsRedraw) {
        overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
        drawOverlay(
          overlayCtx,
          cfg,
          blocks,
          (src) => lookupImage(src),
          overlay.width,
          overlay.height,
          session.chatActive,
          session.placement,
        );
        session.overlayBlocks = blocks;
        session.overlayActive = session.chatActive;
        session.overlayCfg = cfg;
        session.lastOverlayDrawAt = now;
      }
    }
    drawCompositedFrame(
      context,
      videoEl,
      session.chatActive && session.overlayCanvas ? session.overlayCanvas : null,
    );
  } catch (err) {
    console.error('drawTick failed', err);
  }
}

async function cleanupCapture(session: Session): Promise<void> {
  if (session.drawTimer !== null) {
    clearInterval(session.drawTimer);
    session.drawTimer = null;
  }
  // No AudioContext routing for tab-capture mode: Chrome mutes the captured
  // tab; in HLS mode audio goes only to audioDest, never to speakers.
  session.hls?.destroy();
  session.hls = null;
  session.irc?.close();
  session.irc = null;
  if (session.audioDest && mediaAudio) {
    try {
      mediaAudio.source.disconnect(session.audioDest);
    } catch {
      // ignore
    }
  }
  session.audioDest = null;
  if (session.stream) {
    session.stream.getTracks().forEach((t) => t.stop());
    session.stream = null;
  }
  if (session.outputStream) {
    session.outputStream.getTracks().forEach((t) => t.stop());
    session.outputStream = null;
  }
  const recorder = session.recorder;
  session.recorder = null;
  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onerror = null;
    try {
      if (recorder.state !== 'inactive') recorder.stop();
    } catch {
      // ignore
    }
  }
  try {
    videoEl.pause();
  } catch {
    // ignore
  }
  if (session.mode === 'hls') {
    try {
      videoEl.removeAttribute('src');
      videoEl.load();
    } catch {
      // ignore
    }
  }
  videoEl.srcObject = null;
  videoEl.muted = true;
}

async function startSession(msg: OffscreenStartMessage): Promise<OkResponse> {
  if (current) return { ok: false, error: 'Уже идёт запись' };
  const profile = qualityProfile(msg.quality);
  const placement = resolveInitialPlacement(msg.chatPlacement);

  const session: Session = {
    sessionId: msg.sessionId,
    channel: msg.channel,
    startedAt: msg.startedAt,
    filename: buildDownloadFilename(msg.channel, msg.startedAt),
    mode: 'tab',
    phase: 'starting',
    fps: profile.fps,
    maxHeight: profile.maxHeight,
    stream: null,
    outputStream: null,
    recorder: null,
    store: null,
    drawTimer: null,
    cfg: null,
    layoutCache: new OverlayLayoutCache(),
    overlayCanvas: null,
    overlayCtx: null,
    overlayBlocks: null,
    overlayCfg: null,
    overlayActive: false,
    lastOverlayDrawAt: 0,
    placement: placement.placement,
    placementMode: placement.mode,
    placementPicker: new PlacementPicker({ startedAt: Date.now() }),
    analysisCanvas: null,
    analysisCtx: null,
    motionMap: null,
    firstSample: null,
    firstSampleAt: 0,
    nextSampleAt: Date.now() + 500,
    secondSampleAt: 0,
    lastMotionAt: 0,
    chatActive: false,
    hls: null,
    irc: null,
    pendingChat: null,
    chatClock: null,
    audioDest: null,
    writeChain: Promise.resolve(),
    writeError: null,
    pendingFile: null,
    blobUrl: null,
    sourceEnded: false,
    streamEnd: null,
    lastVideoTime: 0,
    lastVideoAdvanceAt: Date.now(),
  };
  current = session;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
      video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
    } as unknown as MediaStreamConstraints);
    session.stream = stream;

    // Attach immediately: the tab can close or navigate while capture is still
    // being set up, and an ended track must never yield a "recording" session.
    const sourceVideoTrack = stream.getVideoTracks()[0];
    sourceVideoTrack?.addEventListener('ended', () => {
      session.sourceEnded = true;
      void finalizeSession(session, true);
    });
    const ensureLive = () => {
      if (session.sourceEnded || !sourceVideoTrack || sourceVideoTrack.readyState === 'ended') {
        throw new Error('Захват вкладки завершился во время запуска');
      }
    };

    // Captured tab audio stays silent for the user (Chrome mutes captured tab
    // audio); it is recorded through the stream's audio track below.
    videoEl.muted = true;
    videoEl.srcObject = stream;
    await videoEl.play();
    await waitForVideoDimensions(videoEl, sourceVideoTrack);
    ensureLive();

    const target = targetCanvasSize(videoEl.videoWidth, videoEl.videoHeight, session.maxHeight);
    canvasEl.width = target.width;
    canvasEl.height = target.height;
    session.cfg = overlayConfigFor(canvasEl.width, canvasEl.height);
    setupOverlayCanvas(session, canvasEl.width, canvasEl.height);

    const canvasStream = canvasEl.captureStream(session.fps);
    const tracks: MediaStreamTrack[] = [canvasStream.getVideoTracks()[0]];
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) tracks.push(audioTrack);
    const outputStream = new MediaStream(tracks);
    session.outputStream = outputStream;

    const mimeType = pickMimeType((mime) => MediaRecorder.isTypeSupported(mime));
    if (!mimeType) throw new Error('MediaRecorder не поддерживает WebM');

    const recorder = new MediaRecorder(outputStream, {
      mimeType,
      videoBitsPerSecond: profile.videoBitsPerSecond,
      audioBitsPerSecond: AUDIO_BPS,
    });
    session.recorder = recorder;
    recorder.onerror = (event: Event) => {
      const err = (event as unknown as { error?: { message?: string } }).error;
      void failSession(session, `Ошибка записи: ${err?.message ?? 'MediaRecorder'}`);
    };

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

    ensureLive();
    recorder.start(TIMESLICE_MS);
    ensureLive();
    resetAutoPlacement(session, Date.now());
    session.phase = 'recording';

    drawTick(session);
    session.drawTimer = setInterval(() => drawTick(session), 1000 / session.fps);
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

async function startHlsSession(msg: OffscreenStartHlsMessage): Promise<OkResponse> {
  if (current) return { ok: false, error: 'Уже идёт запись' };
  const profile = qualityProfile(msg.quality);
  const placement = resolveInitialPlacement(msg.chatPlacement);

  const session: Session = {
    sessionId: msg.sessionId,
    channel: msg.channel,
    startedAt: msg.startedAt,
    filename: buildDownloadFilename(msg.channel, msg.startedAt),
    mode: 'hls',
    phase: 'starting',
    fps: profile.fps,
    maxHeight: profile.maxHeight,
    stream: null,
    outputStream: null,
    recorder: null,
    store: null,
    drawTimer: null,
    cfg: null,
    layoutCache: new OverlayLayoutCache(),
    overlayCanvas: null,
    overlayCtx: null,
    overlayBlocks: null,
    overlayCfg: null,
    overlayActive: false,
    lastOverlayDrawAt: 0,
    placement: placement.placement,
    placementMode: placement.mode,
    placementPicker: new PlacementPicker({ startedAt: Date.now() }),
    analysisCanvas: null,
    analysisCtx: null,
    motionMap: null,
    firstSample: null,
    firstSampleAt: 0,
    nextSampleAt: Date.now() + 500,
    secondSampleAt: 0,
    lastMotionAt: 0,
    chatActive: false,
    hls: null,
    irc: null,
    pendingChat: new ChatSyncQueue(),
    chatClock: new ChatSyncClock(),
    audioDest: null,
    writeChain: Promise.resolve(),
    writeError: null,
    pendingFile: null,
    blobUrl: null,
    sourceEnded: false,
    streamEnd: null,
    lastVideoTime: 0,
    lastVideoAdvanceAt: Date.now(),
  };
  current = session;

  try {
    const [source, sevenTvEmotes, twitchBadges] = await Promise.all([
      resolveHlsSource(msg.channel, undefined, msg.oauthToken),
      fetch7tvEmotes(msg.channel).catch(() => new Map<string, string>()),
      fetchTwitchBadges(msg.channel).catch(() => new Map()),
    ]);

    // Connect IRC before HLS playback/recording starts so early chat messages
    // are queued by their server send time instead of being lost during setup.
    const irc = new IrcChatClient(
      source.login,
      (message) => {
        if (
          current === session &&
          (session.phase === 'recording' || session.phase === 'starting')
        ) {
          const sentAt =
            typeof message.sentAt === 'number' && Number.isFinite(message.sentAt)
              ? message.sentAt
              : Date.now();
          session.pendingChat?.enqueue(message, sentAt);
          resolveSevenTvCosmetics(session, message);
        }
      },
      undefined,
      (name) => sevenTvEmotes.get(name) ?? null,
      (setId, version) => resolveBadge(twitchBadges, setId, version),
    );
    session.irc = irc;
    irc.connect();

    assertStarting(session);
    const { ctx: audioCtx, source: mediaSource } = getMediaAudio();
    await withTimeout(audioCtx.resume().catch(() => {}), 3000, 'AudioContext resume timeout').catch(
      () => {},
    );
    const dest = audioCtx.createMediaStreamDestination();
    session.audioDest = dest;
    mediaSource.connect(dest);

    const { default: Hls } = await import('hls.js');
    const hls = new Hls({ enableWorker: false, lowLatencyMode: false, liveSyncDuration: 6 });
    session.hls = hls;
    assertStarting(session);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error('Не удалось загрузить HLS-поток')), 25000);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
        if (session !== current || session.phase !== 'recording') return;
        const details = data?.details;
        if (!details || !session.streamEnd) return;
        if (
          session.streamEnd.onPlaylistLoaded(
            { live: details.live, endSN: details.endSN },
            Date.now(),
          )
        ) {
          endHlsStream(session, session.streamEnd.playlistEnded ? 'ended' : 'error');
        }
      });
      hls.on(Hls.Events.MEDIA_ENDED, () => {
        // #EXT-X-ENDLIST reached and the buffered tail finished playing.
        endHlsStream(session, 'ended');
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        const text = `HLS: ${data.type}${data.details ? ` (${data.details})` : ''}`;
        if (!settled) fail(new Error(text));
        else endHlsStream(session, 'error');
      });
      hls.loadSource(source.playlistUrl);
      hls.attachMedia(videoEl);
    });
    assertStarting(session);

    const bestLevel = selectHlsLevelIndex(hls.levels, profile.maxHeight);
    if (bestLevel >= 0) {
      hls.currentLevel = bestLevel;
    }

    videoEl.muted = false; // rerouted through AudioContext below; never connected to speakers
    await videoEl.play().catch((err: unknown) => {
      throw new Error(`Не удалось запустить воспроизведение HLS: ${errorText(err)}`);
    });
    await waitForVideoDimensions(videoEl, undefined, 20000);
    assertStarting(session);

    const target = targetCanvasSize(videoEl.videoWidth, videoEl.videoHeight, session.maxHeight);
    canvasEl.width = target.width;
    canvasEl.height = target.height;
    session.cfg = overlayConfigFor(canvasEl.width, canvasEl.height);
    setupOverlayCanvas(session, canvasEl.width, canvasEl.height);

    const canvasStream = canvasEl.captureStream(session.fps);
    const tracks: MediaStreamTrack[] = [canvasStream.getVideoTracks()[0]];
    const audioTrack = dest.stream.getAudioTracks()[0];
    if (audioTrack) tracks.push(audioTrack);
    const outputStream = new MediaStream(tracks);
    session.outputStream = outputStream;

    const mimeType = pickMimeType((mime) => MediaRecorder.isTypeSupported(mime));
    if (!mimeType) throw new Error('MediaRecorder не поддерживает WebM');

    const recorder = new MediaRecorder(outputStream, {
      mimeType,
      videoBitsPerSecond: profile.videoBitsPerSecond,
      audioBitsPerSecond: AUDIO_BPS,
    });
    session.recorder = recorder;
    recorder.onerror = (event: Event) => {
      const err = (event as unknown as { error?: { message?: string } }).error;
      void failSession(session, `Ошибка записи: ${err?.message ?? 'MediaRecorder'}`);
    };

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

    assertStarting(session);
    recorder.start(TIMESLICE_MS);
    const recordingNow = Date.now();
    session.streamEnd = new HlsStreamEndTracker(recordingNow);
    session.lastVideoTime = videoEl.currentTime;
    session.lastVideoAdvanceAt = recordingNow;
    resetAutoPlacement(session, recordingNow);
    session.phase = 'recording';

    drawTick(session);
    session.drawTimer = setInterval(() => drawTick(session), 1000 / session.fps);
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

async function failSession(session: Session, message: string): Promise<void> {
  if (session !== current || session.phase !== 'recording') return;
  session.phase = 'failed';
  await cleanupCapture(session);
  if (session.store) {
    await session.store.delete().catch(() => {});
  }
  if (current === session) current = null;
  void chrome.runtime
    .sendMessage({
      target: 'background',
      type: 'REC_ERROR',
      sessionId: session.sessionId,
      message,
    })
    .catch(() => {});
}

async function finalizeSession(
  session: Session,
  notifyTrackEnded: boolean,
  reason: 'ended' | 'error' = 'ended',
): Promise<void> {
  if (session !== current) return;
  if (session.phase === 'starting') {
    // Capture setup is still running; the start path notices sourceEnded and aborts.
    session.sourceEnded = true;
    return;
  }
  if (session.phase !== 'recording') return;
  session.phase = 'finalizing';

  // Flush due chat messages and draw one final frame before stopping the
  // recorder so the end of the stream keeps its overlay.
  if (session.drawTimer !== null) {
    clearInterval(session.drawTimer);
    session.drawTimer = null;
  }
  if (session.mode === 'hls') {
    try {
      drawTick(session);
    } catch {
      // Best-effort final overlay frame.
    }
  }

  if (notifyTrackEnded) {
    void chrome.runtime
      .sendMessage({
        target: 'background',
        type: 'REC_TRACK_ENDED',
        sessionId: session.sessionId,
        ...(reason === 'error' ? { reason } : {}),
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
      let stopError: string | null = null;
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.onerror = (event: Event) => {
          const err = (event as unknown as { error?: { message?: string } }).error;
          stopError = err?.message ?? 'MediaRecorder';
          resolve();
        };
        recorder.stop();
      });
      if (stopError !== null) throw new Error(`Ошибка записи: ${stopError}`);
    }
    await session.writeChain;
    if (session.writeError !== null) throw session.writeError;

    const store = session.store;
    if (!store) throw new Error('Хранилище не открыто');
    const rawFile = await store.finalize();
    const prepared = await prepareRecordingFile(rawFile, (blob) => remuxClient(blob));
    const file = prepared.file;
    if (prepared.durationMs > 0) {
      session.filename = buildDownloadFilename(session.channel, session.startedAt, prepared.durationMs);
    }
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
    if (session.store) {
      try {
        await session.store.delete();
      } catch {
        // Best-effort cleanup of a partial recording.
      }
    }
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

function triggerBlobDownload(url: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.split('/').pop() || filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function handleTriggerDownload(): OkResponse {
  const session = current;
  if (!session || session.phase !== 'pending' || !session.blobUrl) {
    return { ok: false, error: 'Нет файла для скачивания' };
  }
  try {
    triggerBlobDownload(session.blobUrl, session.filename);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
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
    case 'OFFSCREEN_START_HLS': {
      void startHlsSession(incoming as OffscreenStartHlsMessage).then(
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
        session.chatActive = true;
        session.layoutCache.invalidate();
        resolveSevenTvCosmetics(session, incoming.message);
      }
      return;
    }
    case 'OFFSCREEN_RETRY_SAVE': {
      sendResponse(handleRetrySave());
      return;
    }
    case 'OFFSCREEN_TRIGGER_DOWNLOAD': {
      sendResponse(handleTriggerDownload());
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
