import { describe, expect, it } from 'vitest';
import { selectHlsLevelIndex, type HlsLevelInfo } from '../src/recorder/hlsLevels';

const levels: HlsLevelInfo[] = [
  { name: 'audio_only', bitrate: 160_000 },
  { name: '720p60', height: 720, width: 1280, frameRate: 60, bitrate: 3_000_000 },
  { name: '1080p60', height: 1080, width: 1920, frameRate: 60, bitrate: 8_000_000 },
  { name: '1080p30', height: 1080, width: 1920, frameRate: 30, bitrate: 6_000_000 },
  { name: '1440p60', height: 1440, width: 2560, frameRate: 60, bitrate: 12_000_000 },
];

describe('selectHlsLevelIndex', () => {
  it('picks native source: highest resolution then fps then bitrate', () => {
    expect(selectHlsLevelIndex(levels, null)).toBe(4);
    expect(selectHlsLevelIndex(levels.slice(0, 4), null)).toBe(2);
  });

  it('respects maxHeight and prefers 60 fps at the cap', () => {
    expect(selectHlsLevelIndex(levels, 1080)).toBe(2);
    expect(selectHlsLevelIndex(levels, 720)).toBe(1);
  });

  it('falls back to the best remaining level and handles an empty list', () => {
    expect(selectHlsLevelIndex([{ height: 1440, frameRate: 60, bitrate: 1 }, { height: 1440, frameRate: 60, bitrate: 2 }], 1080)).toBe(1);
    expect(selectHlsLevelIndex([], null)).toBe(-1);
  });
});
