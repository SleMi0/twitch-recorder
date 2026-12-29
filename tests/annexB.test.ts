import { describe, expect, it } from 'vitest';
import { AnnexBConverter, buildAvcC } from '../src/player/annexB';

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function nal(type: number, payload: number[]): Uint8Array {
  return new Uint8Array([type, ...payload]);
}

function annexB(...units: Uint8Array[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const unit of units) {
    parts.push(new Uint8Array([0, 0, 0, 1]), unit);
  }
  return concat(parts);
}

const SPS = nal(0x67, [0x42, 0x00, 0x28, 0xaa, 0xbb]);
const PPS = nal(0x68, [0xce, 0x01, 0x02]);
const IDR = nal(0x65, [0x11, 0x22, 0x33]);
const SEI = nal(0x06, [0x44, 0x55]);
const SLICE = nal(0x41, [0x66, 0x77]);

describe('AnnexBConverter', () => {
  it('extracts SPS/PPS from a keyframe and converts the remaining NALs to length-prefixed AVCC', () => {
    const converter = new AnnexBConverter();
    expect(converter.hasConfig).toBe(false);
    const sample = converter.convert(annexB(SPS, PPS, IDR));
    expect(converter.hasConfig).toBe(true);
    expect(Array.from(sample)).toEqual([
      0, 0, 0, IDR.length, ...IDR,
    ]);
    const avcC = converter.buildAvcC();
    expect(Array.from(avcC.slice(0, 8))).toEqual([1, 0x42, 0x00, 0x28, 0xff, 0xe1, 0, SPS.length]);
    expect(Array.from(avcC.slice(8, 8 + SPS.length))).toEqual(Array.from(SPS));
    const ppsOff = 8 + SPS.length;
    expect(Array.from(avcC.slice(ppsOff))).toEqual([1, 0, PPS.length, ...PPS]);
  });

  it('accepts 3-byte start codes and keeps SEI/slice NALs while stripping parameter sets', () => {
    const converter = new AnnexBConverter();
    const data = concat([
      new Uint8Array([0, 0, 1]), SPS,
      new Uint8Array([0, 0, 1]), PPS,
      new Uint8Array([0, 0, 1]), SEI,
      new Uint8Array([0, 0, 0, 1]), SLICE,
    ]);
    const sample = converter.convert(data);
    const expected = concat([
      new Uint8Array([0, 0, 0, SEI.length]), SEI,
      new Uint8Array([0, 0, 0, SLICE.length]), SLICE,
    ]);
    expect(Array.from(sample)).toEqual(Array.from(expected));
  });

  it('strips SPS/PPS from later keyframes without changing the first avcC configuration', () => {
    const converter = new AnnexBConverter();
    converter.convert(annexB(SPS, PPS, IDR));
    const otherSps = nal(0x67, [0x42, 0x00, 0x1f, 0x01]);
    const otherPps = nal(0x68, [0xee, 0x03]);
    const idr2 = nal(0x65, [0x99]);
    const sample = converter.convert(annexB(otherSps, otherPps, idr2));
    expect(Array.from(sample)).toEqual([0, 0, 0, idr2.length, ...idr2]);
    const avcC = converter.buildAvcC();
    expect(Array.from(avcC.slice(0, 8))).toEqual([1, 0x42, 0x00, 0x28, 0xff, 0xe1, 0, SPS.length]);
  });

  it('rejects samples without NAL units and avcC before config is known', () => {
    const converter = new AnnexBConverter();
    expect(() => converter.buildAvcC()).toThrow(/SPS\/PPS/);
    expect(() => converter.convert(new Uint8Array([1, 2, 3, 4]))).toThrow(/NAL/);
    expect(() => converter.convert(annexB(SPS, PPS))).toThrow(/NAL/);
    expect(() => buildAvcC([], [])).toThrow(/SPS\/PPS/);
  });
});
