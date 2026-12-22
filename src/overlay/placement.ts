import type { OverlayConfig } from './config';

export type ChatPlacement = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

export const PLACEMENT_ORDER: ChatPlacement[] = [
  'bottom-right',
  'bottom-left',
  'top-right',
  'top-left',
];

export interface PanelSize {
  width: number;
  height: number;
}

export function panelDimensions(cfg: OverlayConfig): PanelSize {
  const gap = Math.max(2, Math.round(cfg.fontSize * 0.2));
  const innerPad = Math.max(2, Math.round(cfg.padding * 0.5));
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
  const bottom = placement === 'bottom-right' || placement === 'bottom-left';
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
): Float32Array {
  const length = current.width * current.height;
  const map = new Float32Array(length);
  const validPrev =
    previous && previous.width === current.width && previous.height === current.height && previous.luma.length === length
      ? previous.luma
      : null;
  const old = oldMap && oldMap.length === length ? oldMap : null;
  for (let i = 0; i < length; i++) {
    const diff = validPrev ? Math.abs(current.luma[i] - validPrev[i]) : 0;
    const remembered = old ? old[i] * decay : 0;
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
): CornerRegion {
  const w = Math.max(1, Math.min(width, Math.ceil(width * Math.min(1, Math.max(0, panelWidthFraction)))));
  const h = Math.max(1, Math.min(height, Math.ceil(height * Math.min(1, Math.max(0, panelHeightFraction)))));
  const right = placement === 'bottom-right' || placement === 'top-right';
  const bottom = placement === 'bottom-right' || placement === 'bottom-left';
  return { x0: right ? width - w : 0, y0: bottom ? height - h : 0, width: w, height: h };
}

/**
 * Busyness per corner = 4 * rolling motion + spatial edge detail.
 * A corner is marked `webcam` when its motion is significant both absolutely
 * (>= 4) and relative to the busiest corner (>= 55% of it): a webcam is a
 * persistently moving rectangle while HUD/background stays static.
 */
export function computeCornerAnalysis(
  frame: LumaFrame,
  motionMap: Float32Array,
  panelWidthFraction: number,
  panelHeightFraction: number,
  motionWeight = 4,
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
  const hasMotionMap = motionMap.length === luma.length;

  for (const placement of PLACEMENT_ORDER) {
    const region = cornerRegion(placement, width, height, panelWidthFraction, panelHeightFraction);
    let spatial = 0;
    let motionSum = 0;
    let count = 0;
    for (let y = region.y0; y < region.y0 + region.height; y++) {
      for (let x = region.x0; x < region.x0 + region.width; x++) {
        const i = y * width + x;
        const v = luma[i];
        if (x + 1 < width) spatial += Math.abs(luma[i + 1] - v);
        if (y + 1 < height) spatial += Math.abs(luma[i + width] - v);
        if (hasMotionMap) motionSum += motionMap[i];
        count++;
      }
    }
    if (count === 0) continue;
    motion[placement] = motionSum / count;
    scores[placement] = (spatial + motionWeight * motionSum) / count;
  }

  const maxMotion = Math.max(...PLACEMENT_ORDER.map((p) => motion[p]));
  const threshold = Math.max(4, maxMotion * 0.55);
  const webcam: Record<ChatPlacement, boolean> = {
    'bottom-right': false,
    'bottom-left': false,
    'top-right': false,
    'top-left': false,
  };
  for (const placement of PLACEMENT_ORDER) {
    webcam[placement] = maxMotion > 0 && motion[placement] >= threshold;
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
 * - first 10s = warm-up, then choose the initial corner once (non-webcam first);
 * - decisions only every 10s;
 * - normal move: challenger is better by >= 40% for 3 decisions in a row and
 *   >= 90s passed since the last move;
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
    this.initial = options.initial ?? 'bottom-right';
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

  private chooseBest(analysis: CornerAnalysis, candidates: ChatPlacement[]): ChatPlacement {
    let best = candidates[0];
    for (const placement of candidates.slice(1)) {
      if (analysis.scores[placement] < analysis.scores[best] - 1e-9) best = placement;
    }
    return best;
  }

  update(analysis: CornerAnalysis, now: number): ChatPlacement {
    if (!this.settled) {
      if (now - this.startedAt < this.warmupMs) return this.current;
      const calm = PLACEMENT_ORDER.filter((p) => !analysis.webcam[p]);
      const pool = calm.length > 0 ? calm : PLACEMENT_ORDER;
      this.current = this.chooseBest(analysis, pool);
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

    const betterEnough = challengerScore <= currentScore * (1 - this.switchMargin);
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
