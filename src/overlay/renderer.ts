import type { OverlayConfig } from './config';
import type { OverlayBlock, OverlayToken } from './layout';

export type EmoteLookup = (src: string) => ImageBitmap | null;

interface CachedWidth {
  fontSize: number;
  width: number;
}

// Blocks are reused across frames; measuring every token on every 30fps draw
// was unnecessary canvas work.
const tokenWidths = new WeakMap<OverlayToken, CachedWidth>();

function tokenWidth(
  ctx: CanvasRenderingContext2D,
  token: OverlayToken,
  text: string,
  fontSize: number,
): number {
  const cached = tokenWidths.get(token);
  if (cached && cached.fontSize === fontSize) return cached.width;
  const width = ctx.measureText(text).width;
  tokenWidths.set(token, { fontSize, width });
  return width;
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  cfg: OverlayConfig,
  blocks: OverlayBlock[],
  getEmote: EmoteLookup,
  canvasWidth: number,
  canvasHeight: number,
): void {
  if (blocks.length === 0) return;

  const totalHeight = blocks.reduce((n, b) => n + b.lines.length * cfg.lineHeight, 0);
  let y = canvasHeight - cfg.marginBottom - totalHeight;
  const font = `${cfg.fontSize}px "Segoe UI", sans-serif`;
  const strokeWidth = Math.max(2, Math.round(cfg.fontSize / 9));

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = font;

  for (const block of blocks) {
    const blockHeight = block.lines.length * cfg.lineHeight;
    const x = canvasWidth - cfg.marginRight - block.width;
    const stroke = Math.max(0, Math.round((cfg.lineHeight - cfg.fontSize) / 2));

    ctx.globalAlpha = block.opacity;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(x, y, block.width, blockHeight);

    let lineY = y;
    for (const line of block.lines) {
      let tx = x + cfg.padding;
      const ty = lineY + stroke;
      ctx.font = font;
      for (const token of line.tokens) {
        if (token.type === 'text') {
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
          ctx.strokeText(token.text, tx, ty);
          ctx.fillStyle = token.color;
          ctx.fillText(token.text, tx, ty);
          tx += tokenWidth(ctx, token, token.text, cfg.fontSize);
        } else {
          const bitmap = getEmote(token.src);
          if (bitmap) {
            ctx.drawImage(bitmap, tx, ty, cfg.fontSize, cfg.fontSize);
            tx += cfg.fontSize;
          } else if (token.alt) {
            ctx.lineWidth = strokeWidth;
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
            ctx.strokeText(token.alt, tx, ty);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(token.alt, tx, ty);
            tx += tokenWidth(ctx, token, token.alt, cfg.fontSize);
          } else {
            tx += cfg.fontSize;
          }
        }
      }
      lineY += cfg.lineHeight;
    }
    y += blockHeight;
  }

  ctx.globalAlpha = 1;
}
