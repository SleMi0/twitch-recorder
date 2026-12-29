import { BlobReader, parseVint } from './ebml';
import { AnnexBConverter } from './annexB';
import { Mp4Muxer } from './mp4Mux';

export interface Mp4Progress {
  stage: 'reading' | 'encoding' | 'muxing' | 'done';
  fraction: number;
}

export interface AudioSessionOptions {
  sampleRate: number;
  channels: number;
  description?: Uint8Array;
  initialSilenceSamples: number;
  onFrame: (data: Uint8Array) => void;
}

export interface AudioSessionResult {
  asc: Uint8Array;
  sampleRate: number;
  channels: number;
}

export interface AudioSession {
  write(packet: Uint8Array, timestampMs: number): Promise<void>;
  finish(): Promise<AudioSessionResult>;
}

export type AudioSessionFactory = (options: AudioSessionOptions) => AudioSession;

export interface Mp4RemuxOptions {
  onProgress?: (progress: Mp4Progress) => void;
  createAudioSession?: AudioSessionFactory;
}

export interface Mp4RemuxResult {
  blob: Blob;
  durationMs: number;
  videoSamples: number;
  audioFrames: number;
}

export interface Mp4Support {
  ok: boolean;
  reason?: string;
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
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  VIDEO: 0xe0,
  PIXEL_WIDTH: 0xb0,
  PIXEL_HEIGHT: 0xba,
  AUDIO: 0xe1,
  SAMPLING_FREQUENCY: 0xb5,
  CHANNELS: 0x9f,
  TIMECODE_SCALE: 0x2ad7b1,
  CLUSTER_TIMECODE: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
  REFERENCE_BLOCK: 0xfb,
} as const;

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

const CLUSTER_CHILD_IDS = new Set<number>([
  ID.CLUSTER_TIMECODE,
  ID.SIMPLE_BLOCK,
  ID.BLOCK_GROUP,
  0xa7, // Position
  0xab, // PrevSize
  0xaf, // EncryptedBlock
  0xec, // Void
  0xbf, // CRC-32
  0x5854, // SilentTracks
]);

const OPUS_SAMPLE_RATE = 48000;
const VIDEO_CODEC = 'V_MPEG4/ISO/AVC';
const AUDIO_CODEC = 'A_OPUS';

const CODEC_LABELS: Record<string, string> = {
  V_VP8: 'VP8',
  V_VP9: 'VP9',
  V_AV1: 'AV1',
  A_VORBIS: 'Vorbis',
  A_AAC: 'AAC',
};

interface TrackInfo {
  number: number;
  type: number;
  codecId: string;
  codecPrivate?: Uint8Array;
  width?: number;
  height?: number;
  channels?: number;
}

function parseUint(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}

function parseFloatBytes(bytes: Uint8Array): number {
  if (bytes.length === 4) {
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0);
  }
  if (bytes.length === 8) {
    return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0);
  }
  return Number.NaN;
}

function eachChild(payload: Uint8Array, callback: (id: number, data: Uint8Array) => void): void {
  let pos = 0;
  while (pos < payload.length) {
    const id = parseVint(payload, pos, true);
    pos += id.length;
    const size = parseVint(payload, pos, false);
    pos += size.length;
    if (size.unknown) throw new Error('Повреждён элемент WebM');
    const end = pos + size.value;
    if (end > payload.length) throw new Error('Повреждён элемент WebM');
    callback(id.value, payload.subarray(pos, end));
    pos = end;
  }
}

function parseTrackEntry(payload: Uint8Array): TrackInfo {
  const info: TrackInfo = { number: 0, type: 0, codecId: '' };
  eachChild(payload, (id, data) => {
    if (id === ID.TRACK_NUMBER) info.number = parseUint(data);
    else if (id === ID.TRACK_TYPE) info.type = parseUint(data);
    else if (id === ID.CODEC_ID) info.codecId = new TextDecoder().decode(data);
    else if (id === ID.CODEC_PRIVATE) info.codecPrivate = data.slice();
    else if (id === ID.VIDEO) {
      eachChild(data, (childId, childData) => {
        if (childId === ID.PIXEL_WIDTH) info.width = parseUint(childData);
        else if (childId === ID.PIXEL_HEIGHT) info.height = parseUint(childData);
      });
    } else if (id === ID.AUDIO) {
      eachChild(data, (childId, childData) => {
        if (childId === ID.CHANNELS) info.channels = parseUint(childData);
      });
    }
  });
  return info;
}

