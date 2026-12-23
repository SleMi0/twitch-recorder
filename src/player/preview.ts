export interface PreviewPlacementInput {
  clientX: number;
  barLeft: number;
  barWidth: number;
  tooltipWidth: number;
  duration: number;
}

export interface PreviewPlacement {
  fraction: number;
  time: number;
  /** Pointer position relative to the seek bar, clamped so the tooltip stays inside it. */
  x: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampPreviewTime(time: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(time)) return 0;
  return clamp(time, 0, duration);
}

export function computePreviewPlacement(input: PreviewPlacementInput): PreviewPlacement {
  const barWidth = Math.max(0, input.barWidth);
  const offset = barWidth > 0 ? clamp(input.clientX - input.barLeft, 0, barWidth) : 0;
  const fraction = barWidth > 0 ? offset / barWidth : 0;
  const safeDuration = Number.isFinite(input.duration) && input.duration > 0 ? input.duration : 0;
  const time = clampPreviewTime(fraction * safeDuration, safeDuration);
  const half = input.tooltipWidth / 2;
  const minX = Math.min(half, barWidth / 2);
  const maxX = Math.max(barWidth - half, barWidth / 2);
  const x = clamp(offset, minX, maxX);
  return { fraction, time, x };
}
