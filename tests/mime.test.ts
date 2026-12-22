import { describe, expect, it } from 'vitest';
import { MIME_CANDIDATES, pickMimeType } from '../src/recorder/mime';

describe('pickMimeType', () => {
  it('prefers H.264 in WebM, then VP8/VP9 and generic WebM as fallbacks', () => {
    expect(MIME_CANDIDATES).toEqual([
      'video/webm;codecs=h264,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9,opus',
      'video/webm',
    ]);
    expect(pickMimeType(() => true)).toBe('video/webm;codecs=h264,opus');
    expect(pickMimeType((m) => m === 'video/webm;codecs=vp8,opus' || m === 'video/webm')).toBe('video/webm;codecs=vp8,opus');
    expect(pickMimeType((m) => m === 'video/webm')).toBe('video/webm');
    expect(pickMimeType(() => false)).toBeNull();
  });
});
