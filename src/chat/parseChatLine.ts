import type { ChatBadge, ChatMessage, ChatPart } from '../shared/types';
import { CHAT_SELECTORS } from './selectors';
import { sevenTvAnimatedGifUrl } from './sevenTv';

const BADGE_SELECTOR =
  'img.chat-badge, [data-a-target="chat-badge"] img, img[class*="seventv-badge"], [class*="seventv-badge"] img';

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
      const animatedSrc = sevenTvAnimatedGifUrl(src);
      parts.push({
        type: 'emote',
        alt: el.getAttribute('alt') ?? '',
        src,
        ...(animatedSrc ? { animatedSrc } : {}),
      });
    } else {
      const text = el.textContent;
      if (text) parts.push({ type: 'text', text });
    }
  }

  if (parts.length === 0) return null;

  const badges: ChatBadge[] = [];
  for (const img of line.querySelectorAll(BADGE_SELECTOR)) {
    const url = img.getAttribute('src');
    if (!url) continue;
    badges.push({ alt: img.getAttribute('alt') ?? '', url });
  }
  const rawLogin = line.getAttribute('data-a-user') ?? usernameEl.getAttribute('data-a-user') ?? '';
  const userLogin = rawLogin.trim().toLowerCase() || undefined;
  return {
    id,
    ts,
    author,
    color,
    parts,
    ...(badges.length ? { badges } : {}),
    ...(userLogin ? { userLogin } : {}),
  };
}
