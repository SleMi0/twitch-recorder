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
