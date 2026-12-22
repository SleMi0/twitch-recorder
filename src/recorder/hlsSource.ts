const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const PLAYBACK_TOKEN_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';

export interface HlsSource {
  login: string;
  playlistUrl: string;
}

interface TokenResult {
  signature?: string;
  value?: string;
}

async function requestPlaybackToken(
  login: string,
  fetchFn: typeof fetch,
  oauthToken?: string,
): Promise<TokenResult | null> {
  const headers: Record<string, string> = {
    'Client-ID': TWITCH_CLIENT_ID,
    'Content-Type': 'application/json',
  };
  if (oauthToken) {
    // Twitch honours Turbo / channel subscriptions from this header: the
    // returned playback token then produces an ad-free HLS stream.
    headers.Authorization = `OAuth ${oauthToken}`;
  }

  const response = await fetchFn('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers,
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
  if (!response.ok) return null;
  const data = (await response.json()) as {
    data?: { streamPlaybackAccessToken?: TokenResult | null };
  };
  const token = data.data?.streamPlaybackAccessToken;
  if (!token?.signature || !token.value) return null;
  return token;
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
