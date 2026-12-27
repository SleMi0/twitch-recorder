import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AnimatedImageCache, isAnimatedGifUrl } from '../src/overlay/animatedImageCache';

const gifBytes = readFileSync('tests/fixtures/animated.gif');

function okFetch(counter?: { count: number }) {
  return vi.fn(async () => {
    if (counter) counter.count++;
    return new Response(gifBytes, { status: 200 });
  }) as unknown as typeof fetch;
}

describe('AnimatedImageCache', () => {
  it('decodes frames once and returns the frame for the current time, looping', async () => {
    let clock = 10_000;
    const created: Array<{ w: number; h: number }> = [];
    const counter = { count: 0 };
    const cache = new AnimatedImageCache({
      fetch: okFetch(counter),
      createFrame: async (_pixels, width, height) => {
        const frame = { w: width, h: height, id: created.length };
        created.push(frame);
        return frame as unknown as ImageBitmap;
      },
      now: () => clock,
      maxEntries: 4,
    });

    expect(cache.get('https://cdn.7tv.app/p/1x.gif')).toBeNull();
    const seq = await cache.load('https://cdn.7tv.app/p/1x.gif');
    expect(seq?.frames).toHaveLength(3);
    expect(counter.count).toBe(1);
    expect(created.map((f) => [f.w, f.h])).toEqual([[4, 2], [4, 2], [4, 2]]);

    clock = 10_000;
    expect(cache.get('https://cdn.7tv.app/p/1x.gif')).toBe(created[0]);
    clock = 10_099;
    expect(cache.get('https://cdn.7tv.app/p/1x.gif')).toBe(created[0]);
    clock = 10_100;
    expect(cache.get('https://cdn.7tv.app/p/1x.gif')).toBe(created[1]);
    clock = 10_300;
    expect(cache.get('https://cdn.7tv.app/p/1x.gif')).toBe(created[2]);
    clock = 10_600;
    expect(cache.get('https://cdn.7tv.app/p/1x.gif')).toBe(created[0]);
    expect(counter.count).toBe(1);
  });

  it('dedupes concurrent loads, caches failures, and evicts old entries', async () => {
    const counter = { count: 0 };
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('bad')) throw new Error('offline');
      counter.count++;
      return new Response(gifBytes, { status: 200 });
    });
    const cache = new AnimatedImageCache({
      fetch: fetchMock as unknown as typeof fetch,
      createFrame: async () => ({ id: 1 }) as unknown as ImageBitmap,
      now: () => 0,
      maxEntries: 2,
    });

    const [a, b] = await Promise.all([cache.load('a'), cache.load('a')]);
    expect(a).toBe(b);
    expect(counter.count).toBe(1);
    expect(await cache.load('bad')).toBeNull();
    expect(await cache.load('bad')).toBeNull();
    expect(cache.get('bad')).toBeNull();
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('bad'))).toHaveLength(1);

    await cache.load('b');
    await cache.load('c');
    expect(cache.get('a')).toBeNull();
    expect(cache.get('c')).not.toBeNull();
  });

  it('detects GIF URLs with optional query/hash', () => {
    expect(isAnimatedGifUrl('https://cdn.7tv.app/emote/x/2x.gif')).toBe(true);
    expect(isAnimatedGifUrl('https://cdn.7tv.app/emote/x/2x.GIF?size=2')).toBe(true);
    expect(isAnimatedGifUrl('https://cdn.7tv.app/emote/x/2x.webp')).toBe(false);
    expect(isAnimatedGifUrl('https://x/gif')).toBe(false);
  });

  it('keeps recently viewed animated images when evicting', async () => {
    const cache = new AnimatedImageCache({
      fetch: okFetch(),
      createFrame: async () => ({ id: 1 }) as unknown as ImageBitmap,
      now: () => 0,
      maxEntries: 2,
    });
    await cache.load('a');
    await cache.load('b');
    expect(cache.get('a')).not.toBeNull(); // touch a -> most recently used
    await cache.load('c');
    expect(cache.get('a')).not.toBeNull();
    expect(cache.get('b')).toBeNull();
  });
});
