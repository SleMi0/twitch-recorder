import { describe, expect, it, vi } from 'vitest';
import type { OverlayConfig } from '../src/overlay/config';
import type { OverlayBlock } from '../src/overlay/layout';
import { drawOverlay } from '../src/overlay/renderer';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 10, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 4,
};

function fakeCtx() {
  return {
    canvas: { width: 400, height: 300 },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    textBaseline: 'top',
    textAlign: 'left',
    globalAlpha: 1,
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    strokeText: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 10 })),
  };
}

describe('drawOverlay', () => {
  it('draws one fixed-size panel whose geometry does not depend on messages', () => {
    const expectedWidth = cfg.maxWidth + 2 * cfg.padding;
    const gap = Math.max(2, Math.round(cfg.fontSize * 0.2));
    const innerPad = Math.max(2, Math.round(cfg.padding * 0.5));
    const expectedHeight = cfg.maxLines * cfg.lineHeight + (cfg.maxLines - 1) * gap + innerPad * 2;
    const expectedX = 400 - cfg.marginRight - expectedWidth;
    const expectedY = 300 - cfg.marginBottom - expectedHeight;

    const emptyCtx = fakeCtx();
    drawOverlay(emptyCtx as any, cfg, [], () => null, 400, 300, true);
    expect(emptyCtx.fillRect).toHaveBeenCalledTimes(1);
    expect(emptyCtx.fillRect).toHaveBeenCalledWith(expectedX, expectedY, expectedWidth, expectedHeight);

    const blocks: OverlayBlock[] = [{
      id: 'b', width: 20, opacity: 1,
      lines: [{ width: 10, height: 14, tokens: [{ type: 'text', text: 'hi', color: '#fff' }] }],
    }];
    const oneMsgCtx = fakeCtx();
    drawOverlay(oneMsgCtx as any, cfg, blocks, () => null, 400, 300);
    expect(oneMsgCtx.fillRect).toHaveBeenCalledTimes(1);
    expect(oneMsgCtx.fillRect).toHaveBeenCalledWith(expectedX, expectedY, expectedWidth, expectedHeight);
  });

  it('places the same fixed panel in the chosen corner', () => {
    const ctx = fakeCtx();
    drawOverlay(ctx as any, cfg, [], () => null, 400, 300, true, 'top-left');
    expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).toHaveBeenCalledWith(cfg.marginRight, cfg.marginBottom, cfg.maxWidth + 2 * cfg.padding, expect.any(Number));
    const ctx2 = fakeCtx();
    drawOverlay(ctx2 as any, cfg, [], () => null, 400, 300, true, 'top-right');
    expect(ctx2.fillRect).toHaveBeenCalledWith(400 - cfg.marginRight - (cfg.maxWidth + 2 * cfg.padding), cfg.marginBottom, cfg.maxWidth + 2 * cfg.padding, expect.any(Number));
  });

  it('paints nick gradients with shadows and draws badge images smaller than emote squares', () => {
    const ctx: any = {
      ...fakeCtx(),
      save: vi.fn(),
      restore: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createPattern: vi.fn(() => ({})),
    };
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
            text: 'Alice: ',
            color: '#fff',
            paint: {
              layers: [{ type: 'linear-gradient', angle: 90, repeating: false, stops: [{ at: 0, color: '#f00' }, { at: 1, color: '#00f' }], opacity: 1 }],
              shadows: [{ color: '#0f0', offsetX: 0, offsetY: 0, blur: 0.2 }],
            },
          },
          { type: 'text', text: 'hi', color: '#ffffff' },
        ],
      }],
    }];
    drawOverlay(ctx as any, cfg, blocks, (src) => (src.includes('mod') ? bitmap : null), 400, 300);
    expect(ctx.createLinearGradient).toHaveBeenCalledTimes(1);
    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, expect.any(Number), expect.any(Number), 9, 9);
    const fillCalls = ctx.fillText.mock.calls.map((c: any[]) => c[0]);
    expect(fillCalls).toContain('Alice: ');
    expect(fillCalls).toContain('hi');
  });

  it('caches token widths across frames for the same block objects', () => {
    const ctx = fakeCtx();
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
