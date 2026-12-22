import type { OverlayConfig } from '../overlay/config';
import type { OverlayBlock } from '../overlay/layout';
import { drawOverlay, type EmoteLookup } from '../overlay/renderer';

export function drawCompositedFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  overlayLayer: CanvasImageSource | null,
): void {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  if (video.readyState >= 2) {
    try {
      ctx.drawImage(video, 0, 0, width, height);
    } catch {
      // A frame may be unavailable while the player switches quality; keep the black frame.
    }
  }
  if (overlayLayer) {
    try {
      ctx.drawImage(overlayLayer, 0, 0, width, height);
    } catch {
      // ignore a transient overlay canvas read failure
    }
  }
}

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  cfg: OverlayConfig,
  blocks: OverlayBlock[],
  getEmote: EmoteLookup,
  showEmptyPanel = false,
): void {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  if (video.readyState >= 2) {
    try {
      ctx.drawImage(video, 0, 0, width, height);
    } catch {
      // A frame may be unavailable while the player switches quality; keep the black frame.
    }
  }
  drawOverlay(ctx, cfg, blocks, getEmote, width, height, showEmptyPanel);
}
