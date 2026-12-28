import { describe, expect, it, vi } from 'vitest';
import { mapSevenTvStyle, SevenTvCosmeticsService } from '../src/chat/cosmetics';

const dangerStyle = {
  activeBadge: {
    name: 'NNYS 2024',
    images: [
      { url: 'https://cdn.7tv.app/badge/x/1x.webp' },
      { url: 'https://cdn.7tv.app/badge/x/2x.webp' },
      { url: 'https://cdn.7tv.app/badge/x/2x.png' },
    ],
  },
  activePaint: {
    name: 'Elder Dragon',
    data: {
      shadows: [{ color: { hex: '#99FF7AFF' }, offsetX: 0, offsetY: 0, blur: 0.1 }],
      layers: [
        {
          opacity: 1,
          ty: {
            __typename: 'PaintLayerTypeRadialGradient',
            shape: 'CIRCLE',
            repeating: false,
            stops: [
              { at: 0.2, color: { hex: '#FFF5F5FF' } },
              { at: 1, color: { hex: '#33FFC2FF' } },
            ],
          },
        },
      ],
    },
  },
};

describe('mapSevenTvStyle', () => {
  it('maps radial paint, shadows and prefers 2x webp badge', () => {
    const style = mapSevenTvStyle(dangerStyle);
    expect(style?.badge).toEqual({ alt: 'NNYS 2024', url: 'https://cdn.7tv.app/badge/x/2x.webp' });
    expect(style?.paint).toEqual({
      layers: [
        {
          type: 'radial-gradient',
          shape: 'CIRCLE',
          repeating: false,
          stops: [
            { at: 0.2, color: '#FFF5F5FF' },
            { at: 1, color: '#33FFC2FF' },
          ],
          opacity: 1,
        },
      ],
      shadows: [{ color: '#99FF7AFF', offsetX: 0, offsetY: 0, blur: 0.1 }],
    });
  });

  it('maps solid, linear gradient and image layers', () => {
    const style = mapSevenTvStyle({
      activePaint: {
        data: {
          shadows: [],
          layers: [
            { opacity: 0.5, ty: { __typename: 'PaintLayerTypeSingleColor', color: { hex: '#112233' } } },
            {
              opacity: 1,
              ty: {
                __typename: 'PaintLayerTypeLinearGradient',
                angle: 45,
                repeating: true,
                stops: [{ at: 0, color: { hex: '#000' } }, { at: 1, color: { hex: '#fff' } }],
              },
            },
            { opacity: 1, ty: { __typename: 'PaintLayerTypeImage', images: [{ url: 'https://cdn.7tv.app/paint/p/1x.webp' }] } },
          ],
        },
      },
    });
    expect(style?.paint?.layers.map((l) => l.type)).toEqual(['solid', 'linear-gradient', 'image']);
    expect(style?.paint?.layers[0]).toMatchObject({ color: '#112233', opacity: 0.5 });
    expect(style?.paint?.layers[2]).toMatchObject({ images: ['https://cdn.7tv.app/paint/p/1x.webp'] });
    expect(style?.badge).toBeNull();
  });

  it('selects static fallbacks and animated GIF variants plus all shadows', () => {
    const style = mapSevenTvStyle({
      activeBadge: {
        name: 'Animated',
        images: [
          { url: 'https://cdn.7tv.app/badge/a/2x_static.webp', frameCount: 1, mime: 'image/webp', scale: 2 },
          { url: 'https://cdn.7tv.app/badge/a/2x.webp', frameCount: 12, mime: 'image/webp', scale: 2 },
          { url: 'https://cdn.7tv.app/badge/a/2x.gif', frameCount: 12, mime: 'image/gif', scale: 2 },
        ],
      },
      activePaint: {
        name: 'Doppler',
        data: {
          shadows: [
            { color: { hex: '#39D21EFF' }, offsetX: 0, offsetY: 0, blur: 0.1 },
            { color: { hex: '#005557FF' }, offsetX: 1, offsetY: 1, blur: 0.1 },
          ],
          layers: [
            {
              opacity: 1,
              ty: {
                __typename: 'PaintLayerTypeImage',
                images: [
                  { url: 'https://cdn.7tv.app/paint/p/1x_static.webp', frameCount: 1, mime: 'image/webp', scale: 1 },
                  { url: 'https://cdn.7tv.app/paint/p/1x.webp', frameCount: 125, mime: 'image/webp', scale: 1 },
                  { url: 'https://cdn.7tv.app/paint/p/1x.gif', frameCount: 125, mime: 'image/gif', scale: 1 },
                  { url: 'https://cdn.7tv.app/paint/p/2x.gif', frameCount: 125, mime: 'image/gif', scale: 2 },
                ],
              },
            },
          ],
        },
      },
    });
    expect(style?.badge).toEqual({
      alt: 'Animated',
      url: 'https://cdn.7tv.app/badge/a/2x_static.webp',
      animatedUrl: 'https://cdn.7tv.app/badge/a/2x.gif',
    });
    expect(style?.paint?.shadows).toEqual([
      { color: '#39D21EFF', offsetX: 0, offsetY: 0, blur: 0.1 },
      { color: '#005557FF', offsetX: 1, offsetY: 1, blur: 0.1 },
    ]);
    expect(style?.paint?.layers[0]).toEqual({
      type: 'image',
      images: ['https://cdn.7tv.app/paint/p/1x_static.webp'],
      animated: 'https://cdn.7tv.app/paint/p/1x.gif',
      opacity: 1,
    });
  });

  it('returns null when there are no usable cosmetics', () => {
    expect(mapSevenTvStyle(null)).toBeNull();
    expect(mapSevenTvStyle({})).toBeNull();
  });
});

