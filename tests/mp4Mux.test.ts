import { describe, expect, it } from 'vitest';
import { Mp4Muxer, needsCo64 } from '../src/player/mp4Mux';

interface Box {
  type: string;
  start: number;
  size: number;
  dataStart: number;
  end: number;
}

function u16(bytes: Uint8Array, pos: number): number {
  return (bytes[pos] << 8) | bytes[pos + 1];
}
function u32(bytes: Uint8Array, pos: number): number {
  return ((bytes[pos] << 24) >>> 0) + (bytes[pos + 1] << 16) + (bytes[pos + 2] << 8) + bytes[pos + 3];
}
function typeAt(bytes: Uint8Array, pos: number): string {
  return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
}
function parseBoxes(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const boxes: Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = u32(bytes, pos);
    const type = typeAt(bytes, pos + 4);
    let dataStart = pos + 8;
    if (size === 1) {
      const hi = u32(bytes, pos + 8);
      const lo = u32(bytes, pos + 12);
      size = hi * 2 ** 32 + lo;
      dataStart = pos + 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < 8 || pos + size > end) throw new Error(`bad box ${type} at ${pos}`);
    boxes.push({ type, start: pos, size, dataStart, end: pos + size });
    pos += size;
  }
  return boxes;
}
function child(bytes: Uint8Array, parent: Box, type: string): Box {
  const box = parseBoxes(bytes, parent.dataStart, parent.end).find((b) => b.type === type);
  if (!box) throw new Error(`missing ${type}`);
  return box;
}
function trakPath(bytes: Uint8Array, moov: Box, handler: string): { trak: Box; stbl: Box } {
  for (const trak of parseBoxes(bytes, moov.dataStart, moov.end).filter((b) => b.type === 'trak')) {
    const mdia = child(bytes, trak, 'mdia');
    const hdlr = child(bytes, mdia, 'hdlr');
    const actual = typeAt(bytes, hdlr.dataStart + 8);
    if (actual === handler) {
      const minf = child(bytes, mdia, 'minf');
      return { trak, stbl: child(bytes, minf, 'stbl') };
    }
  }
  throw new Error(`missing trak ${handler}`);
}
function readStts(bytes: Uint8Array, stbl: Box): Array<{ count: number; delta: number }> {
  const stts = child(bytes, stbl, 'stts');
  const entries = u32(bytes, stts.dataStart + 4);
  const out: Array<{ count: number; delta: number }> = [];
  for (let i = 0; i < entries; i++) {
    const pos = stts.dataStart + 8 + i * 8;
    out.push({ count: u32(bytes, pos), delta: u32(bytes, pos + 4) });
  }
  return out;
}
function readStsz(bytes: Uint8Array, stbl: Box): number[] {
  const stsz = child(bytes, stbl, 'stsz');
  const fixed = u32(bytes, stsz.dataStart + 4);
  const count = u32(bytes, stsz.dataStart + 8);
  if (fixed !== 0) return Array.from({ length: count }, () => fixed);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(u32(bytes, stsz.dataStart + 12 + i * 4));
  return out;
}
function readChunkOffsets(bytes: Uint8Array, stbl: Box): number[] {
  const boxes = parseBoxes(bytes, stbl.dataStart, stbl.end);
  const stco = boxes.find((b) => b.type === 'stco');
  if (stco) {
    const count = u32(bytes, stco.dataStart + 4);
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(u32(bytes, stco.dataStart + 8 + i * 4));
    return out;
  }
  const co64 = boxes.find((b) => b.type === 'co64');
  if (!co64) throw new Error('missing stco/co64');
  const count = u32(bytes, co64.dataStart + 4);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const pos = co64.dataStart + 8 + i * 8;
    out.push(u32(bytes, pos) * 2 ** 32 + u32(bytes, pos + 4));
  }
  return out;
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const AVC_C = Uint8Array.from([1, 0x42, 0x00, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x28, 1, 0, 4, 0x68, 0xce, 1, 2]);
const ASC = Uint8Array.from([0x11, 0x90]);

