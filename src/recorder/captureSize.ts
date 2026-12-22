export const MAX_CAPTURE_HEIGHT = 1080;

export interface CanvasSize {
  width: number;
  height: number;
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

/**
 * Keeps the recorded frame at most maxHeight tall (1080p default, 720p economy,
 * null = native/source size), preserving aspect ratio and even dimensions for
 * encoders.
 */
export function targetCanvasSize(
  videoWidth: number,
  videoHeight: number,
  maxHeight: number | null = MAX_CAPTURE_HEIGHT,
): CanvasSize {
  if (videoWidth <= 0 || videoHeight <= 0) {
    throw new Error('Invalid video dimensions');
  }
  if (maxHeight === null) {
    return { width: evenFloor(videoWidth), height: evenFloor(videoHeight) };
  }
  if (videoHeight <= maxHeight) {
    return { width: Math.max(2, Math.floor(videoWidth / 2) * 2), height: Math.max(2, Math.floor(videoHeight / 2) * 2) };
  }
  const scale = maxHeight / videoHeight;
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(videoWidth * scale), height: even(maxHeight) };
}