function codecLabel(codecId: string): string {
  return CODEC_LABELS[codecId] ?? codecId.replace(/^[VA]_/, '') ?? codecId;
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export function mp4OutputName(sourceName: string): string {
  const trimmed = sourceName.trim() || 'recording.webm';
  const base = trimmed.replace(/\.(webm|mkv)$/i, '') || 'recording';
  return `${base}.mp4`;
}

const AAC_FREQUENCIES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

export function buildAacAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array {
  const frequencyIndex = AAC_FREQUENCIES.indexOf(sampleRate);
  if (frequencyIndex < 0) {
    throw new Error(`Неподдерживаемая частота дискретизации для AAC: ${sampleRate}`);
  }
  if (channels < 1 || channels > 7) {
    throw new Error(`Неподдерживаемое число каналов для AAC: ${channels}`);
  }
  const value = (2 << 11) | (frequencyIndex << 7) | (channels << 3);
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function copyDescription(source: unknown): Uint8Array | null {
  if (!source) return null;
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
  if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    const copy = new Uint8Array(view.byteLength);
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return copy;
  }
  return null;
}

class WebCodecsOpusAacSession implements AudioSession {
  private readonly decoder: AudioDecoder;
  private readonly encoder: AudioEncoder;
  private readonly sampleRate: number;
  private readonly channels: number;
  private readonly onFrame: (data: Uint8Array) => void;
  private asc: Uint8Array | null = null;
  private failure: Error | null = null;

  constructor(options: AudioSessionOptions) {
    if (typeof AudioDecoder === 'undefined' || typeof AudioEncoder === 'undefined') {
      throw new Error(
        'Браузер не поддерживает WebCodecs AudioDecoder/AudioEncoder — перепаковка в MP4 недоступна',
      );
    }
    this.sampleRate = options.sampleRate;
    this.channels = options.channels;
    this.onFrame = options.onFrame;

    this.encoder = new AudioEncoder({
      output: (chunk, metadata) => {
        try {
          if (!this.asc && metadata?.decoderConfig?.description) {
            const copied = copyDescription(metadata.decoderConfig.description);
            if (copied) this.asc = copied;
          }
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          this.onFrame(data);
        } catch (err) {
          this.failure = toError(err);
        }
      },
      error: (err) => {
        this.failure = toError(err);
      },
    });
    this.encoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: this.sampleRate,
      numberOfChannels: this.channels,
      bitrate: 192000,
    });

    const decoderConfig: AudioDecoderConfig = {
      codec: 'opus',
      sampleRate: this.sampleRate,
      numberOfChannels: this.channels,
    };
    if (options.description) decoderConfig.description = options.description;
    this.decoder = new AudioDecoder({
      output: (audioData) => {
        if (this.failure) {
          audioData.close();
          return;
        }
        try {
          this.encoder.encode(audioData);
        } catch (err) {
          this.failure = toError(err);
        } finally {
          audioData.close();
        }
      },
      error: (err) => {
        this.failure = toError(err);
      },
    });
    this.decoder.configure(decoderConfig);
    if (options.initialSilenceSamples > 0) {
      this.encodeSilence(options.initialSilenceSamples);
    }
  }

  private encodeSilence(samples: number): void {
    const step = OPUS_SAMPLE_RATE;
    for (let offset = 0; offset < samples; offset += step) {
      const count = Math.min(step, samples - offset);
      const data = new Float32Array(count * this.channels);
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: this.sampleRate,
        numberOfFrames: count,
        numberOfChannels: this.channels,
        timestamp: Math.round((offset * 1_000_000) / this.sampleRate),
        data,
      });
      try {
        this.encoder.encode(audioData);
      } finally {
        audioData.close();
      }
    }
  }

  async write(packet: Uint8Array, timestampMs: number): Promise<void> {
    if (this.failure) throw this.failure;
    this.decoder.decode(
      new EncodedAudioChunk({
        type: 'key',
        timestamp: Math.round(timestampMs * 1000),
        data: packet,
      }),
    );
    while (this.decoder.decodeQueueSize > 24 || this.encoder.encodeQueueSize > 24) {
      if (this.failure) throw this.failure;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    if (this.failure) throw this.failure;
  }

  async finish(): Promise<AudioSessionResult> {
    if (this.failure) throw this.failure;
    await this.decoder.flush();
    if (this.failure) throw this.failure;
    await this.encoder.flush();
    if (this.failure) throw this.failure;
    return {
      asc: this.asc ?? buildAacAudioSpecificConfig(this.sampleRate, this.channels),
      sampleRate: this.sampleRate,
      channels: this.channels,
    };
  }
}

