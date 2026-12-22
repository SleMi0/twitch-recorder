import { describe, expect, it, vi } from 'vitest';
import { resolveHlsSource } from '../src/recorder/hlsSource';

function tokenResponse(signature = 'sig value', value = '{"channel":"shroud"}') {
  return new Response(
    JSON.stringify({ data: { streamPlaybackAccessToken: { signature, value } } }),
    { status: 200 },
  );
}

describe('resolveHlsSource', () => {
  it('uses the PlaybackAccessToken persisted query and builds the usher playlist URL', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (_url === 'https://gql.twitch.tv/gql') {
        const body = JSON.parse(String(init?.body));
        expect(body.operationName).toBe('PlaybackAccessToken');
        expect(body.variables).toMatchObject({
          isLive: true,
          login: 'shroud',
          isVod: false,
          playerType: 'embed',
          platform: 'site',
        });
        expect(body.extensions.persistedQuery.version).toBe(1);
        expect((init?.headers as Record<string, string>)['Client-ID']).toBeTruthy();
        expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
        return tokenResponse();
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

  it('sends the OAuth token for Twitch Turbo/subscriptions and uses the returned ad-free token', async () => {
    const authHeaders: Array<string | null> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      authHeaders.push(headers.Authorization ?? null);
      return tokenResponse('turbo-sig', '{"turbo":true}');
    });
    const source = await resolveHlsSource('shroud', fetchMock as unknown as typeof fetch, 'oauth-token-123');
    expect(authHeaders).toEqual(['OAuth oauth-token-123']);
    expect(new URL(source.playlistUrl).searchParams.get('sig')).toBe('turbo-sig');
  });

  it('falls back to an anonymous token when the OAuth request fails', async () => {
    const authHeaders: Array<string | null> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      authHeaders.push(headers.Authorization ?? null);
      if (headers.Authorization) return new Response('unauthorized', { status: 401 });
      return tokenResponse('anon-sig', '{"anonymous":true}');
    });
    const source = await resolveHlsSource('shroud', fetchMock as unknown as typeof fetch, 'expired-token');
    expect(authHeaders).toEqual(['OAuth expired-token', null]);
    expect(new URL(source.playlistUrl).searchParams.get('sig')).toBe('anon-sig');
  });

  it('reports offline channels and HTTP errors', async () => {
    const offline = vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 }));
    await expect(resolveHlsSource('offline', offline as unknown as typeof fetch)).rejects.toThrow(
      'Канал не в эфире или Twitch не выдал токен',
    );
    const httpError = vi.fn(async () => new Response('no', { status: 403 }));
    await expect(resolveHlsSource('shroud', httpError as unknown as typeof fetch)).rejects.toThrow(
      'Канал не в эфире или Twitch не выдал токен',
    );
  });
});
