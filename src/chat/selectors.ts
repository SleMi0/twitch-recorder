export const CHAT_SELECTORS = {
  // Kept for diagnostics/tests; ChatWatcher observes the whole page body so a
  // remounted or relocated chat container cannot stop chat capture.
  root: '[data-test-selector="chat-room-component-layout"], .chat-room, [data-test-selector="chat-scroller"], .chat-scroller',
  line: '[data-a-target="chat-line-message"], .chat-line__message',
  username:
    '[data-a-target="chat-message-username"], [data-test-selector="message-username"], .chat-author__display-name',
  body: '.chat-line__message-body, [data-a-target="chat-line-message-body"]',
  emote: 'img.chat-image, img.chat-line__message--emote, .chat-line__message-body img, [data-a-target="chat-line-message-body"] img',
  text: 'span.text-fragment, span.mention-fragment, [data-a-target="chat-message-text"], [data-a-target="chat-message-mention"]',
};
