export interface Mp4Box {
  type: string;
  start: number;
  size: number;
  dataStart: number;
  end: number;
}

export function mp4u16(bytes: Uint8Array, pos: number): number {
  return (bytes[pos] << 8) | bytes[pos + 1];
}
export function mp4u32(bytes: Uint8Array, pos: number): number {
  return ((bytes[pos] << 24) >>> 0) + (bytes[pos + 1] << 16) + (bytes[pos + 2] << 8) + bytes[pos + 3];
}
export function mp4TypeAt(bytes: Uint8Array, pos: number): string {
  return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
}
export function mp4Boxes(bytes: Uint8Array, start = 0, end = bytes.length): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = mp4u32(bytes, pos);
    const type = mp4TypeAt(bytes, pos + 4);
    let dataStart = pos + 8;
    if (size === 1) {
      const hi = mp4u32(bytes, pos + 8);
      const lo = mp4u32(bytes, pos + 12);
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
export function mp4Child(bytes: Uint8Array, parent: Mp4Box, type: string): Mp4Box {
  const found = mp4Boxes(bytes, parent.dataStart, parent.end).find((b) => b.type === type);
  if (!found) throw new Error(`missing ${type}`);
  return found;
}
export function mp4Trak(bytes: Uint8Array, moov: Mp4Box, handler: string): { trak: Mp4Box; stbl: Mp4Box } {
  for (const trak of mp4Boxes(bytes, moov.dataStart, moov.end).filter((b) => b.type === 'trak')) {
    const mdia = mp4Child(bytes, trak, 'mdia');
    const hdlr = mp4Child(bytes, mdia, 'hdlr');
    if (mp4TypeAt(bytes, hdlr.dataStart + 8) === handler) {
      const minf = mp4Child(bytes, mdia, 'minf');
      return { trak, stbl: mp4Child(bytes, minf, 'stbl') };
    }
  }
  throw new Error(`missing trak ${handler}`);
}
export function mp4Stsz(bytes: Uint8Array, stbl: Mp4Box): number[] {
  const stsz = mp4Child(bytes, stbl, 'stsz');
  const fixed = mp4u32(bytes, stsz.dataStart + 4);
  const count = mp4u32(bytes, stsz.dataStart + 8);
  if (fixed !== 0) return Array.from({ length: count }, () => fixed);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(mp4u32(bytes, stsz.dataStart + 12 + i * 4));
  return out;
}
export function mp4ChunkOffsets(bytes: Uint8Array, stbl: Mp4Box): number[] {
  const boxes = mp4Boxes(bytes, stbl.dataStart, stbl.end);
  const stco = boxes.find((b) => b.type === 'stco');
  if (stco) {
    const count = mp4u32(bytes, stco.dataStart + 4);
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(mp4u32(bytes, stco.dataStart + 8 + i * 4));
    return out;
  }
  const co64 = boxes.find((b) => b.type === 'co64');
  if (!co64) throw new Error('missing stco/co64');
  const count = mp4u32(bytes, co64.dataStart + 4);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const pos = co64.dataStart + 8 + i * 8;
    out.push(mp4u32(bytes, pos) * 2 ** 32 + mp4u32(bytes, pos + 4));
  }
  return out;
}
export function mp4Stts(bytes: Uint8Array, stbl: Mp4Box): Array<{ count: number; delta: number }> {
  const stts = mp4Child(bytes, stbl, 'stts');
  const entries = mp4u32(bytes, stts.dataStart + 4);
  const out: Array<{ count: number; delta: number }> = [];
  for (let i = 0; i < entries; i++) {
    const pos = stts.dataStart + 8 + i * 8;
    out.push({ count: mp4u32(bytes, pos), delta: mp4u32(bytes, pos + 4) });
  }
  return out;
}
export function mp4Stss(bytes: Uint8Array, stbl: Mp4Box): number[] {
  const stss = mp4Child(bytes, stbl, 'stss');
  const count = mp4u32(bytes, stss.dataStart + 4);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(mp4u32(bytes, stss.dataStart + 8 + i * 4));
  return out;
}
export function concatU8(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
