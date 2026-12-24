import type { ChatMessage } from '../shared/types';
import { parseChatLine } from './parseChatLine';
import { CHAT_SELECTORS } from './selectors';

export interface ChatWatcherDeps {
  now?: () => number;
  nextId?: () => string;
  /** How many already visible chat lines to show immediately on start. */
  seedLimit?: number;
}

export class ChatWatcher {
  private seen = new WeakSet<Element>();
  private seenAuthors = new Set<string>();
  private observer: MutationObserver | null = null;
  private readonly now: () => number;
  private readonly nextId: () => string;
  private readonly seedLimit: number;

  constructor(
    private readonly root: Element,
    private readonly onMessage: (m: ChatMessage) => void,
    deps: ChatWatcherDeps = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.nextId = deps.nextId ?? (() => crypto.randomUUID());
    this.seedLimit = deps.seedLimit ?? 6;
  }

  start(): void {
    if (this.observer) return;
    const existing = Array.from(this.root.querySelectorAll(CHAT_SELECTORS.line));
    existing.forEach((el) => this.seen.add(el));

    // Overlay should appear immediately even on quiet chats or right after start.
    if (this.seedLimit > 0) {
      for (const line of existing.slice(-this.seedLimit)) {
        const msg = parseChatLine(line, '', this.now());
        if (msg) this.emit(msg);
      }
    }

    this.observer = new MutationObserver((records) => this.handle(records));
    this.observer.observe(this.root, { childList: true, subtree: true });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private handle(records: MutationRecord[]): void {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = node as Element;
        const closest = el.closest(CHAT_SELECTORS.line);
        if (closest) {
          this.process(closest);
          continue;
        }
        el.querySelectorAll(CHAT_SELECTORS.line).forEach((line) => this.process(line));
      }
    }
  }

  private process(line: Element): void {
    if (this.seen.has(line)) return;
    const msg = parseChatLine(line, '', this.now());
    // A line can be inserted before React fills in its author/body; if parsing
    // fails, leave it unseen so a later mutation retries it.
    if (!msg) return;
    this.seen.add(line);
    this.emit(msg);
  }

  private emit(msg: ChatMessage): void {
    // Twitch's DOM does not expose the IRC first-msg flag, so tab mode marks
    // the first message of each author seen in the current recording.
    const key = (msg.userLogin ?? msg.author).trim().toLowerCase();
    const isFirst = key.length > 0 && !this.seenAuthors.has(key);
    if (key.length > 0) this.seenAuthors.add(key);
    this.onMessage({
      ...msg,
      id: this.nextId(),
      ...(isFirst ? { firstMessage: true } : {}),
    });
  }
}
