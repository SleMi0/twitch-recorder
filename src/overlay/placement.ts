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

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Estimates visual "busyness" of each corner that the chat panel could occupy:
 * spatial edge energy plus temporal change between frames. Lower score = calmer
 * area (flat/dark background), higher = faces, webcam, HUD, kill feed, chat.
 */
export function computeCornerScores(
  frame: LumaFrame,
  previous: LumaFrame | null,
  panelWidthFraction: number,
  panelHeightFraction: number,
): Record<ChatPlacement, number> {
  const { width, height, luma } = frame;
  const regionW = Math.max(1, Math.min(width, Math.ceil(width * clamp01(panelWidthFraction))));
  const regionH = Math.max(1, Math.min(height, Math.ceil(height * clamp01(panelHeightFraction))));
  const prevLuma =
    previous && previous.width === width && previous.height === height && previous.luma.length === luma.length
      ? previous.luma
      : null;

  const scores: Record<ChatPlacement, number> = {
    'bottom-right': 0,
    'bottom-left': 0,
    'top-right': 0,
    'top-left': 0,
  };

  for (const placement of PLACEMENT_ORDER) {
    const right = placement === 'bottom-right' || placement === 'top-right';
    const bottom = placement === 'bottom-right' || placement === 'bottom-left';
    const x0 = right ? width - regionW : 0;
    const y0 = bottom ? height - regionH : 0;
    let energy = 0;
    let count = 0;
    for (let y = y0; y < y0 + regionH; y++) {
      for (let x = x0; x < x0 + regionW; x++) {
        const i = y * width + x;
        const v = luma[i];
        if (x + 1 < width) energy += Math.abs(luma[i + 1] - v);
        if (y + 1 < height) energy += Math.abs(luma[i + width] - v);
        if (prevLuma) energy += 2 * Math.abs(prevLuma[i] - v);
        count++;
      }
    }
    scores[placement] = count > 0 ? energy / count : 0;
  }
  return scores;
}

/**
 * Chooses the calmest corner with hysteresis: the current corner is kept
 * unless another one is better by `switchMargin` for `holdFrames` samples in a
 * row, so the chat panel does not jump around during dynamic scenes.
 */
export class PlacementPicker {
  private challenger: ChatPlacement | null = null;
  private streak = 0;

  constructor(
    public current: ChatPlacement = 'bottom-right',
    private readonly switchMargin = 0.2,
    private readonly holdFrames = 2,
  ) {}

  update(scores: Record<ChatPlacement, number>): ChatPlacement {
    const currentScore = scores[this.current];
    let best: ChatPlacement = this.current;
    let bestScore = currentScore;
    for (const placement of PLACEMENT_ORDER) {
      const score = scores[placement];
      if (score < bestScore - 1e-9) {
        best = placement;
        bestScore = score;
      }
    }
    if (best === this.current || currentScore <= 0) {
      this.challenger = null;
      this.streak = 0;
      return this.current;
    }
    if (bestScore > currentScore * (1 - this.switchMargin)) {
      this.challenger = null;
      this.streak = 0;
      return this.current;
    }
    if (this.challenger === best) this.streak++;
    else {
      this.challenger = best;
      this.streak = 1;
    }
    if (this.streak >= this.holdFrames) {
      this.current = best;
      this.challenger = null;
      this.streak = 0;
    }
    return this.current;
  }

  reset(placement: ChatPlacement = 'bottom-right'): void {
    this.current = placement;
    this.challenger = null;
    this.streak = 0;
  }
}
