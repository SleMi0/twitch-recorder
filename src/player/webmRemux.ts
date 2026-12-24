export interface RemuxResult {
  blob: Blob;
  durationMs: number;
  /** True when the input was a MediaRecorder-style WebM without Duration/Cues. */
  remuxed: boolean;
}

export interface RemuxOptions {
  onProgress?: (fraction: number) => void;
  chunkSize?: number;
}

const ID = {
  EBML: 0x1a45dfa3,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TRACKS: 0x1654ae6b,
  CLUSTER: 0x1f43b675,
  CUES: 0x1c53bb6b,
  SEEK_HEAD: 0x114d9b74,
  TAGS: 0x1254c367,
  ATTACHMENTS: 0x1941a469,
  CHAPTERS: 0x1043a770,
  TRACK_ENTRY: 0xae,
  TRACK_NUMBER: 0xd7,
  TRACK_TYPE: 0x83,
  TIMECODE_SCALE: 0x2ad7b1,
  DURATION: 0x4489,
  CLUSTER_TIMECODE: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  CUE_POINT: 0xbb,
  CUE_TIME: 0xb3,
  CUE_TRACK_POSITIONS: 0xb7,
  CUE_TRACK: 0xf7,
  CUE_CLUSTER_POSITION: 0xf1,
  CUE_RELATIVE_POSITION: 0xf0,
} as const;

const CLUSTER_CHILD_IDS = new Set<number>([
  0xe7, // Timecode
  0xa3, // SimpleBlock
  0xa0, // BlockGroup
  0xa7, // Position
  0xab, // PrevSize
  0xaf, // EncryptedBlock
  0xe4, // ReferenceBlock? not cluster child but harmless inside BlockGroup
  0xec, // Void
  0xbf, // CRC-32
  0x5854, // SilentTracks
]);

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodeId(id: number): Uint8Array {
  const length = id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1;
  const out = new Uint8Array(length);
  let value = id;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = value & 0xff;
    value = Math.floor(value / 256);
  }
  return out;
}

function encodeSize(value: number): Uint8Array {
  for (let length = 1; length <= 8; length++) {
    const limit = 2 ** (7 * length) - 1;
    if (value < limit) {
      const out = new Uint8Array(length);
      let n = value;
      for (let i = length - 1; i >= 0; i--) {
        out[i] = n & 0xff;
        n = Math.floor(n / 256);
      }
      out[0] |= 1 << (8 - length);
      return out;
    }
  }
  throw new Error('WebM element is too large');
}

function element(id: number, payload: Uint8Array): Uint8Array {
  return concat([encodeId(id), encodeSize(payload.length), payload]);
}

function asBlobPart(bytes: Uint8Array): BlobPart {
  return bytes as unknown as BlobPart;
}

function uintPayload(value: number): Uint8Array {
  const bytes: number[] = [];
  let n = Math.max(0, Math.floor(value));
  do {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  } while (n > 0);
  return new Uint8Array(bytes);
}

function uintElement(id: number, value: number): Uint8Array {
  return element(id, uintPayload(value));
}

function floatElement(id: number, value: number): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return element(id, bytes);
}

function parseUint(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}

function parseFloat(bytes: Uint8Array): number {
  if (bytes.length === 4) return new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0);
  if (bytes.length === 8) return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0);
  return Number.NaN;
}

interface ParsedVint {
  value: number;
  length: number;
  unknown: boolean;
}

