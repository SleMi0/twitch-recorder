import type { ChatMessage } from '../shared/types';

export class ChatBuffer {
  private readonly messages: ChatMessage[] = [];
  private readonly limit: number;

  constructor(limit = 200) {
    this.limit = limit;
  }

  push(message: ChatMessage): void {
    this.messages.push(message);
    if (this.messages.length > this.limit) {
      this.messages.splice(0, this.messages.length - this.limit);
    }
  }

  snapshot(): ChatMessage[] {
    return this.messages.slice();
  }

  clear(): void {
    this.messages.length = 0;
  }
}