function buildSampleMp4() {
  const muxer = new Mp4Muxer({ width: 1920, height: 1080 });
  muxer.setVideoConfig(AVC_C);
  const videoSamples = [
    { data: Uint8Array.from([0, 0, 0, 2, 0x65, 0x11]), ts: 0, key: true },
    { data: Uint8Array.from([0, 0, 0, 2, 0x41, 0x22]), ts: 16.666, key: false },
    { data: Uint8Array.from([0, 0, 0, 3, 0x65, 0x33, 0x44]), ts: 16.666, key: true },
    { data: Uint8Array.from([0, 0, 0, 1, 0x41]), ts: 33.333, key: false },
  ];
  for (const s of videoSamples) muxer.addVideoSample(s.data, s.ts, s.key);
  muxer.setAudioConfig({ sampleRate: 48000, channels: 2, asc: ASC });
  const audioFrames = [
    Uint8Array.from([1, 1, 1, 1, 1]),
    Uint8Array.from([2, 2, 2, 2, 2, 2]),
    Uint8Array.from([3, 3, 3, 3]),
    Uint8Array.from([4, 4, 4, 4, 4, 4, 4]),
    Uint8Array.from([5, 5, 5, 5, 5]),
  ];
  for (const frame of audioFrames) muxer.addAudioFrame(frame);
  return { muxer, videoSamples, audioFrames };
}

