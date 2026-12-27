import type { PaintLayer, PaintStop } from '../shared/types';
import type { OverlayConfig } from './config';
import { overlayBlockGap, overlayFont, overlayInnerPad } from './config';
import type { OverlayBlock, OverlayToken } from './layout';
import { emoteBoxSize } from './emoteMetrics';
import { isAnimatedGifUrl } from './animatedImageCache';
import { panelRect, type ChatPlacement } from './placement';

export type OverlayImage = ImageBitmap | HTMLImageElement;
export type EmoteLookup = (src: string) => OverlayImage | null;

interface CachedWidth {
  fontSize: number;
  width: number;
}

// Blocks are reused across frames; measuring every token on every 30fps draw
// was unnecessary canvas work.
const tokenWidths = new WeakMap<OverlayToken, CachedWidth>();

const PANEL_TOP = 'rgba(16, 15, 28, 0.30)';
const PANEL_MID = 'rgba(10, 10, 18, 0.43)';
const PANEL_BOTTOM = 'rgba(6, 7, 13, 0.52)';
const PANEL_BORDER = 'rgba(255, 255, 255, 0.12)';
const ACCENT_START = 'rgba(145, 70, 255, 0.95)';
const ACCENT_MID = 'rgba(255, 92, 154, 0.55)';
const ACCENT_END = 'rgba(255, 92, 154, 0)';
const TEXT_STROKE = 'rgba(0, 0, 0, 0.78)';
const TEXT_SHADOW = 'rgba(0, 0, 0, 0.55)';
const FIRST_MSG_BG = 'rgba(255, 190, 92, 0.16)';
const FIRST_MSG_BORDER = 'rgba(255, 202, 112, 0.34)';
const FIRST_MSG_BAR = 'rgba(255, 196, 84, 0.95)';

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

