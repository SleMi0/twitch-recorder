import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/shared/types';
import { overlayConfigFor, type OverlayConfig } from '../src/overlay/config';
import { layoutOverlay } from '../src/overlay/layout';

const cfg: OverlayConfig = {
  fontSize: 10, lineHeight: 14, maxWidth: 100, marginRight: 10, marginBottom: 10,
  padding: 4, ttlMs: 20000, fadeMs: 1500, maxLines: 4,
};
const measure = (t: string, fs: number) => t.length * fs * 0.6;
const msg = (id: string, ts: number, text: string, author = 'a', color = '#ff0000'): ChatMessage =>
  ({ id, ts, author, color, parts: [{ type: 'text', text }] });

describe('overlayConfigFor', () => {
  it('scales with 1920x1080', () => {
    expect(overlayConfigFor(1920, 1080)).toEqual({
      fontSize: 26, lineHeight: 35, maxWidth: 653, marginRight: 0, marginBottom: 22,
      padding: 13, ttlMs: 20000, fadeMs: 1500, maxLines: 10,
    });
  });
});

describe('layoutOverlay', () => {
  it('drops expired messages and fades the last fadeMs', () => {
    const now = 100000;
    expect(layoutOverlay([msg('a', now - 20001, 'x')], now, cfg, measure)).toEqual([]);
    expect(layoutOverlay([msg('a', now - 10000, 'x')], now, cfg, measure)[0].opacity).toBe(1);
    expect(layoutOverlay([msg('a', now - 19500, 'x')], now, cfg, measure)[0].opacity).toBeCloseTo(1 / 3);
    expect(layoutOverlay([msg('a', now + 50, 'x')], now, cfg, measure)[0].opacity).toBe(1);
  });

  it('wraps long text and keeps author token with message color, colon muted', () => {
    const blocks = layoutOverlay([msg('a', 1000, 'abcdefghijklmnopqrst', 'bob')], 1000, cfg, measure);
    expect(blocks[0].lines.length).toBeGreaterThan(1);
    for (const l of blocks[0].lines) expect(l.width).toBeLessThanOrEqual(100);
    expect(blocks[0].lines[0].tokens[0]).toEqual({ type: 'text', text: 'bob', color: '#ff0000' });
    expect(blocks[0].lines[0].tokens[1]).toEqual({ type: 'text', text: ': ', color: '#9aa3b8' });
  });

  it('keeps only the newest messages within maxLines', () => {
    const msgs = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5'].map((id) => msg(id, 1000, id));
    const blocks = layoutOverlay(msgs, 1000, { ...cfg, maxLines: 3 }, measure);
    expect(blocks.map((b) => b.id)).toEqual(['m3', 'm4', 'm5']);
    expect(blocks.reduce((n, b) => n + b.lines.length, 0)).toBe(3);
  });

  it('measures emotes larger than text, with 7TV emotes the largest', () => {
    const m: ChatMessage = { id: 'e', ts: 1, author: 'a', color: '#fff', parts: [{ type: 'emote', alt: 'Kappa', src: 'https://x/k' }] };
    const [block] = layoutOverlay([m], 1, cfg, measure);
    const nativeBox = Math.round(10 * 1.35);
    expect(nativeBox).toBe(14);
    expect(block.lines[0].width).toBe(measure('a: ', 10) + nativeBox);
    expect(block.lines[0].height).toBe(nativeBox);
    const sevenTv: ChatMessage = {
      id: 'e7', ts: 1, author: 'a', color: '#fff',
      parts: [{ type: 'emote', alt: 'KEKW', src: 'https://cdn.7tv.app/emote/k1/2x.webp' }],
    };
    const [block7] = layoutOverlay([sevenTv], 1, cfg, measure);
    const box = Math.round(10 * 1.8);
    expect(box).toBe(18);
    expect(block7.lines[0].width).toBe(measure('a: ', 10) + box);
    expect(block7.lines[0].height).toBe(box);
  });

  it('keeps the fixed panel height budget with taller emote lines', () => {
    const big: ChatMessage = {
      id: 'big', ts: 1, author: 'a', color: '#fff',
      parts: [{ type: 'emote', alt: 'SteerR', src: 'https://cdn.7tv.app/emote/x/2x.gif' }],
    };
    const msgs = ['1', '2', '3', '4'].map((id) => ({ ...big, id }));
    const blocks = layoutOverlay(msgs, 1, cfg, measure);
    // Budget is maxLines * lineHeight = 4 * 14 = 56px; three 18px emote lines
    // fit (54px), the fourth would overflow the fixed panel.
    expect(blocks.map((b) => b.id)).toEqual(['2', '3', '4']);
  });

  it('falls back to alt text width when an emote is unavailable', () => {
    const m: ChatMessage = { id: 'e', ts: 1, author: 'a', color: '#fff', parts: [{ type: 'emote', alt: 'Kappa', src: 'https://x/k' }] };
    const [block] = layoutOverlay([m], 1, cfg, measure, () => false);
    expect(block.lines[0].width).toBe(measure('a: ', 10) + measure('Kappa', 10));
    expect(block.lines[0].tokens[2]).toEqual({ type: 'text', text: 'Kappa', color: '#ffffff' });
    expect(block.width).toBe(cfg.maxWidth + 2 * cfg.padding);
  });

  it('prefixes badges and applies nick paint to the author token only', () => {
    const paint = { layers: [{ type: 'solid' as const, color: '#ff0000' }], shadows: [] };
    const m: ChatMessage = {
      id: 'b1', ts: 1, author: 'a', color: '#fff',
      badges: [{ alt: 'Mod', url: 'https://cdn/mod/2' }],
      paint,
      parts: [{ type: 'text', text: 'hi' }],
    };
    const [block] = layoutOverlay([m], 1, cfg, measure);
    expect(block.lines[0].tokens[0]).toEqual({ type: 'emote', alt: 'Mod', src: 'https://cdn/mod/2', badge: true });
    expect(block.lines[0].tokens[1]).toEqual({ type: 'text', text: 'a', color: '#fff', paint });
    expect(block.lines[0].tokens[2]).toEqual({ type: 'text', text: ': ', color: '#9aa3b8' });
    expect(block.lines[0].tokens[3]).toEqual({ type: 'text', text: 'hi', color: '#ffffff' });
  });

  it('carries the firstMessage flag to the overlay block', () => {
    const first: ChatMessage = { ...msg('first', 1000, 'привет'), firstMessage: true };
    const [firstBlock] = layoutOverlay([first], 1000, cfg, measure);
    expect(firstBlock.firstMessage).toBe(true);
    const [normalBlock] = layoutOverlay([msg('normal', 1000, 'hi')], 1000, cfg, measure);
    expect('firstMessage' in normalBlock).toBe(false);
  });

  it('carries an animated 7TV emote GIF URL into the emote token', () => {
    const m: ChatMessage = {
      id: 'e2', ts: 1, author: 'a', color: '#fff',
      parts: [
        {
          type: 'emote',
          alt: 'SteerR',
          src: 'https://cdn.7tv.app/emote/a1/2x.webp',
          animatedSrc: 'https://cdn.7tv.app/emote/a1/2x.gif',
        },
      ],
    };
    const [block] = layoutOverlay([m], 1, cfg, measure);
    expect(block.lines[0].tokens[2]).toEqual({
      type: 'emote',
      alt: 'SteerR',
      src: 'https://cdn.7tv.app/emote/a1/2x.webp',
      animatedSrc: 'https://cdn.7tv.app/emote/a1/2x.gif',
    });
  });

  it('carries an animated 7TV badge URL into the badge token', () => {
    const m: ChatMessage = {
      id: 'b2', ts: 1, author: 'a', color: '#fff',
      badges: [{ alt: '7TV', url: 'https://cdn.7tv.app/badge/x/2x_static.webp', animatedUrl: 'https://cdn.7tv.app/badge/x/2x.gif' }],
      parts: [{ type: 'text', text: 'hi' }],
    };
    const [block] = layoutOverlay([m], 1, cfg, measure);
    expect(block.lines[0].tokens[0]).toEqual({
      type: 'emote',
      alt: '7TV',
      src: 'https://cdn.7tv.app/badge/x/2x_static.webp',
      badge: true,
      animatedSrc: 'https://cdn.7tv.app/badge/x/2x.gif',
    });
  });

  it('gives all visible blocks the same fixed column width regardless of content', () => {
    const shortOnly = layoutOverlay([msg('short', 1000, 'x')], 1000, cfg, measure);
    const msgs = [msg('short', 1000, 'x'), msg('long', 1000, 'a much longer message')];
    const blocks = layoutOverlay(msgs, 1000, cfg, measure);
    const fixedWidth = cfg.maxWidth + 2 * cfg.padding;
    expect(shortOnly[0].width).toBe(fixedWidth);
    expect(blocks[0].width).toBe(fixedWidth);
    expect(blocks[1].width).toBe(fixedWidth);
  });

  it('wraps a long unavailable emote alt within maxWidth', () => {
    const m: ChatMessage = { id: 'e', ts: 1, author: 'a', color: '#fff', parts: [{ type: 'emote', alt: 'SuperLongEmoteName', src: 'https://x/k' }] };
    const [block] = layoutOverlay([m], 1, cfg, measure, () => false);
    expect(block.lines.length).toBeGreaterThan(1);
    for (const line of block.lines) expect(line.width).toBeLessThanOrEqual(100);
  });
});
