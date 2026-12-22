import { describe, expect, it, vi } from 'vitest';
import type { OverlayConfig } from '../src/overlay/config';
import type { ChatMessage } from '../src/shared/types';
import { OverlayLayoutCache } from '../src/recorder/overlayCache';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 10, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 4,
};
const msg = (id: string, ts: number, text: string): ChatMessage => ({
  id, ts, author: 'a', color: '#ff0000', parts: [{ type: 'text', text }],
});

describe('OverlayLayoutCache', () => {
  it('reuses layout between refreshes and recomputes when dirty or due', () => {
    const measure = vi.fn((t: string, fs: number) => t.length * fs * 0.6);
    const cache = new OverlayLayoutCache();
    const messages = [msg('m1', 1000, 'hello')];

    const first = cache.get(messages, 1000, cfg, measure);
    const callsAfterFirst = measure.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    expect(cache.get(messages, 1050, cfg, measure)).toBe(first);
    expect(measure.mock.calls.length).toBe(callsAfterFirst);

    cache.invalidate();
    expect(cache.get(messages, 1080, cfg, measure)).toBe(first); // < 100ms since last layout
    const updated = cache.get(messages, 1120, cfg, measure);
    expect(updated).not.toBe(first);
    const callsAfterDirty = measure.mock.calls.length;
    expect(callsAfterDirty).toBeGreaterThan(callsAfterFirst);

    expect(cache.get(messages, 1200, cfg, measure)).toBe(updated); // < 200ms refresh
    const refreshed = cache.get(messages, 1400, cfg, measure);
    expect(refreshed).not.toBe(updated);
    expect(measure.mock.calls.length).toBeGreaterThan(callsAfterDirty);
  });

  it('recomputes immediately when the overlay config changes', () => {
    const measure = vi.fn((t: string, fs: number) => t.length * fs * 0.6);
    const cache = new OverlayLayoutCache();
    const messages = [msg('m1', 1000, 'hello')];
    const first = cache.get(messages, 1000, cfg, measure);
    const changed = cache.get(messages, 1001, { ...cfg, fontSize: 20 }, measure);
    expect(changed).not.toBe(first);
  });
});
