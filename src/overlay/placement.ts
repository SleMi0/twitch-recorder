import type { OverlayConfig } from './config';
import { overlayBlockGap, overlayInnerPad } from './config';

export type ChatPlacement = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
export type ChatPlacementMode = 'auto' | ChatPlacement;

// Top corners first: with equal scores (or when every corner has motion) the
// overlay prefers the top of the frame, keeping it away from bottom webcams.
export const PLACEMENT_ORDER: ChatPlacement[] = [
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
];

export const CHAT_PLACEMENT_MODES: ChatPlacementMode[] = [
  'auto',
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
];

export function isChatPlacement(value: unknown): value is ChatPlacement {
  return (
    value === 'top-right' ||
    value === 'top-left' ||
    value === 'bottom-right' ||
    value === 'bottom-left'
  );
}

export function isChatPlacementMode(value: unknown): value is ChatPlacementMode {
  return value === 'auto' || isChatPlacement(value);
}

export function resolveInitialPlacement(mode: unknown): {
  mode: ChatPlacementMode;
  placement: ChatPlacement;
} {
  if (isChatPlacement(mode)) return { mode, placement: mode };
  return { mode: 'auto', placement: 'top-right' };
}

export function isBottomPlacement(placement: ChatPlacement): boolean {
  return placement === 'bottom-right' || placement === 'bottom-left';
}

export interface PanelSize {
  width: number;
  height: number;
}

export function panelDimensions(cfg: OverlayConfig): PanelSize {
  const gap = overlayBlockGap(cfg);
  const innerPad = overlayInnerPad(cfg);
  return {
    width: cfg.maxWidth + 2 * cfg.padding,
    height: cfg.maxLines * cfg.lineHeight + (cfg.maxLines - 1) * gap + innerPad * 2,
  };
}

export interface PanelRect extends PanelSize {
  x: number;
  y: number;
}

export function panelRect(
  cfg: OverlayConfig,
  placement: ChatPlacement,
  canvasWidth: number,
  canvasHeight: number,
): PanelRect {
  const { width, height } = panelDimensions(cfg);
  const right = placement === 'bottom-right' || placement === 'top-right';
  const bottom = isBottomPlacement(placement);
  return {
    x: right ? canvasWidth - cfg.marginRight - width : cfg.marginRight,
    y: bottom ? canvasHeight - cfg.marginBottom - height : cfg.marginBottom,
    width,
    height,
  };
}

export interface LumaFrame {
  width: number;
  height: number;
  luma: Float32Array;
}

/**
 * Rolling motion heatmap: pixel luma difference between two frames ~200ms
 * apart, peak-held with decay so a region that moved recently stays "hot"
 * for ~10-15 seconds (webcam stays flagged even during short pauses).
 */
export function updateMotionMap(
  previous: LumaFrame | null,
  current: LumaFrame,
  oldMap: Float32Array | null,
  decay = 0.85,
  elapsedMs = 1000,
): Float32Array {
  const length = current.width * current.height;
  const map = new Float32Array(length);
  const validPrev =
    previous && previous.width === current.width && previous.height === current.height && previous.luma.length === length
      ? previous.luma
      : null;
  const old = oldMap && oldMap.length === length ? oldMap : null;
  const effectiveDecay = decay ** (Math.max(0, elapsedMs) / 1000);
  for (let i = 0; i < length; i++) {
    const diff = validPrev ? Math.abs(current.luma[i] - validPrev[i]) : 0;
    const remembered = old ? old[i] * effectiveDecay : 0;
    map[i] = diff > remembered ? diff : remembered;
  }
  return map;
}

export interface CornerAnalysis {
  scores: Record<ChatPlacement, number>;
  motion: Record<ChatPlacement, number>;
  webcam: Record<ChatPlacement, boolean>;
}

interface CornerRegion {
  x0: number;
  y0: number;
  width: number;
  height: number;
}

