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
});
