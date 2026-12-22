import { describe, expect, it } from 'vitest';
import type { OverlayConfig } from '../src/overlay/config';
import {
  computeCornerScores,
  panelDimensions,
  panelRect,
  PlacementPicker,
  type ChatPlacement,
  type LumaFrame,
} from '../src/overlay/placement';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 0, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 10,
};

function frame(width: number, height: number, fill = 50): LumaFrame {
  return { width, height, luma: new Float32Array(width * height).fill(fill) };
}

function makeBusy(f: LumaFrame, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      f.luma[y * f.width + x] = (x + y) % 2 === 0 ? 0 : 255;
    }
  }
}

describe('panelRect', () => {
  it('anchors the panel flush to the chosen side (no right gap)', () => {
    const dims = panelDimensions(cfg);
    const bottomRight = panelRect(cfg, 'bottom-right', 400, 300);
    expect(bottomRight).toEqual({ x: 400 - dims.width, y: 300 - cfg.marginBottom - dims.height, ...dims });
    const topLeft = panelRect(cfg, 'top-left', 400, 300);
    expect(topLeft).toEqual({ x: cfg.marginRight, y: cfg.marginBottom, ...dims });
    const topRight = panelRect(cfg, 'top-right', 400, 300);
    expect(topRight.x).toBe(400 - dims.width);
    expect(topRight.y).toBe(cfg.marginBottom);
    const bottomLeft = panelRect(cfg, 'bottom-left', 400, 300);
    expect(bottomLeft.x).toBe(0);
    expect(bottomLeft.y).toBe(300 - cfg.marginBottom - dims.height);
  });
});

describe('computeCornerScores', () => {
  it('scores busy patterned areas higher than flat areas', () => {
    const f = frame(40, 30, 50);
    makeBusy(f, 20, 18, 40, 30); // busy bottom-right corner
    const scores = computeCornerScores(f, null, 0.5, 0.4);
    expect(scores['bottom-right']).toBeGreaterThan(scores['bottom-left'] * 5);
    expect(scores['bottom-right']).toBeGreaterThan(scores['top-right'] * 5);
    expect(scores['top-left']).toBe(0);
    expect(scores['bottom-left']).toBeLessThan(scores['bottom-right'] / 5);
  });

  it('adds temporal change so moving areas are avoided', () => {
    const prev = frame(40, 30, 50);
    const cur = frame(40, 30, 50);
    for (let y = 18; y < 30; y++) {
      for (let x = 0; x < 20; x++) cur.luma[y * 40 + x] = 255; // bottom-left suddenly bright
    }
    const scores = computeCornerScores(cur, prev, 0.5, 0.4);
    expect(scores['bottom-left']).toBeGreaterThan(0);
    expect(scores['top-left']).toBe(0);
    expect(scores['bottom-right']).toBe(0);
  });
});

describe('PlacementPicker', () => {
  const scores = (br: number, bl: number, tr: number, tl: number): Record<ChatPlacement, number> => ({
    'bottom-right': br,
    'bottom-left': bl,
    'top-right': tr,
    'top-left': tl,
  });

  it('keeps the default bottom-right on a flat frame or ties', () => {
    const picker = new PlacementPicker();
    expect(picker.update(scores(0, 0, 0, 0))).toBe('bottom-right');
    expect(picker.update(scores(0, 0, 0, 0))).toBe('bottom-right');
  });

  it('switches after the better corner wins twice in a row', () => {
    const picker = new PlacementPicker();
    expect(picker.update(scores(10, 2, 8, 9))).toBe('bottom-right');
    expect(picker.update(scores(10, 2, 8, 9))).toBe('bottom-left');
    expect(picker.update(scores(10, 2, 8, 9))).toBe('bottom-left');
  });

  it('ignores small improvements and non-consecutive wins', () => {
    const picker = new PlacementPicker('bottom-right', 0.2, 2);
    expect(picker.update(scores(10, 9, 9.5, 10))).toBe('bottom-right'); // <20% better
    expect(picker.update(scores(10, 5, 6, 10))).toBe('bottom-right'); // first win for bottom-left
    expect(picker.update(scores(10, 9, 5, 10))).toBe('bottom-right'); // different challenger resets streak
    expect(picker.update(scores(10, 9, 5, 10))).toBe('top-right'); // second consecutive win
  });

  it('can reset to the default corner', () => {
    const picker = new PlacementPicker('top-left');
    picker.reset();
    expect(picker.current).toBe('bottom-right');
  });
});
