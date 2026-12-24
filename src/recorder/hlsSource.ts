import type { ChannelLiveness } from '../shared/channel';

const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const PLAYBACK_TOKEN_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';

export interface HlsSource {
  login: string;
  playlistUrl: string;
}

export interface TokenResult {
  signature?: string;
  value?: string;
}

export type PlaybackTokenAttempt =
  | { kind: 'token'; token: TokenResult }
  | { kind: 'offline' }
  | { kind: 'error' };

/**
 * Requests a live PlaybackAccessToken and classifies the outcome:
 * `token` – channel is live; `offline` – Twitch answered OK without a token;
 * `error` – network/HTTP failure (liveness unknown).
 */
export const PLAYBACK_TOKEN_TIMEOUT_MS = 8000;

export async function requestPlaybackTokenAttempt(
  login: string,
  fetchFn: typeof fetch,
  oauthToken?: string,
  timeoutMs: number = PLAYBACK_TOKEN_TIMEOUT_MS,
): Promise<PlaybackTokenAttempt> {
  const headers: Record<string, string> = {
    'Client-ID': TWITCH_CLIENT_ID,
    'Content-Type': 'application/json',
  };
  if (oauthToken) {
    // Twitch honours Turbo / channel subscriptions from this header: the
    // returned playback token then produces an ad-free HLS stream.
    headers.Authorization = `OAuth ${oauthToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        operationName: 'PlaybackAccessToken',
        variables: {
          isLive: true,
          login,
          isVod: false,
          vodID: '',
          playerType: 'embed',
          platform: 'site',
        },
        extensions: {
          persistedQuery: { version: 1, sha256Hash: PLAYBACK_TOKEN_HASH },
        },
      }),
    });
    if (!response.ok) return { kind: 'error' };
    const payload = (await response.json()) as {
      data?: { streamPlaybackAccessToken?: TokenResult | null } | null;
      errors?: unknown;
    };
    if (Array.isArray(payload.errors) && payload.errors.length > 0) return { kind: 'error' };
    if (!payload.data || typeof payload.data !== 'object') return { kind: 'error' };
    const token = payload.data.streamPlaybackAccessToken;
    if (!token?.signature || !token.value) return { kind: 'offline' };
    return { kind: 'token', token };
  } catch {
    return { kind: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

async function requestPlaybackToken(
  login: string,
  fetchFn: typeof fetch,
  oauthToken?: string,
): Promise<TokenResult | null> {
  const attempt = await requestPlaybackTokenAttempt(login, fetchFn, oauthToken);
  return attempt.kind === 'token' ? attempt.token : null;
}

/**
 * Lightweight liveness check for auto-record: uses the same
 * PlaybackAccessToken request as HLS playback. Falls back to an anonymous
 * request when the OAuth attempt fails, like resolveHlsSource.
 */
export async function checkChannelLive(
  channel: string,
  fetchFn: typeof fetch = fetch,
  oauthToken?: string,
  timeoutMs: number = PLAYBACK_TOKEN_TIMEOUT_MS,
): Promise<ChannelLiveness> {
  const login = channel.trim().toLowerCase();
  const attempts = oauthToken ? [oauthToken, undefined] : [undefined];
  let sawOffline = false;
  let sawError = false;
  for (const token of attempts) {
    const attempt = await requestPlaybackTokenAttempt(login, fetchFn, token, timeoutMs);
    if (attempt.kind === 'token') return 'live';
    if (attempt.kind === 'offline') sawOffline = true;
    else sawError = true;
  }
  if (sawOffline) return 'offline';
  return sawError ? 'unknown' : 'offline';
}

/**
 * Resolves the live HLS playlist URL for a Twitch channel without an open
 * Twitch tab: GQL PlaybackAccessToken (persisted query) + usher.ttvnw.net.
 * When an OAuth token is supplied (local Twitch login cookie), Turbo and
 * channel subscriptions are honoured and Twitch serves an ad-free stream.
 * If the authenticated request fails, falls back to the anonymous token.
 */
export async function resolveHlsSource(
  channel: string,
  fetchFn: typeof fetch = fetch,
  oauthToken?: string,
): Promise<HlsSource> {
  const login = channel.trim().toLowerCase();

  let token: TokenResult | null = null;
  if (oauthToken) {
    token = await requestPlaybackToken(login, fetchFn, oauthToken).catch(() => null);
  }
  if (!token) {
    token = await requestPlaybackToken(login, fetchFn);
  }
  if (!token?.signature || !token.value) {
    throw new Error('Канал не в эфире или Twitch не выдал токен');
  }

  const params = new URLSearchParams({
    allow_source: 'true',
    allow_audio_only: 'true',
    fast_bread: 'true',
    player_backend: 'mediaplayer',
    playlist_include_framerate: 'true',
    reassignments_supported: 'true',
    sig: token.signature,
    token: token.value,
    p: String(1_000_000 + Math.floor(Math.random() * 8_000_000)),
  });
  return {
    login,
    playlistUrl: `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(login)}.m3u8?${params.toString()}`,
  };
}