describe('Mp4Muxer', () => {
  it('writes a playable MP4 box structure with copied AVCC video and AAC audio', async () => {
    const { muxer, videoSamples, audioFrames } = buildSampleMp4();
    const result = muxer.finish();
    expect(result.videoSamples).toBe(4);
    expect(result.audioFrames).toBe(5);
    expect(result.durationMs).toBe(107);
    expect(result.blob.type).toBe('video/mp4');

    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const top = parseBoxes(bytes);
    expect(top.map((b) => b.type)).toEqual(['ftyp', 'mdat', 'moov']);
    const mdat = top[1];
    const moov = top[2];
    const payloadStart = mdat.dataStart;
    const expectedPayload = concat([...videoSamples.map((v) => v.data), ...audioFrames]);
    expect(Array.from(bytes.slice(payloadStart, payloadStart + expectedPayload.length))).toEqual(
      Array.from(expectedPayload),
    );

    const mvhd = child(bytes, moov, 'mvhd');
    expect(u32(bytes, mvhd.dataStart + 12)).toBe(1000); // movie timescale
    const movieDuration = u32(bytes, mvhd.dataStart + 16);
    expect(movieDuration).toBeGreaterThanOrEqual(106);
    expect(movieDuration).toBeLessThanOrEqual(108);
    expect(parseBoxes(bytes, moov.dataStart, moov.end).filter((b) => b.type === 'trak')).toHaveLength(2);

    // Video track
    const video = trakPath(bytes, moov, 'vide');
    const videoMdhd = child(bytes, child(bytes, video.trak, 'mdia'), 'mdhd');
    expect(u32(bytes, videoMdhd.dataStart + 12)).toBe(90000); // video timescale
    expect(u32(bytes, videoMdhd.dataStart + 16)).toBe(4499);
    const videoDurations: number[] = [];
    for (const run of readStts(bytes, video.stbl)) {
      for (let i = 0; i < run.count; i++) videoDurations.push(run.delta);
    }
    expect(videoDurations).toEqual([1500, 1, 1499, 1499]); // duplicate ts made strictly increasing
    expect(readStsz(bytes, video.stbl)).toEqual([6, 6, 7, 5]);
    const stss = child(bytes, video.stbl, 'stss');
    expect(u32(bytes, stss.dataStart + 4)).toBe(2);
    expect([u32(bytes, stss.dataStart + 8), u32(bytes, stss.dataStart + 12)]).toEqual([1, 3]);
    expect(readChunkOffsets(bytes, video.stbl)).toEqual([payloadStart]);

    const stsd = child(bytes, video.stbl, 'stsd');
    const avc1 = parseBoxes(bytes, stsd.dataStart + 8, stsd.end)[0];
    expect(avc1.type).toBe('avc1');
    expect(u16(bytes, avc1.dataStart + 24)).toBe(1920);
    expect(u16(bytes, avc1.dataStart + 26)).toBe(1080);
    const avcC = parseBoxes(bytes, avc1.dataStart + 78, avc1.end).find((b) => b.type === 'avcC');
    expect(avcC).toBeTruthy();
    expect(Array.from(bytes.slice(avcC!.dataStart, avcC!.end))).toEqual(Array.from(AVC_C));

    // Audio track
    const audio = trakPath(bytes, moov, 'soun');
    const audioMdhd = child(bytes, child(bytes, audio.trak, 'mdia'), 'mdhd');
    expect(u32(bytes, audioMdhd.dataStart + 12)).toBe(48000);
    expect(u32(bytes, audioMdhd.dataStart + 16)).toBe(5120);
    expect(readStts(bytes, audio.stbl)).toEqual([{ count: 5, delta: 1024 }]);
    expect(readStsz(bytes, audio.stbl)).toEqual([5, 6, 4, 7, 5]);
    expect(readChunkOffsets(bytes, audio.stbl)).toEqual([payloadStart + 24]);
    const audioStsd = child(bytes, audio.stbl, 'stsd');
    const mp4a = parseBoxes(bytes, audioStsd.dataStart + 8, audioStsd.end)[0];
    expect(mp4a.type).toBe('mp4a');
    expect(u16(bytes, mp4a.dataStart + 16)).toBe(2); // channels
    expect(u16(bytes, mp4a.dataStart + 18)).toBe(16); // sample size
    expect(u32(bytes, mp4a.dataStart + 24)).toBe(0xbb800000); // 48000 << 16
    const esds = parseBoxes(bytes, mp4a.dataStart + 28, mp4a.end).find((b) => b.type === 'esds');
    expect(esds).toBeTruthy();
    const esdsBytes = Array.from(bytes.slice(esds!.dataStart, esds!.end));
    expect(esdsBytes).toContain(0x03); // ES_Descriptor
    expect(esdsBytes).toContain(0x04); // DecoderConfigDescriptor
    expect(esdsBytes.some((_, i) => esdsBytes[i] === 0x11 && esdsBytes[i + 1] === 0x90)).toBe(true);
  });

  it('supports video-only files and uses a default last frame duration', async () => {
    const muxer = new Mp4Muxer({ width: 1280, height: 720 });
    muxer.setVideoConfig(AVC_C);
    muxer.addVideoSample(Uint8Array.from([0, 0, 0, 1, 0x65]), 0, true);
    const result = muxer.finish();
    expect(result.videoSamples).toBe(1);
    expect(result.audioFrames).toBe(0);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const moov = parseBoxes(bytes).find((b) => b.type === 'moov')!;
    expect(parseBoxes(bytes, moov.dataStart, moov.end).filter((b) => b.type === 'trak')).toHaveLength(1);
    const video = trakPath(bytes, moov, 'vide');
    expect(readStts(bytes, video.stbl)).toEqual([{ count: 1, delta: 1500 }]);
  });

  it('rejects incomplete muxers and chooses co64 only beyond 32-bit offsets', () => {
    const empty = new Mp4Muxer({ width: 100, height: 100 });
    expect(() => empty.finish()).toThrow(/H.264/);
    empty.setVideoConfig(AVC_C);
    empty.addVideoSample(Uint8Array.from([0, 0, 0, 1, 0x65]), 0, true);
    empty.addAudioFrame(Uint8Array.from([1, 2, 3]));
    expect(() => empty.finish()).toThrow(/звук|AAC/i);
    expect(needsCo64(0xffffffff)).toBe(false);
    expect(needsCo64(0x100000000)).toBe(true);
  });
});
