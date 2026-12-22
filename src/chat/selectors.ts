export const CHAT_SELECTORS = {
  // Verified against live twitch.tv DOM (2026-12-22): the chat lives inside
  // [data-test-selector="chat-room-component-layout"]; older scroller classes
  // are kept as fallbacks.
  root: '[data-test-selector="chat-room-component-layout"], .chat-room, [data-test-selector="chat-scroller"], .chat-scroller',
  line: '[data-a-target="chat-line-message"], .chat-line__message',
  username: '[data-a-target="chat-message-username"]',
  body: '.chat-line__message-body, [data-a-target="chat-line-message-body"]',
  emote: 'img.chat-image, img.chat-line__message--emote',
  text: 'span.text-fragment, span.mention-fragment, [data-a-target="chat-message-text"], [data-a-target="chat-message-mention"]',
};