function parseVint(bytes: Uint8Array, pos: number, isId = false): ParsedVint {
  if (pos >= bytes.length) throw new Error('Unexpected end of WebM');
  const first = bytes[pos];
  if (first === 0) throw new Error('Invalid EBML vint');
  let length = 1;
  let mask = 0x80;
  while ((first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (pos + length > bytes.length) throw new Error('Truncated EBML vint');
  let value = isId ? first : first & (mask - 1);
  let allOnes = !isId && (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[pos + i];
    if (bytes[pos + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: allOnes };
}

/** Sequential, bounded-memory reader over a File/Blob (large recordings). */
class BlobReader {
  private buffer = new Uint8Array(0);
  private bufferStart = 0;
  private lastProgress = 0;
  private readonly chunkSize: number;
  pos = 0;

  constructor(
    private readonly blob: Blob,
    private readonly onProgress?: (fraction: number) => void,
    chunkSize = 4 * 1024 * 1024,
  ) {
    this.chunkSize = chunkSize;
  }

  get size(): number {
    return this.blob.size;
  }

  private report(): void {
    if (!this.onProgress) return;
    const fraction = Math.min(1, Math.max(0, this.pos / Math.max(1, this.blob.size)));
    if (fraction - this.lastProgress >= 0.01 || fraction >= 1) {
      this.lastProgress = fraction;
      this.onProgress(fraction);
    }
  }

  async ensure(n: number): Promise<void> {
    const offset = this.pos - this.bufferStart;
    if (offset < 0 || offset + n > this.buffer.length) {
      if (this.pos >= this.blob.size) throw new Error('Unexpected end of WebM');
      const want = Math.max(this.chunkSize, n);
      const end = Math.min(this.blob.size, this.pos + want);
      this.buffer = new Uint8Array(await this.blob.slice(this.pos, end).arrayBuffer());
      this.bufferStart = this.pos;
      this.report();
      if (n > this.buffer.length) throw new Error('Unexpected end of WebM');
    }
  }

  async readBytes(n: number): Promise<Uint8Array> {
    if (n === 0) return new Uint8Array(0);
    await this.ensure(n);
    const offset = this.pos - this.bufferStart;
    const out = this.buffer.slice(offset, offset + n);
    this.pos += n;
    return out;
  }

  /** Returns a view of the next n bytes without advancing or allocating. */
  async peek(n: number): Promise<Uint8Array> {
    if (n === 0) return new Uint8Array(0);
    await this.ensure(n);
    const offset = this.pos - this.bufferStart;
    return this.buffer.subarray(offset, offset + n);
  }

  async readVint(isId = false): Promise<ParsedVint> {
    await this.ensure(1);
    let index = this.pos - this.bufferStart;
    const first = this.buffer[index];
    if (first === 0) throw new Error('Invalid EBML vint');
    let length = 1;
    let mask = 0x80;
    while ((first & mask) === 0) {
      mask >>= 1;
      length++;
    }
    await this.ensure(length);
    index = this.pos - this.bufferStart;
    const head = this.buffer[index];
    let value = isId ? head : head & (mask - 1);
    let allOnes = !isId && (head & (mask - 1)) === mask - 1;
    for (let i = 1; i < length; i++) {
      const byte = this.buffer[index + i];
      value = value * 256 + byte;
      if (byte !== 0xff) allOnes = false;
    }
    this.pos += length;
    return { value, length, unknown: allOnes };
  }

  skip(n: number): void {
    this.pos += n;
  }

  setPos(pos: number): void {
    this.pos = pos;
  }
}

interface CueInfo {
  time: number;
  relativePosition: number;
}

interface ClusterDesc {
  dataStart: number;
  end: number;
  cue: CueInfo | null;
}

interface ChildDesc {
  kind: 'raw' | 'cluster';
  start: number;
  end: number;
  dataStart: number;
  cluster?: ClusterDesc;
}

const SEGMENT_BOUNDARY_IDS = new Set<number>([
  ID.INFO,
  ID.TRACKS,
  ID.CLUSTER,
  ID.CUES,
  ID.SEEK_HEAD,
  ID.TAGS,
  ID.ATTACHMENTS,
  ID.CHAPTERS,
]);

function parseInfo(payload: Uint8Array): {
  timecodeScale: number;
  duration: number | null;
  keptChildren: Uint8Array[];
} {
  let timecodeScale = 1_000_000;
  let duration: number | null = null;
  const keptChildren: Uint8Array[] = [];
  let pos = 0;
  while (pos < payload.length) {
    const start = pos;
    const id = parseVint(payload, pos, true);
    pos += id.length;
    const size = parseVint(payload, pos, false);
    pos += size.length;
    const dataStart = pos;
    const end = dataStart + size.value;
    if (end > payload.length) throw new Error('Truncated WebM Info');
    const data = payload.subarray(dataStart, end);
    if (id.value === ID.TIMECODE_SCALE) {
      timecodeScale = parseUint(data);
      keptChildren.push(payload.subarray(start, end));
    } else if (id.value === ID.DURATION) {
      const parsed = parseFloat(data);
      if (Number.isFinite(parsed) && parsed > 0) duration = parsed;
    } else {
      keptChildren.push(payload.subarray(start, end));
    }
    pos = end;
  }
  return { timecodeScale, duration, keptChildren };
}

function parseTracks(payload: Uint8Array): { videoTrack: number | null; primaryTrack: number | null } {
  let videoTrack: number | null = null;
  let primaryTrack: number | null = null;
  let pos = 0;
  while (pos < payload.length) {
    const id = parseVint(payload, pos, true);
    pos += id.length;
    const size = parseVint(payload, pos, false);
    pos += size.length;
    const end = pos + size.value;
    if (end > payload.length) throw new Error('Truncated WebM Tracks');
    if (id.value === ID.TRACK_ENTRY) {
      let entryPos = pos;
      let number: number | null = null;
      let type: number | null = null;
      while (entryPos < end) {
        const childId = parseVint(payload, entryPos, true);
        entryPos += childId.length;
        const childSize = parseVint(payload, entryPos, false);
        entryPos += childSize.length;
        const data = payload.subarray(entryPos, entryPos + childSize.value);
        if (childId.value === ID.TRACK_NUMBER) number = parseUint(data);
        else if (childId.value === ID.TRACK_TYPE) type = parseUint(data);
        entryPos += childSize.value;
      }
      if (number !== null) {
        if (primaryTrack === null) primaryTrack = number;
        if (type === 1) videoTrack = number;
      }
    }
    pos = end;
  }
  return { videoTrack, primaryTrack };
}

function hasCuesAtEnd(tail: Uint8Array, tailStart: number, fileSize: number): boolean {
  const cueId = encodeId(ID.CUES);
  for (let i = tail.length - cueId.length; i >= 0; i--) {
    let match = true;
    for (let j = 0; j < cueId.length; j++) {
      if (tail[i + j] !== cueId[j]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    try {
      const size = parseVint(tail, i + cueId.length, false);
      if (!size.unknown && tailStart + i + cueId.length + size.length + size.value === fileSize) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Fast O(1) metadata probe: reads only the header (Info/Duration) and the tail
 * (Cues is the last element of files written by our remuxer). Files that
 * already have Duration+Cues (saved by the recorder after remux, or other
 * well-formed WebM/MKV) skip the full cluster scan entirely.
 */
async function probeSeekableWebm(file: Blob): Promise<number | null> {
  if (file.size < 32) return null;
  try {
    const headLength = Math.min(file.size, 1024 * 1024);
    const head = new Uint8Array(await file.slice(0, headLength).arrayBuffer());
    let pos = 0;
    const ebmlId = parseVint(head, pos, true);
    if (ebmlId.value !== ID.EBML) return null;
    pos += ebmlId.length;
    const ebmlSize = parseVint(head, pos, false);
    if (ebmlSize.unknown) return null;
    pos += ebmlSize.length + ebmlSize.value;
    const segmentId = parseVint(head, pos, true);
    if (segmentId.value !== ID.SEGMENT) return null;
    pos += segmentId.length;
    const segmentSize = parseVint(head, pos, false);
    pos += segmentSize.length;

    let durationMs: number | null = null;
    while (pos < head.length) {
      const id = parseVint(head, pos, true);
      pos += id.length;
      const size = parseVint(head, pos, false);
      pos += size.length;
      if (size.unknown || pos + size.value > head.length) break;
      if (id.value === ID.INFO) {
        const info = parseInfo(head.subarray(pos, pos + size.value));
        if (info.duration === null) return null;
        durationMs = (info.duration * info.timecodeScale) / 1_000_000;
        break;
      }
      if (id.value === ID.CLUSTER || id.value === ID.CUES) break;
      pos += size.value;
    }
    if (durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0) return null;

    const tailLength = Math.min(file.size, 2 * 1024 * 1024);
    const tailStart = file.size - tailLength;
    const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
    return hasCuesAtEnd(tail, tailStart, file.size) ? durationMs : null;
  } catch {
    return null;
  }
}

/**
 * MediaRecorder writes Matroska/WebM with unknown-size Clusters, no Duration
 * and no Cues. Chrome can play such a file from the beginning but seeking
 * fails. This remuxer rebuilds the container without re-encoding: it patches
 * Info (Duration), gives Clusters known sizes, copies Tracks/Clusters as Blob
 * slices (no full-file copy) and appends Cues pointing at video keyframes.
 */
export async function remuxWebm(file: Blob, options: RemuxOptions = {}): Promise<RemuxResult> {
  const probedDuration = await probeSeekableWebm(file);
  if (probedDuration !== null) {
    options.onProgress?.(1);
    return { blob: file, durationMs: probedDuration, remuxed: false };
  }
  const reader = new BlobReader(file, options.onProgress, options.chunkSize);

  const ebmlId = await reader.readVint(true);
  if (ebmlId.value !== ID.EBML) throw new Error('Это не WebM/MKV файл');
  const ebmlSize = await reader.readVint(false);
  if (ebmlSize.unknown) throw new Error('Повреждён заголовок EBML');
  const ebmlEnd = reader.pos + ebmlSize.value;
  reader.setPos(ebmlEnd);

  const segmentId = await reader.readVint(true);
  if (segmentId.value !== ID.SEGMENT) throw new Error('В файле не найден Segment WebM');
  const segmentSize = await reader.readVint(false);
  const segmentDataStart = reader.pos;
  const segmentDataEnd = segmentSize.unknown
    ? file.size
    : Math.min(file.size, segmentDataStart + segmentSize.value);

  let timecodeScale = 1_000_000;
  let infoChildren: Uint8Array[] = [];
  let inputDuration: number | null = null;
  let videoTrack: number | null = null;
  let primaryTrack: number | null = null;
  let hasCues = false;
  let maxTimestamp = 0;
  const children: ChildDesc[] = [];
  const clusters: ClusterDesc[] = [];

  while (reader.pos < segmentDataEnd) {
    const start = reader.pos;
    const id = await reader.readVint(true);
    const size = await reader.readVint(false);
    if (size.unknown && id.value !== ID.CLUSTER) {
      throw new Error('Неподдерживаемая структура WebM');
    }
    const dataStart = reader.pos;

    if (id.value === ID.INFO) {
      if (size.unknown) throw new Error('Повреждён блок Info');
      const payload = await reader.readBytes(size.value);
      const info = parseInfo(payload);
      timecodeScale = info.timecodeScale;
      infoChildren = info.keptChildren;
      inputDuration = info.duration;
      continue;
    }

    if (id.value === ID.TRACKS) {
      if (size.unknown) throw new Error('Повреждён блок Tracks');
      const payload = await reader.readBytes(size.value);
      const tracks = parseTracks(payload);
      videoTrack = tracks.videoTrack;
      primaryTrack = tracks.primaryTrack;
      children.push({ kind: 'raw', start, end: reader.pos, dataStart });
      continue;
    }

    if (id.value === ID.CUES) {
      if (size.unknown) throw new Error('Повреждён блок Cues');
      hasCues = true;
      reader.skip(size.value);
      continue;
    }

    if (id.value === ID.CLUSTER) {
      const cluster: ClusterDesc = { dataStart, end: 0, cue: null };
      let clusterTimecode = 0;
      const knownEnd = size.unknown ? null : dataStart + size.value;
      const limit = knownEnd ?? segmentDataEnd;

      while (reader.pos < limit) {
        const childStart = reader.pos;
        const childId = await reader.readVint(true);
        if (knownEnd === null) {
          if (SEGMENT_BOUNDARY_IDS.has(childId.value)) {
            reader.setPos(childStart);
            break;
          }
          if (!CLUSTER_CHILD_IDS.has(childId.value)) {
            reader.setPos(childStart);
            break;
          }
        }
        const childSize = await reader.readVint(false);
        if (childSize.unknown) throw new Error('Повреждённый Cluster содержит unknown-size элемент');
        const childDataStart = reader.pos;
        const childEnd = childDataStart + childSize.value;
        if (childEnd > limit) throw new Error('Повреждён Cluster WebM');

        if (childId.value === ID.CLUSTER_TIMECODE) {
          const bytes = await reader.readBytes(childSize.value);
          clusterTimecode = parseUint(bytes);
        } else if (childId.value === ID.SIMPLE_BLOCK) {
          const headerLength = Math.min(childSize.value, 12);
          const header = await reader.peek(headerLength);
          let headerPos = 0;
          let blockTrack = 0;
          if (headerLength > 0) {
            const first = header[0];
            let length = 1;
            let mask = 0x80;
            while ((first & mask) === 0) {
              mask >>= 1;
              length++;
            }
            blockTrack = first & (mask - 1);
            for (let i = 1; i < length && i < header.length; i++) {
              blockTrack = blockTrack * 256 + header[i];
            }
            headerPos = length;
          }
          if (header.length >= headerPos + 3) {
            const view = new DataView(header.buffer, header.byteOffset + headerPos, 2);
            const relative = view.getInt16(0);
            const flags = header[headerPos + 2];
            const timestamp = clusterTimecode + relative;
            if (timestamp > maxTimestamp) maxTimestamp = timestamp;
            const cueTrack = videoTrack ?? primaryTrack;
            if (
              cluster.cue === null &&
              blockTrack === cueTrack &&
              (flags & 0x80) !== 0
            ) {
              cluster.cue = {
                time: timestamp,
                relativePosition: Math.max(0, childStart - dataStart),
              };
            }
          }
          reader.skip(childSize.value);
        } else {
          reader.skip(childSize.value);
        }
      }

      const end = knownEnd ?? reader.pos;
      cluster.end = end;
      reader.setPos(end);
      children.push({ kind: 'cluster', start, end, dataStart, cluster });
      clusters.push(cluster);
      continue;
    }

    // Other known-size Segment children (SeekHead, Tags, ...) are copied as-is.
    if (size.unknown) throw new Error('Неподдерживаемая структура WebM');
    const end = dataStart + size.value;
    reader.skip(size.value);
    children.push({ kind: 'raw', start, end, dataStart });
  }

  if (inputDuration !== null && hasCues) {
    return {
      blob: file,
      durationMs: (inputDuration * timecodeScale) / 1_000_000,
      remuxed: false,
    };
  }

  const durationUnits = inputDuration ?? (maxTimestamp > 0 ? maxTimestamp : 1);
  const durationMs = (durationUnits * timecodeScale) / 1_000_000;

  const newInfo = element(
    ID.INFO,
    concat([...infoChildren, floatElement(ID.DURATION, durationUnits)]),
  );

  const parts: BlobPart[] = [asBlobPart(newInfo)];
  const clusterOffsets = new Map<ClusterDesc, number>();
  let offset = newInfo.length;

  for (const child of children) {
    if (child.kind === 'cluster' && child.cluster) {
      const clusterData = file.slice(child.dataStart, child.end);
      const header = concat([encodeId(ID.CLUSTER), encodeSize(child.end - child.dataStart)]);
      clusterOffsets.set(child.cluster, offset);
      parts.push(asBlobPart(header), clusterData);
      offset += header.length + (child.end - child.dataStart);
    } else {
      parts.push(file.slice(child.start, child.end));
      offset += child.end - child.start;
    }
  }

  const cueTrack = videoTrack ?? primaryTrack;
  const cuePoints: Uint8Array[] = [];
  if (cueTrack !== null) {
    for (const cluster of clusters) {
      if (!cluster.cue) continue;
      const clusterPosition = clusterOffsets.get(cluster);
      if (clusterPosition === undefined) continue;
      cuePoints.push(
        element(
          ID.CUE_POINT,
          concat([
            uintElement(ID.CUE_TIME, cluster.cue.time),
            element(
              ID.CUE_TRACK_POSITIONS,
              concat([
                uintElement(ID.CUE_TRACK, cueTrack),
                uintElement(ID.CUE_CLUSTER_POSITION, clusterPosition),
                uintElement(ID.CUE_RELATIVE_POSITION, cluster.cue.relativePosition),
              ]),
            ),
          ]),
        ),
      );
    }
  }
  const cuesBytes = element(ID.CUES, concat(cuePoints));
  const segmentDataLength = offset + cuesBytes.length;
  const segmentHeader = concat([encodeId(ID.SEGMENT), encodeSize(segmentDataLength)]);
  const blob = new Blob(
    [file.slice(0, ebmlEnd), asBlobPart(segmentHeader), ...parts, asBlobPart(cuesBytes)],
    { type: 'video/webm' },
  );
  options.onProgress?.(1);
  return { blob, durationMs, remuxed: true };
}
