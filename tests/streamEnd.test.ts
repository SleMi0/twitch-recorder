import { describe, expect, it } from 'vitest';
import {
  HLS_ENDLIST_DRAIN_TIMEOUT_MS,
  HLS_STALL_TIMEOUT_MS,
  HlsStreamEndTracker,
} from '../src/recorder/streamEnd';

describe('HlsStreamEndTracker', () => {
  it('stays live while the playlist end sequence advances', () => {
    const tracker = new HlsStreamEndTracker(0);
    expect(tracker.onPlaylistLoaded({ live: true, endSN: 10 }, 1_000)).toBe(false);
    expect(tracker.onPlaylistLoaded({ live: true, endSN: 11 }, 3_000)).toBe(false);
    expect(tracker.isStalled(HLS_STALL_TIMEOUT_MS + 2_000)).toBe(false);
    expect(tracker.playlistEnded).toBe(false);
  });

  it('reports a stall after 60s without a new segment, even without new HLS events', () => {
    const tracker = new HlsStreamEndTracker(0);
    expect(tracker.onPlaylistLoaded({ live: true, endSN: 10 }, 1_000)).toBe(false);
    expect(tracker.onPlaylistLoaded({ live: true, endSN: 10 }, 1_000 + HLS_STALL_TIMEOUT_MS - 1)).toBe(false);
    // drawTick checks periodically: 60s after the last advance the stream is considered ended
    expect(tracker.isStalled(1_000 + HLS_STALL_TIMEOUT_MS)).toBe(true);
    expect(tracker.onPlaylistLoaded({ live: true, endSN: 10 }, 1_000 + HLS_STALL_TIMEOUT_MS)).toBe(true);
  });

  it('lets an ENDLIST playlist drain its buffered tail before timing out', () => {
    const tracker = new HlsStreamEndTracker(0);
    expect(tracker.onPlaylistLoaded({ live: true, endSN: 10 }, 1_000)).toBe(false);
    expect(tracker.onPlaylistLoaded({ live: false, endSN: 11 }, 5_000)).toBe(false);
    expect(tracker.playlistEnded).toBe(true);
    // ENDLIST uses the shorter drain timeout (30s) instead of the 60s stall.
    expect(tracker.isStalled(5_000 + HLS_ENDLIST_DRAIN_TIMEOUT_MS - 1)).toBe(false);
    expect(tracker.isStalled(5_000 + HLS_ENDLIST_DRAIN_TIMEOUT_MS)).toBe(true);
    expect(tracker.onPlaylistLoaded({ live: false, endSN: 11 }, 5_000 + HLS_ENDLIST_DRAIN_TIMEOUT_MS)).toBe(true);
  });

  it('keeps the original advance time when playlist details omit endSN', () => {
    const tracker = new HlsStreamEndTracker(0);
    expect(tracker.onPlaylistLoaded({ live: true }, 1_000)).toBe(false);
    expect(tracker.onPlaylistLoaded({ live: true }, 2_000)).toBe(false);
    expect(tracker.isStalled(HLS_STALL_TIMEOUT_MS)).toBe(true);
  });
});
