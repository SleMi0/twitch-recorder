import { describe, expect, it, vi } from 'vitest';
import type { OverlayConfig } from '../src/overlay/config';
import type { OverlayBlock } from '../src/overlay/layout';
import { panelDimensions } from '../src/overlay/placement';
import { drawOverlay, overlayHasAnimatedAssets } from '../src/overlay/renderer';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 10, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 4,
};

function fakeCtx(opts: { roundRect?: boolean } = {}) {
  const gradients: Array<{ args: number[]; stops: Array<[number, string]> }> = [];
  const ops: Array<{
    op: string;
    style?: unknown;
    args?: unknown[];
    shadow?: { color: unknown; blur: number; offsetX: number; offsetY: number };
  }> = [];
  const ctx: any = {
    canvas: { width: 400, height: 300 },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: '',
    textBaseline: 'top',
    textAlign: 'left',
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    fill: vi.fn(() => ops.push({ op: 'fill', style: ctx.fillStyle })),
    stroke: vi.fn(() => ops.push({ op: 'stroke', style: ctx.strokeStyle, args: [ctx.lineWidth] })),
    fillRect: vi.fn((...args: unknown[]) => ops.push({ op: 'fillRect', style: ctx.fillStyle, args })),
    strokeRect: vi.fn((...args: unknown[]) => ops.push({ op: 'strokeRect', style: ctx.strokeStyle, args })),
    drawImage: vi.fn(),
    strokeText: vi.fn(),
    fillText: vi.fn((...args: unknown[]) =>
      ops.push({
        op: 'fillText',
        style: ctx.fillStyle,
        args,
        shadow: {
          color: ctx.shadowColor,
          blur: ctx.shadowBlur,
          offsetX: ctx.shadowOffsetX,
          offsetY: ctx.shadowOffsetY,
        },
      }),
    ),
    measureText: vi.fn((text: string) => ({ width: text.length * 10 })),
    createLinearGradient: vi.fn((...args: number[]) => {
      const gradient = {
        args,
        stops: [] as Array<[number, string]>,
        addColorStop: vi.fn((at: number, color: string) => gradient.stops.push([at, color])),
      };
      gradients.push(gradient);
      return gradient;
    }),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createPattern: vi.fn(() => ({ setTransform: vi.fn() })),
  };
  if (opts.roundRect !== false) ctx.roundRect = vi.fn();
  return { ctx, gradients, ops };
}

