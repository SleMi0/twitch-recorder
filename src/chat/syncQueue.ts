import type { ChatMessage } from '../shared/types';

const MAX_DELAY_SECONDS = 120;
const RELEASE_EPSILON_SECONDS = 0.05;

export interface LiveLatencySource {
  /** Wall-clock date of the currently playing video frame (from PDT). */
  playingDate?: Date | null;
  /** hls.js estimate of seconds between playback position and live edge. */
  latency?: number;
}

/**
 * Chat over Twitch IRC arrives near real time, while HLS playback (server
 * pipeline + hls.js safety buffer) is behind live. Estimate how many seconds
 * of video the viewer is behind the chat's wall-clock time.
 */
export function estimateChatDelaySeconds(source: LiveLatencySource, nowMs: number): number {
  const playingDate = source.playingDate;
  if (playingDate instanceof Date && Number.isFinite(playingDate.getTime())) {
    const diff = (nowMs - playingDate.getTime()) / 1000;
    if (diff >= 0 && diff <= MAX_DELAY_SECONDS) return diff;
  }
  const latency = source.latency;
  if (typeof latency === 'number' && Number.isFinite(latency) && latency > 0) {
    return Math.min(latency, MAX_DELAY_SECONDS);
  }
  return 0;
}

interface PendingItem {
  message: ChatMessage;
  targetPosition: number;
}

/**
 * Holds chat messages until the recorded/displayed video timeline reaches the
 * live position the message belongs to. `currentTime` and `latencySeconds` are
 * captured at IRC arrival, so the message appears when the delayed video shows
 * the moment the chat was sent (stable across buffering stalls).
 */
export class ChatSyncQueue {
  private items: PendingItem[] = [];

  constructor(private readonly limit = 200) {}

  get size(): number {
    return this.items.length;
  }

  enqueue(message: ChatMessage, currentTime: number, latencySeconds: number): void {
    const position = Number.isFinite(currentTime) ? currentTime : 0;
    const latency =
      Number.isFinite(latencySeconds) && latencySeconds > 0
        ? Math.min(latencySeconds, MAX_DELAY_SECONDS)
        : 0;
    this.items.push({ message, targetPosition: position + latency });
    if (this.items.length > this.limit) {
      this.items.splice(0, this.items.length - this.limit);
    }
  }

  release(currentTime: number, now: number): ChatMessage[] {
    if (!Number.isFinite(currentTime)) return [];
    const cutoff = currentTime + RELEASE_EPSILON_SECONDS;
    const due: ChatMessage[] = [];
    const remaining: PendingItem[] = [];
    for (const item of this.items) {
      if (item.targetPosition <= cutoff) {
        due.push({ ...item.message, ts: now });
      } else {
        remaining.push(item);
      }
    }
    this.items = remaining;
    return due;
  }

  clear(): void {
    this.items = [];
  }
}