function gradientStops(stops: PaintStop[], repeating: boolean): PaintStop[] {
  const sorted = [...stops].sort((a, b) => a.at - b.at);
  if (!repeating || sorted.length < 2) return sorted;
  const first = sorted[0].at;
  const last = sorted[sorted.length - 1].at;
  const period = last - first;
  if (!(period > 0)) return sorted;
  const out: PaintStop[] = [];
  const kStart = Math.floor((0 - first) / period);
  const kEnd = Math.ceil((1 - first) / period);
  for (let k = kStart; k <= kEnd; k++) {
    for (const stop of sorted) {
      const at = stop.at + k * period;
      if (at >= -1e-9 && at <= 1 + 1e-9) out.push({ at: clamp01(at), color: stop.color });
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out.length >= 2 ? out : sorted;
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
    for (const stop of gradientStops(layer.stops, layer.repeating)) {
      grad.addColorStop(clamp01(stop.at), stop.color);
    }
    return grad;
  }
  if (layer.type === 'radial-gradient') {
    const cx = x + width / 2;
    const cy = y + height / 2;
    const radius = Math.max(1, Math.max(width, height) / 2);
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    for (const stop of gradientStops(layer.stops, layer.repeating)) {
      grad.addColorStop(clamp01(stop.at), stop.color);
    }
    return grad;
  }
  if (layer.type === 'image') {
    const candidates = [...(layer.animated ? [layer.animated] : []), ...layer.images];
    for (const url of candidates) {
      const image = getEmote(url);
      if (!image) continue;
      try {
        const pattern = ctx.createPattern(image, 'repeat');
        if (!pattern) continue;
        // 7TV renders image layers with background-size: 100% 100%; stretch one
        // tile over the whole token box instead of repeating the raw 96x32 tile.
        let imgWidth = 0;
        let imgHeight = 0;
        if ('naturalWidth' in image) {
          imgWidth = image.naturalWidth;
          imgHeight = image.naturalHeight;
        }
        if (!imgWidth || !imgHeight) {
          imgWidth = image.width;
          imgHeight = image.height;
        }
        if (
          imgWidth > 0 &&
          imgHeight > 0 &&
          width > 0 &&
          height > 0 &&
          typeof pattern.setTransform === 'function'
        ) {
          try {
            pattern.setTransform({
              a: width / imgWidth,
              b: 0,
              c: 0,
              d: height / imgHeight,
              e: x,
              f: y,
            });
          } catch {
            // keep the default pattern transform
          }
        }
        return pattern;
      } catch {
        // try the next candidate
      }
    }
    return null;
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
  for (const shadow of paint.shadows ?? []) {
    ctx.save();
    ctx.globalAlpha = clamp01(blockOpacity);
    ctx.fillStyle = shadow.color;
    ctx.shadowColor = shadow.color;
    // 7TV paint shadows are CSS pixels (the official renderer emits
    // drop-shadow(... ${offsetX}px ${offsetY}px ${blur}px) as-is). Multiplying
    // them by fontSize shifted shadows by ~26px and drew ghost copies of nicks.
    ctx.shadowBlur = Math.max(0, shadow.blur);
    ctx.shadowOffsetX = shadow.offsetX;
    ctx.shadowOffsetY = shadow.offsetY;
    ctx.fillText(text, x, y);
    ctx.restore();
  }
  for (const layer of paint.layers) {
    const fill = layerFill(ctx, layer, x, y, width, height, getEmote);
    if (!fill) continue;
    ctx.save();
    ctx.globalAlpha = clamp01(blockOpacity * (layer.opacity ?? 1));
    ctx.fillStyle = fill;
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillText(text, x, y);
    ctx.restore();
  }
}

function drawFirstMessageHighlight(
  ctx: CanvasRenderingContext2D,
  cfg: OverlayConfig,
  panelX: number,
  panelWidth: number,
  blockY: number,
  blockHeight: number,
  opacity: number,
  flushRight: boolean,
): void {
  const inset = Math.max(2, Math.round(cfg.padding * 0.35));
  const x = panelX + inset;
  const width = panelWidth - inset * 2;
  const vPad = Math.max(1, Math.round(cfg.fontSize * 0.08));
  const y = blockY - vPad;
  const height = blockHeight + vPad * 2;
  const radius = Math.min(10, Math.max(4, Math.round(cfg.fontSize * 0.32)));
  const barWidth = Math.max(2, Math.round(cfg.fontSize * 0.11));
  const rounded = hasRoundRect(ctx);

  ctx.save();
  ctx.globalAlpha = clamp01(opacity);
  ctx.fillStyle = FIRST_MSG_BG;
  ctx.strokeStyle = FIRST_MSG_BORDER;
  ctx.lineWidth = 1;
  if (rounded) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(x, y, width, height);
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
  }

  const barX = flushRight ? x : x + width - barWidth;
  const barY = y + 2;
  const barHeight = Math.max(1, height - 4);
  ctx.fillStyle = FIRST_MSG_BAR;
  if (rounded) {
    ctx.beginPath();
    ctx.roundRect(barX, barY, barWidth, barHeight, barWidth / 2);
    ctx.fill();
  } else {
    ctx.fillRect(barX, barY, barWidth, barHeight);
  }
  ctx.restore();
}

export function overlayHasAnimatedAssets(blocks: OverlayBlock[]): boolean {
  for (const block of blocks) {
    for (const line of block.lines) {
      for (const token of line.tokens) {
        if (token.type === 'emote') {
          if (token.animatedSrc || isAnimatedGifUrl(token.src)) return true;
        } else if (token.paint) {
          for (const layer of token.paint.layers) {
            if (layer.type === 'image' && layer.animated) return true;
          }
        }
      }
    }
  }
  return false;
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

  const blockHeightOf = (b: OverlayBlock): number =>
    b.lines.reduce((sum, line) => sum + line.height, 0);
  const totalHeight =
    blocks.reduce((n, b) => n + blockHeightOf(b), 0) + gap * (blocks.length - 1);
  let y = panelY + panelHeight - innerPad - totalHeight;
  const font = overlayFont(cfg.fontSize);
  const strokeWidth = Math.max(2, Math.round(cfg.fontSize * 0.075));
  const strokeColor = TEXT_STROKE;
  const shadowBlur = Math.max(2, Math.round(cfg.fontSize * 0.2));
  const shadowOffsetY = Math.max(1, Math.round(cfg.fontSize * 0.05));

  for (const block of blocks) {
    const blockHeight = blockHeightOf(block);
    if (block.firstMessage) {
      drawFirstMessageHighlight(
        ctx,
        cfg,
        panelX,
        panelWidth,
        y,
        blockHeight,
        block.opacity,
        flushRight,
      );
    }

    ctx.globalAlpha = block.opacity;
    let lineY = y;
    for (const line of block.lines) {
      const lineHeight = line.height;
      let tx = panelX + cfg.padding;
      const ty = lineY + Math.max(0, Math.round((lineHeight - cfg.fontSize) / 2));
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
          const bitmap =
            (token.animatedSrc ? getEmote(token.animatedSrc) : null) ?? getEmote(token.src);
          const size = Math.round(cfg.fontSize * 0.92);
          if (bitmap) {
            ctx.drawImage(
              bitmap,
              tx,
              lineY + Math.round((lineHeight - size) / 2),
              size,
              size,
            );
          }
          tx += cfg.fontSize;
        } else {
          const bitmap =
            (token.animatedSrc ? getEmote(token.animatedSrc) : null) ?? getEmote(token.src);
          if (bitmap) {
            const size = emoteBoxSize(cfg, token.src);
            ctx.drawImage(
              bitmap,
              tx,
              lineY + Math.round((lineHeight - size) / 2),
              size,
              size,
            );
            tx += size;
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
      lineY += lineHeight;
    }
    y += blockHeight + gap;
  }

  ctx.globalAlpha = 1;
}
