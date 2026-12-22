const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

const USER_ID_QUERY = 'query($login: String!) { user(login: $login) { id } }';

interface SevenTvFile {
  name: string;
  format?: string;
}

interface SevenTvEmote {
  id?: string;
  name: string;
  data?: {
    host?: {
      url?: string;
      files?: SevenTvFile[];
    };
  };
}

interface SevenTvSet {
  emotes?: SevenTvEmote[];
}

function pickEmoteUrl(emote: SevenTvEmote): string {
  const host = emote.data?.host;
  const files = host?.files ?? [];
  const preferred =
    files.find((f) => f.name === '2x.webp') ??
    files.find((f) => f.name === '1x.webp') ??
    files.find((f) => f.name === '2x.avif') ??
    files.find((f) => f.name === '1x.avif') ??
    files.find((f) => f.name.endsWith('.gif')) ??
    files[0];
  if (host?.url && preferred) {
    const base = host.url.startsWith('//') ? `https:${host.url}` : host.url;
    return `${base.replace(/\/$/, '')}/${preferred.name}`;
  }
  return `https://cdn.7tv.app/emote/${encodeURIComponent(emote.id ?? emote.name)}/2x.webp`;
}

function addEmotes(map: Map<string, string>, set: SevenTvSet | null | undefined): void {
  for (const emote of set?.emotes ?? []) {
    if (emote?.name) map.set(emote.name, pickEmoteUrl(emote));
  }
}

/**
 * Loads global + channel 7TV emotes for IRC-based tabless recording. Failures
 * are tolerated: chat still works with Twitch native emotes and plain text.
 */
export async function fetch7tvEmotes(
  channel: string,
  fetchFn: typeof fetch = fetch,
): Promise<Map<string, string>> {
  const login = channel.trim().toLowerCase();
  const emotes = new Map<string, string>();

  const fetchJson = async <T>(url: string): Promise<T | null> => {
    try {
      const res = await fetchFn(url);
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  };

  let channelId: string | null = null;
  try {
    const res = await fetchFn('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Client-ID': TWITCH_CLIENT_ID, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: USER_ID_QUERY, variables: { login } }),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: { user?: { id?: string } | null } };
      channelId = json.data?.user?.id ?? null;
    }
  } catch {
    channelId = null;
  }

  const [globalSet, channelSet] = await Promise.all([
    fetchJson<SevenTvSet>('https://7tv.io/v3/emote-sets/global'),
    channelId
      ? fetchJson<{ emote_set?: SevenTvSet | null }>(`https://7tv.io/v3/users/twitch/${channelId}`)
      : Promise.resolve(null),
  ]);

  addEmotes(emotes, globalSet);
  addEmotes(emotes, channelSet?.emote_set);
  return emotes;
}
