export interface Mp4Result {
  blob: Blob;
  durationMs: number;
  videoSamples: number;
  audioFrames: number;
}

export interface Mp4VideoConfig {
  width: number;
  height: number;
}

export interface Mp4AudioConfig {
  sampleRate: number;
  channels: number;
  asc: Uint8Array;
  bitrate?: number;
}

const VIDEO_SAMPLES_PER_CHUNK = 60;
const AUDIO_FRAMES_PER_CHUNK = 48;
const AAC_FRAME_SAMPLES = 1024;
const DEFAULT_VIDEO_TIMESCALE = 90000;
const BUILDER_CHUNK_BYTES = 4 * 1024 * 1024;

export function needsCo64(maxOffset: number): boolean {
  return maxOffset > 0xffffffff;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u8(value: number): Uint8Array {
  return new Uint8Array([value & 0xff]);
}

function u16(value: number): Uint8Array {
  return new Uint8Array([(value >>> 8) & 0xff, value & 0xff]);
}

function u32(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function u64(value: number): Uint8Array {
  const hi = Math.floor(value / 2 ** 32);
  const lo = value >>> 0;
  return concatBytes([u32(hi), u32(lo)]);
}

function ascii(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concatBytes(payload);
  return concatBytes([u32(body.length + 8), ascii(type), body]);
}

function fullBox(type: string, versionFlags: number, ...payload: Uint8Array[]): Uint8Array {
  return box(type, u32(versionFlags), ...payload);
}

class BlobPartsBuilder {
  private readonly parts: Blob[] = [];
  private readonly buffer = new Uint8Array(BUILDER_CHUNK_BYTES);
  private used = 0;
  length = 0;

  append(data: Uint8Array): void {
    let offset = 0;
    while (offset < data.length) {
      if (this.used >= this.buffer.length) this.flush();
      const take = Math.min(this.buffer.length - this.used, data.length - offset);
      this.buffer.set(data.subarray(offset, offset + take), this.used);
      this.used += take;
      offset += take;
      this.length += take;
    }
  }

  private flush(): void {
    if (this.used === 0) return;
    const copy = this.buffer.slice(0, this.used) as unknown as BlobPart;
    this.parts.push(new Blob([copy]));
    this.used = 0;
  }

  finish(): Blob[] {
    this.flush();
    return this.parts;
  }
}

function buildStts(durations: number[]): Uint8Array {
  const runs: Array<{ count: number; delta: number }> = [];
  for (const duration of durations) {
    const last = runs[runs.length - 1];
    if (last && last.delta === duration) last.count++;
    else runs.push({ count: 1, delta: duration });
  }
  const entries = new Uint8Array(runs.length * 8);
  const view = new DataView(entries.buffer);
  runs.forEach((run, index) => {
    view.setUint32(index * 8, run.count);
    view.setUint32(index * 8 + 4, run.delta);
  });
  return fullBox('stts', 0, u32(runs.length), entries);
}

function buildStss(indices: number[]): Uint8Array {
  const entries = new Uint8Array(indices.length * 4);
  const view = new DataView(entries.buffer);
  indices.forEach((value, index) => view.setUint32(index * 4, value));
  return fullBox('stss', 0, u32(indices.length), entries);
}

function buildStsc(chunkCounts: number[]): Uint8Array {
  const runs: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
  for (let i = 0; i < chunkCounts.length; i++) {
    if (i === 0 || chunkCounts[i] !== chunkCounts[i - 1]) {
      runs.push({ firstChunk: i + 1, samplesPerChunk: chunkCounts[i] });
    }
  }
  const entries = new Uint8Array(runs.length * 12);
  const view = new DataView(entries.buffer);
  runs.forEach((run, index) => {
    view.setUint32(index * 12, run.firstChunk);
    view.setUint32(index * 12 + 4, run.samplesPerChunk);
    view.setUint32(index * 12 + 8, 1);
  });
  return fullBox('stsc', 0, u32(runs.length), entries);
}

function buildStsz(sizes: number[]): Uint8Array {
  const entries = new Uint8Array(sizes.length * 4);
  const view = new DataView(entries.buffer);
  sizes.forEach((size, index) => view.setUint32(index * 4, size));
  return fullBox('stsz', 0, u32(0), u32(sizes.length), entries);
}

function buildChunkOffsets(offsets: number[], use64: boolean): Uint8Array {
  if (use64) {
    const entries = new Uint8Array(offsets.length * 8);
    const view = new DataView(entries.buffer);
    offsets.forEach((offset, index) => {
      view.setUint32(index * 8, Math.floor(offset / 2 ** 32));
      view.setUint32(index * 8 + 4, offset >>> 0);
    });
    return fullBox('co64', 0, u32(offsets.length), entries);
  }
  const entries = new Uint8Array(offsets.length * 4);
  const view = new DataView(entries.buffer);
  offsets.forEach((offset, index) => view.setUint32(index * 4, offset));
  return fullBox('stco', 0, u32(offsets.length), entries);
}

function buildAvc1(width: number, height: number, avcC: Uint8Array): Uint8Array {
  const header = concatBytes([
    new Uint8Array(6),
    u16(1),
    u16(0),
    u16(0),
    u32(0),
    u32(0),
    u32(0),
    u16(width),
    u16(height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    new Uint8Array(32),
    u16(0x0018),
    u16(0xffff),
  ]);
  return box('avc1', header, box('avcC', avcC));
}

function descriptor(tag: number, body: Uint8Array): Uint8Array {
  let length = body.length;
  const lengthBytes: number[] = [];
  if (length < 0x80) {
    lengthBytes.push(length);
  } else {
    lengthBytes.unshift(length & 0x7f);
    length >>= 7;
    while (length > 0) {
      lengthBytes.unshift((length & 0x7f) | 0x80);
      length >>= 7;
    }
  }
  return concatBytes([u8(tag), new Uint8Array(lengthBytes), body]);
}

function buildEsds(config: Mp4AudioConfig): Uint8Array {
  const bitrate = config.bitrate ?? 192000;
  const decoderSpecific = descriptor(5, config.asc);
  const decoderConfig = descriptor(
    4,
    concatBytes([
      u8(0x40),
      u8(0x15),
      new Uint8Array(3),
      u32(bitrate),
      u32(bitrate),
      decoderSpecific,
    ]),
  );
  const slConfig = descriptor(6, u8(2));
  const es = descriptor(3, concatBytes([u16(0), u8(0), decoderConfig, slConfig]));
  return fullBox('esds', 0, es);
}

function buildMp4a(config: Mp4AudioConfig): Uint8Array {
  const header = concatBytes([
    new Uint8Array(6),
    u16(1),
    u32(0),
    u32(0),
    u16(config.channels),
    u16(16),
    u16(0),
    u16(0),
    u32((config.sampleRate << 16) >>> 0),
  ]);
  return box('mp4a', header, buildEsds(config));
}

const IDENTITY_MATRIX = concatBytes([
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x40000000),
]);

function buildMvhd(durationMs: number, nextTrackId: number): Uint8Array {
  return fullBox(
    'mvhd',
    0,
    u32(0),
    u32(0),
    u32(1000),
    u32(durationMs),
    u32(0x00010000),
    u16(0x0100),
    u16(0),
    new Uint8Array(8),
    IDENTITY_MATRIX,
    new Uint8Array(24),
    u32(nextTrackId),
  );
}

function buildTkhd(
  trackId: number,
  durationMs: number,
  isAudio: boolean,
  width: number,
  height: number,
): Uint8Array {
  return fullBox(
    'tkhd',
    3,
    u32(0),
    u32(0),
    u32(trackId),
    u32(0),
    u32(durationMs),
    new Uint8Array(8),
    u16(0),
    u16(0),
    u16(isAudio ? 0x0100 : 0),
    u16(0),
    IDENTITY_MATRIX,
    u32(isAudio ? 0 : (width << 16) >>> 0),
    u32(isAudio ? 0 : (height << 16) >>> 0),
  );
}

function buildMdhd(timescale: number, duration: number): Uint8Array {
  return fullBox('mdhd', 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0));
}

function buildHdlr(handler: string, name: string): Uint8Array {
  const encoded = new TextEncoder().encode(name);
  return fullBox(
    'hdlr',
    0,
    u32(0),
    ascii(handler),
    new Uint8Array(12),
    encoded,
    u8(0),
  );
}

function buildDinf(): Uint8Array {
  return box('dinf', fullBox('dref', 0, u32(1), fullBox('url ', 1)));
}

function buildVideoTrak(
  width: number,
  height: number,
  avcC: Uint8Array,
  timescale: number,
  durations: number[],
  mediaDuration: number,
  trackDurationMs: number,
  sampleSizes: number[],
  chunkCounts: number[],
  chunkOffsets: number[],
  syncSamples: number[],
  use64: boolean,
): Uint8Array {
  const stsd = fullBox('stsd', 0, u32(1), buildAvc1(width, height, avcC));
  const stbl = box(
    'stbl',
    stsd,
    buildStts(durations),
    buildStss(syncSamples),
    buildStsc(chunkCounts),
    buildStsz(sampleSizes),
    buildChunkOffsets(chunkOffsets, use64),
  );
  const minf = box(
    'minf',
    fullBox('vmhd', 1, u16(0), u16(0), u16(0), u16(0)),
    buildDinf(),
    stbl,
  );
  const mdia = box('mdia', buildMdhd(timescale, mediaDuration), buildHdlr('vide', 'VideoHandler'), minf);
  return box('trak', buildTkhd(1, trackDurationMs, false, width, height), mdia);
}

function buildAudioTrak(
  config: Mp4AudioConfig,
  frameSizes: number[],
  chunkCounts: number[],
  chunkOffsets: number[],
  use64: boolean,
): Uint8Array {
  const frameCount = frameSizes.length;
  const mediaDuration = frameCount * AAC_FRAME_SAMPLES;
  const trackDurationMs = Math.round((mediaDuration / config.sampleRate) * 1000);
  const stsd = fullBox('stsd', 0, u32(1), buildMp4a(config));
  const stbl = box(
    'stbl',
    stsd,
    buildStts(Array.from({ length: frameCount }, () => AAC_FRAME_SAMPLES)),
    buildStsc(chunkCounts),
    buildStsz(frameSizes),
    buildChunkOffsets(chunkOffsets, use64),
  );
  const minf = box('minf', fullBox('smhd', 0, u16(0), u16(0)), buildDinf(), stbl);
  const mdia = box(
    'mdia',
    buildMdhd(config.sampleRate, mediaDuration),
    buildHdlr('soun', 'SoundHandler'),
    minf,
  );
  return box('trak', buildTkhd(2, trackDurationMs, true, 0, 0), mdia);
}

export class Mp4Muxer {
  private readonly width: number;
  private readonly height: number;
  private readonly videoBuilder = new BlobPartsBuilder();
  private readonly audioBuilder = new BlobPartsBuilder();
  private readonly videoSizes: number[] = [];
  private readonly videoTimes: number[] = [];
  private readonly videoKeys: boolean[] = [];
  private readonly videoChunkOffsets: number[] = [];
  private readonly videoChunkCounts: number[] = [];
  private readonly audioSizes: number[] = [];
  private readonly audioChunkOffsets: number[] = [];
  private readonly audioChunkCounts: number[] = [];
  private avcC: Uint8Array | null = null;
  private videoTimescale = DEFAULT_VIDEO_TIMESCALE;
  private audioConfig: Mp4AudioConfig | null = null;

  constructor(video: Mp4VideoConfig) {
    if (!(video.width > 0) || !(video.height > 0)) {
      throw new Error('Некорректные размеры видео для MP4');
    }
    this.width = Math.round(video.width);
    this.height = Math.round(video.height);
  }

  setVideoConfig(avcC: Uint8Array, timescale = DEFAULT_VIDEO_TIMESCALE): void {
    this.avcC = avcC.slice();
    this.videoTimescale = timescale;
  }

  addVideoSample(data: Uint8Array, timestampMs: number, keyframe: boolean): void {
    if (this.videoSizes.length % VIDEO_SAMPLES_PER_CHUNK === 0) {
      this.videoChunkOffsets.push(this.videoBuilder.length);
      this.videoChunkCounts.push(0);
    }
    this.videoBuilder.append(data);
    this.videoSizes.push(data.length);
    this.videoTimes.push(timestampMs);
    this.videoKeys.push(keyframe);
    this.videoChunkCounts[this.videoChunkCounts.length - 1]++;
  }

  setAudioConfig(config: Mp4AudioConfig): void {
    if (!(config.sampleRate > 0) || !(config.channels > 0) || config.asc.length === 0) {
      throw new Error('Некорректные параметры AAC для MP4');
    }
    this.audioConfig = {
      sampleRate: Math.round(config.sampleRate),
      channels: Math.round(config.channels),
      asc: config.asc.slice(),
      bitrate: config.bitrate ?? 192000,
    };
  }

  addAudioFrame(data: Uint8Array): void {
    if (this.audioSizes.length % AUDIO_FRAMES_PER_CHUNK === 0) {
      this.audioChunkOffsets.push(this.audioBuilder.length);
      this.audioChunkCounts.push(0);
    }
    this.audioBuilder.append(data);
    this.audioSizes.push(data.length);
    this.audioChunkCounts[this.audioChunkCounts.length - 1]++;
  }

  finish(): Mp4Result {
    if (!this.avcC) throw new Error('Для MP4 не задан H.264 avcC');
    if (this.videoSizes.length === 0) throw new Error('В MP4 нет видеокадров H.264');
    const hasAudio = this.audioSizes.length > 0;
    if (hasAudio && !this.audioConfig) {
      throw new Error('Для звука AAC не заданы параметры');
    }
    const avcC = this.avcC;
    const audioConfig = this.audioConfig;

    const videoParts = this.videoBuilder.finish();
    const audioParts = hasAudio ? this.audioBuilder.finish() : [];
    const videoPayloadLength = this.videoBuilder.length;
    const audioPayloadLength = hasAudio ? this.audioBuilder.length : 0;

    const timescale = this.videoTimescale;
    const firstTs = this.videoTimes[0];
    const pts: number[] = [];
    let previous = -1;
    for (const ts of this.videoTimes) {
      let tick = Math.round((ts - firstTs) * (timescale / 1000));
      if (tick <= previous) tick = previous + 1;
      pts.push(tick);
      previous = tick;
    }
    const deltas: number[] = [];
    for (let i = 0; i < pts.length - 1; i++) deltas.push(pts[i + 1] - pts[i]);
    let lastDelta = Math.round(timescale / 60);
    if (deltas.length > 0) {
      const sorted = [...deltas].sort((a, b) => a - b);
      lastDelta = sorted[Math.floor(sorted.length / 2)];
    }
    const durations = deltas.length > 0 ? [...deltas, lastDelta] : [lastDelta];
    const videoTicks = durations.reduce((sum, value) => sum + value, 0);
    const videoDurationSec = videoTicks / timescale;
    const audioDurationSec = hasAudio && audioConfig
      ? (this.audioSizes.length * AAC_FRAME_SAMPLES) / audioConfig.sampleRate
      : 0;
    const durationMs = Math.round(Math.max(videoDurationSec, audioDurationSec) * 1000);
    const videoTrackDurationMs = Math.round(videoDurationSec * 1000);

    const ftyp = box(
      'ftyp',
      ascii('isom'),
      u32(512),
      ascii('isom'),
      ascii('iso2'),
      ascii('avc1'),
      ascii('mp41'),
    );
    const mdatHeader = concatBytes([
      u32(1),
      ascii('mdat'),
      u64(16 + videoPayloadLength + audioPayloadLength),
    ]);
    const payloadStart = ftyp.length + mdatHeader.length;
    const maxOffset = payloadStart + videoPayloadLength + audioPayloadLength;
    const use64 = needsCo64(maxOffset);
    const videoChunkOffsets = this.videoChunkOffsets.map((offset) => payloadStart + offset);
    const audioChunkOffsets = this.audioChunkOffsets.map(
      (offset) => payloadStart + videoPayloadLength + offset,
    );
    const syncSamples: number[] = [];
    this.videoKeys.forEach((isKey, index) => {
      if (isKey) syncSamples.push(index + 1);
    });
    if (syncSamples.length === 0) syncSamples.push(1);

    const videoTrak = buildVideoTrak(
      this.width,
      this.height,
      avcC,
      timescale,
      durations,
      videoTicks,
      videoTrackDurationMs,
      this.videoSizes,
      this.videoChunkCounts,
      videoChunkOffsets,
      syncSamples,
      use64,
    );
    const tracks = [videoTrak];
    if (hasAudio && audioConfig) {
      tracks.push(
        buildAudioTrak(
          audioConfig,
          this.audioSizes,
          this.audioChunkCounts,
          audioChunkOffsets,
          use64,
        ),
      );
    }
    const moov = box('moov', buildMvhd(durationMs, tracks.length + 1), ...tracks);
    const blob = new Blob(
      [
        ftyp as unknown as BlobPart,
        mdatHeader as unknown as BlobPart,
        ...(videoParts as unknown as BlobPart[]),
        ...(audioParts as unknown as BlobPart[]),
        moov as unknown as BlobPart,
      ],
      { type: 'video/mp4' },
    );
    return {
      blob,
      durationMs,
      videoSamples: this.videoSizes.length,
      audioFrames: this.audioSizes.length,
    };
  }
}
