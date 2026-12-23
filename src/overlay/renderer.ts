import type { PaintLayer } from '../shared/types';
import type { OverlayConfig } from './config';
import { overlayBlockGap, overlayFont, overlayInnerPad } from './config';
import type { OverlayBlock, OverlayToken } from './layout';
import { panelRect, type ChatPlacement } from './placement';

export type EmoteLookup = (src: string) => ImageBitmap | null;

interface CachedWidth {
  fontSize: number;
  width: number;
}

// Blocks are reused across frames; measuring every token on every 30fps draw
// was unnecessary canvas work.
const tokenWidths = new WeakMap<OverlayToken, CachedWidth>();

const PANEL_TOP = 'rgba(16, 15, 28, 0.62)';
const PANEL_MID = 'rgba(10, 10, 18, 0.72)';
const PANEL_BOTTOM = 'rgba(6, 7, 13, 0.82)';
const PANEL_BORDER = 'rgba(255, 255, 255, 0.12)';
const ACCENT_START = 'rgba(145, 70, 255, 0.95)';
const ACCENT_MID = 'rgba(255, 92, 154, 0.55)';
const ACCENT_END = 'rgba(255, 92, 154, 0)';
const TEXT_STROKE = 'rgba(0, 0, 0, 0.78)';
const TEXT_SHADOW = 'rgba(0, 0, 0, 0.55)';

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

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function layerFill(
  ctx: CanvasRenderingContext2D,
  layer: PaintLayer & { opacity?: number },
  x: number,
  y: number,
  width: number,
  height: number,
  getEmote: EmoteLookup,
): string | CanvasGradient | CanvasPattern | null {
  if (layer.type === 'solid') return layer.color;
  if (layer.type === 'linear-gradient') {
    const angle = ((layer.angle ?? 0) * Math.PI) / 180;
    const dx = Math.sin(angle);
    const dy = -Math.cos(angle);
    const cx = x + width / 2;
    const cy = y + height / 2;
    const half = Math.max(1, (Math.abs(dx) * width + Math.abs(dy) * height) / 2);
    const grad = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    for (const stop of [...layer.stops].sort((a, b) => a.at - b.at)) {
      grad.addColorStop(clamp01(stop.at), stop.color);
    }
    return grad;
  }
  if (layer.type === 'radial-gradient') {
    const cx = x + width / 2;
    const cy = y + height / 2;
    const radius = Math.max(1, Math.max(width, height) / 2);
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    for (const stop of [...layer.stops].sort((a, b) => a.at - b.at)) {
      grad.addColorStop(clamp01(stop.at), stop.color);
    }
    return grad;
  }
  if (layer.type === 'image') {
    const url = layer.images[0];
    const bitmap = url ? getEmote(url) : null;
    if (!bitmap) return null;
    try {
      return ctx.createPattern(bitmap, 'repeat');
    } catch {
      return null;
    }
  }
  return null;
}

function fillTextWithPaint(
  ctx: CanvasRenderingContext2D,
  token: Extract<OverlayToken, { type: 'text' }>,
  text: string,
  x: number,
  y: number,
  cfg: OverlayConfig,
  blockOpacity: number,
  getEmote: EmoteLookup,
): void {
  const paint = token.paint;
  if (!paint || paint.layers.length === 0) {
    ctx.fillStyle = token.color;
    ctx.fillText(text, x, y);
    return;
  }
  const width = tokenWidth(ctx, token, text, cfg.fontSize);
  const height = cfg.fontSize;
  for (const layer of paint.layers) {
    const fill = layerFill(ctx, layer, x, y, width, height, getEmote);
    if (!fill) continue;
    ctx.save();
    ctx.globalAlpha = clamp01(blockOpacity * (layer.opacity ?? 1));
    ctx.fillStyle = fill;
    const shadow = paint.shadows[0];
    if (shadow) {
      ctx.shadowColor = shadow.color;
      ctx.shadowBlur = Math.max(0, shadow.blur * cfg.fontSize);
      ctx.shadowOffsetX = shadow.offsetX * cfg.fontSize;
      ctx.shadowOffsetY = shadow.offsetY * cfg.fontSize;
    }
    ctx.fillText(text, x, y);
    ctx.restore();
  }
}

function hasRoundRect(ctx: CanvasRenderingContext2D): boolean {
  return typeof (ctx as unknown as { roundRect?: unknown }).roundRect === 'function';
}

