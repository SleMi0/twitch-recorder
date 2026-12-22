import { describe, expect, it } from 'vitest';
import { MAX_CAPTURE_HEIGHT, targetCanvasSize } from '../src/recorder/captureSize';
import { qualityProfile } from '../src/recorder/quality';

describe('targetCanvasSize', () => {
  it('keeps sizes up to 1080p unchanged', () => {
    expect(targetCanvasSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(targetCanvasSize(1920, 1080)).toEqual({ width: 1920, height: 1080 });
  });

  it('caps taller captures at 1080p while preserving aspect ratio', () => {
    expect(MAX_CAPTURE_HEIGHT).toBe(1080);
    expect(targetCanvasSize(2560, 1440)).toEqual({ width: 1920, height: 1080 });
    expect(targetCanvasSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(targetCanvasSize(3440, 1440)).toEqual({ width: 2580, height: 1080 });
    expect(targetCanvasSize(1080, 1920)).toEqual({ width: 608, height: 1080 });
  });

  it('supports smaller maxHeight for economy mode', () => {
    expect(targetCanvasSize(2560, 1440, 720)).toEqual({ width: 1280, height: 720 });
    expect(targetCanvasSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
    expect(qualityProfile('high')).toEqual({ maxHeight: 1080, fps: 30, videoBitsPerSecond: 6_000_000 });
    expect(qualityProfile('low')).toEqual({ maxHeight: 720, fps: 24, videoBitsPerSecond: 4_000_000 });
    expect(qualityProfile('high60')).toEqual({ maxHeight: 1080, fps: 60, videoBitsPerSecond: 10_000_000 });
    expect(qualityProfile('source60')).toEqual({ maxHeight: null, fps: 60, videoBitsPerSecond: 12_000_000 });
    expect(qualityProfile(undefined)).toEqual({ maxHeight: 1080, fps: 30, videoBitsPerSecond: 6_000_000 });
  });

  it('keeps native source size with even dimensions for source quality', () => {
    expect(targetCanvasSize(1920, 1080, null)).toEqual({ width: 1920, height: 1080 });
    expect(targetCanvasSize(3440, 1440, null)).toEqual({ width: 3440, height: 1440 });
    expect(targetCanvasSize(1921, 1081, null)).toEqual({ width: 1920, height: 1080 });
  });

  it('rejects non-positive dimensions', () => {
    expect(() => targetCanvasSize(0, 720)).toThrow('Invalid video dimensions');
    expect(() => targetCanvasSize(1280, 0)).toThrow('Invalid video dimensions');
  });
});
