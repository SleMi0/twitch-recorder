/** Splits an H.264 Annex-B byte stream into NAL units without start codes. */
export function splitAnnexB(data: Uint8Array): Uint8Array[] {
  const starts: Array<{ start: number; codeLength: number }> = [];
  let i = 0;
  while (i + 3 <= data.length) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) {
        starts.push({ start: i, codeLength: 3 });
        i += 3;
        continue;
      }
      if (i + 3 < data.length && data[i + 2] === 0 && data[i + 3] === 1) {
        starts.push({ start: i, codeLength: 4 });
        i += 4;
        continue;
      }
    }
    i++;
  }
  const nals: Uint8Array[] = [];
  for (let index = 0; index < starts.length; index++) {
    const begin = starts[index].start + starts[index].codeLength;
    const end = index + 1 < starts.length ? starts[index + 1].start : data.length;
    if (end > begin) nals.push(data.slice(begin, end));
  }
  return nals;
}

export function buildAvcC(sps: Uint8Array[], pps: Uint8Array[]): Uint8Array {
  if (sps.length === 0 || pps.length === 0) {
    throw new Error('В H.264 потоке не найдены SPS/PPS для MP4');
  }
  const firstSps = sps[0];
  if (firstSps.length < 4) throw new Error('Повреждён SPS H.264');
  const bytes: number[] = [
    1,
    firstSps[1],
    firstSps[2],
    firstSps[3],
    0xff,
    0xe0 | sps.length,
  ];
  for (const unit of sps) {
    bytes.push((unit.length >> 8) & 0xff, unit.length & 0xff, ...unit);
  }
  bytes.push(pps.length);
  for (const unit of pps) {
    bytes.push((unit.length >> 8) & 0xff, unit.length & 0xff, ...unit);
  }
  return new Uint8Array(bytes);
}

/**
 * Converts H.264 Annex-B access units from WebM blocks into length-prefixed
 * AVCC samples suitable for MP4, while collecting the first SPS/PPS pair.
 */
export class AnnexBConverter {
  private sps: Uint8Array[] = [];
  private pps: Uint8Array[] = [];

  get hasConfig(): boolean {
    return this.sps.length > 0 && this.pps.length > 0;
  }

  convert(sample: Uint8Array): Uint8Array {
    const nals = splitAnnexB(sample);
    if (nals.length === 0) {
      throw new Error('Во видеокадре не найдены H.264 NAL-блоки');
    }
    const kept: Uint8Array[] = [];
    for (const unit of nals) {
      const type = unit[0] & 0x1f;
      if (type === 7) {
        if (this.sps.length === 0) this.sps.push(unit);
        continue;
      }
      if (type === 8) {
        if (this.pps.length === 0) this.pps.push(unit);
        continue;
      }
      kept.push(unit);
    }
    if (kept.length === 0) {
      throw new Error('Во видеокадре нет H.264 NAL-блоков кроме SPS/PPS');
    }
    let length = 0;
    for (const unit of kept) length += 4 + unit.length;
    const out = new Uint8Array(length);
    let offset = 0;
    for (const unit of kept) {
      out[offset] = (unit.length >>> 24) & 0xff;
      out[offset + 1] = (unit.length >>> 16) & 0xff;
      out[offset + 2] = (unit.length >>> 8) & 0xff;
      out[offset + 3] = unit.length & 0xff;
      out.set(unit, offset + 4);
      offset += 4 + unit.length;
    }
    return out;
  }

  buildAvcC(): Uint8Array {
    if (!this.hasConfig) throw new Error('В H.264 потоке не найдены SPS/PPS для MP4');
    return buildAvcC(this.sps, this.pps);
  }
}
