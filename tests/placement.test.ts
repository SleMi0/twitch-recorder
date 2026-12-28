import { describe, expect, it } from 'vitest';
import type { OverlayConfig } from '../src/overlay/config';
import {
  computeCornerAnalysis,
  isChatPlacementMode,
  panelDimensions,
  panelRect,
  PlacementPicker,
  resolveInitialPlacement,
  updateMotionMap,
  type ChatPlacement,
  type CornerAnalysis,
  type LumaFrame,
} from '../src/overlay/placement';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 0, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 10,
};

function frame(width: number, height: number, fill = 50): LumaFrame {
  return { width, height, luma: new Float32Array(width * height).fill(fill) };
}

function paint(f: LumaFrame, x0: number, y0: number, x1: number, y1: number, value = 255): void {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) f.luma[y * f.width + x] = value;
  }
}

function analysis(
  scores: Partial<Record<ChatPlacement, number>>,
  webcam: Partial<Record<ChatPlacement, boolean>> = {},
): CornerAnalysis {
  const base = { 'bottom-right': 10, 'bottom-left': 10, 'top-right': 10, 'top-left': 10 };
  const wbase = { 'bottom-right': false, 'bottom-left': false, 'top-right': false, 'top-left': false };
  return {
    scores: { ...base, ...scores },
    motion: { 'bottom-right': 0, 'bottom-left': 0, 'top-right': 0, 'top-left': 0 },
    webcam: { ...wbase, ...webcam },
  };
}

describe('panelRect', () => {
  it('anchors the panel flush to the chosen side (no right gap)', () => {
    const dims = panelDimensions(cfg);
    const bottomRight = panelRect(cfg, 'bottom-right', 400, 300);
    expect(bottomRight).toEqual({ x: 400 - dims.width, y: 300 - cfg.marginBottom - dims.height, ...dims });
    const topLeft = panelRect(cfg, 'top-left', 400, 300);
    expect(topLeft).toEqual({ x: cfg.marginRight, y: cfg.marginBottom, ...dims });
    expect(panelRect(cfg, 'top-right', 400, 300).x).toBe(400 - dims.width);
    expect(panelRect(cfg, 'bottom-left', 400, 300).x).toBe(0);
  });
});

describe('updateMotionMap', () => {
  it('peak-holds motion with decay so a moving region stays hot', () => {
    const a = frame(10, 10, 0);
    const b = frame(10, 10, 0);
    paint(a, 0, 5, 5, 10, 200); // bottom-left = 200
    const map1 = updateMotionMap(a, b, null);
    expect(map1[9 * 10 + 4]).toBe(200);
    expect(map1[0]).toBe(0);
    // two identical frames later: old motion decays but still remembered
    const map2 = updateMotionMap(b, b, map1, 0.85);
    expect(map2[9 * 10 + 4]).toBeCloseTo(170);
    expect(map2[0]).toBe(0);
    // Decay is time-based: twice the interval decays by 0.85^2.
    const map3 = updateMotionMap(b, b, map2, 0.85, 1000);
    expect(map3[9 * 10 + 4]).toBeCloseTo(144.5);
  });
});

describe('resolveInitialPlacement', () => {
  it('defaults to auto with a top-right starting corner', () => {
    expect(resolveInitialPlacement(undefined)).toEqual({ mode: 'auto', placement: 'top-right' });
    expect(resolveInitialPlacement('auto')).toEqual({ mode: 'auto', placement: 'top-right' });
  });

  it('honours a manually selected corner', () => {
    expect(resolveInitialPlacement('bottom-left')).toEqual({ mode: 'bottom-left', placement: 'bottom-left' });
    expect(resolveInitialPlacement('top-left')).toEqual({ mode: 'top-left', placement: 'top-left' });
  });

  it('falls back to auto for unknown values', () => {
    expect(resolveInitialPlacement('center' as never)).toEqual({ mode: 'auto', placement: 'top-right' });
  });

  it('validates stored placement modes', () => {
    expect(isChatPlacementMode('auto')).toBe(true);
    expect(isChatPlacementMode('top-right')).toBe(true);
    expect(isChatPlacementMode('bottom-left')).toBe(true);
    expect(isChatPlacementMode('bottom-right')).toBe(true);
    expect(isChatPlacementMode('top-left')).toBe(true);
    expect(isChatPlacementMode('center')).toBe(false);
    expect(isChatPlacementMode(undefined)).toBe(false);
  });
});

