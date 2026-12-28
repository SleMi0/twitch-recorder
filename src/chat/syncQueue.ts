import type { ChatMessage } from '../shared/types';

export const CHAT_PENDING_LIMIT = 4000;
export const CHAT_RELEASE_EPSILON_MS = 50;
export const MAX_FALLBACK_LATENCY_SECONDS = 120;

export interface ChatSyncClockSample {
  /** Wall-clock date of the currently displayed video frame (from PDT). */
  playingDate?: Date | null;
  /** Media element currentTime. */
  currentTime: number;
  /** hls.js latency fallback used only before any PDT anchor exists. */
  latency?: number;
  nowMs: number;
}

/**
 * Maps the playing video frame to wall-clock time. Twitch PDT (playingDate) is
 * the primary source; if PDT is temporarily missing (e.g. an ad/discontinuity
 * boundary), the last anchor is extrapolated by media time. Only when no anchor
 * has ever been available does it fall back to hls.latency, and never switches
 * estimators mid-stream.
 */
export class ChatSyncClock {
  private anchor: { mediaTime: number; wallMs: number } | null = null;

  reset(): void {
    this.anchor = null;
  }

  update(sample: ChatSyncClockSample): number | null {
    const playingDate = sample.playingDate;
    if (
      playingDate instanceof Date &&
      Number.isFinite(playingDate.getTime()) &&
      Number.isFinite(sample.currentTime)
    ) {
      this.anchor = { mediaTime: sample.currentTime, wallMs: playingDate.getTime() };
      return playingDate.getTime();
    }
    if (this.anchor && Number.isFinite(sample.currentTime)) {
      const delta = sample.currentTime - this.anchor.mediaTime;
      if (delta >= 0 && delta <= 120) {
        return this.anchor.wallMs + delta * 1000;
      }
      this.anchor = null;
    }
    const latency = sample.latency;
    if (typeof latency === 'number' && Number.isFinite(latency) && latency > 0) {
      return sample.nowMs - Math.min(latency, MAX_FALLBACK_LATENCY_SECONDS) * 1000;
    }
    return null;
  }
}

interface PendingItem {
  message: ChatMessage;
  /** Twitch server/wall-clock timestamp (ms) when the message was sent. */
  targetWallMs: number;
}

/**
 * Holds chat messages until the recorded video timeline reaches the wall-clock
 * moment the message was sent. Targets are absolute timestamps, so seek,
 * discontinuity and PDT mapping changes cannot leave stale media-time targets.
 */
export class ChatSyncQueue {
  private items: PendingItem[] = [];
  private dropped = 0;

  constructor(private readonly limit = CHAT_PENDING_LIMIT) {}

  get size(): number {
    return this.items.length;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  enqueue(message: ChatMessage, sentAtMs: number): void {
    const target = Number.isFinite(sentAtMs) && sentAtMs > 0 ? sentAtMs : Date.now();
    if (this.items.length >= this.limit) {
      // Drop the incoming message instead of evicting undelivered ones:
      // evicting the oldest under saturation discards messages before they
      // become due and would freeze the overlay for the whole stream.
      this.dropped++;
      return;
    }
    this.items.push({ message, targetWallMs: target });
  }

  release(
    playingWallMs: number,
    nowMs: number,
    epsilonMs = CHAT_RELEASE_EPSILON_MS,
  ): ChatMessage[] {
    if (!Number.isFinite(playingWallMs)) return [];
    const cutoff = playingWallMs + epsilonMs;
    const due: ChatMessage[] = [];
    const remaining: PendingItem[] = [];
    for (const item of this.items) {
      if (item.targetWallMs <= cutoff) {
        due.push({ ...item.message, ts: nowMs });
      } else {
        remaining.push(item);
      }
    }
    this.items = remaining;
    return due;
  }

  clear(): void {
    this.items = [];
    this.dropped = 0;
  }
}
