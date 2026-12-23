import { describe, expect, it } from 'vitest';
import { clampPreviewTime, computePreviewPlacement } from '../src/player/preview';

describe('computePreviewPlacement', () => {
  it('maps the pointer to a time fraction and clamps the tooltip inside the bar', () => {
    expect(
      computePreviewPlacement({ clientX: 200, barLeft: 100, barWidth: 200, tooltipWidth: 176, duration: 100 }),
    ).toEqual({ fraction: 0.5, time: 50, x: 100 });
    expect(
      computePreviewPlacement({ clientX: 50, barLeft: 100, barWidth: 200, tooltipWidth: 176, duration: 100 }),
    ).toEqual({ fraction: 0, time: 0, x: 88 });
    expect(
      computePreviewPlacement({ clientX: 400, barLeft: 100, barWidth: 200, tooltipWidth: 176, duration: 100 }),
    ).toEqual({ fraction: 1, time: 100, x: 112 });
  });

  it('centers the tooltip when the bar is narrower than the preview', () => {
    expect(
      computePreviewPlacement({ clientX: 40, barLeft: 0, barWidth: 100, tooltipWidth: 176, duration: 60 }),
    ).toEqual({ fraction: 0.4, time: 24, x: 50 });
  });

  it('returns time 0 when duration is unknown', () => {
    expect(
      computePreviewPlacement({ clientX: 200, barLeft: 100, barWidth: 200, tooltipWidth: 176, duration: Number.NaN }).time,
    ).toBe(0);
    expect(
      computePreviewPlacement({ clientX: 200, barLeft: 100, barWidth: 200, tooltipWidth: 176, duration: 0 }).time,
    ).toBe(0);
  });
});

describe('clampPreviewTime', () => {
  it('clamps preview seek targets to the media duration', () => {
    expect(clampPreviewTime(-10, 100)).toBe(0);
    expect(clampPreviewTime(25, 100)).toBe(25);
    expect(clampPreviewTime(150, 100)).toBe(100);
    expect(clampPreviewTime(Number.NaN, 100)).toBe(0);
    expect(clampPreviewTime(10, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