describe('drawOverlay', () => {
  it('paints a gradient glass panel with border and accent line at fixed geometry', () => {
    const { width, height } = panelDimensions(cfg);
    const expectedX = 400 - cfg.marginRight - width;
    const expectedY = 300 - cfg.marginBottom - height;
    const radius = Math.min(18, Math.max(6, Math.round(cfg.fontSize * 0.62)));
    const { ctx, gradients, ops } = fakeCtx();

    drawOverlay(ctx as any, cfg, [], () => null, 400, 300, true);
    expect(ctx.roundRect).toHaveBeenCalledWith(expectedX, expectedY, width, height, [radius, 0, 0, radius]);
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);

    // Vertical dark gradient for the panel background, then the accent gradient.
    expect(gradients).toHaveLength(2);
    expect(gradients[0].args).toEqual([expectedX, expectedY, expectedX, expectedY + height]);
    expect(gradients[0].stops.map((s) => s[1])).toEqual([
      'rgba(16, 15, 28, 0.30)',
      'rgba(10, 10, 18, 0.43)',
      'rgba(6, 7, 13, 0.52)',
    ]);
    expect(ops.find((o) => o.op === 'fill')?.style).toBe(gradients[0]);
    expect(ops.find((o) => o.op === 'stroke')).toMatchObject({
      style: 'rgba(255, 255, 255, 0.12)',
      args: [1],
    });

    const accentPad = Math.round(cfg.padding * 0.75);
    const accentX = expectedX + accentPad;
    const accentW = width - accentPad * 2;
    const accentH = Math.max(2, Math.round(cfg.fontSize * 0.075));
    const accent = ops.find((o) => o.op === 'fillRect');
    expect(accent).toMatchObject({
      style: gradients[1],
      args: [accentX, expectedY + 1, accentW, accentH],
    });
    expect(gradients[1].stops.map((s) => s[1])).toEqual([
      'rgba(145, 70, 255, 0.95)',
      'rgba(255, 92, 154, 0.55)',
      'rgba(255, 92, 154, 0)',
    ]);
    expect(gradients[1].args).toEqual([accentX, 0, accentX + accentW, 0]);
  });

  it('keeps the panel geometry independent of messages', () => {
    const { width, height } = panelDimensions(cfg);
    const expectedX = 400 - cfg.marginRight - width;
    const expectedY = 300 - cfg.marginBottom - height;
    const blocks: OverlayBlock[] = [{
      id: 'b', width: 20, opacity: 1,
      lines: [{ width: 10, height: 14, tokens: [{ type: 'text', text: 'hi', color: '#fff' }] }],
    }];
    const { ctx } = fakeCtx();
    drawOverlay(ctx as any, cfg, blocks, () => null, 400, 300);
    expect(ctx.roundRect).toHaveBeenCalledWith(expectedX, expectedY, width, height, expect.any(Array));
  });

  it('places the same fixed panel in the chosen corner', () => {
    const { width, height } = panelDimensions(cfg);
    const radius = Math.min(18, Math.max(6, Math.round(cfg.fontSize * 0.62)));
    const left = fakeCtx();
    drawOverlay(left.ctx as any, cfg, [], () => null, 400, 300, true, 'top-left');
    expect(left.ctx.roundRect).toHaveBeenCalledWith(cfg.marginRight, cfg.marginBottom, width, height, [0, radius, radius, 0]);
    const right = fakeCtx();
    drawOverlay(right.ctx as any, cfg, [], () => null, 400, 300, true, 'top-right');
    expect(right.ctx.roundRect).toHaveBeenCalledWith(400 - cfg.marginRight - width, cfg.marginBottom, width, height, [radius, 0, 0, radius]);
  });

  it('falls back to square fills when roundRect is unavailable', () => {
    const { width, height } = panelDimensions(cfg);
    const expectedX = 400 - cfg.marginRight - width;
    const expectedY = 300 - cfg.marginBottom - height;
    const { ctx } = fakeCtx({ roundRect: false });
    drawOverlay(ctx as any, cfg, [], () => null, 400, 300, true);
    expect(ctx.fillRect).toHaveBeenCalledWith(expectedX, expectedY, width, height);
    expect(ctx.strokeRect).toHaveBeenCalledWith(expectedX + 0.5, expectedY + 0.5, width - 1, height - 1);
  });

  it('paints nick gradients with shadows and draws badge images smaller than emote squares', () => {
    const { ctx, gradients, ops } = fakeCtx();
    const bitmap = { width: 32 } as unknown as ImageBitmap;
    const blocks: OverlayBlock[] = [{
      id: 'p1',
      width: 200,
      opacity: 1,
      lines: [{
        width: 150,
        height: 14,
        tokens: [
          { type: 'emote', alt: 'Mod', src: 'https://cdn/mod/2', badge: true },
          {
            type: 'text',
            text: 'Alice',
            color: '#fff',
            paint: {
              layers: [{ type: 'linear-gradient', angle: 90, repeating: false, stops: [{ at: 0, color: '#f00' }, { at: 1, color: '#00f' }], opacity: 1 }],
              shadows: [{ color: '#0f0', offsetX: 0, offsetY: 0, blur: 0.2 }],
            },
          },
          { type: 'text', text: ': ', color: '#9aa3b8' },
          { type: 'text', text: 'hi', color: '#ffffff' },
        ],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, (src) => (src.includes('mod') ? bitmap : null), 400, 300);
    expect(ctx.createLinearGradient).toHaveBeenCalledTimes(3);
    expect(ctx.save).toHaveBeenCalled();
    expect(ctx.restore).toHaveBeenCalled();
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, expect.any(Number), expect.any(Number), 9, 9);
    const fills = ops.filter((o) => o.op === 'fillText');
    const authorPaint = fills.find((o) => o.args?.[0] === 'Alice' && o.style === gradients[2]);
    expect(authorPaint).toBeTruthy();
    expect(fills.some((o) => o.args?.[0] === 'Alice' && o.style === '#0f0')).toBe(true);
    const colon = fills.find((o) => o.args?.[0] === ': ');
    expect(colon?.style).toBe('#9aa3b8');
    expect(fills.map((o) => o.args?.[0])).toContain('hi');
  });

  it('draws every 7TV paint shadow before the paint layers', () => {
    const { ctx, ops } = fakeCtx();
    const blocks: OverlayBlock[] = [{
      id: 's1',
      width: 200,
      opacity: 1,
      lines: [{
        width: 100,
        height: 14,
        tokens: [{
          type: 'text',
          text: 'Alice',
          color: '#fff',
          paint: {
            layers: [{ type: 'solid', color: '#112233' }],
            shadows: [
              { color: '#ff0000', offsetX: 0, offsetY: 0, blur: 0.1 },
              { color: '#00ff00', offsetX: 1, offsetY: 1, blur: 0.2 },
            ],
          },
        }],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, () => null, 400, 300);
    const alice = ops.filter((o) => o.op === 'fillText' && o.args?.[0] === 'Alice');
    expect(alice.map((o) => o.style)).toEqual(['#ff0000', '#00ff00', '#112233']);
    // 7TV shadow offsets/blur are CSS pixels (scale 1:1), not multiples of fontSize.
    expect(alice[0].shadow).toMatchObject({ blur: 0.1, offsetX: 0, offsetY: 0 });
    expect(alice[1].shadow).toMatchObject({ blur: 0.2, offsetX: 1, offsetY: 1 });
  });

  it('stretches 7TV image paint layers across the whole token box', () => {
    const { ctx, gradients } = fakeCtx();
    const bitmap = { width: 20, height: 10 } as unknown as ImageBitmap;
    const pattern = { setTransform: vi.fn() };
    ctx.createPattern.mockReturnValue(pattern);
    const blocks: OverlayBlock[] = [{
      id: 'img',
      width: 200,
      opacity: 1,
      lines: [{
        width: 150,
        height: 14,
        tokens: [{
          type: 'text',
          text: 'Nick',
          color: '#fff',
          paint: {
            layers: [{ type: 'image', images: ['https://cdn.7tv.app/paint/p/1x_static.webp'], opacity: 1 }],
            shadows: [],
          },
        }],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, (src) => (src.includes('paint') ? bitmap : null), 400, 300);
    expect(pattern.setTransform).toHaveBeenCalledTimes(1);
    const matrix = pattern.setTransform.mock.calls[0][0];
    expect(matrix).toMatchObject({ a: 2, b: 0, c: 0, d: 1 }); // 40px text width / 20px image, 10px height
    expect(typeof matrix.e).toBe('number');
    expect(typeof matrix.f).toBe('number');
    void gradients;
  });

  it('prefers animated GIF image layers and badges, falling back to static images', () => {
    const { ctx } = fakeCtx();
    const staticBmp = { id: 'static' } as unknown as ImageBitmap;
    const animBmp = { id: 'anim' } as unknown as ImageBitmap;
    const blocks: OverlayBlock[] = [{
      id: 'anim',
      width: 200,
      opacity: 1,
      lines: [{
        width: 150,
        height: 14,
        tokens: [
          {
            type: 'emote',
            alt: 'B',
            src: 'https://cdn/static.webp',
            badge: true,
            animatedSrc: 'https://cdn/anim.gif',
          },
          {
            type: 'text',
            text: 'Nick',
            color: '#fff',
            paint: {
              layers: [{ type: 'image', images: ['https://cdn/static.webp'], animated: 'https://cdn/anim.gif', opacity: 1 }],
              shadows: [],
            },
          },
        ],
      }],
    }];
    const lookup = (src: string) => (src.includes('anim.gif') ? animBmp : src.includes('static') ? staticBmp : null);
    drawOverlay(ctx as any, cfg, blocks, lookup, 400, 300);
    expect(ctx.drawImage).toHaveBeenCalledWith(animBmp, expect.any(Number), expect.any(Number), 9, 9);
    expect(ctx.createPattern).toHaveBeenCalledWith(animBmp, 'repeat');

    const fallback = fakeCtx();
    drawOverlay(fallback.ctx as any, cfg, blocks, (src) => (src.includes('anim.gif') ? null : staticBmp), 400, 300);
    expect(fallback.ctx.drawImage).toHaveBeenCalledWith(staticBmp, expect.any(Number), expect.any(Number), 9, 9);
    expect(fallback.ctx.createPattern).toHaveBeenCalledWith(staticBmp, 'repeat');
  });

  it('highlights a first-message block with an amber background and inner accent bar', () => {
    const { ctx, ops } = fakeCtx();
    const blocks: OverlayBlock[] = [{
      id: 'first',
      width: 200,
      opacity: 1,
      firstMessage: true,
      lines: [{
        width: 100,
        height: 14,
        tokens: [{ type: 'text', text: 'привет', color: '#fff' }],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, () => null, 400, 300);
    expect(ops.some((o) => o.op === 'fill' && o.style === 'rgba(255, 190, 92, 0.16)')).toBe(true);
    expect(ops.some((o) => o.op === 'stroke' && o.style === 'rgba(255, 202, 112, 0.34)')).toBe(true);
    expect(ops.some((o) => o.op === 'fill' && o.style === 'rgba(255, 196, 84, 0.95)')).toBe(true);

    const plain = fakeCtx();
    drawOverlay(plain.ctx as any, cfg, [{ ...blocks[0], firstMessage: false }], () => null, 400, 300);
    expect(plain.ops.some((o) => o.op === 'fill' && o.style === 'rgba(255, 190, 92, 0.16)')).toBe(false);
    expect(plain.ops.some((o) => o.style === 'rgba(255, 196, 84, 0.95)')).toBe(false);
  });

  it('draws 7TV emotes larger than native ones while keeping badges compact', () => {
    const { ctx } = fakeCtx();
    const bitmap = { width: 64, height: 64 } as unknown as ImageBitmap;
    const blocks: OverlayBlock[] = [{
      id: 'e1',
      width: 200,
      opacity: 1,
      lines: [{
        width: 150,
        height: 14,
        tokens: [
          { type: 'text', text: 'a', color: '#fff' },
          { type: 'emote', alt: 'KEKW', src: 'https://cdn.7tv.app/emote/k1/2x.webp' },
          { type: 'emote', alt: 'Kappa', src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' },
          { type: 'emote', alt: 'Mod', src: 'https://cdn.7tv.app/badge/b/2x_static.webp', badge: true },
        ],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, () => bitmap, 400, 300);
    const sizes = ctx.drawImage.mock.calls.map((call: any[]) => call[3]);
    // 7TV emote: round(10 * 1.8) = 18; native: round(10 * 1.35) = 14; badge: round(10 * 0.92) = 9
    expect(sizes).toEqual([18, 14, 9]);
  });

  it('centers text and emotes inside taller lines that contain big emotes', () => {
    const { ctx } = fakeCtx();
    const bitmap = { width: 64, height: 64 } as unknown as ImageBitmap;
    const blocks: OverlayBlock[] = [{
      id: 'tall',
      width: 200,
      opacity: 1,
      lines: [{
        width: 150,
        height: 24,
        tokens: [
          { type: 'text', text: 'hi', color: '#fff' },
          { type: 'emote', alt: 'KEKW', src: 'https://cdn.7tv.app/emote/k1/2x.webp' },
        ],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, () => bitmap, 400, 300);
    const innerPad = Math.max(2, Math.round(cfg.padding * 0.5));
    const gap = Math.max(2, Math.round(cfg.fontSize * 0.26));
    const panelHeight = cfg.maxLines * cfg.lineHeight + (cfg.maxLines - 1) * gap + innerPad * 2;
    const lineY = 300 - cfg.marginBottom - panelHeight + panelHeight - innerPad - 24;
    const textCall = ctx.fillText.mock.calls.find((c: any[]) => c[0] === 'hi');
    expect(textCall?.[2]).toBe(lineY + Math.round((24 - cfg.fontSize) / 2));
    const emoteCall = ctx.drawImage.mock.calls[0];
    expect(emoteCall[2]).toBe(lineY + Math.round((24 - 18) / 2));
  });

  it('detects blocks that contain animated 7TV paints or badges', () => {
    const plain: OverlayBlock = {
      id: 'p', width: 100, opacity: 1,
      lines: [{ width: 50, height: 14, tokens: [{ type: 'text', text: 'x', color: '#fff' }] }],
    };
    expect(overlayHasAnimatedAssets([plain])).toBe(false);
    const animatedBadge: OverlayBlock = {
      id: 'b', width: 100, opacity: 1,
      lines: [{
        width: 50,
        height: 14,
        tokens: [{ type: 'emote', alt: 'B', src: 's.webp', badge: true, animatedSrc: 'a.gif' }],
      }],
    };
    expect(overlayHasAnimatedAssets([animatedBadge])).toBe(true);
    const animatedEmote: OverlayBlock = {
      id: 'e', width: 100, opacity: 1,
      lines: [{
        width: 50,
        height: 14,
        tokens: [{ type: 'emote', alt: 'SteerR', src: 'https://cdn.7tv.app/emote/x/2x.gif' }],
      }],
    };
    expect(overlayHasAnimatedAssets([animatedEmote])).toBe(true);
    const animatedPaint: OverlayBlock = {
      id: 'p', width: 100, opacity: 1,
      lines: [{
        width: 50,
        height: 14,
        tokens: [{
          type: 'text',
          text: 'x',
          color: '#fff',
          paint: { layers: [{ type: 'image', images: ['s.webp'], animated: 'a.gif', opacity: 1 }], shadows: [] },
        }],
      }],
    };
    expect(overlayHasAnimatedAssets([animatedPaint])).toBe(true);
  });

  it('caches token widths across frames for the same block objects', () => {
    const { ctx } = fakeCtx();
    const blocks: OverlayBlock[] = [{
      id: 'b1',
      width: 120,
      opacity: 1,
      lines: [{
        width: 100,
        height: 14,
        tokens: [
          { type: 'text', text: 'hello', color: '#ffffff' },
          { type: 'emote', alt: 'K', src: 'https://x/k' },
        ],
      }],
    }];
    const getEmote = () => null;

    drawOverlay(ctx as any, cfg, blocks, getEmote, 400, 300);
    const firstMeasureCalls = ctx.measureText.mock.calls.length;
    expect(firstMeasureCalls).toBeGreaterThan(0);
    expect(ctx.fillText).toHaveBeenCalledWith('hello', expect.any(Number), expect.any(Number));
    expect(ctx.fillText).toHaveBeenCalledWith('K', expect.any(Number), expect.any(Number));

    drawOverlay(ctx as any, cfg, blocks, getEmote, 400, 300);
    expect(ctx.measureText.mock.calls.length).toBe(firstMeasureCalls);
    expect(ctx.fillText).toHaveBeenCalledTimes(4);
  });
});
