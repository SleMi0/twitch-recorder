export const HLS_STALL_TIMEOUT_MS = 60_000;
export const HLS_ENDLIST_DRAIN_TIMEOUT_MS = 30_000;

export interface HlsPlaylistInfo {
  live?: boolean;
  endSN?: number;
}

/**
 * Detects that a live HLS broadcast has ended so the recording can be stopped
 * and saved automatically:
 * - `details.live === false` means `#EXT-X-ENDLIST`: let the buffered tail
 *   finish playing (Hls.Events.MEDIA_ENDED / video ended) with a 30s fallback;
 * - a live playlist whose end sequence number stops advancing for 60s means
 *   the broadcaster/Twitch stopped publishing (Twitch does not always append
 *   EXT-X-ENDLIST when a stream goes down).
 */
export class HlsStreamEndTracker {
  private lastEndSN: number | null = null;
  private lastAdvanceAt: number;
  private endListAt: number | null = null;

  constructor(
    startedAt = Date.now(),
    private readonly stallTimeoutMs = HLS_STALL_TIMEOUT_MS,
    private readonly endListDrainTimeoutMs = HLS_ENDLIST_DRAIN_TIMEOUT_MS,
  ) {
    this.lastAdvanceAt = startedAt;
  }

  get playlistEnded(): boolean {
    return this.endListAt !== null;
  }

  /** Feed a successfully loaded level playlist; true means finalize now. */
  onPlaylistLoaded(details: HlsPlaylistInfo, now: number): boolean {
    if (details.live === false) {
      if (this.endListAt === null) this.endListAt = now;
      return now - this.endListAt >= this.endListDrainTimeoutMs;
    }
    if (
      typeof details.endSN === 'number' &&
      (this.lastEndSN === null || details.endSN > this.lastEndSN)
    ) {
      this.lastEndSN = details.endSN;
      this.lastAdvanceAt = now;
    }
    return this.isStalled(now);
  }

  /** Periodic check (draw tick): true when the stream should be considered ended. */
  isStalled(now: number): boolean {
    if (this.endListAt !== null) {
      return now - this.endListAt >= this.endListDrainTimeoutMs;
    }
    return now - this.lastAdvanceAt >= this.stallTimeoutMs;
  }
}
