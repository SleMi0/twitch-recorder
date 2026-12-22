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
