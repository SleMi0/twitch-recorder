import { describe, expect, it } from 'vitest';
import { ChatSyncClock, ChatSyncQueue } from '../src/chat/syncQueue';
import type { ChatMessage } from '../src/shared/types';

const msg = (id: string): ChatMessage => ({
  id, ts: 1, author: 'a', color: '#fff', parts: [{ type: 'text', text: id }],
});

describe('ChatSyncQueue', () => {
  it('holds messages until the video wall-clock reaches their send time', () => {
    const q = new ChatSyncQueue(50);
    q.enqueue(msg('m1'), 10_000);
    expect(q.size).toBe(1);
    expect(q.release(9_900, 5000)).toEqual([]);
    expect(q.release(9_940, 6000)).toEqual([]);
    expect(q.size).toBe(1);
    const released = q.release(10_000, 7000);
    expect(released).toHaveLength(1);
    expect(released[0].id).toBe('m1');
    expect(released[0].ts).toBe(7000);
    expect(q.size).toBe(0);
    expect(q.release(20_000, 8000)).toEqual([]);
  });

  it('releases due messages in order and keeps not-yet-due ones', () => {
    const q = new ChatSyncQueue(10);
    q.enqueue(msg('a'), 5_000);
    q.enqueue(msg('b'), 6_000);
    q.enqueue(msg('c'), 11_000);
    const first = q.release(5_050, 1000);
    expect(first.map((m) => m.id)).toEqual(['a']);
    expect(first[0].ts).toBe(1000);
    const second = q.release(11_050, 2000);
    expect(second.map((m) => m.id)).toEqual(['b', 'c']);
    expect(second.every((m) => m.ts === 2000)).toBe(true);
  });

  it('does not freeze under saturation: drops newest and keeps due flow', () => {
    const q = new ChatSyncQueue(3);
    q.enqueue(msg('a'), 1_000);
    q.enqueue(msg('b'), 1_100);
    q.enqueue(msg('c'), 1_200);
    q.enqueue(msg('d'), 1_300);
    expect(q.size).toBe(3);
    expect(q.droppedCount).toBe(1);
    expect(q.release(1_100, 10).map((m) => m.id)).toEqual(['a', 'b']);
    q.enqueue(msg('e'), 1_400);
    expect(q.release(1_400, 20).map((m) => m.id)).toEqual(['c', 'e']);
    q.clear();
    expect(q.size).toBe(0);
    expect(q.droppedCount).toBe(0);
  });
});

describe('ChatSyncClock', () => {
  it('uses PDT playingDate as the primary anchor and extrapolates with media time', () => {
    const clock = new ChatSyncClock();
    expect(
      clock.update({ playingDate: new Date(100_000), currentTime: 10, nowMs: 999_999 }),
    ).toBe(100_000);
    // Same media position: wall stays anchored even if PDT is temporarily null.
    expect(clock.update({ playingDate: null, currentTime: 10, nowMs: 999_999 + 500 })).toBe(100_000);
    expect(clock.update({ playingDate: null, currentTime: 12.5, nowMs: 999_999 + 3000 })).toBe(102_500);
    // A huge discontinuity invalidates the stale anchor.
    expect(
      clock.update({ playingDate: null, currentTime: 500, latency: 7, nowMs: 1_000_000 }),
    ).toBe(993_000);
  });

  it('resets anchor when a fresh PDT arrives after a jump', () => {
    const clock = new ChatSyncClock();
    clock.update({ playingDate: new Date(100_000), currentTime: 10, nowMs: 500_000 });
    expect(clock.update({ playingDate: new Date(250_000), currentTime: 100, nowMs: 500_000 })).toBe(250_000);
    expect(clock.update({ playingDate: null, currentTime: 101, nowMs: 501_000 })).toBe(251_000);
  });

  it('falls back to hls.latency only before any anchor, and holds when unknown', () => {
    const clock = new ChatSyncClock();
    expect(clock.update({ playingDate: null, currentTime: 0, nowMs: 100_000 })).toBeNull();
    expect(clock.update({ playingDate: null, currentTime: 0, latency: 0, nowMs: 100_000 })).toBeNull();
    expect(clock.update({ playingDate: null, currentTime: 0, latency: 7, nowMs: 100_000 })).toBe(93_000);
    // Once a PDT anchor exists, a later missing PDT keeps using the anchor, not the fallback.
    clock.update({ playingDate: new Date(200_000), currentTime: 5, nowMs: 100_000 });
    expect(clock.update({ playingDate: null, currentTime: 6, latency: 500, nowMs: 100_000 })).toBe(201_000);
  });
});
