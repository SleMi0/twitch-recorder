const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
import { fetchWithTimeout } from '../shared/fetchTimeout';

const USER_ID_QUERY = 'query($login: String!) { user(login: $login) { id } }';

interface SevenTvFile {
  name: string;
  format?: string;
  frame_count?: number;
}

interface SevenTvEmote {
  id?: string;
  name: string;
  data?: {
    animated?: boolean;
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
  const animated =
    emote.data?.animated === true ||
    files.some((f) => f.name.toLowerCase().endsWith('.gif') && (f.frame_count ?? 0) > 1);
  const gif = animated
    ? files.find((f) => f.name === '2x.gif') ??
      files.find((f) => f.name === '3x.gif') ??
      files.find((f) => f.name === '1x.gif') ??
      files.find((f) => f.name === '4x.gif') ??
      files.find((f) => f.name.toLowerCase().endsWith('.gif'))
    : undefined;
  const preferred =
    gif ??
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

/**
 * Derives the GIF variant of a 7TV emote image URL (used for emote images
 * injected into Twitch chat by the 7TV browser extension). Static 7TV emotes
 * have no GIF; callers keep the original URL as a fallback.
 */
export function sevenTvAnimatedGifUrl(src: string): string | undefined {
  try {
    const url = new URL(src);
    const host = url.hostname.toLowerCase();
    if (host !== '7tv.app' && !host.endsWith('.7tv.app')) return undefined;
    const match = url.pathname.match(/^(\/emote\/[^/]+\/)([1-4])x\.(?:webp|avif|png)$/i);
    if (!match) return undefined;
    url.pathname = `${match[1]}${match[2]}x.gif`;
    return url.toString();
  } catch {
    return undefined;
  }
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
  timeoutMs = 5000,
): Promise<Map<string, string>> {
  const login = channel.trim().toLowerCase();
  const emotes = new Map<string, string>();

  const fetchJson = async <T>(url: string): Promise<T | null> => {
    try {
      const res = await fetchWithTimeout(fetchFn, url, {}, timeoutMs);
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  };

  let channelId: string | null = null;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      'https://gql.twitch.tv/gql',
      {
        method: 'POST',
        headers: { 'Client-ID': TWITCH_CLIENT_ID, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: USER_ID_QUERY, variables: { login } }),
      },
      timeoutMs,
    );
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
