import type { ChatMessage, ChatPart } from '../shared/types';
import { CHAT_SELECTORS } from './selectors';

export function parseChatLine(line: Element, id: string, ts: number): ChatMessage | null {
  const usernameEl = line.querySelector(CHAT_SELECTORS.username);
  const author = usernameEl?.textContent?.trim();
  if (!usernameEl || !author) return null;

  const color = (usernameEl as HTMLElement).style.color || '#ffffff';
  const bodyEl = line.querySelector(CHAT_SELECTORS.body) ?? line;
  const parts: ChatPart[] = [];

  for (const el of bodyEl.querySelectorAll(`${CHAT_SELECTORS.emote}, ${CHAT_SELECTORS.text}`)) {
    if (el.tagName === 'IMG') {
      const src = el.getAttribute('src');
      if (!src) continue;
      parts.push({ type: 'emote', alt: el.getAttribute('alt') ?? '', src });
    } else {
      const text = el.textContent;
      if (text) parts.push({ type: 'text', text });
    }
  }

  if (parts.length === 0) return null;
  return { id, ts, author, color, parts };
}
