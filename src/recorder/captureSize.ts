export const MAX_CAPTURE_HEIGHT = 1080;

export interface CanvasSize {
  width: number;
  height: number;
}

/**
 * Keeps the recorded frame at most maxHeight tall (1080p default, 720p in
 * economy mode), preserving aspect ratio and even dimensions for encoders.
 */
export function targetCanvasSize(
  videoWidth: number,
  videoHeight: number,
  maxHeight: number = MAX_CAPTURE_HEIGHT,
): CanvasSize {
  if (videoWidth <= 0 || videoHeight <= 0) {
    throw new Error('Invalid video dimensions');
  }
  if (videoHeight <= maxHeight) {
    return { width: videoWidth, height: videoHeight };
  }
  const scale = maxHeight / videoHeight;
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(videoWidth * scale), height: maxHeight };
}
