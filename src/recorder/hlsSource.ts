const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

const TOKEN_QUERY =
  'query PlaybackAccessToken($login: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { signature value } }';

export interface HlsSource {
  login: string;
  playlistUrl: string;
}

/**
 * Resolves the anonymous live HLS playlist URL for a Twitch channel without an
 * open Twitch tab: GQL PlaybackAccessToken + usher.ttvnw.net.
 */
export async function resolveHlsSource(
  channel: string,
  fetchFn: typeof fetch = fetch,
): Promise<HlsSource> {
  const login = channel.trim().toLowerCase();
  const response = await fetchFn('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: {
      'Client-ID': TWITCH_CLIENT_ID,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: TOKEN_QUERY, variables: { login } }),
  });
  if (!response.ok) {
    throw new Error(`Twitch GQL: HTTP ${response.status}`);
  }
  const data = (await response.json()) as {
    data?: { streamPlaybackAccessToken?: { signature?: string; value?: string } | null };
  };
  const token = data.data?.streamPlaybackAccessToken;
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
