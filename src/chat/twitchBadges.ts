import type { ChatBadge } from '../shared/types';
import { fetchWithTimeout } from '../shared/fetchTimeout';

const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const GLOBAL_BADGES_HASH = '9db27e18d61ee393ccfdec8c7d90f14f9a11266298c2e5eb808550b77d7bcdf6';
const CHANNEL_BADGES_HASH = '838a7e0b47c09cac05f93ff081a9ff4f876b68f7624f0fc465fe30031e372fc2';

interface RawBadge {
  setID?: string;
  version?: string;
  title?: string;
  image1x?: string;
  image2x?: string;
  image4x?: string;
}

export type BadgeMap = Map<string, ChatBadge>;
export type BadgeResolver = (setId: string, version: string) => ChatBadge | null;

export function resolveBadge(map: BadgeMap, setId: string, version: string): ChatBadge | null {
  return map.get(`${setId}/${version}`) ?? map.get(setId) ?? null;
}

function addBadges(map: BadgeMap, badges: RawBadge[] | undefined): void {
  for (const badge of badges ?? []) {
    if (!badge?.setID) continue;
    const url = badge.image2x || badge.image1x || badge.image4x;
    if (!url) continue;
    const info: ChatBadge = { alt: badge.title || badge.setID, url };
    if (badge.version !== undefined) map.set(`${badge.setID}/${badge.version}`, info);
    if (!map.has(badge.setID)) map.set(badge.setID, info);
  }
}

/**
 * Twitch badge images for a channel via web GQL persisted queries
 * (GlobalBadges + ChatList_Badges). Failures yield an empty map.
 */
export async function fetchTwitchBadges(
  channelLogin: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<BadgeMap> {
  const map: BadgeMap = new Map();
  try {
    const batch = [
      {
        operationName: 'GlobalBadges',
        variables: {},
        extensions: { persistedQuery: { version: 1, sha256Hash: GLOBAL_BADGES_HASH } },
      },
      {
        operationName: 'ChatList_Badges',
        variables: { channelLogin: channelLogin.toLowerCase() },
        extensions: { persistedQuery: { version: 1, sha256Hash: CHANNEL_BADGES_HASH } },
      },
    ];
    const res = await fetchWithTimeout(
      fetchFn,
      'https://gql.twitch.tv/gql',
      {
        method: 'POST',
        headers: { 'Client-ID': TWITCH_CLIENT_ID, 'Content-Type': 'application/json' },
        body: JSON.stringify(batch),
      },
      timeoutMs,
    );
    if (!res.ok) return map;
    const data = (await res.json()) as Array<{
      data?: { badges?: RawBadge[]; user?: { broadcastBadges?: RawBadge[] } | null };
    }>;
    if (!Array.isArray(data)) return map;
    addBadges(map, data[0]?.data?.badges);
    addBadges(map, data[1]?.data?.user?.broadcastBadges);
  } catch {
    // Badges are best-effort; chat still renders without them.
  }
  return map;
}
