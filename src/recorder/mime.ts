// H.264 in WebM is measurably ~3x cheaper to encode than VP9 at 1080p30 in
// Chrome; VP8/VP9 remain fallbacks for builds without H.264 support.
export const MIME_CANDIDATES = [
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
] as const;

export function pickMimeType(isSupported: (mime: string) => boolean): string | null {
  for (const mime of MIME_CANDIDATES) {
    if (isSupported(mime)) return mime;
  }
  return null;
}
