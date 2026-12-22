export interface EmoteCacheOptions {
  fetch?: typeof fetch;
  createBitmap?: (blob: Blob) => Promise<ImageBitmap>;
  maxEntries?: number;
}

export class EmoteCache {
  private readonly cache = new Map<string, ImageBitmap>();
  private readonly failed = new Set<string>();
  private readonly pending = new Map<string, Promise<ImageBitmap | null>>();
  private readonly fetchFn: typeof fetch;
  private readonly createBitmap: (blob: Blob) => Promise<ImageBitmap>;
  private readonly maxEntries: number;

  constructor(opts: EmoteCacheOptions = {}) {
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.createBitmap = opts.createBitmap ?? ((blob) => createImageBitmap(blob));
    this.maxEntries = opts.maxEntries ?? 500;
  }

  get(src: string): ImageBitmap | null {
    const hit = this.cache.get(src);
    if (hit) return hit;
    if (!this.failed.has(src) && !this.pending.has(src)) void this.load(src);
    return null;
  }

  load(src: string): Promise<ImageBitmap | null> {
    const hit = this.cache.get(src);
    if (hit) return Promise.resolve(hit);
    if (this.failed.has(src)) return Promise.resolve(null);
    const existing = this.pending.get(src);
    if (existing) return existing;

    const promise = this.fetchAndCache(src).finally(() => {
      this.pending.delete(src);
    });
    this.pending.set(src, promise);
    return promise;
  }

  clear(): void {
    this.cache.clear();
    this.failed.clear();
    this.pending.clear();
  }

  private async fetchAndCache(src: string): Promise<ImageBitmap | null> {
    try {
      const res = await this.fetchFn(src);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const bitmap = await this.createBitmap(blob);
      this.store(src, bitmap);
      return bitmap;
    } catch {
      this.failed.add(src);
      return null;
    }
  }

  private store(src: string, bitmap: ImageBitmap): void {
    if (this.cache.has(src)) this.cache.delete(src);
    this.cache.set(src, bitmap);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
