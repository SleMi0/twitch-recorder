import { decodeGif } from './gif';

export function isAnimatedGifUrl(src: string): boolean {
  return /\.gif(?:[?#]|$)/i.test(src);
}

export interface AnimatedSequence {
  width: number;
  height: number;
  frames: ImageBitmap[];
  delaysMs: number[];
  totalMs: number;
}

export type CreateFrameFn = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
) => ImageBitmap | Promise<ImageBitmap>;

export interface AnimatedImageCacheOptions {
  fetch?: typeof fetch;
  createFrame?: CreateFrameFn;
  maxEntries?: number;
  now?: () => number;
}

async function defaultCreateFrame(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<ImageBitmap> {
  const imageData = new ImageData(new Uint8ClampedArray(pixels), width, height);
  return createImageBitmap(imageData);
}

interface CachedSequence {
  sequence: AnimatedSequence;
  startedAt: number;
}

/**
 * Fetches animated 7TV GIFs once, decodes every frame with our own GIF
 * decoder (independent of browser image animation timers) and serves the
 * frame for the current time. Used for animated nick paints and badges.
 */
export class AnimatedImageCache {
  private readonly cache = new Map<string, CachedSequence>();
  private readonly pending = new Map<string, Promise<AnimatedSequence | null>>();
  private readonly failed = new Set<string>();
  private readonly fetchFn: typeof fetch;
  private readonly createFrame: CreateFrameFn;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private decodeQueue: Promise<void> = Promise.resolve();

  constructor(options: AnimatedImageCacheOptions = {}) {
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.createFrame = options.createFrame ?? defaultCreateFrame;
    this.maxEntries = options.maxEntries ?? 32;
    this.now = options.now ?? (() => Date.now());
  }

  /** Returns the current frame bitmap, or null while loading / on failure. */
  get(src: string): ImageBitmap | null {
    const hit = this.cache.get(src);
    if (hit) {
      // LRU touch: visible animated frames are requested every ~65ms and must
      // not be evicted while old messages are still expiring.
      this.cache.delete(src);
      this.cache.set(src, hit);
      return this.frameAt(hit.sequence, this.now() - hit.startedAt);
    }
    if (!this.failed.has(src) && !this.pending.has(src)) void this.load(src);
    return null;
  }

  load(src: string): Promise<AnimatedSequence | null> {
    const hit = this.cache.get(src);
    if (hit) {
      this.cache.delete(src);
      this.cache.set(src, hit);
      return Promise.resolve(hit.sequence);
    }
    if (this.failed.has(src)) return Promise.resolve(null);
    const existing = this.pending.get(src);
    if (existing) return existing;
    const promise = this.fetchAndDecode(src)
      .then((sequence) => {
        if (sequence) this.store(src, sequence);
        return sequence;
      })
      .catch(() => {
        this.failed.add(src);
        return null;
      })
      .finally(() => {
        this.pending.delete(src);
      });
    this.pending.set(src, promise);
    return promise;
  }

  clear(): void {
    this.cache.clear();
    this.pending.clear();
    this.failed.clear();
  }

  private frameAt(sequence: AnimatedSequence, elapsed: number): ImageBitmap {
    let t = elapsed % sequence.totalMs;
    if (t < 0) t += sequence.totalMs;
    let acc = 0;
    for (let i = 0; i < sequence.frames.length; i++) {
      acc += sequence.delaysMs[i] ?? 0;
      if (t < acc) return sequence.frames[i];
    }
    return sequence.frames[sequence.frames.length - 1];
  }

  /**
   * GIF decoding is synchronous (~50ms for a 125-frame paint). Queue decodes
   * and yield to the event loop between them, so the 60fps recording timer
   * keeps drawing frames between heavy decodes.
   */
  private decodeQueued(bytes: Uint8Array) {
    const task = this.decodeQueue.then(
      () =>
        new Promise<ReturnType<typeof decodeGif>>((resolve, reject) => {
          setTimeout(() => {
            try {
              resolve(decodeGif(bytes));
            } catch (err) {
              reject(err);
            }
          }, 0);
        }),
    );
    this.decodeQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async fetchAndDecode(src: string): Promise<AnimatedSequence | null> {
    const res = await this.fetchFn(src);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const gif = await this.decodeQueued(bytes);
    const frames = await Promise.all(
      gif.frames.map((frame) => this.createFrame(frame.pixels, gif.width, gif.height)),
    );
    const delaysMs = gif.frames.map((frame) => frame.delayMs);
    const totalMs = delaysMs.reduce((sum, ms) => sum + ms, 0);
    return {
      width: gif.width,
      height: gif.height,
      frames,
      delaysMs,
      totalMs: totalMs > 0 ? totalMs : 100,
    };
  }

  private store(src: string, sequence: AnimatedSequence): void {
    if (this.cache.has(src)) this.cache.delete(src);
    this.cache.set(src, { sequence, startedAt: this.now() });
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
