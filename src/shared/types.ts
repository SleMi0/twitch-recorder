export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'emote'; alt: string; src: string; animatedSrc?: string };

export interface ChatBadge {
  alt: string;
  url: string;
  /** Animated GIF variant (decoded frame-by-frame for animated 7TV badges). */
  animatedUrl?: string;
}

export interface PaintStop {
  at: number;
  color: string;
}

export type PaintLayer =
  | { type: 'solid'; color: string }
  | { type: 'linear-gradient'; angle: number; repeating: boolean; stops: PaintStop[] }
  | { type: 'radial-gradient'; shape: string; repeating: boolean; stops: PaintStop[] }
  | { type: 'image'; images: string[]; animated?: string; opacity?: number };

export interface PaintShadow {
  color: string;
  offsetX: number;
  offsetY: number;
  blur: number;
}

export interface NickPaint {
  layers: Array<PaintLayer & { opacity?: number }>;
  shadows: PaintShadow[];
}

export interface ChatMessage {
  id: string;
  ts: number;
  author: string;
  color: string;
  parts: ChatPart[];
  badges?: ChatBadge[];
  /** Twitch `first-msg` tag (tabless IRC) or first DOM message per author (tab mode). */
  firstMessage?: boolean;
  paint?: NickPaint | null;
  /** Twitch numeric user id (IRC tags in tabless mode). */
  userId?: string;
  /** Twitch server send time in epoch milliseconds (`tmi-sent-ts` IRC tag). */
  sentAt?: number;
  /** Twitch login from the chat DOM (tab mode), used to resolve 7TV styles. */
  userLogin?: string;
}
