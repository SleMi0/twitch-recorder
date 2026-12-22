export const CHAT_SELECTORS = {
  root: '[data-test-selector="chat-scroller"], .chat-scroller',
  line: '[data-a-target="chat-line-message"], .chat-line__message',
  username: '[data-a-target="chat-message-username"]',
  body: '.chat-line__message-body, [data-a-target="chat-line-message-body"]',
  emote: 'img.chat-image, img.chat-line__message--emote',
  text: 'span.text-fragment, [data-a-target="chat-message-text"]',
};
