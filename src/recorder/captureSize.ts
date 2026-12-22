export const MAX_CAPTURE_HEIGHT = 1080;

export interface CanvasSize {
  width: number;
  height: number;
}

/**
 * Keeps the recorded frame at most 1080p tall (Twitch sources are effectively
 * 1080p), so 1440p/4K windows do not multiply encoder CPU.
 */
export function targetCanvasSize(videoWidth: number, videoHeight: number): CanvasSize {
  if (videoWidth <= 0 || videoHeight <= 0) {
    throw new Error('Invalid video dimensions');
  }
  if (videoHeight <= MAX_CAPTURE_HEIGHT) {
    return { width: videoWidth, height: videoHeight };
  }
  const scale = MAX_CAPTURE_HEIGHT / videoHeight;
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(videoWidth * scale), height: MAX_CAPTURE_HEIGHT };
}
