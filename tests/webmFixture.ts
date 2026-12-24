/** Tiny synthetic MediaRecorder-style WebM (matroska): unknown-size clusters, no Duration/Cues. */

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function encIdBytes(id: number): Uint8Array {
  const len = id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1;
  const out = new Uint8Array(len);
  let value = id;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = value & 0xff;
    value = Math.floor(value / 256);
  }
  return out;
}

export function encSizeBytes(v: number): Uint8Array {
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

export function elem(id: number, payload: Uint8Array): Uint8Array {
  return concatBytes([encIdBytes(id), encSizeBytes(payload.length), payload]);
}

export function uintEl(id: number, v: number): Uint8Array {
  const bytes: number[] = [];
  let n = v;
  do {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  } while (n > 0);
  return elem(id, new Uint8Array(bytes));
}

export function floatEl(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return elem(id, b);
}

export function asciiEl(id: number, s: string): Uint8Array {
  return elem(id, new TextEncoder().encode(s));
}

const UNKNOWN = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const CLUSTER_HEADER = concatBytes([encIdBytes(0x1f43b675), UNKNOWN]);
const SEGMENT_HEADER = concatBytes([encIdBytes(0x18538067), UNKNOWN]);

export function block(track: number, time: number, key: boolean): Uint8Array {
  const payload = new Uint8Array(12);
  payload[0] = 0x80 | track;
  payload[1] = (time >> 8) & 0xff;
  payload[2] = time & 0xff;
  payload[3] = key ? 0x80 : 0;
  return elem(0xa3, payload);
}

function trackEntry(num: number, type: number, codec: string): Uint8Array {
  return elem(0xae, concatBytes([uintEl(0xd7, num), uintEl(0x83, type), asciiEl(0x86, codec)]));
}

export function buildRawWebm(options: { duration?: number; cues?: boolean } = {}): Uint8Array {
  const ebml = elem(0x1a45dfa3, asciiEl(0x4282, 'matroska'));
  const infoPayload = [uintEl(0x2ad7b1, 1_000_000)];
  if (options.duration !== undefined) infoPayload.push(floatEl(0x4489, options.duration));
  const info = elem(0x1549a966, concatBytes(infoPayload));
  const tracks = elem(
    0x1654ae6b,
    concatBytes([trackEntry(1, 2, 'A_OPUS'), trackEntry(2, 1, 'V_MPEG4/ISO/AVC')]),
  );
  const cluster1 = concatBytes([
    CLUSTER_HEADER,
    uintEl(0xe7, 0),
    block(2, 0, true),
    block(1, 33, false),
    block(2, 40, true),
  ]);
  const cluster2 = concatBytes([
    CLUSTER_HEADER,
    uintEl(0xe7, 1000),
    block(1, 0, true),
    block(2, 30, true),
    block(2, 60, true),
  ]);
  const parts = [ebml, SEGMENT_HEADER, info, tracks, cluster1, cluster2];
  if (options.cues) parts.push(elem(0x1c53bb6b, new Uint8Array(0)));
  return concatBytes(parts);
}
