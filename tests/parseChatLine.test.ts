import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseChatLine } from '../src/chat/parseChatLine';
import { CHAT_SELECTORS } from '../src/chat/selectors';

const doc = new DOMParser().parseFromString(
  readFileSync('tests/fixtures/chat-lines.html', 'utf8'), 'text/html');
const lines = doc.querySelectorAll(CHAT_SELECTORS.line);

describe('parseChatLine', () => {
  it('parses author, color and text', () => {
    expect(parseChatLine(lines[0], 'm1', 1000)).toEqual({
      id: 'm1', ts: 1000, author: 'Alice', color: 'rgb(0, 255, 0)',
      parts: [{ type: 'text', text: 'hello world' }],
    });
  });
  it('parses mixed text and emotes in order', () => {
    const msg = parseChatLine(lines[1], 'm2', 2000);
    expect(msg?.color).toBe('#ffffff');
    expect(msg?.parts).toEqual([
      { type: 'text', text: 'hi ' },
      { type: 'emote', alt: 'Kappa', src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' },
      { type: 'text', text: '!' },
    ]);
  });
  it('returns null when username or body is missing', () => {
    expect(parseChatLine(lines[2], 'm3', 3000)).toBeNull();
  });
});
