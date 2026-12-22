import type { ChatMessage } from '../shared/types';
import { parseChatLine } from './parseChatLine';
import { CHAT_SELECTORS } from './selectors';

export interface ChatWatcherDeps {
  now?: () => number;
  nextId?: () => string;
}

export class ChatWatcher {
  private seen = new WeakSet<Element>();
  private observer: MutationObserver | null = null;
  private readonly now: () => number;
  private readonly nextId: () => string;

  constructor(
    private readonly root: Element,
    private readonly onMessage: (m: ChatMessage) => void,
    deps: ChatWatcherDeps = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.nextId = deps.nextId ?? (() => crypto.randomUUID());
  }

  start(): void {
    if (this.observer) return;
    this.root.querySelectorAll(CHAT_SELECTORS.line).forEach((el) => this.seen.add(el));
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
        if (closest) this.process(closest);
        el.querySelectorAll(CHAT_SELECTORS.line).forEach((line) => this.process(line));
      }
    }
  }

  private process(line: Element): void {
    if (this.seen.has(line)) return;
    this.seen.add(line);
    const msg = parseChatLine(line, this.nextId(), this.now());
    if (msg) this.onMessage(msg);
  }
}
