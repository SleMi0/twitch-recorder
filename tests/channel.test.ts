import { describe, expect, it } from 'vitest';
import { buildDownloadFilename, channelFromUrl, formatRecordingDuration } from '../src/shared/channel';

describe('channelFromUrl', () => {
  it('extracts channel from channel and popout URLs', () => {
    expect(channelFromUrl('https://www.twitch.tv/Shroud?x=1')).toBe('shroud');
    expect(channelFromUrl('https://www.twitch.tv/popout/shroud/chat')).toBe('shroud');
    expect(channelFromUrl('https://www.twitch.tv/shroud/')).toBe('shroud');
  });
  it('rejects non-Twitch, reserved paths and bad names', () => {
    expect(channelFromUrl('https://example.com/shroud')).toBeNull();
    expect(channelFromUrl('https://www.twitch.tv/directory/game/x')).toBeNull();
    expect(channelFromUrl('https://www.twitch.tv/settings')).toBeNull();
    expect(channelFromUrl('https://www.twitch.tv/bad-name!')).toBeNull();
    expect(channelFromUrl(undefined)).toBeNull();
  });
});

describe('buildDownloadFilename', () => {
  it('formats local time and channel folder', () => {
    expect(buildDownloadFilename('shroud', new Date(2026, 11, 22, 9, 5, 7).getTime()))
      .toBe('twitch/shroud-20261222-090507.webm');
  });

  it('appends the recording duration when available', () => {
    const startedAt = new Date(2026, 11, 22, 9, 5, 7).getTime();
    expect(buildDownloadFilename('shroud', startedAt, 3_723_000))
      .toBe('twitch/shroud-20261222-090507-1h02m03s.webm');
    expect(buildDownloadFilename('shroud', startedAt, 14_713))
      .toBe('twitch/shroud-20261222-090507-15s.webm');
    expect(buildDownloadFilename('shroud', startedAt, 0))
      .toBe('twitch/shroud-20261222-090507.webm');
  });
});

describe('formatRecordingDuration', () => {
  it('formats durations compactly and omits empty leading units', () => {
    expect(formatRecordingDuration(15_400)).toBe('15s');
    expect(formatRecordingDuration(60_000)).toBe('1m00s');
    expect(formatRecordingDuration(119_000)).toBe('1m59s');
    expect(formatRecordingDuration(3_600_000)).toBe('1h00m00s');
    expect(formatRecordingDuration(3_723_000)).toBe('1h02m03s');
    expect(formatRecordingDuration(25_380_000)).toBe('7h03m00s');
  });

  it('returns null for missing or invalid durations', () => {
    expect(formatRecordingDuration(0)).toBeNull();
    expect(formatRecordingDuration(-1000)).toBeNull();
    expect(formatRecordingDuration(Number.NaN)).toBeNull();
    expect(formatRecordingDuration(Number.POSITIVE_INFINITY)).toBeNull();
  });
});