function cornerRegion(
  placement: ChatPlacement,
  width: number,
  height: number,
  panelWidthFraction: number,
  panelHeightFraction: number,
  marginXFraction: number,
  marginYFraction: number,
): CornerRegion {
  const w = Math.max(1, Math.min(width, Math.ceil(width * Math.min(1, Math.max(0, panelWidthFraction)))));
  const h = Math.max(1, Math.min(height, Math.ceil(height * Math.min(1, Math.max(0, panelHeightFraction)))));
  const marginX = Math.round(width * Math.min(0.5, Math.max(0, marginXFraction)));
  const marginY = Math.round(height * Math.min(0.5, Math.max(0, marginYFraction)));
  const right = placement === 'bottom-right' || placement === 'top-right';
  const bottom = isBottomPlacement(placement);
  const x0 = Math.max(0, Math.min(width - w, right ? width - marginX - w : marginX));
  const y0 = Math.max(0, Math.min(height - h, bottom ? height - marginY - h : marginY));
  return { x0, y0, width: w, height: h };
}

/** Minimum average motion for a bottom corner to be treated as a webcam. */
export const BOTTOM_WEBCAM_MIN_MOTION = 1.2;
/** Relative share of the busiest corner needed for a bottom webcam flag. */
export const BOTTOM_WEBCAM_MOTION_RATIO = 0.12;
/**
 * A small inset webcam (e.g. the channel streamer in the bottom corner) can
 * cover only a tiny part of the corner region, so its averaged motion gets
 * diluted. A local cluster of persistent motion is also treated as a webcam.
 */
export const BOTTOM_WEBCAM_HOT_MOTION = 3;
export const BOTTOM_WEBCAM_HOT_FRACTION = 0.04;
export const BOTTOM_WEBCAM_HOT_MIN_MEAN = 0.25;

/**
 * Busyness per corner = 4 * rolling motion + spatial edge detail.
 *
 * Webcam detection:
 * - bottom corners are where webcams usually sit. A webcam can cover only a
 *   part of the corner region or sit still-ish, so its averaged motion looks
 *   small compared with gameplay/movies. Bottom corners therefore get a lower
 *   threshold: any sustained motion >= 1.2 (and >= 12% of the busiest corner)
 *   marks them as a webcam;
 * - top corners use the stricter threshold (>= 4 and >= 55% of the busiest
 *   corner), so busy gameplay up top is not mistaken for a webcam.
 *
 * The picker ranks non-webcam corners above webcam corners; when every corner
 * has motion it prefers top corners, so the chat does not land on bottom
 * webcams on busy frames.
 */
