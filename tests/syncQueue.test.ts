import { describe, expect, it } from 'vitest';
import { ChatSyncQueue, estimateChatDelaySeconds } from '../src/chat/syncQueue';
import type { ChatMessage } from '../src/shared/types';

const msg = (id: string): ChatMessage => ({
  id, ts: 1, author: 'a', color: '#fff', parts: [{ type: 'text', text: id }],
});

describe('ChatSyncQueue', () => {
  it('holds messages until the delayed video reaches their live position', () => {
    const q = new ChatSyncQueue(50);
    q.enqueue(msg('m1'), 10, 6);
    expect(q.size).toBe(1);
    expect(q.release(10, 5000)).toEqual([]);
    expect(q.release(15.9, 6000)).toEqual([]);
    expect(q.size).toBe(1);
    const released = q.release(16.05, 7000);
    expect(released).toHaveLength(1);
    expect(released[0].id).toBe('m1');
    expect(released[0].ts).toBe(7000);
    expect(q.size).toBe(0);
    expect(q.release(20, 8000)).toEqual([]);
  });

  it('releases immediately when latency is zero, negative or NaN', () => {
    for (const latency of [0, -5, Number.NaN]) {
      const q = new ChatSyncQueue(10);
      q.enqueue(msg('m'), 3, latency);
      expect(q.release(3, 100)).toHaveLength(1);
    }
  });

  it('releases due messages in order and keeps not-yet-due ones', () => {
    const q = new ChatSyncQueue(10);
    q.enqueue(msg('a'), 0, 5); // due at 5
    q.enqueue(msg('b'), 1, 5); // due at 6
    q.enqueue(msg('c'), 1, 10); // due at 11
    const first = q.release(5.1, 1000);
    expect(first.map((m) => m.id)).toEqual(['a']);
    expect(first[0].ts).toBe(1000);
    const second = q.release(11.1, 2000);
    expect(second.map((m) => m.id)).toEqual(['b', 'c']);
    expect(second.every((m) => m.ts === 2000)).toBe(true);
  });

  it('caps the pending queue, dropping the oldest messages, and clears', () => {
    const q = new ChatSyncQueue(2);
    q.enqueue(msg('a'), 0, 10);
    q.enqueue(msg('b'), 0, 10);
    q.enqueue(msg('c'), 0, 10);
    expect(q.size).toBe(2);
    expect(q.release(10, 1).map((m) => m.id)).toEqual(['b', 'c']);
    q.enqueue(msg('d'), 0, 10);
    q.clear();
    expect(q.size).toBe(0);
  });
});

describe('estimateChatDelaySeconds', () => {
  const now = 1_000_000;

  it('prefers Program Date Time mapping when available', () => {
    expect(estimateChatDelaySeconds({ playingDate: new Date(now - 6500), latency: 3 }, now)).toBe(6.5);
  });

  it('falls back to hls.latency when playingDate is missing or nonsensical', () => {
    expect(estimateChatDelaySeconds({ playingDate: null, latency: 7.25 }, now)).toBe(7.25);
    expect(estimateChatDelaySeconds({ playingDate: new Date(now + 5000), latency: 4 }, now)).toBe(4);
    expect(estimateChatDelaySeconds({ latency: -1 }, now)).toBe(0);
    expect(estimateChatDelaySeconds({ playingDate: new Date(now - 999_999), latency: 2 }, now)).toBe(2);
  });

  it('clamps absurd values and handles missing sources', () => {
    expect(estimateChatDelaySeconds({}, now)).toBe(0);
    expect(estimateChatDelaySeconds({ latency: 500 }, now)).toBe(120);
  });
});
