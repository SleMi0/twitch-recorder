import type { OverlayConfig } from './config';

/** Emotes are rendered noticeably larger than chat text, as in native Twitch/7TV chat. */
export const EMOTE_SCALE = 1.35;
/** 7TV emotes are rendered larger than native Twitch emotes. */
export const SEVEN_TV_EMOTE_SCALE = 1.8;

export function isSevenTvEmote(src: string): boolean {
  try {
    const host = new URL(src, 'https://cdn.7tv.app').hostname.toLowerCase();
    return host === '7tv.app' || host.endsWith('.7tv.app');
  } catch {
    return /7tv\.app/i.test(src);
  }
}

export function emoteBoxSize(cfg: OverlayConfig, src: string): number {
  return Math.round(cfg.fontSize * (isSevenTvEmote(src) ? SEVEN_TV_EMOTE_SCALE : EMOTE_SCALE));
}