describe('SevenTvCosmeticsService', () => {
  const stylePayload = {
    data: {
      users: {
        user: {
          style: {
            activeBadge: null,
            activePaint: {
              data: { shadows: [], layers: [{ opacity: 1, ty: { __typename: 'PaintLayerTypeSingleColor', color: { hex: '#ff0000' } } }] },
            },
          },
        },
      },
    },
  };

  it('resolves style via v3 user lookup + v4 GraphQL and caches/dedupes', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://7tv.io/v3/users/twitch/42') {
        return new Response(JSON.stringify({ user: { id: '7tv-user', style: { paint_id: 'p1' } } }), { status: 200 });
      }
      if (url === 'https://7tv.io/v4/gql') {
        return new Response(JSON.stringify(stylePayload), { status: 200 });
      }
      return new Response('no', { status: 404 });
    });
    const service = new SevenTvCosmeticsService(fetchMock as unknown as typeof fetch, 2);
    const [a, b] = await Promise.all([service.lookup('42'), service.lookup('42')]);
    expect(a).toEqual({ paint: { layers: [{ type: 'solid', color: '#ff0000', opacity: 1 }], shadows: [] }, badge: null });
    expect(b).toBe(a);
    await service.lookup('42');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('resolves Twitch login -> id via GQL and caches the login lookup', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === 'https://gql.twitch.tv/gql') {
        return new Response(JSON.stringify({ data: { user: { id: '42' } } }), { status: 200 });
      }
      if (url === 'https://7tv.io/v3/users/twitch/42') {
        return new Response(JSON.stringify({ user: { id: '7tv-user', style: { paint_id: 'p1' } } }), { status: 200 });
      }
      if (url === 'https://7tv.io/v4/gql') {
        return new Response(JSON.stringify(stylePayload), { status: 200 });
      }
      return new Response('no', { status: 404 });
    });
    const service = new SevenTvCosmeticsService(fetchMock as unknown as typeof fetch, 2);
    const [a, b] = await Promise.all([service.lookupByLogin('Alice'), service.lookupByLogin('alice')]);
    expect(a?.paint?.layers[0]).toMatchObject({ color: '#ff0000' });
    expect(b).toBe(a);
    await service.lookupByLogin('ALICE');
    // one GQL login query, one 7TV v3 user query, one v4 style query; then cached
    expect(calls.filter((u) => u === 'https://gql.twitch.tv/gql')).toHaveLength(1);
    expect(calls.filter((u) => u === 'https://7tv.io/v3/users/twitch/42')).toHaveLength(1);
    expect(calls.filter((u) => u === 'https://7tv.io/v4/gql')).toHaveLength(1);
    // the numeric id style is shared with lookup()
    expect(await service.lookup('42')).toBe(a);
  });

  it('skips GraphQL when the 7TV user has no cosmetics and caches failures', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/v3/users/twitch/1')) {
        return new Response(JSON.stringify({ user: { id: 'u1', style: {} } }), { status: 200 });
      }
      throw new Error('offline');
    });
    const service = new SevenTvCosmeticsService(fetchMock as unknown as typeof fetch, 2);
    expect(await service.lookup('1')).toBeNull();
    expect(await service.lookup('1')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await service.lookup('2')).toBeNull();
  });

  it('limits concurrent lookups', async () => {
    let active = 0;
    let maxActive = 0;
    const fetchMock = vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return new Response('no', { status: 404 });
    });
    const service = new SevenTvCosmeticsService(fetchMock as unknown as typeof fetch, 1);
    await Promise.all([service.lookup('a'), service.lookup('b'), service.lookup('c')]);
    expect(maxActive).toBe(1);
  });

  it('retries transient failures instead of caching them forever', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/v3/users/twitch/7')) {
        calls++;
        if (calls === 1) throw new Error('offline');
        return new Response(JSON.stringify({ user: { id: 'u7', style: {} } }), { status: 200 });
      }
      return new Response('no', { status: 404 });
    });
    const service = new SevenTvCosmeticsService(fetchMock as unknown as typeof fetch, 2, 10);
    expect(await service.lookup('7')).toBeNull();
    expect(await service.lookup('7')).toBeNull();
    expect(calls).toBe(2);
  });

  it('bounds the style cache with LRU-style eviction', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const m = /\/v3\/users\/twitch\/([^/]+)$/.exec(url);
      if (m) calls.push(m[1]);
      return new Response(JSON.stringify({ user: { id: 'u', style: {} } }), { status: 200 });
    });
    const service = new SevenTvCosmeticsService(fetchMock as unknown as typeof fetch, 2, 1);
    await service.lookup('1');
    await service.lookup('2');
    await service.lookup('1');
    expect(calls).toEqual(['1', '2', '1']);
  });
});
