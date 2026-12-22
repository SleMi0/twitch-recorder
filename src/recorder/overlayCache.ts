import type { OverlayConfig } from '../overlay/config';
import {
  layoutOverlay,
  type HasEmote,
  type MeasureText,
  type OverlayBlock,
} from '../overlay/layout';
import type { ChatMessage } from '../shared/types';

/**
 * Caches chat overlay layout between frames. Recomputing wrapping for up to 200
 * buffered messages on every 30fps tick wasted CPU; now layout runs on new chat
 * (throttled), every 200ms for TTL/fades, or immediately when config changes.
 */
export class OverlayLayoutCache {
  private blocks: OverlayBlock[] = [];
  private lastAt = Number.NEGATIVE_INFINITY;
  private cfgKey = '';
  private dirty = true;

  invalidate(): void {
    this.dirty = true;
  }

  get(
    messages: ChatMessage[],
    now: number,
    cfg: OverlayConfig,
    measureText: MeasureText,
    hasEmote: HasEmote = () => true,
    minIntervalMs = 100,
    refreshMs = 200,
  ): OverlayBlock[] {
    const cfgKey = [
      cfg.fontSize, cfg.lineHeight, cfg.maxWidth, cfg.marginRight, cfg.marginBottom,
      cfg.padding, cfg.ttlMs, cfg.fadeMs, cfg.maxLines,
    ].join(':');
    if (cfgKey !== this.cfgKey) {
      this.cfgKey = cfgKey;
      this.dirty = true;
      this.lastAt = Number.NEGATIVE_INFINITY;
    }
    const elapsed = now - this.lastAt;
    const neverLaidOut = this.lastAt === Number.NEGATIVE_INFINITY;
    if (neverLaidOut || elapsed >= refreshMs || (this.dirty && elapsed >= minIntervalMs)) {
      this.blocks = layoutOverlay(messages, now, cfg, measureText, hasEmote);
      this.lastAt = now;
      this.dirty = false;
    }
    return this.blocks;
  }
}