function defaultAudioSessionFactory(options: AudioSessionOptions): AudioSession {
  return new WebCodecsOpusAacSession(options);
}

type AudioCodecConstructor = {
  isConfigSupported?: (config: unknown) => Promise<{ supported?: boolean }>;
};

export async function checkMp4Support(scope: unknown = globalThis): Promise<Mp4Support> {
  const target = scope as {
    AudioEncoder?: AudioCodecConstructor;
    AudioDecoder?: AudioCodecConstructor;
  };
  if (
    !target.AudioEncoder ||
    !target.AudioDecoder ||
    typeof target.AudioEncoder.isConfigSupported !== 'function' ||
    typeof target.AudioDecoder.isConfigSupported !== 'function'
  ) {
    return {
      ok: false,
      reason: 'Браузер не поддерживает WebCodecs AudioEncoder/AudioDecoder — перепаковка в MP4 недоступна.',
    };
  }
  try {
    const encoder = await target.AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: OPUS_SAMPLE_RATE,
      numberOfChannels: 2,
      bitrate: 192000,
    });
    if (!encoder.supported) {
      return {
        ok: false,
        reason: 'Браузер не поддерживает кодирование AAC (mp4a.40.2) для MP4 — обновите Chrome.',
      };
    }
    const decoder = await target.AudioDecoder.isConfigSupported({
      codec: 'opus',
      sampleRate: OPUS_SAMPLE_RATE,
      numberOfChannels: 2,
    });
    if (!decoder.supported) {
      return {
        ok: false,
        reason: 'Браузер не поддерживает декодирование Opus для перепаковки в MP4.',
      };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `Не удалось проверить поддержку MP4: ${toError(err).message}` };
  }
}

