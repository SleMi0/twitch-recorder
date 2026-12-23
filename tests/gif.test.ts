import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeGif } from '../src/overlay/gif';

describe('decodeGif', () => {
  it('decodes animated GIF frames, delays and RGBA pixels', () => {
    const bytes = new Uint8Array(readFileSync('tests/fixtures/animated.gif'));
    const gif = decodeGif(bytes);
    expect(gif.width).toBe(4);
    expect(gif.height).toBe(2);
    expect(gif.frames).toHaveLength(3);
    expect(gif.frames.map((f) => f.delayMs)).toEqual([100, 200, 300]);
    const colors = [
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
    ];
    gif.frames.forEach((frame, i) => {
      expect(frame.pixels).toHaveLength(4 * 2 * 4);
      expect(Array.from(frame.pixels.slice(0, 4))).toEqual(colors[i]);
      expect(Array.from(frame.pixels.slice(-4))).toEqual(colors[i]);
    });
  });

  it('rejects data that is not a GIF', () => {
    expect(() => decodeGif(new Uint8Array([1, 2, 3, 4]))).toThrow();
    expect(() => decodeGif(new Uint8Array(0))).toThrow();
  });
});