function drawPanelBackground(
  ctx: CanvasRenderingContext2D,
  cfg: OverlayConfig,
  panelX: number,
  panelY: number,
  panelWidth: number,
  panelHeight: number,
  flushRight: boolean,
): void {
  const radius = Math.min(18, Math.max(6, Math.round(cfg.fontSize * 0.62)));
  const radii: [number, number, number, number] = flushRight
    ? [radius, 0, 0, radius]
    : [0, radius, radius, 0];
  const rounded = hasRoundRect(ctx);

  const background = ctx.createLinearGradient(panelX, panelY, panelX, panelY + panelHeight);
  background.addColorStop(0, PANEL_TOP);
  background.addColorStop(0.55, PANEL_MID);
  background.addColorStop(1, PANEL_BOTTOM);

  ctx.save();
  ctx.fillStyle = background;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
  ctx.shadowBlur = Math.round(cfg.fontSize * 0.9);
  ctx.shadowOffsetX = flushRight ? -Math.round(cfg.fontSize * 0.22) : Math.round(cfg.fontSize * 0.22);
  ctx.shadowOffsetY = 0;
  if (rounded) {
    ctx.beginPath();
    ctx.roundRect(panelX, panelY, panelWidth, panelHeight, radii);
    ctx.fill();
  } else {
    ctx.fillRect(panelX, panelY, panelWidth, panelHeight);
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = PANEL_BORDER;
  ctx.lineWidth = 1;
  if (rounded) {
    ctx.beginPath();
    ctx.roundRect(panelX, panelY, panelWidth, panelHeight, radii);
    ctx.stroke();
  } else {
    ctx.strokeRect(panelX + 0.5, panelY + 0.5, panelWidth - 1, panelHeight - 1);
  }
  ctx.restore();

  // Thin Twitch-purple accent along the top edge, fading toward the screen edge.
  const accentPad = Math.round(cfg.padding * 0.75);
  const accentX = panelX + accentPad;
  const accentWidth = panelWidth - accentPad * 2;
  const accentHeight = Math.max(2, Math.round(cfg.fontSize * 0.075));
  const accent = ctx.createLinearGradient(
    flushRight ? accentX : accentX + accentWidth,
    0,
    flushRight ? accentX + accentWidth : accentX,
    0,
  );
  accent.addColorStop(0, ACCENT_START);
  accent.addColorStop(0.45, ACCENT_MID);
  accent.addColorStop(1, ACCENT_END);
  ctx.save();
  ctx.fillStyle = accent;
  ctx.fillRect(accentX, panelY + 1, accentWidth, accentHeight);
  ctx.restore();
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  cfg: OverlayConfig,
  blocks: OverlayBlock[],
  getEmote: EmoteLookup,
  canvasWidth: number,
  canvasHeight: number,
  forcePanel = false,
  placement: ChatPlacement = 'bottom-right',
): void {
  if (blocks.length === 0 && !forcePanel) return;

  const gap = overlayBlockGap(cfg);
  const innerPad = overlayInnerPad(cfg);
  const rect = panelRect(cfg, placement, canvasWidth, canvasHeight);
  const panelX = rect.x;
  const panelY = rect.y;
  const panelWidth = rect.width;
  const panelHeight = rect.height;
  const flushRight = placement === 'bottom-right' || placement === 'top-right';

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = overlayFont(cfg.fontSize);
  ctx.globalAlpha = 1;
  ctx.lineJoin = 'round';
  drawPanelBackground(ctx, cfg, panelX, panelY, panelWidth, panelHeight, flushRight);

  if (blocks.length === 0) return;

  const totalHeight =
    blocks.reduce((n, b) => n + b.lines.length * cfg.lineHeight, 0) + gap * (blocks.length - 1);
  let y = panelY + panelHeight - innerPad - totalHeight;
  const font = overlayFont(cfg.fontSize);
  const strokeWidth = Math.max(2, Math.round(cfg.fontSize * 0.075));
  const strokeColor = TEXT_STROKE;
  const shadowBlur = Math.max(2, Math.round(cfg.fontSize * 0.2));
  const shadowOffsetY = Math.max(1, Math.round(cfg.fontSize * 0.05));

  for (const block of blocks) {
    const blockHeight = block.lines.length * cfg.lineHeight;
    const stroke = Math.max(0, Math.round((cfg.lineHeight - cfg.fontSize) / 2));

    ctx.globalAlpha = block.opacity;
    let lineY = y;
    for (const line of block.lines) {
      let tx = panelX + cfg.padding;
      const ty = lineY + stroke;
      ctx.font = font;
      for (const token of line.tokens) {
        if (token.type === 'text') {
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = strokeColor;
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 0;
          ctx.strokeText(token.text, tx, ty);
          ctx.shadowColor = TEXT_SHADOW;
          ctx.shadowBlur = shadowBlur;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = shadowOffsetY;
          fillTextWithPaint(ctx, token, token.text, tx, ty, cfg, block.opacity, getEmote);
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 0;
          tx += tokenWidth(ctx, token, token.text, cfg.fontSize);
        } else if (token.badge) {
          const bitmap = getEmote(token.src);
          const size = Math.round(cfg.fontSize * 0.92);
          if (bitmap) {
            ctx.drawImage(bitmap, tx, ty + Math.round((cfg.fontSize - size) / 2), size, size);
          }
          tx += cfg.fontSize;
        } else {
          const bitmap = getEmote(token.src);
          if (bitmap) {
            const size = Math.round(cfg.fontSize * 1.04);
            ctx.drawImage(bitmap, tx, ty + Math.round((cfg.fontSize - size) / 2), size, size);
            tx += cfg.fontSize;
          } else if (token.alt) {
            ctx.lineWidth = strokeWidth;
            ctx.strokeStyle = strokeColor;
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
    y += blockHeight + gap;
  }

  ctx.globalAlpha = 1;
}
