export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'emote'; alt: string; src: string };

export interface ChatBadge {
  alt: string;
  url: string;
}

export interface PaintStop {
  at: number;
  color: string;
}

export type PaintLayer =
  | { type: 'solid'; color: string }
  | { type: 'linear-gradient'; angle: number; repeating: boolean; stops: PaintStop[] }
  | { type: 'radial-gradient'; shape: string; repeating: boolean; stops: PaintStop[] }
  | { type: 'image'; images: string[]; opacity?: number };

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
  paint?: NickPaint | null;
  userId?: string;
}
