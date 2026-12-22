import { describe, expect, it } from 'vitest';
import { MIME_CANDIDATES, pickMimeType } from '../src/recorder/mime';

describe('pickMimeType', () => {
  it('uses the documented candidate order', () => {
    expect(MIME_CANDIDATES).toEqual([
      'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
    ]);
    expect(pickMimeType(() => true)).toBe('video/webm;codecs=vp9,opus');
    expect(pickMimeType((m) => m === 'video/webm')).toBe('video/webm');
    expect(pickMimeType(() => false)).toBeNull();
  });
});
