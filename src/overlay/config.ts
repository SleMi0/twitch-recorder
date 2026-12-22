export interface OverlayConfig {
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  marginRight: number;
  marginBottom: number;
  padding: number;
  ttlMs: number;
  fadeMs: number;
  maxLines: number;
}

export function overlayConfigFor(width: number, height: number): OverlayConfig {
  const fontSize = Math.round(height * 0.024);
  const lineHeight = Math.round(fontSize * 1.35);
  return {
    fontSize,
    lineHeight,
    maxWidth: Math.round(width * 0.34),
    // No gap between the chat panel and the screen edge it is placed against.
    marginRight: 0,
    marginBottom: Math.round(height * 0.02),
    padding: Math.round(fontSize * 0.4),
    ttlMs: 20000,
    fadeMs: 1500,
    // Fixed chat panel height: 10 lines keeps the overlay the same size on every frame.
    maxLines: Math.min(10, Math.max(1, Math.floor((height * 0.6) / lineHeight))),
  };
}
