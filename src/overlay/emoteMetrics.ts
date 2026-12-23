import type { OverlayConfig } from './config';

/** 7TV emotes are rendered noticeably larger than native Twitch emotes. */
export const SEVEN_TV_EMOTE_SCALE = 1.35;

export function isSevenTvEmote(src: string): boolean {
  try {
    const host = new URL(src, 'https://cdn.7tv.app').hostname.toLowerCase();
    return host === '7tv.app' || host.endsWith('.7tv.app');
  } catch {
    return /7tv\.app/i.test(src);
  }
}

export function emoteBoxSize(cfg: OverlayConfig, src: string): number {
  return isSevenTvEmote(src) ? Math.round(cfg.fontSize * SEVEN_TV_EMOTE_SCALE) : cfg.fontSize;
}
