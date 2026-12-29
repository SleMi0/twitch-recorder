import { describe, expect, it } from 'vitest';
import { buildAvcC } from '../src/player/annexB';
import {
  buildAacAudioSpecificConfig,
  checkMp4Support,
  mp4OutputName,
  remuxWebmToMp4,
  type AudioSession,
  type AudioSessionFactory,
  type AudioSessionOptions,
  type Mp4Progress,
} from '../src/player/mp4Remux';
import {
  concatBytes,
  elem,
  encIdBytes,
  encSizeBytes,
  floatEl,
  uintEl,
  asciiEl,
} from './webmFixture';
import {
  concatU8,
  mp4Boxes,
  mp4Child,
  mp4ChunkOffsets,
  mp4Stsz,
  mp4Stss,
  mp4Stts,
  mp4Trak,
  mp4u16,
  mp4u32,
  mp4TypeAt,
} from './mp4Parse';

const UNKNOWN = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const CLUSTER_HEADER = concatBytes([encIdBytes(0x1f43b675), UNKNOWN]);
const SEGMENT_HEADER = concatBytes([encIdBytes(0x18538067), UNKNOWN]);

const VIDEO_CODEC = 'V_MPEG4/ISO/AVC';
const AUDIO_CODEC = 'A_OPUS';
const OPUS_HEAD = Uint8Array.from([
  0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x02, 0x00, 0x00, 0x80, 0xbb, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const SPS = Uint8Array.from([0x67, 0x42, 0x00, 0x28, 0xaa, 0xbb]);
const PPS = Uint8Array.from([0x68, 0xce, 0x01, 0x02]);
const IDR1 = Uint8Array.from([0x65, 0x11, 0x22, 0x33]);
const IDR2 = Uint8Array.from([0x65, 0xaa, 0xbb]);
const SLICE1 = Uint8Array.from([0x41, 0x55]);
const SLICE2 = Uint8Array.from([0x41, 0x56, 0x57]);
const SLICE3 = Uint8Array.from([0x41, 0x77]);

function annex(...units: Uint8Array[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const unit of units) parts.push(new Uint8Array([0, 0, 0, 1]), unit);
  return concatBytes(parts);
}

function simpleBlock(track: number, rel: number, key: boolean, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array([0x80 | track, (rel >> 8) & 0xff, rel & 0xff, key ? 0x80 : 0]);
  return elem(0xa3, concatBytes([header, payload]));
}

function videoTrackEntry(codec = VIDEO_CODEC): Uint8Array {
  return elem(
    0xae,
    concatBytes([
      uintEl(0xd7, 1),
      uintEl(0x83, 1),
      asciiEl(0x86, codec),
      elem(0xe0, concatBytes([uintEl(0xb0, 1920), uintEl(0xba, 1080)])),
    ]),
  );
}

function audioTrackEntry(codec = AUDIO_CODEC): Uint8Array {
  return elem(
    0xae,
    concatBytes([
      uintEl(0xd7, 2),
      uintEl(0x83, 2),
      asciiEl(0x86, codec),
      elem(0x63a2, OPUS_HEAD),
      elem(0xe1, concatBytes([floatEl(0xb5, 48000), uintEl(0x9f, 2)])),
    ]),
  );
}

function fixture(options: { videoCodec?: string; audioCodec?: string } = {}): Blob {
  const ebml = elem(0x1a45dfa3, asciiEl(0x4282, 'matroska'));
  const info = elem(0x1549a966, concatBytes([uintEl(0x2ad7b1, 1_000_000)]));
  const tracks = elem(
    0x1654ae6b,
    concatBytes([
      videoTrackEntry(options.videoCodec ?? VIDEO_CODEC),
      audioTrackEntry(options.audioCodec ?? AUDIO_CODEC),
    ]),
  );
  const cluster1 = concatBytes([
    CLUSTER_HEADER,
    uintEl(0xe7, 0),
    simpleBlock(1, 0, true, annex(SPS, PPS, IDR1)),
    simpleBlock(1, 16, false, concatBytes([new Uint8Array([0, 0, 1]), SLICE1])),
    simpleBlock(1, 16, false, annex(SLICE2)),
    simpleBlock(1, 33, true, annex(SPS, PPS, IDR2)),
    simpleBlock(2, 36, true, Uint8Array.from([1, 2, 3, 4])),
    simpleBlock(2, 96, true, Uint8Array.from([5, 6, 7])),
  ]);
  const cluster2 = concatBytes([
    CLUSTER_HEADER,
    uintEl(0xe7, 1000),
    simpleBlock(1, 0, false, annex(SLICE3)),
    simpleBlock(2, 36, true, Uint8Array.from([8, 9])),
  ]);
  return new Blob([ebml, SEGMENT_HEADER, info, tracks, cluster1, cluster2] as unknown as BlobPart[], {
    type: 'video/webm',
  });
}

interface FakeAudioState {
  options: AudioSessionOptions;
  packets: Array<{ data: number[]; ts: number }>;
  finished: boolean;
}

function fakeAudioFactory() {
  const states: FakeAudioState[] = [];
  const factory: AudioSessionFactory = (options) => {
    const state: FakeAudioState = { options, packets: [], finished: false };
    states.push(state);
    const session: AudioSession = {
      async write(packet, timestampMs) {
        state.packets.push({ data: Array.from(packet), ts: timestampMs });
        options.onFrame(Uint8Array.from([0xa0 + state.packets.length, 0xbb]));
      },
      async finish() {
        state.finished = true;
        return {
          asc: Uint8Array.from([0x11, 0x90]),
          sampleRate: 48000,
          channels: 2,
        };
      },
    };
    return session;
  };
  return { states, factory };
}

describe('remuxWebmToMp4', () => {
  it('demuxes WebM, converts H.264 to AVCC, transcodes Opus through the session and muxes MP4', async () => {
    const { states, factory } = fakeAudioFactory();
    const progress: Mp4Progress[] = [];
    const result = await remuxWebmToMp4(fixture(), {
      createAudioSession: factory,
      onProgress: (p) => progress.push(p),
    });
    expect(result.videoSamples).toBe(5);
    expect(result.audioFrames).toBe(3);
    expect(result.durationMs).toBe(1017);
    expect(progress.at(-1)?.stage).toBe('done');
    expect(progress.at(-1)?.fraction).toBe(1);
    expect(progress.some((p) => p.stage === 'reading')).toBe(true);

    expect(states).toHaveLength(1);
    expect(states[0].finished).toBe(true);
    expect(states[0].options.sampleRate).toBe(48000);
    expect(states[0].options.channels).toBe(2);
    expect(states[0].options.initialSilenceSamples).toBe(1728); // 36 ms at 48 kHz
    expect(Array.from(states[0].options.description ?? [])).toEqual(Array.from(OPUS_HEAD));
    expect(states[0].packets).toEqual([
      { data: [1, 2, 3, 4], ts: 36 },
      { data: [5, 6, 7], ts: 96 },
      { data: [8, 9], ts: 1036 },
    ]);

    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const top = mp4Boxes(bytes);
    expect(top.map((b) => b.type)).toEqual(['ftyp', 'mdat', 'moov']);
    const mdat = top[1];
    const moov = top[2];
    const payloadStart = mdat.dataStart;
    const expectedVideo = [
      Uint8Array.from([0, 0, 0, IDR1.length, ...IDR1]),
      Uint8Array.from([0, 0, 0, SLICE1.length, ...SLICE1]),
      Uint8Array.from([0, 0, 0, SLICE2.length, ...SLICE2]),
      Uint8Array.from([0, 0, 0, IDR2.length, ...IDR2]),
      Uint8Array.from([0, 0, 0, SLICE3.length, ...SLICE3]),
    ];
    const expectedAudio = [
      Uint8Array.from([0xa1, 0xbb]),
      Uint8Array.from([0xa2, 0xbb]),
      Uint8Array.from([0xa3, 0xbb]),
    ];
    const expectedPayload = concatU8([...expectedVideo, ...expectedAudio]);
    expect(Array.from(bytes.slice(payloadStart, payloadStart + expectedPayload.length))).toEqual(
      Array.from(expectedPayload),
    );

    const video = mp4Trak(bytes, moov, 'vide');
    expect(mp4Stsz(bytes, video.stbl)).toEqual([8, 6, 7, 7, 6]);
    expect(mp4Stss(bytes, video.stbl)).toEqual([1, 4]);
    expect(mp4ChunkOffsets(bytes, video.stbl)).toEqual([payloadStart]);
    const videoStsd = mp4Child(bytes, video.stbl, 'stsd');
    const avc1 = mp4Boxes(bytes, videoStsd.dataStart + 8, videoStsd.end)[0];
    expect(avc1.type).toBe('avc1');
    expect(mp4u16(bytes, avc1.dataStart + 24)).toBe(1920);
    expect(mp4u16(bytes, avc1.dataStart + 26)).toBe(1080);
    const avcC = mp4Boxes(bytes, avc1.dataStart + 78, avc1.end).find((b) => b.type === 'avcC')!;
    expect(Array.from(bytes.slice(avcC.dataStart, avcC.end))).toEqual(
      Array.from(buildAvcC([SPS], [PPS])),
    );

    const audio = mp4Trak(bytes, moov, 'soun');
    expect(mp4Stsz(bytes, audio.stbl)).toEqual([2, 2, 2]);
    expect(mp4Stts(bytes, audio.stbl)).toEqual([{ count: 3, delta: 1024 }]);
    expect(mp4ChunkOffsets(bytes, audio.stbl)).toEqual([payloadStart + 34]);
  });

  it('accepts AVCC video when the Matroska track carries an avcC CodecPrivate (e.g. ffmpeg remuxes)', async () => {
    const avcC = Uint8Array.from([1, 0x42, 0x00, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x28, 1, 0, 4, 0x68, 0xce, 1, 2]);
    const sample = Uint8Array.from([0, 0, 0, 3, 0x65, 0x11, 0x22]);
    const ebml = elem(0x1a45dfa3, asciiEl(0x4282, 'matroska'));
    const info = elem(0x1549a966, concatBytes([uintEl(0x2ad7b1, 1_000_000)]));
    const video = elem(
      0xae,
      concatBytes([
        uintEl(0xd7, 1),
        uintEl(0x83, 1),
        asciiEl(0x86, VIDEO_CODEC),
        elem(0x63a2, avcC),
        elem(0xe0, concatBytes([uintEl(0xb0, 1280), uintEl(0xba, 720)])),
      ]),
    );
    const audio = audioTrackEntry();
    const tracks = elem(0x1654ae6b, concatBytes([video, audio]));
    const cluster = concatBytes([
      CLUSTER_HEADER,
      uintEl(0xe7, 0),
      simpleBlock(1, 0, true, sample),
      simpleBlock(2, 36, true, Uint8Array.from([9, 8, 7])),
    ]);
    const blob = new Blob([ebml, SEGMENT_HEADER, info, tracks, cluster] as unknown as BlobPart[], {
      type: 'video/webm',
    });
    const { factory } = fakeAudioFactory();
    const result = await remuxWebmToMp4(blob, { createAudioSession: factory });
    expect(result.videoSamples).toBe(1);
    expect(result.audioFrames).toBe(1);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const top = mp4Boxes(bytes);
    const mdat = top[1];
    const moov = top[2];
    expect(Array.from(bytes.slice(mdat.dataStart, mdat.dataStart + sample.length))).toEqual(Array.from(sample));
    const track = mp4Trak(bytes, moov, 'vide');
    const stsd = mp4Child(bytes, track.stbl, 'stsd');
    const avc1 = mp4Boxes(bytes, stsd.dataStart + 8, stsd.end)[0];
    const box = mp4Boxes(bytes, avc1.dataStart + 78, avc1.end).find((b) => b.type === 'avcC')!;
    expect(Array.from(bytes.slice(box.dataStart, box.end))).toEqual(Array.from(avcC));
  });

  it('rejects non-H.264 video, non-Opus audio and non-WebM input', async () => {
    const { factory } = fakeAudioFactory();
    await expect(remuxWebmToMp4(fixture({ videoCodec: 'V_VP9' }), { createAudioSession: factory })).rejects.toThrow(
      /VP9.*H\.264|H\.264/,
    );
    await expect(remuxWebmToMp4(fixture({ audioCodec: 'A_VORBIS' }), { createAudioSession: factory })).rejects.toThrow(
      /Opus/,
    );
    await expect(remuxWebmToMp4(new Blob([Uint8Array.from([1, 2, 3, 4])]), { createAudioSession: factory })).rejects.toThrow(
      /WebM|MKV/,
    );
  });
});

describe('mp4 helpers', () => {
  it('names output files with .mp4', () => {
    expect(mp4OutputName('d1pro4-20261229-053617-25m43s.webm')).toBe('d1pro4-20261229-053617-25m43s.mp4');
    expect(mp4OutputName('recording.mkv')).toBe('recording.mp4');
    expect(mp4OutputName('recording')).toBe('recording.mp4');
  });

  it('builds AAC-LC AudioSpecificConfig', () => {
    expect(Array.from(buildAacAudioSpecificConfig(48000, 2))).toEqual([0x11, 0x90]);
    expect(Array.from(buildAacAudioSpecificConfig(44100, 1))).toEqual([0x12, 0x08]);
    expect(() => buildAacAudioSpecificConfig(12345, 2)).toThrow();
  });

  it('detects WebCodecs AAC support through feature probing', async () => {
    const missing = await checkMp4Support({});
    expect(missing.ok).toBe(false);
    expect(missing.reason).toMatch(/WebCodecs|AAC/i);

    const okScope = {
      AudioEncoder: { isConfigSupported: async () => ({ supported: true }) },
      AudioDecoder: { isConfigSupported: async () => ({ supported: true }) },
    };
    await expect(checkMp4Support(okScope)).resolves.toEqual({ ok: true });

    const noAac = {
      AudioEncoder: { isConfigSupported: async () => ({ supported: false }) },
      AudioDecoder: { isConfigSupported: async () => ({ supported: true }) },
    };
    const noAacResult = await checkMp4Support(noAac);
    expect(noAacResult.ok).toBe(false);
    expect(noAacResult.reason).toMatch(/AAC/);
  });
});
