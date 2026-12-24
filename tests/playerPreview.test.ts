import { describe, expect, it } from 'vitest';
import {
  clampPreviewTime,
  computeCoverCrop,
  computePreviewPlacement,
  PREVIEW_BUCKET_MS,
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
  previewBucketKey,
} from '../src/player/preview';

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

describe('preview frame size and cache buckets', () => {
  it('uses a larger 288x162 preview and 200ms cache buckets', () => {
    expect([PREVIEW_WIDTH, PREVIEW_HEIGHT, PREVIEW_BUCKET_MS]).toEqual([288, 162, 200]);
    const bucket = previewBucketKey(7.76, 15.52);
    expect(bucket.key).toBe(39);
    expect(bucket.time).toBeCloseTo(7.8, 6);
    const same = previewBucketKey(7.72, 15.52);
    expect(same.key).toBe(bucket.key);
    expect(previewBucketKey(7.5, 15.52).key).toBe(38);
    expect(previewBucketKey(-5, 15.52)).toEqual({ key: 0, time: 0 });
    expect(previewBucketKey(Number.NaN, 15.52)).toEqual({ key: 0, time: 0 });
    const end = previewBucketKey(15.5, 15.52);
    expect(end.time).toBeLessThanOrEqual(15.52);
  });

  it('computes a center crop for cover-fitted video thumbnails', () => {
    expect(computeCoverCrop(1920, 1080, 288, 162)).toEqual({ sx: 0, sy: 0, sw: 1920, sh: 1080 });
    const vertical = computeCoverCrop(1080, 1920, 288, 162);
    expect(vertical).toEqual({ sx: 0, sy: 656.25, sw: 1080, sh: 607.5 });
    expect(computeCoverCrop(0, 1080, 288, 162)).toBeNull();
    expect(computeCoverCrop(1920, 1080, 0, 162)).toBeNull();
  });
});
