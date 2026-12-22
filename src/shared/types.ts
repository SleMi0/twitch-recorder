export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'emote'; alt: string; src: string };

export interface ChatMessage {
  id: string;
  ts: number;
  author: string;
  color: string;
  parts: ChatPart[];
}