export function computeCornerAnalysis(
  frame: LumaFrame,
  motionMap: Float32Array,
  panelWidthFraction: number,
  panelHeightFraction: number,
  motionWeight = 4,
  marginXFraction = 0,
  marginYFraction = 0,
): CornerAnalysis {
  const { width, height, luma } = frame;
  const scores: Record<ChatPlacement, number> = {
    'bottom-right': 0,
    'bottom-left': 0,
    'top-right': 0,
    'top-left': 0,
  };
  const motion: Record<ChatPlacement, number> = {
    'bottom-right': 0,
    'bottom-left': 0,
    'top-right': 0,
    'top-left': 0,
  };
  const hot: Record<ChatPlacement, number> = {
    'bottom-right': 0,
    'bottom-left': 0,
    'top-right': 0,
    'top-left': 0,
  };
  const hasMotionMap = motionMap.length === luma.length;

  for (const placement of PLACEMENT_ORDER) {
    const region = cornerRegion(
      placement,
      width,
      height,
      panelWidthFraction,
      panelHeightFraction,
      marginXFraction,
      marginYFraction,
    );
    const bottom = isBottomPlacement(placement);
    let spatial = 0;
    let motionSum = 0;
    let hotCount = 0;
    let count = 0;
    for (let y = region.y0; y < region.y0 + region.height; y++) {
      for (let x = region.x0; x < region.x0 + region.width; x++) {
        const i = y * width + x;
        const v = luma[i];
        if (x + 1 < width) spatial += Math.abs(luma[i + 1] - v);
        if (y + 1 < height) spatial += Math.abs(luma[i + width] - v);
        if (hasMotionMap) {
          motionSum += motionMap[i];
          if (bottom && motionMap[i] >= BOTTOM_WEBCAM_HOT_MOTION) hotCount++;
        }
        count++;
      }
    }
    if (count === 0) continue;
    motion[placement] = motionSum / count;
    hot[placement] = hotCount / count;
    scores[placement] = (spatial + motionWeight * motionSum) / count;
  }

  const maxMotion = Math.max(...PLACEMENT_ORDER.map((p) => motion[p]));
  const topThreshold = Math.max(4, maxMotion * 0.55);
  const bottomThreshold = Math.max(
    BOTTOM_WEBCAM_MIN_MOTION,
    maxMotion * BOTTOM_WEBCAM_MOTION_RATIO,
  );
  const webcam: Record<ChatPlacement, boolean> = {
    'bottom-right': false,
    'bottom-left': false,
    'top-right': false,
    'top-left': false,
  };
  for (const placement of PLACEMENT_ORDER) {
    if (maxMotion <= 0) {
      webcam[placement] = false;
    } else if (isBottomPlacement(placement)) {
      const sustained = motion[placement] >= bottomThreshold;
      const localized =
        hot[placement] >= BOTTOM_WEBCAM_HOT_FRACTION &&
        motion[placement] >= BOTTOM_WEBCAM_HOT_MIN_MEAN;
      webcam[placement] = sustained || localized;
    } else {
      webcam[placement] = motion[placement] >= topThreshold;
    }
  }
  return { scores, motion, webcam };
}

export interface PlacementPickerOptions {
  initial?: ChatPlacement;
  startedAt: number;
  warmupMs?: number;
  decisionIntervalMs?: number;
  switchMargin?: number;
  confirmations?: number;
  dwellMs?: number;
  webcamConfirmations?: number;
  minMoveIntervalMs?: number;
}

/**
 * Stable chat placement:
 * - first 10s = warm-up, then choose the initial corner once; a non-webcam
 *   corner always beats a webcam corner, and when every corner has motion the
 *   top corners win;
 * - decisions only every 10s;
 * - normal move: challenger is better by >= 40% for 3 decisions in a row and
 *   >= 90s passed since the last move; never moves into a flagged webcam;
 * - webcam exception: if the current corner is a webcam for 3 decisions in a
 *   row, move to the best non-webcam corner after >= 60s since the last move;
 * - after any move the 90s dwell starts again.
 */
export class PlacementPicker {
  current: ChatPlacement;
  private readonly initial: ChatPlacement;
  private readonly startedAt: number;
  private readonly warmupMs: number;
  private readonly decisionIntervalMs: number;
  private readonly switchMargin: number;
  private readonly confirmations: number;
  private readonly dwellMs: number;
  private readonly webcamConfirmations: number;
  private readonly minMoveIntervalMs: number;

  private lastDecisionAt: number;
  private lastMoveAt: number;
  private settled = false;
  private challenger: ChatPlacement | null = null;
  private challengerStreak = 0;
  private webcamStreak = 0;

  constructor(options: PlacementPickerOptions) {
    this.initial = options.initial ?? 'top-right';
    this.current = this.initial;
    this.startedAt = options.startedAt;
    this.warmupMs = options.warmupMs ?? 10_000;
    this.decisionIntervalMs = options.decisionIntervalMs ?? 10_000;
    this.switchMargin = options.switchMargin ?? 0.4;
    this.confirmations = options.confirmations ?? 3;
    this.dwellMs = options.dwellMs ?? 90_000;
    this.webcamConfirmations = options.webcamConfirmations ?? 3;
    this.minMoveIntervalMs = options.minMoveIntervalMs ?? 60_000;
    this.lastDecisionAt = this.startedAt - this.decisionIntervalMs + this.warmupMs;
    this.lastMoveAt = this.startedAt;
  }

