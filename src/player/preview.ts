export const PREVIEW_WIDTH = 288;
export const PREVIEW_HEIGHT = 162;
export const PREVIEW_BUCKET_MS = 200;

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

export interface PreviewBucket {
  key: number;
  time: number;
}

/** Quantizes thumbnail cache keys to 200ms buckets; the frame is at most 100ms off the pointer. */
export function previewBucketKey(time: number, duration: number): PreviewBucket {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (safeDuration <= 0) return { key: 0, time: 0 };
  const clamped = clampPreviewTime(time, safeDuration);
  const key = Math.round((clamped * 1000) / PREVIEW_BUCKET_MS);
  return {
    key,
    time: clampPreviewTime((key * PREVIEW_BUCKET_MS) / 1000, safeDuration),
  };
}

export interface CoverCrop {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/** Center-crops a video frame so it covers a 16:9 thumbnail without distortion. */
export function computeCoverCrop(
  videoWidth: number,
  videoHeight: number,
  targetWidth: number,
  targetHeight: number,
): CoverCrop | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0 ||
    targetWidth <= 0 ||
    targetHeight <= 0
  ) {
    return null;
  }
  const scale = Math.max(targetWidth / videoWidth, targetHeight / videoHeight);
  const sw = Math.min(videoWidth, targetWidth / scale);
  const sh = Math.min(videoHeight, targetHeight / scale);
  return {
    sx: (videoWidth - sw) / 2,
    sy: (videoHeight - sh) / 2,
    sw,
    sh,
  };
}