describe('computeCornerAnalysis', () => {
  it('avoids a busy patterned corner and flags a persistently moving corner as webcam', () => {
    const f = frame(40, 30, 50);
    // busy checkerboard bottom-right
    for (let y = 18; y < 30; y++) {
      for (let x = 20; x < 40; x++) f.luma[y * 40 + x] = (x + y) % 2 === 0 ? 0 : 255;
    }
    const motion = new Float32Array(40 * 30);
    // bottom-left is a moving webcam-like region
    for (let y = 18; y < 30; y++) {
      for (let x = 0; x < 20; x++) motion[y * 40 + x] = 40;
    }
    const res = computeCornerAnalysis(f, motion, 0.5, 0.4);
    expect(res.webcam['bottom-left']).toBe(true);
    expect(res.webcam['bottom-right']).toBe(false);
    expect(res.motion['bottom-left']).toBeGreaterThan(30);
    expect(res.scores['bottom-left']).toBeGreaterThan(res.scores['top-left']);
    expect(res.scores['bottom-right']).toBeGreaterThan(res.scores['top-left']);
    expect(res.webcam['top-left']).toBe(false);
    expect(res.webcam['top-right']).toBe(false);
  });

  it('weights motion more than edges and marks relative motion (webcam vs gameplay)', () => {
    const f = frame(40, 30, 50);
    const motion = new Float32Array(40 * 30);
    // moderate motion in bottom-right (20), slight noise elsewhere (2)
    for (let i = 0; i < motion.length; i++) motion[i] = 2;
    for (let y = 18; y < 30; y++) {
      for (let x = 20; x < 40; x++) motion[y * 40 + x] = 20;
    }
    const res = computeCornerAnalysis(f, motion, 0.5, 0.4, 4);
    expect(res.webcam['bottom-right']).toBe(true);
    expect(res.webcam['bottom-left']).toBe(false);
    expect(res.scores['bottom-right']).toBeGreaterThan(res.scores['bottom-left']);
  });

  it('flags even a quietly moving bottom corner (webcam prior) when the top corners move much more', () => {
    const f = frame(40, 30, 50);
    const motion = new Float32Array(40 * 30);
    // top corners are a busy movie/game: motion 12
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 40; x++) motion[y * 40 + x] = 12;
    }
    // bottom-right is a slowly moving webcam: motion 2 (diluted), bottom-left is still
    for (let y = 18; y < 30; y++) {
      for (let x = 20; x < 40; x++) motion[y * 40 + x] = 2;
    }
    const res = computeCornerAnalysis(f, motion, 0.5, 0.4);
    expect(res.webcam['bottom-right']).toBe(true);
    expect(res.webcam['bottom-left']).toBe(false);
    expect(res.webcam['top-right']).toBe(true);
    expect(res.webcam['top-left']).toBe(true);
  });

  it('flags a small moving streamer webcam in a bottom corner even when its average motion is low', () => {
    const f = frame(40, 30, 50);
    const motion = new Float32Array(40 * 30);
    // top corners are a busy movie/game: motion 12
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 40; x++) motion[y * 40 + x] = 12;
    }
    // a small inset webcam in bottom-right: only 16 of 240 corner pixels move (6.7%)
    for (let y = 26; y < 28; y++) {
      for (let x = 32; x < 40; x++) motion[y * 40 + x] = 6;
    }
    const res = computeCornerAnalysis(f, motion, 0.5, 0.4);
    expect(res.motion['bottom-right']).toBeLessThan(1);
    expect(res.webcam['bottom-right']).toBe(true);
    expect(res.webcam['bottom-left']).toBe(false);
  });

  it('does not flag isolated compression noise in a static bottom corner', () => {
    const f = frame(40, 30, 50);
    const motion = new Float32Array(40 * 30);
    motion[29 * 40 + 39] = 5; // a single noisy pixel
    const res = computeCornerAnalysis(f, motion, 0.5, 0.4);
    expect(res.webcam['bottom-right']).toBe(false);
  });

  it('does not flag a perfectly static bottom corner as a webcam', () => {
    const f = frame(40, 30, 50);
    const res = computeCornerAnalysis(f, new Float32Array(40 * 30), 0.5, 0.4);
    expect(res.webcam).toEqual({
      'bottom-right': false,
      'bottom-left': false,
      'top-right': false,
      'top-left': false,
    });
  });

  it('matches corner regions to the rendered panel margins', () => {
    const f = frame(40, 30, 50);
    const motion = new Float32Array(40 * 30);
    // Motion only in the 2-pixel strip at the very bottom edge; the rendered
    // bottom panel is shifted up by marginBottom (0.1 here), so this strip is
    // outside the panel and must not count as a webcam.
    for (let y = 28; y < 30; y++) {
      for (let x = 0; x < 40; x++) motion[y * 40 + x] = 20;
    }
    const withoutMargin = computeCornerAnalysis(f, motion, 0.5, 0.4);
    expect(withoutMargin.webcam['bottom-left']).toBe(true);
    expect(withoutMargin.webcam['bottom-right']).toBe(true);
    const withMargin = computeCornerAnalysis(f, motion, 0.5, 0.4, 4, 0, 0.1);
    expect(withMargin.webcam['bottom-left']).toBe(false);
    expect(withMargin.webcam['bottom-right']).toBe(false);
  });
});

