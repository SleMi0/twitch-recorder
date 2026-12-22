import { describe, expect, it } from 'vitest';
import { buildDownloadFilename, channelFromUrl } from '../src/shared/channel';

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
});