  get isSettled(): boolean {
    return this.settled;
  }

  private rank(analysis: CornerAnalysis, placement: ChatPlacement): [number, number, number] {
    const anyCalm = PLACEMENT_ORDER.some((p) => !analysis.webcam[p]);
    const webcamTier = analysis.webcam[placement] ? 1 : 0;
    const bottomBias = !anyCalm && isBottomPlacement(placement) ? 1 : 0;
    return [webcamTier, bottomBias, analysis.scores[placement]];
  }

  private compare(analysis: CornerAnalysis, a: ChatPlacement, b: ChatPlacement): number {
    const ra = this.rank(analysis, a);
    const rb = this.rank(analysis, b);
    if (ra[0] !== rb[0]) return ra[0] - rb[0];
    if (ra[1] !== rb[1]) return ra[1] - rb[1];
    return ra[2] - rb[2];
  }

  private chooseBest(analysis: CornerAnalysis, candidates: ChatPlacement[]): ChatPlacement {
    let best = candidates.includes(this.current) ? this.current : candidates[0];
    for (const placement of candidates) {
      if (this.compare(analysis, placement, best) < -1e-9) best = placement;
    }
    return best;
  }

  update(analysis: CornerAnalysis, now: number): ChatPlacement {
    if (!this.settled) {
      if (now - this.startedAt < this.warmupMs) return this.current;
      this.current = this.chooseBest(analysis, PLACEMENT_ORDER);
      this.settled = true;
      this.lastMoveAt = now;
      this.lastDecisionAt = now;
      this.webcamStreak = 0;
      this.challenger = null;
      this.challengerStreak = 0;
      return this.current;
    }

    if (now - this.lastDecisionAt < this.decisionIntervalMs) return this.current;
    this.lastDecisionAt = now;

    const currentWebcam = analysis.webcam[this.current];
    this.webcamStreak = currentWebcam ? this.webcamStreak + 1 : 0;
    const sinceMove = now - this.lastMoveAt;

    const calmCandidates = PLACEMENT_ORDER.filter(
      (p) => p !== this.current && !analysis.webcam[p],
    );
    const fallbackCandidates = PLACEMENT_ORDER.filter((p) => p !== this.current);
    const candidates = calmCandidates.length > 0 ? calmCandidates : fallbackCandidates;
    const challenger = this.chooseBest(analysis, candidates);
    const currentScore = analysis.scores[this.current];
    const challengerScore = analysis.scores[challenger];

    // Webcam override: leave the webcam corner as soon as it is confirmed,
    // even before the normal 90s dwell (hard floor: 60s between moves).
    if (
      currentWebcam &&
      this.webcamStreak >= this.webcamConfirmations &&
      calmCandidates.length > 0 &&
      sinceMove >= this.minMoveIntervalMs
    ) {
      this.current = challenger;
      this.lastMoveAt = now;
      this.webcamStreak = 0;
      this.challenger = null;
      this.challengerStreak = 0;
      return this.current;
    }

    // Never move from a clean corner into a webcam-flagged corner.
    if (analysis.webcam[challenger] && !currentWebcam) {
      this.challenger = null;
      this.challengerStreak = 0;
      return this.current;
    }

    const betterEnough =
      currentScore > 0 &&
      challengerScore < currentScore - 1e-9 &&
      challengerScore <= currentScore * (1 - this.switchMargin);
    if (!betterEnough) {
      this.challenger = null;
      this.challengerStreak = 0;
      return this.current;
    }
    if (this.challenger === challenger) this.challengerStreak++;
    else {
      this.challenger = challenger;
      this.challengerStreak = 1;
    }
    if (this.challengerStreak >= this.confirmations && sinceMove >= this.dwellMs) {
      this.current = challenger;
      this.lastMoveAt = now;
      this.webcamStreak = 0;
      this.challenger = null;
      this.challengerStreak = 0;
    }
    return this.current;
  }
}
