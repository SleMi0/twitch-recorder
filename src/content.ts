import { ChatWatcher } from './chat/watcher';

interface IncomingMessage {
  type?: string;
  sessionId?: string;
}

let watcher: ChatWatcher | null = null;
let activeSessionId: string | null = null;

function stopWatcher(): void {
  watcher?.stop();
  watcher = null;
}

function startChat(sessionId: string): void {
  stopWatcher();
  activeSessionId = sessionId;

  // Observe the whole page instead of a chat root selector: Twitch remounts the
  // chat container on layout/route changes, and chat markup can move between
  // wrappers. Line selectors live in CHAT_SELECTORS.
  const target = document.body ?? document.documentElement;
  if (!target) return;

  const w = new ChatWatcher(target, (message) => {
    void chrome.runtime
      .sendMessage({ target: 'offscreen', type: 'CHAT_MESSAGE', sessionId, message })
      .catch(() => {});
  });
  watcher = w;
  w.start();
}

chrome.runtime.onMessage.addListener((msg: IncomingMessage) => {
  if (msg?.type === 'CHAT_START' && typeof msg.sessionId === 'string') {
    startChat(msg.sessionId);
  } else if (msg?.type === 'CHAT_STOP') {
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
