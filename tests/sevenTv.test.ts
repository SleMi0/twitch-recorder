import { describe, expect, it, vi } from 'vitest';
import { fetch7tvEmotes } from '../src/chat/sevenTv';

const emote = (name: string, id: string, files = ['1x.webp', '2x.webp']) => ({
  id,
  name,
  data: { host: { url: `//cdn.7tv.app/emote/${id}`, files: files.map((name) => ({ name, format: name.split('.').pop()?.toUpperCase() })) } },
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
});