describe('PlacementPicker', () => {
  it('defaults to the top-right corner', () => {
    const picker = new PlacementPicker({ startedAt: 0 });
    expect(picker.update(analysis({}), 10_000)).toBe('top-right');
  });

  it('prefers a top corner when every corner looks like a webcam', () => {
    const picker = new PlacementPicker({ startedAt: 0 });
    const allCam = analysis(
      { 'top-left': 50, 'top-right': 60, 'bottom-right': 10, 'bottom-left': 20 },
      { 'bottom-right': true, 'bottom-left': true, 'top-right': true, 'top-left': true },
    );
    expect(picker.update(allCam, 10_000)).toBe('top-left');
    // later decisions keep the chat out of webcam-flagged bottom corners too
    expect(picker.update(allCam, 20_000)).toBe('top-left');
    expect(picker.update(allCam, 30_000)).toBe('top-left');
  });

  it('never moves from a non-webcam corner into a flagged webcam corner', () => {
    const picker = new PlacementPicker({ startedAt: 0, initial: 'bottom-right' });
    expect(picker.update(analysis({}), 10_000)).toBe('bottom-right');
    const trap = analysis(
      { 'bottom-right': 100, 'top-left': 1, 'top-right': 10, 'bottom-left': 10 },
      { 'top-left': true, 'top-right': true, 'bottom-left': true },
    );
    for (let t = 20_000; t <= 200_000; t += 10_000) {
      expect(picker.update(trap, t)).toBe('bottom-right');
    }
  });

  it('waits for the 10s warm-up and then picks the calmest non-webcam corner once', () => {
    const picker = new PlacementPicker({ startedAt: 0, initial: 'bottom-right' });
    const late = analysis({ 'bottom-right': 100, 'bottom-left': 1, 'top-left': 2, 'top-right': 3 }, { 'bottom-left': true });
    expect(picker.update(late, 5_000)).toBe('bottom-right');
    expect(picker.isSettled).toBe(false);
    // bottom-left is a webcam -> top-left is the calmest non-webcam corner
    expect(picker.update(late, 10_000)).toBe('top-left');
    expect(picker.isSettled).toBe(true);
    // later improvements do not move immediately after warm-up
    const better = analysis({ 'bottom-right': 1, 'bottom-left': 2, 'top-left': 100, 'top-right': 3 });
    expect(picker.update(better, 11_000)).toBe('top-left');
  });

  it('switches only after 3 consecutive 10s decisions with >=40% improvement and 90s dwell', () => {
    const picker = new PlacementPicker({ startedAt: 0, initial: 'bottom-right' });
    const equal = analysis({});
    expect(picker.update(equal, 10_000)).toBe('bottom-right'); // initial = bottom-right
    const better = analysis({ 'bottom-right': 10, 'bottom-left': 5 }); // 50% better
    // decisions every 10s; 3 checks at 20, 30, 40 (dwell 30s < 90s -> no move)
    expect(picker.update(better, 20_000)).toBe('bottom-right');
    expect(picker.update(better, 25_000)).toBe('bottom-right'); // ignored: <10s since last decision
    expect(picker.update(better, 30_000)).toBe('bottom-right');
    expect(picker.update(better, 40_000)).toBe('bottom-right');
    expect(picker.update(better, 50_000)).toBe('bottom-right');
    expect(picker.update(better, 60_000)).toBe('bottom-right');
    expect(picker.update(better, 70_000)).toBe('bottom-right');
    expect(picker.update(better, 80_000)).toBe('bottom-right');
    expect(picker.update(better, 90_000)).toBe('bottom-right');
    // at 100s: dwell 90s passed and >=3 consecutive wins -> switch
    expect(picker.update(better, 100_000)).toBe('bottom-left');
    // after the move a new dwell begins: top-right cannot steal the panel before 190s
    const better2 = analysis({ 'bottom-left': 10, 'top-right': 1 });
    expect(picker.update(better2, 110_000)).toBe('bottom-left');
    expect(picker.update(better2, 120_000)).toBe('bottom-left');
    expect(picker.update(better2, 130_000)).toBe('bottom-left');
    expect(picker.update(better2, 140_000)).toBe('bottom-left');
  });

  it('ignores improvements below 40% and resets streaks on a different challenger', () => {
    const picker = new PlacementPicker({ startedAt: 0, initial: 'bottom-right' });
    expect(picker.update(analysis({}), 10_000)).toBe('bottom-right');
    const weak = analysis({ 'bottom-right': 10, 'bottom-left': 7 }); // 30% better
    for (let t = 20_000; t <= 120_000; t += 10_000) {
      expect(picker.update(weak, t)).toBe('bottom-right');
    }
    // now bottom-left wins twice, then top-right wins once, then bottom-left must win 3 fresh times
    const left = analysis({ 'bottom-right': 10, 'bottom-left': 2 });
    const top = analysis({ 'bottom-right': 10, 'top-right': 1 });
    picker.update(left, 130_000);
    picker.update(left, 140_000);
    expect(picker.update(top, 150_000)).toBe('bottom-right');
    expect(picker.update(left, 160_000)).toBe('bottom-right'); // streak restarts at 1
    expect(picker.update(left, 170_000)).toBe('bottom-right');
    expect(picker.update(left, 180_000)).toBe('bottom-left'); // 3rd consecutive + dwell passed
  });

  it('leaves a webcam corner after 3 checks even before the 90s dwell, but not before 60s', () => {
    const picker = new PlacementPicker({ startedAt: 0, initial: 'bottom-right' });
    expect(picker.update(analysis({}), 10_000)).toBe('bottom-right');
    const cam = analysis(
      { 'bottom-right': 1, 'bottom-left': 10, 'top-right': 12, 'top-left': 14 },
      { 'bottom-right': true },
    ); // current is a webcam; bottom-left is the best non-webcam one
    expect(picker.update(cam, 20_000)).toBe('bottom-right'); // webcam streak 1
    expect(picker.update(cam, 30_000)).toBe('bottom-right'); // streak 2
    expect(picker.update(cam, 40_000)).toBe('bottom-right'); // streak 3, but only 30s since last move
    expect(picker.update(cam, 50_000)).toBe('bottom-right'); // 40s
    expect(picker.update(cam, 60_000)).toBe('bottom-right'); // 50s < 60s floor
    expect(picker.update(cam, 70_000)).toBe('bottom-left'); // 60s floor + confirmed webcam -> immediate move
    // after webcam move the 90s dwell applies again
    expect(picker.update(cam, 80_000)).toBe('bottom-left');
  });

  it('does not move when every corner is classified as webcam during warm-up or later', () => {
    const picker = new PlacementPicker({ startedAt: 0 });
    const allCam = analysis({ 'top-left': 1, 'bottom-right': 5, 'top-right': 8, 'bottom-left': 9 },
      { 'bottom-right': true, 'bottom-left': true, 'top-right': true, 'top-left': true });
    expect(picker.update(allCam, 10_000)).toBe('top-left'); // calm list empty -> lowest score
    expect(picker.update(allCam, 20_000)).toBe('top-left');
    expect(picker.update(allCam, 30_000)).toBe('top-left');
  });

  it('stays stable on zero-score frames instead of oscillating every dwell period', () => {
    const picker = new PlacementPicker({ startedAt: 0 });
    const zeros = analysis({ 'top-left': 0, 'top-right': 0, 'bottom-left': 0, 'bottom-right': 0 });
    expect(picker.update(zeros, 10_000)).toBe('top-right');
    for (let t = 20_000; t <= 400_000; t += 10_000) {
      expect(picker.update(zeros, t)).toBe('top-right');
    }
  });
});
