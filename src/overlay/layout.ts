import type { ChatMessage, NickPaint } from '../shared/types';
import type { OverlayConfig } from './config';
import { emoteBoxSize } from './emoteMetrics';

export type OverlayToken =
  | { type: 'text'; text: string; color: string; paint?: NickPaint }
  | { type: 'emote'; alt: string; src: string; badge?: boolean; animatedSrc?: string };

export interface OverlayLine {
  tokens: OverlayToken[];
  width: number;
  height: number;
}

export interface OverlayBlock {
  id: string;
  lines: OverlayLine[];
  width: number;
  opacity: number;
  /** Highlight the block as a first message / first-time chatter. */
  firstMessage?: boolean;
}

export type MeasureText = (text: string, fontSize: number) => number;

export type HasEmote = (src: string) => boolean;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function wrapMessage(
  msg: ChatMessage,
  cfg: OverlayConfig,
  measure: MeasureText,
  hasEmote: HasEmote,
): OverlayLine[] {
  const lines: OverlayLine[] = [];
  let current: OverlayToken[] = [];
  let currentWidth = 0;
  let currentHeight = cfg.lineHeight;

  const flush = () => {
    if (current.length === 0) return;
    lines.push({ tokens: current, width: currentWidth, height: currentHeight });
    current = [];
    currentWidth = 0;
    currentHeight = cfg.lineHeight;
  };

  const pushAtom = (token: OverlayToken, width: number, height = cfg.lineHeight) => {
    if (currentWidth + width > cfg.maxWidth && current.length > 0) flush();
    current.push(token);
    currentWidth += width;
    if (height > currentHeight) currentHeight = height;
  };

  const pushText = (text: string, color: string) => {
    for (const word of text.match(/\S+\s*/g) ?? []) {
      const wordWidth = measure(word, cfg.fontSize);
      if (wordWidth <= cfg.maxWidth) {
        pushAtom({ type: 'text', text: word, color }, wordWidth);
        continue;
      }
      let chunk = '';
      for (const ch of word) {
        const candidate = chunk + ch;
        if (chunk !== '' && measure(candidate, cfg.fontSize) > cfg.maxWidth) {
          pushAtom({ type: 'text', text: chunk, color }, measure(chunk, cfg.fontSize));
          chunk = ch;
        } else {
          chunk = candidate;
        }
      }
      if (chunk !== '') {
        pushAtom({ type: 'text', text: chunk, color }, measure(chunk, cfg.fontSize));
      }
    }
  };

  for (const badge of msg.badges ?? []) {
    pushAtom(
      {
        type: 'emote',
        alt: badge.alt,
        src: badge.url,
        badge: true,
        ...(badge.animatedUrl ? { animatedSrc: badge.animatedUrl } : {}),
      },
      cfg.fontSize,
    );
  }
  const paint = msg.paint;
  pushAtom(
    {
      type: 'text',
      text: msg.author,
      color: msg.color,
      ...(paint ? { paint } : {}),
    },
    measure(msg.author, cfg.fontSize),
  );
  pushAtom(
    { type: 'text', text: ': ', color: '#9aa3b8' },
    measure(': ', cfg.fontSize),
  );

  for (const part of msg.parts) {
    if (part.type === 'emote') {
      const hasStatic = hasEmote(part.src);
      const hasAnimated = part.animatedSrc ? hasEmote(part.animatedSrc) : false;
      if (hasStatic || hasAnimated) {
        const box = emoteBoxSize(cfg, part.src);
        pushAtom(
          {
            type: 'emote',
            alt: part.alt,
            src: part.src,
            ...(part.animatedSrc ? { animatedSrc: part.animatedSrc } : {}),
          },
          box,
          Math.max(cfg.lineHeight, box),
        );
      } else if (part.alt.trim() !== '') {
        pushText(part.alt, '#ffffff');
      }
      continue;
    }
    pushText(part.text, '#ffffff');
  }

  flush();
  return lines;
}

export function layoutOverlay(
  messages: ChatMessage[],
  now: number,
  cfg: OverlayConfig,
  measureText: MeasureText,
  hasEmote: HasEmote = () => true,
): OverlayBlock[] {
  const visible: OverlayBlock[] = [];

  for (const msg of messages) {
    const age = Math.max(0, now - msg.ts);
    if (age > cfg.ttlMs) continue;
    const opacity = clamp((cfg.ttlMs - age) / cfg.fadeMs, 0, 1);
    const lines = wrapMessage(msg, cfg, measureText, hasEmote);
    if (lines.length === 0) continue;
    const width = Math.max(...lines.map((l) => l.width)) + 2 * cfg.padding;
    visible.push({
      id: msg.id,
      lines,
      width,
      opacity,
      ...(msg.firstMessage ? { firstMessage: true } : {}),
    });
  }

  // Every block occupies the full fixed chat column so its edges never move.
  const columnWidth = cfg.maxWidth + 2 * cfg.padding;
  for (const block of visible) block.width = columnWidth;

  // Keep whole messages from newest to oldest within the fixed panel height
  // budget (bigger emotes make lines taller, so count pixels, not lines).
  const kept: OverlayBlock[] = [];
  let remaining = cfg.maxLines * cfg.lineHeight;
  for (let i = visible.length - 1; i >= 0; i--) {
    const block = visible[i];
    const blockHeight = block.lines.reduce((sum, line) => sum + line.height, 0);
    if (blockHeight > remaining) continue;
    kept.push(block);
    remaining -= blockHeight;
  }
  kept.reverse();
  return kept;
}
