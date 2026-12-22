import { describe, expect, it, vi } from 'vitest';
import { fetchTwitchBadges, resolveBadge } from '../src/chat/twitchBadges';

describe('fetchTwitchBadges', () => {
  it('loads global and channel badges and resolves exact and fallback versions', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const batch = JSON.parse(String(init?.body));
      expect(batch).toHaveLength(2);
      expect((init?.headers as Record<string, string>)['Client-ID']).toBeTruthy();
      return new Response(
        JSON.stringify([
          {
            data: {
              badges: [
                { setID: 'moderator', version: '1', title: 'Moderator', image1x: 'https://cdn/mod/1', image2x: 'https://cdn/mod/2' },
                { setID: 'vip', version: '1', title: 'VIP', image1x: 'https://cdn/vip/1' },
              ],
            },
          },
          {
            data: {
              user: {
                broadcastBadges: [
                  { setID: 'subscriber', version: '12', title: 'Sub', image1x: 'https://cdn/sub/1' },
                ],
              },
            },
          },
        ]),
        { status: 200 },
      );
    });
    const map = await fetchTwitchBadges('Dangerlyoha', fetchMock as unknown as typeof fetch);
    expect(resolveBadge(map, 'moderator', '1')).toEqual({ alt: 'Moderator', url: 'https://cdn/mod/1'.replace('/1', '/2') });
    expect(resolveBadge(map, 'subscriber', '12')).toEqual({ alt: 'Sub', url: 'https://cdn/sub/1' });
    expect(resolveBadge(map, 'subscriber', '0')).toEqual({ alt: 'Sub', url: 'https://cdn/sub/1' });
    expect(resolveBadge(map, 'nope', '1')).toBeNull();
  });

  it('returns an empty map on HTTP or network failures', async () => {
    const http = vi.fn(async () => new Response('no', { status: 500 }));
    expect((await fetchTwitchBadges('x', http as unknown as typeof fetch)).size).toBe(0);
    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    expect((await fetchTwitchBadges('x', failing as unknown as typeof fetch)).size).toBe(0);
  });
});
