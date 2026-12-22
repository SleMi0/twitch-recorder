import { describe, expect, it, vi } from 'vitest';
import { resolveHlsSource } from '../src/recorder/hlsSource';

describe('resolveHlsSource', () => {
  it('requests a playback token and builds the usher playlist URL', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (_url === 'https://gql.twitch.tv/gql') {
        const body = JSON.parse(String(init?.body));
        expect(body.variables).toEqual({ login: 'shroud' });
        expect((init?.headers as Record<string, string>)['Client-ID']).toBeTruthy();
        return new Response(
          JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'sig value', value: '{"channel":"shroud"}' } } }),
          { status: 200 },
        );
      }
      throw new Error('unexpected url ' + _url);
    });
    const source = await resolveHlsSource(' Shroud ', fetchMock as unknown as typeof fetch);
    expect(source.login).toBe('shroud');
    const url = new URL(source.playlistUrl);
    expect(url.origin + url.pathname).toBe('https://usher.ttvnw.net/api/channel/hls/shroud.m3u8');
    expect(url.searchParams.get('sig')).toBe('sig value');
    expect(url.searchParams.get('token')).toBe('{"channel":"shroud"}');
    expect(url.searchParams.get('allow_source')).toBe('true');
  });

  it('reports offline channels and HTTP errors', async () => {
    const offline = vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 }));
    await expect(resolveHlsSource('offline', offline as unknown as typeof fetch)).rejects.toThrow(
      'Канал не в эфире или Twitch не выдал токен',
    );
    const httpError = vi.fn(async () => new Response('no', { status: 403 }));
    await expect(resolveHlsSource('shroud', httpError as unknown as typeof fetch)).rejects.toThrow('HTTP 403');
  });
});