export async function remuxWebmToMp4(
  file: Blob,
  options: Mp4RemuxOptions = {},
): Promise<Mp4RemuxResult> {
  const report = (stage: Mp4Progress['stage'], fraction: number): void => {
    options.onProgress?.({
      stage,
      fraction: Math.max(0, Math.min(1, fraction)),
    });
  };
  const reader = new BlobReader(file, (fraction) => report('reading', fraction * 0.85));
  report('reading', 0);
  const converter = new AnnexBConverter();
  const createAudioSession = options.createAudioSession ?? defaultAudioSessionFactory;

  let timecodeScaleNs = 1_000_000;
  let scaleMs = 1;
  let videoTrack: TrackInfo | null = null;
  let audioTrack: TrackInfo | null = null;
  let avcCFromPrivate: Uint8Array | null = null;
  let videoTrackNumber = -1;
  let audioTrackNumber = -1;
  let muxer: Mp4Muxer | null = null;
  let videoConfigSet = false;
  let firstVideoTsMs: number | null = null;
  const audioState: { session: AudioSession | null } = { session: null };

  try {
    const ebmlId = await reader.readVint(true);
    if (ebmlId.value !== ID.EBML) throw new Error('Это не WebM/MKV файл');
    const ebmlSize = await reader.readVint(false);
    if (ebmlSize.unknown) throw new Error('Повреждён заголовок EBML');
    reader.setPos(reader.pos + ebmlSize.value);

    const segmentId = await reader.readVint(true);
    if (segmentId.value !== ID.SEGMENT) throw new Error('В файле не найден Segment WebM');
    const segmentSize = await reader.readVint(false);
    const segmentDataStart = reader.pos;
    const segmentDataEnd = segmentSize.unknown
      ? file.size
      : Math.min(file.size, segmentDataStart + segmentSize.value);

    const handleBlock = async (
      trackNumber: number,
      relativeTimecode: number,
      keyframe: boolean,
      payload: Uint8Array,
      timestampMs: number,
    ): Promise<void> => {
      if (trackNumber === videoTrackNumber && muxer) {
        if (avcCFromPrivate) {
          if (!videoConfigSet) {
            muxer.setVideoConfig(avcCFromPrivate);
            videoConfigSet = true;
          }
          muxer.addVideoSample(payload, timestampMs, keyframe);
        } else {
          const avcc = converter.convert(payload);
          if (!videoConfigSet) {
            muxer.setVideoConfig(converter.buildAvcC());
            videoConfigSet = true;
          }
          muxer.addVideoSample(avcc, timestampMs, keyframe);
        }
        if (firstVideoTsMs === null) firstVideoTsMs = timestampMs;
        return;
      }
      if (trackNumber === audioTrackNumber && audioTrack && muxer) {
        if (!audioState.session) {
          const baseMs = firstVideoTsMs ?? 0;
          const delayMs = Math.max(0, timestampMs - baseMs);
          const initialSilenceSamples = Math.round((delayMs * OPUS_SAMPLE_RATE) / 1000);
          audioState.session = createAudioSession({
            sampleRate: OPUS_SAMPLE_RATE,
            channels: audioTrack.channels && audioTrack.channels > 0 ? audioTrack.channels : 2,
            description: audioTrack.codecPrivate,
            initialSilenceSamples,
            onFrame: (frame) => muxer!.addAudioFrame(frame),
          });
        }
        await audioState.session.write(payload, timestampMs);
      }
      void relativeTimecode;
    };

    while (reader.pos < segmentDataEnd) {
      const topStart = reader.pos;
      const id = await reader.readVint(true);
      const size = await reader.readVint(false);
      if (size.unknown && id.value !== ID.CLUSTER) {
        throw new Error('Неподдерживаемая структура WebM');
      }
      const dataStart = reader.pos;

      if (id.value === ID.INFO) {
        const payload = await reader.readBytes(size.value);
        eachChild(payload, (childId, data) => {
          if (childId === ID.TIMECODE_SCALE) {
            const value = parseUint(data);
            if (value > 0) timecodeScaleNs = value;
          }
        });
        scaleMs = timecodeScaleNs / 1_000_000;
        continue;
      }

      if (id.value === ID.TRACKS) {
        const payload = await reader.readBytes(size.value);
        const tracks: TrackInfo[] = [];
        eachChild(payload, (childId, data) => {
          if (childId === ID.TRACK_ENTRY) tracks.push(parseTrackEntry(data));
        });
        videoTrack = tracks.find((track) => track.type === 1) ?? null;
        if (!videoTrack) throw new Error('В файле нет видеодорожки');
        if (videoTrack.codecId !== VIDEO_CODEC) {
          throw new Error(
            `Видео в файле — ${codecLabel(videoTrack.codecId)}, а не H.264. Быстрая перепаковка в MP4 без перекодирования невозможна.`,
          );
        }
        if (!videoTrack.width || !videoTrack.height) {
          throw new Error('В файле не указаны размеры видео');
        }
        if (videoTrack.codecPrivate && videoTrack.codecPrivate[0] === 1) {
          avcCFromPrivate = videoTrack.codecPrivate;
        }
        audioTrack = tracks.find((track) => track.type === 2) ?? null;
        if (audioTrack && audioTrack.codecId !== AUDIO_CODEC) {
          throw new Error(
            `Звук в файле — ${codecLabel(audioTrack.codecId)}, а не Opus. Быстрая перепаковка поддерживает только Opus.`,
          );
        }
        muxer = new Mp4Muxer({ width: videoTrack.width, height: videoTrack.height });
        videoTrackNumber = videoTrack.number;
        audioTrackNumber = audioTrack?.number ?? -1;
        continue;
      }

      if (id.value === ID.CLUSTER) {
        const knownEnd = size.unknown ? null : dataStart + size.value;
        const limit = knownEnd ?? segmentDataEnd;
        let clusterTimecode = 0;
        while (reader.pos < limit) {
          const childStart = reader.pos;
          const childId = await reader.readVint(true);
          if (knownEnd === null) {
            if (SEGMENT_BOUNDARY_IDS.has(childId.value) || !CLUSTER_CHILD_IDS.has(childId.value)) {
              reader.setPos(childStart);
              break;
            }
          }
          const childSize = await reader.readVint(false);
          if (childSize.unknown) {
            throw new Error('Повреждённый Cluster содержит unknown-size элемент');
          }
          const childDataStart = reader.pos;
          const childEnd = childDataStart + childSize.value;
          if (childEnd > limit || childEnd > segmentDataEnd) {
            throw new Error('Повреждён Cluster WebM');
          }

          if (childId.value === ID.CLUSTER_TIMECODE) {
            const bytes = await reader.readBytes(childSize.value);
            clusterTimecode = parseUint(bytes);
            continue;
          }

          if (childId.value === ID.SIMPLE_BLOCK) {
            const header = await reader.peek(Math.min(childSize.value, 12));
            const trackVint = parseVint(header, 0, false);
            const headerLength = trackVint.length + 3;
            if (childSize.value < headerLength) throw new Error('Повреждён блок WebM');
            const raw = (header[trackVint.length] << 8) | header[trackVint.length + 1];
            const relative = raw >= 0x8000 ? raw - 0x10000 : raw;
            const flags = header[trackVint.length + 2];
            reader.skip(headerLength);
            const payload = await reader.readBytes(childSize.value - headerLength);
            const timestampMs = (clusterTimecode + relative) * scaleMs;
            await handleBlock(trackVint.value, relative, (flags & 0x80) !== 0, payload, timestampMs);
            continue;
          }

          if (childId.value === ID.BLOCK_GROUP) {
            const group = await reader.readBytes(childSize.value);
            let hasReference = false;
            let blockPayload: Uint8Array | null = null;
            eachChild(group, (groupId, groupData) => {
              if (groupId === ID.REFERENCE_BLOCK) hasReference = true;
              else if (groupId === ID.BLOCK) blockPayload = groupData;
            });
            if (blockPayload) {
              const data = blockPayload as Uint8Array;
              const trackVint = parseVint(data, 0, false);
              const headerLength = trackVint.length + 3;
              if (data.length < headerLength) throw new Error('Повреждён блок WebM');
              const raw = (data[trackVint.length] << 8) | data[trackVint.length + 1];
              const relative = raw >= 0x8000 ? raw - 0x10000 : raw;
              const payload = data.slice(headerLength);
              const timestampMs = (clusterTimecode + relative) * scaleMs;
              await handleBlock(trackVint.value, relative, !hasReference, payload, timestampMs);
            }
            continue;
          }

          reader.skip(childSize.value);
        }
        if (knownEnd !== null) reader.setPos(knownEnd);
        continue;
      }

      if (size.unknown) throw new Error('Неподдерживаемая структура WebM');
      reader.skip(size.value);
      void topStart;
    }

    if (!muxer) throw new Error('В файле не найден блок Tracks WebM');
    if (!videoConfigSet || (!avcCFromPrivate && !converter.hasConfig) || firstVideoTsMs === null) {
      throw new Error('В видеофайле не найдены H.264 кадры с SPS/PPS');
    }

    report('encoding', 0.86);
    const session = audioState.session;
    if (session) {
      const audioResult = await session.finish();
      muxer.setAudioConfig({
        sampleRate: audioResult.sampleRate,
        channels: audioResult.channels,
        asc: audioResult.asc,
      });
    }
    report('muxing', 0.97);
    const result = muxer.finish();
    report('done', 1);
    return {
      blob: result.blob,
      durationMs: result.durationMs,
      videoSamples: result.videoSamples,
      audioFrames: result.audioFrames,
    };
  } catch (err) {
    throw toError(err);
  }
}
