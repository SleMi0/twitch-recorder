import { describe, expect, it, vi } from 'vitest';
import { remuxWebm } from '../src/player/webmRemux';

function encId(id: number): Uint8Array {
  const len = id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1;
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = id & 0xff;
    id = Math.floor(id / 256);
  }
  return out;
}
function encSize(v: number): Uint8Array {
  for (let len = 1; len <= 8; len++) {
    if (v < 2 ** (7 * len) - 1) {
      const out = new Uint8Array(len);
      let n = v;
      for (let i = len - 1; i >= 0; i--) {
        out[i] = n & 0xff;
        n = Math.floor(n / 256);
      }
      out[0] |= 1 << (8 - len);
      return out;
    }
  }
  throw new Error('too large');
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function elem(id: number, payload: Uint8Array): Uint8Array {
  return concat([encId(id), encSize(payload.length), payload]);
}
function uint(id: number, v: number): Uint8Array {
  const bytes: number[] = [];
  let n = v;
  do {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  } while (n > 0);
  return elem(id, new Uint8Array(bytes));
}
function flt(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return elem(id, b);
}
function ascii(id: number, s: string): Uint8Array {
  return elem(id, new TextEncoder().encode(s));
}
const UNKNOWN_SIZE = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const clusterHeader = concat([encId(0x1f43b675), UNKNOWN_SIZE]);
const segmentHeader = concat([encId(0x18538067), UNKNOWN_SIZE]);
function block(track: number, time: number, key: boolean): Uint8Array {
  const payload = new Uint8Array(12);
  // track as a 1-byte EBML vint
  payload[0] = 0x80 | track;
  payload[1] = (time >> 8) & 0xff;
  payload[2] = time & 0xff;
  payload[3] = key ? 0x80 : 0;
  return elem(0xa3, payload);
}
function trackEntry(num: number, type: number, codec: string): Uint8Array {
  return elem(0xae, concat([uint(0xd7, num), uint(0x83, type), ascii(0x86, codec)]));
}
function baseFile(opts: { duration?: number; cues?: boolean } = {}): Blob {
  const ebml = elem(0x1a45dfa3, ascii(0x4282, 'matroska'));
  const infoPayload = [uint(0x2ad7b1, 1_000_000)];
  if (opts.duration !== undefined) infoPayload.push(flt(0x4489, opts.duration));
  const info = elem(0x1549a966, concat(infoPayload));
  const tracks = elem(0x1654ae6b, concat([
    trackEntry(1, 2, 'A_OPUS'),
    trackEntry(2, 1, 'V_MPEG4/ISO/AVC'),
  ]));
  const cluster1 = concat([
    clusterHeader,
    uint(0xe7, 0),
    block(2, 0, true),
    block(1, 33, false),
    block(2, 40, true),
  ]);
  const cluster2 = concat([
    clusterHeader,
    uint(0xe7, 1000),
    block(1, 0, true),
    block(2, 30, true),
    block(2, 60, true),
  ]);
  const parts = [ebml, segmentHeader, info, tracks, cluster1, cluster2];
  if (opts.cues) parts.push(elem(0x1c53bb6b, new Uint8Array(0)));
  return new Blob(parts as unknown as BlobPart[], { type: 'video/webm' });
}

function readTopLevel(bytes: Uint8Array) {
  let pos = 0;
  const readVint = (isId: boolean) => {
    const first = bytes[pos];
    let len = 1;
    let mask = 0x80;
    while (!(first & mask)) {
      mask >>= 1;
      len++;
    }
    let value = isId ? first : first & (mask - 1);
    for (let i = 1; i < len; i++) value = value * 256 + bytes[pos + i];
    const start = pos;
    pos += len;
    return { value, start, len };
  };
  const elements: Array<{ id: number; start: number; dataStart: number; size: number; end: number }> = [];
  const ebmlId = readVint(true);
  const ebmlSize = readVint(false);
  pos += ebmlSize.value;
  const ebmlEnd = pos;
  const segId = readVint(true);
  const segSize = readVint(false);
  const segDataStart = pos;
  pos += segSize.value;
  const segEnd = pos;
  return {
    ebmlId: ebmlId.value,
    ebmlEnd,
    segId: segId.value,
    segSize: segSize.value,
    segDataStart,
    segEnd,
    bytes,
    readAt(offset: number) {
      pos = offset;
      const id = readVint(true).value;
      const sizeStart = pos;
      const size = readVint(false).value;
      const start = pos;
      return { id, sizeStart, start, size, end: start + size, next: start + size };
    },
  };
}

describe('remuxWebm', () => {
  it('adds Duration, known Segment size and Cues without re-encoding clusters', async () => {
    const input = baseFile();
    const progress = vi.fn((_fraction: number) => {});
    const result = await remuxWebm(input, { onProgress: progress });
    expect(result.remuxed).toBe(true);
    expect(result.durationMs).toBe(1060);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const top = readTopLevel(bytes);
    expect(top.ebmlId).toBe(0x1a45dfa3);
    expect(top.segId).toBe(0x18538067);
    expect(top.segDataStart + top.segSize).toBe(bytes.length);

    // children: Info (with Duration), Tracks, Cluster, Cluster, Cues
    const ids: number[] = [];
    let pos = top.segDataStart;
    while (pos < top.segEnd) {
      const el = top.readAt(pos);
      ids.push(el.id);
      pos = el.next;
    }
    expect(ids).toEqual([0x1549a966, 0x1654ae6b, 0x1f43b675, 0x1f43b675, 0x1c53bb6b]);

    // clusters now have known sizes (size vint first byte is 0x8..-0xF.., not 0x01 unknown)
    let pos2 = top.segDataStart;
    let clusters = 0;
    while (pos2 < top.segEnd) {
      const el = top.readAt(pos2);
      if (el.id === 0x1f43b675) {
        clusters++;
        expect(bytes[el.sizeStart]).toBeGreaterThanOrEqual(0x80);
      }
      pos2 = el.next;
    }
    expect(clusters).toBe(2);
    expect(progress).toHaveBeenCalled();
  });

  it('returns the original file when Duration and Cues are already present', async () => {
    const input = baseFile({ duration: 2500, cues: true });
    const result = await remuxWebm(input);
    expect(result.remuxed).toBe(false);
    expect(result.blob).toBe(input);
    expect(result.durationMs).toBe(2500);
  });

  it('fast-probes its own remuxed output without scanning clusters again', async () => {
    const first = await remuxWebm(baseFile());
    expect(first.remuxed).toBe(true);
    const second = await remuxWebm(first.blob);
    expect(second.remuxed).toBe(false);
    expect(second.blob).toBe(first.blob);
    expect(second.durationMs).toBe(1060);
  });
});
