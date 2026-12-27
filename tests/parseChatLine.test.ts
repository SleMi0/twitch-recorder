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
  it('extracts Twitch badges from the username area (tab mode)', () => {
    const html =
      '<div class="chat-line__message" data-a-target="chat-line-message">' +
      '<button data-a-target="chat-badge"><img alt="Moderator" class="chat-badge" src="https://static-cdn.jtvnw.net/badges/v1/mod/2"></button>' +
      '<button data-a-target="chat-message-username">Bob</button>' +
      '<span data-a-target="chat-line-message-body"><span class="text-fragment">hi</span></span></div>';
    const el = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
    expect(parseChatLine(el, 'm6', 6000)?.badges).toEqual([
      { alt: 'Moderator', url: 'https://static-cdn.jtvnw.net/badges/v1/mod/2' },
    ]);
  });

  it('parses third-party emote images injected into the message body (tab mode)', () => {
    const html =
      '<div class="chat-line__message" data-a-target="chat-line-message">' +
      '<button data-a-target="chat-message-username">Bob</button>' +
      '<span data-a-target="chat-line-message-body">' +
      '<span class="text-fragment">nice </span>' +
      '<img class="seventv-emote" alt="KEKW" src="https://cdn.7tv.app/emote/k1/2x.webp">' +
      '</span></div>';
    const el = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
    expect(parseChatLine(el, 'm5', 5000)?.parts).toEqual([
      { type: 'text', text: 'nice ' },
      {
        type: 'emote',
        alt: 'KEKW',
        src: 'https://cdn.7tv.app/emote/k1/2x.webp',
        animatedSrc: 'https://cdn.7tv.app/emote/k1/2x.gif',
      },
    ]);
  });

  it('leaves 7TV GIF emote URLs without a second animated source', () => {
    const html =
      '<div class="chat-line__message" data-a-target="chat-line-message">' +
      '<button data-a-target="chat-message-username">Bob</button>' +
      '<span data-a-target="chat-line-message-body">' +
      '<img class="seventv-emote" alt="SteerR" src="https://cdn.7tv.app/emote/k1/2x.gif">' +
      '</span></div>';
    const el = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
    expect(parseChatLine(el, 'm9', 9000)?.parts).toEqual([
      { type: 'emote', alt: 'SteerR', src: 'https://cdn.7tv.app/emote/k1/2x.gif' },
    ]);
  });

  it('extracts the Twitch login from data-a-user for 7TV cosmetics', () => {
    const html =
      '<div class="chat-line__message" data-a-target="chat-line-message" data-a-user="Alice_01">' +
      '<button data-a-target="chat-message-username">Alice</button>' +
      '<span data-a-target="chat-line-message-body"><span class="text-fragment">hi</span></span></div>';
    const el = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
    expect(parseChatLine(el, 'm7', 7000)).toMatchObject({ author: 'Alice', userLogin: 'alice_01' });
    const nested =
      '<div class="chat-line__message"><span data-a-user="Bob_2" data-a-target="chat-message-username">Bob</span>' +
      '<span class="chat-line__message-body"><span class="text-fragment">yo</span></span></div>';
    const el2 = new DOMParser().parseFromString(nested, 'text/html').body.firstElementChild!;
    expect(parseChatLine(el2, 'm8', 8000)?.userLogin).toBe('bob_2');
  });

  it('parses mention fragments and real Twitch emote markup', () => {
    const html =
      '<div class="chat-line__message" data-a-target="chat-line-message">' +
      '<span class="chat-author__display-name" data-a-target="chat-message-username" style="color: rgb(1, 2, 3);">Bob</span>' +
      '<span data-a-target="chat-line-message-body" dir="auto">' +
      '<span class="mention-fragment" data-a-target="chat-message-mention">@Caedrel</span>' +
      '<span class="text-fragment" data-a-target="chat-message-text"> hi </span>' +
      '<span class="chat-line__message--emote-button" data-a-target="emote-name"><img alt="&lt;3" class="image--MnE5S chat-line__message--emote" src="https://static-cdn.jtvnw.net/emoticons/v2/555555584/default/light/1.0"></span>' +
      '</span></div>';
    const el = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
    expect(parseChatLine(el, 'm4', 4000)).toEqual({
      id: 'm4', ts: 4000, author: 'Bob', color: 'rgb(1, 2, 3)',
      parts: [
        { type: 'text', text: '@Caedrel' },
        { type: 'text', text: ' hi ' },
        { type: 'emote', alt: '<3', src: 'https://static-cdn.jtvnw.net/emoticons/v2/555555584/default/light/1.0' },
      ],
    });
  });
});
