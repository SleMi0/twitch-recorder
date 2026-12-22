import { CHAT_SELECTORS } from './chat/selectors';
import { ChatWatcher } from './chat/watcher';

interface IncomingMessage {
  type?: string;
  sessionId?: string;
}

let watcher: ChatWatcher | null = null;
let waitObserver: MutationObserver | null = null;
let waitTimer: ReturnType<typeof setTimeout> | null = null;
let startToken = 0;
let activeSessionId: string | null = null;

function stopWatcher(): void {
  watcher?.stop();
  watcher = null;
  waitObserver?.disconnect();
  waitObserver = null;
  if (waitTimer !== null) {
    clearTimeout(waitTimer);
    waitTimer = null;
  }
}

function waitForChatRoot(timeoutMs = 15000): Promise<Element | null> {
  const existing = document.querySelector(CHAT_SELECTORS.root);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      const root = document.querySelector(CHAT_SELECTORS.root);
      if (!root) return;
      observer.disconnect();
      if (waitTimer !== null) clearTimeout(waitTimer);
      waitTimer = null;
      waitObserver = null;
      resolve(root);
    });
    waitObserver = observer;
    waitTimer = setTimeout(() => {
      observer.disconnect();
      waitObserver = null;
      waitTimer = null;
      resolve(null);
    }, timeoutMs);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
}

async function startChat(sessionId: string): Promise<void> {
  stopWatcher();
  activeSessionId = sessionId;
  const token = ++startToken;
  const root = await waitForChatRoot();
  if (token !== startToken || !root) return;

  const w = new ChatWatcher(root, (message) => {
    void chrome.runtime
      .sendMessage({ target: 'offscreen', type: 'CHAT_MESSAGE', sessionId, message })
      .catch(() => {});
  });
  watcher = w;
  w.start();
}

chrome.runtime.onMessage.addListener((msg: IncomingMessage) => {
  if (msg?.type === 'CHAT_START' && typeof msg.sessionId === 'string') {
    void startChat(msg.sessionId);
  } else if (msg?.type === 'CHAT_STOP') {
    startToken++;
    activeSessionId = null;
    stopWatcher();
  }
});

// Leaving the page (navigation to another site, closing) must end the recording:
// Chrome keeps the tabCapture stream alive across in-tab navigations, so the
// offscreen track does not always fire 'ended'.
window.addEventListener('pagehide', () => {
  const sessionId = activeSessionId;
  if (!sessionId) return;
  activeSessionId = null;
  void chrome.runtime
    .sendMessage({ target: 'background', type: 'CHAT_PAGE_LEAVING', sessionId })
    .catch(() => {});
});
