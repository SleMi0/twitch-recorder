import { describe, expect, it, vi } from 'vitest';
import { fetch7tvEmotes, sevenTvAnimatedGifUrl } from '../src/chat/sevenTv';

const emote = (
  name: string,
  id: string,
  files = ['1x.webp', '2x.webp'],
  data: Record<string, unknown> = {},
) => ({
  id,
  name,
  data: {
    ...data,
    host: {
      url: `//cdn.7tv.app/emote/${id}`,
      files: files.map((name) => ({ name, format: name.split('.').pop()?.toUpperCase() })),
    },
  },
});

describe('fetch7tvEmotes', () => {
  it('loads global and channel sets, preferring 2x webp', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://gql.twitch.tv/gql') {
        return new Response(JSON.stringify({ data: { user: { id: '12345' } } }), { status: 200 });
      }
      if (url === 'https://7tv.io/v3/emote-sets/global') {
        return new Response(JSON.stringify({ emotes: [emote('GLOBAL', 'g1')] }), { status: 200 });
      }
      if (url === 'https://7tv.io/v3/users/twitch/12345') {
        return new Response(
          JSON.stringify({ emote_set: { emotes: [emote('KEKW', 'k1'), emote('AVIFONLY', 'a1', ['1x.avif', '2x.avif'])] } }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const emotes = await fetch7tvEmotes('Shroud', fetchMock as unknown as typeof fetch);
    expect(emotes.get('GLOBAL')).toBe('https://cdn.7tv.app/emote/g1/2x.webp');
    expect(emotes.get('KEKW')).toBe('https://cdn.7tv.app/emote/k1/2x.webp');
    expect(emotes.get('AVIFONLY')).toBe('https://cdn.7tv.app/emote/a1/2x.avif');
    expect(fetchMock.mock.calls.some(([u]) => u === 'https://7tv.io/v3/users/twitch/12345')).toBe(true);
  });

  it('falls back to global emotes when the channel is unknown or requests fail', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://gql.twitch.tv/gql') return new Response(JSON.stringify({ data: { user: null } }), { status: 200 });
      if (url === 'https://7tv.io/v3/emote-sets/global') return new Response(JSON.stringify({ emotes: [emote('GLOBAL', 'g1')] }), { status: 200 });
      return new Response('err', { status: 500 });
    });
    const emotes = await fetch7tvEmotes('offline', fetchMock as unknown as typeof fetch);
    expect([...emotes.keys()]).toEqual(['GLOBAL']);

    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    await expect(fetch7tvEmotes('x', failing as unknown as typeof fetch)).resolves.toEqual(new Map());
  });

  it('times out stalled emote set requests instead of blocking startup', async () => {
    const stalled = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const started = Date.now();
    const emotes = await fetch7tvEmotes('shroud', stalled as unknown as typeof fetch, 20);
    expect(emotes.size).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('prefers the GIF variant for animated 7TV emotes', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://gql.twitch.tv/gql') {
        return new Response(JSON.stringify({ data: { user: { id: '12345' } } }), { status: 200 });
      }
      if (url === 'https://7tv.io/v3/emote-sets/global') {
        return new Response(
          JSON.stringify({
            emotes: [
              emote('SteerR', 'a1', ['1x.webp', '2x.webp', '1x.gif', '2x.gif', '4x.gif'], { animated: true }),
              emote('Static', 's1', ['1x.webp', '2x.webp', '2x.gif']),
            ],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://7tv.io/v3/users/twitch/12345') {
        return new Response(
          JSON.stringify({
            emote_set: {
              emotes: [emote('WAYTOODANK', 'w1', ['2x.webp', '3x.gif'], { animated: true })],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });
    const emotes = await fetch7tvEmotes('shroud', fetchMock as unknown as typeof fetch);
    expect(emotes.get('SteerR')).toBe('https://cdn.7tv.app/emote/a1/2x.gif');
    expect(emotes.get('WAYTOODANK')).toBe('https://cdn.7tv.app/emote/w1/3x.gif');
    expect(emotes.get('Static')).toBe('https://cdn.7tv.app/emote/s1/2x.webp');
  });
});

describe('sevenTvAnimatedGifUrl', () => {
  it('maps 7TV emote image URLs to their GIF variant', () => {
    expect(sevenTvAnimatedGifUrl('https://cdn.7tv.app/emote/01ABC/2x.webp')).toBe(
      'https://cdn.7tv.app/emote/01ABC/2x.gif',
    );
    expect(sevenTvAnimatedGifUrl('https://cdn.7tv.app/emote/01ABC/1x.avif')).toBe(
      'https://cdn.7tv.app/emote/01ABC/1x.gif',
    );
  });

  it('ignores non-7TV and already-GIF URLs', () => {
    expect(sevenTvAnimatedGifUrl('https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0')).toBeUndefined();
    expect(sevenTvAnimatedGifUrl('https://cdn.7tv.app/emote/01ABC/2x.gif')).toBeUndefined();
    expect(sevenTvAnimatedGifUrl('https://cdn.7tv.app/emote/01ABC/2x_static.webp')).toBeUndefined();
    expect(sevenTvAnimatedGifUrl('not a url')).toBeUndefined();
  });
});
