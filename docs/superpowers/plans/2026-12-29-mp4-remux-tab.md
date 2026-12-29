# MP4 Remux Tab Implementation Plan

> **For agentic workers:** Use executing-plans (inline) or subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Add a "Быстрая перепаковка в MP4" tab to the extension that converts recorded WebM/MKV (H.264 + Opus) into MP4 with the video stream copied without quality loss and Opus audio encoded to AAC 192 kbps for editing.

**Architecture:** Add a pure WebM demux → Annex-B→AVCC H.264 sample converter → ISO BMFF MP4 muxer in the player bundle, orchestrated by a WebCodecs Opus→AAC transcoder and run in a dedicated Worker. Integrate the converter as a second tab in `player.html` sharing the opened-files list with the player.

**Tech Stack:** TypeScript, WebCodecs (`AudioDecoder` opus, `AudioEncoder` `mp4a.40.2`), Blob-backed streaming muxer, Web Worker, Vitest, Playwright/Chromium + ffprobe for E2E.

**Spec:** This plan (user request: add tab "Быстрая перепаковка в MP4 без потери качества видео (рекомендую для монтажа)").

## Global Constraints

- Extension version must bump by 0.0.1: `1.1.16` → `1.1.17`; rebuild `dist/` (`npm run build`).
- All processing local; files never uploaded.
- Video stream copied bit-for-bit (H.264 Annex-B→AVCC only changes start codes/lengths and strips SPS/PPS into avcC); audio Opus→AAC 192 kbps.
- Support only recorded input `H.264 (V_MPEG4/ISO/AVC) + Opus (A_OPUS)`; other codecs fail with clear Russian error.
- Output name: source `.webm`/`.mkv` replaced with `.mp4`.
- Memory bounded: video data streamed into 4 MB Blob parts; audio frames accumulated in Blob parts; large metadata only arrays.
- Keep existing player behavior/tests green.

## Review Focus

- H.264 samples with 3-byte and 4-byte Annex-B start codes, multiple NALs and SPS/PPS appearing in later keyframes: stripped and converted correctly; first SPS/PPS form avcC.
- Duplicate or jittered WebM timestamps: MP4 timestamps strictly increasing with positive durations, no audio/video desync.
- Audio start offset (first audio block after first video block, e.g. 36 ms): silence prepended before AAC frames so A/V sync matches the WebM timeline.
- Missing WebCodecs AAC support or Worker failure: clear error or automatic main-thread fallback; UI re-enables buttons.
- Large files (>4 GB possible): 64-bit mdat + co64 chunk offsets chosen when offsets exceed 32-bit; no per-frame disk re-reads.

---

### Task 1: Shared EBML reader

**Files:**
- Create: `src/player/ebml.ts` (`ParsedVint`, `parseVint`, `BlobReader`)
- Modify: `src/player/webmRemux.ts` to import them and delete local copies
- Test: existing `tests/webmRemux.test.ts` stays green

**Interfaces:**
- Produces: `parseVint(bytes, pos, isId?)`, `BlobReader(blob, onProgress?, chunkSize?)` with `pos`, `size`, `readBytes(n)`, `peek(n)`, `readVint(isId?)`, `skip(n)`, `setPos(pos)`.

- [ ] Extract reader/parser into `src/player/ebml.ts`, update imports in `webmRemux.ts`.
- [ ] Run `npx vitest run tests/webmRemux.test.ts` → PASS.

### Task 2: Annex-B → AVCC converter

**Files:**
- Create: `src/player/annexB.ts`
- Test: `tests/annexB.test.ts`

**Interfaces:**
- `class AnnexBConverter { convert(sample: Uint8Array): Uint8Array; get hasConfig(): boolean; buildAvcC(): Uint8Array; }`
- `buildAvcC(sps: Uint8Array[], pps: Uint8Array[]): Uint8Array`

- [ ] Test: splits 3/4-byte start codes, collects SPS (7)/PPS (8), strips them from samples, converts kept NALs to 4-byte big-endian lengths; `buildAvcC` matches profile bytes from SPS and `nal_length_size=4`; throws if config incomplete; later keyframe SPS/PPS stripped without overwriting first config.
- [ ] Implement `AnnexBConverter`.
- [ ] Run `npx vitest run tests/annexB.test.ts` → PASS.

### Task 3: MP4 muxer

**Files:**
- Create: `src/player/mp4Mux.ts`
- Test: `tests/mp4Mux.test.ts`

**Interfaces:**
- `class Mp4Muxer { constructor(video: { width: number; height: number }); setVideoConfig(avcC: Uint8Array, timescale?: number): void; addVideoSample(data: Uint8Array, timestampMs: number, keyframe: boolean): void; setAudioConfig(config: { sampleRate: number; channels: number; asc: Uint8Array }): void; addAudioFrame(data: Uint8Array): void; finish(): Mp4Result; }`
- `Mp4Result = { blob: Blob; durationMs: number; videoSamples: number; audioFrames: number }`

- [ ] Test box structure by parsing output bytes: ftyp + mdat + moov; mvhd/tkhd/mdhd; avc1+avcC; mp4a+esds with ASC; stts/stss/stsc/stsz/stco or co64; duplicate video timestamps become strictly increasing; audio frames 1024 samples; offsets point inside mdat; video/audio sample bytes preserved; video-only file works without audio.
- [ ] Implement box helpers + 64-bit mdat + chunked Blob builders (video chunk 60 samples, audio chunk 48) + co64 when needed.
- [ ] Run `npx vitest run tests/mp4Mux.test.ts` → PASS.

### Task 4: WebM→MP4 orchestrator + WebCodecs audio session

**Files:**
- Create: `src/player/mp4Remux.ts`
- Test: `tests/mp4Remux.test.ts`

**Interfaces:**
- `interface Mp4Progress { stage: 'reading' | 'encoding' | 'muxing' | 'done'; fraction: number }`
- `interface AudioSessionOptions { sampleRate: number; channels: number; description?: Uint8Array; initialSilenceSamples: number; onFrame: (data: Uint8Array) => void; }`
- `interface AudioSession { write(packet: Uint8Array, timestampMs: number): Promise<void>; finish(): Promise<{ asc: Uint8Array; sampleRate: number; channels: number }>; }`
- `type AudioSessionFactory = (options: AudioSessionOptions) => AudioSession`
- `remuxWebmToMp4(file: Blob, options?: { onProgress?: (p: Mp4Progress) => void; createAudioSession?: AudioSessionFactory }): Promise<{ blob: Blob; durationMs: number; videoSamples: number; audioFrames: number }>`
- `mp4OutputName(name: string): string`
- `checkMp4Support(scope?: unknown): Promise<{ ok: boolean; reason?: string }>`
- `buildAacAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array`

- [ ] Tests: synthetic WebM fixture (H.264 annex-B video track + Opus audio track, 3 and 4-byte start codes, duplicate timestamp, audio offset) with fake audio session produces valid MP4 (parse boxes) and copies frames; rejects VP9/non-H264 with Russian error; audio offset produces expected padding + frame count; `mp4OutputName`, `buildAacAudioSpecificConfig`, `checkMp4Support` mocked.
- [ ] Implement default WebCodecs session: `AudioDecoder` opus + `AudioEncoder` mp4a.40.2 192k, direct decode→encode, silence padding, decoderConfig description capture, queue backpressure, error propagation.
- [ ] Run `npx vitest run tests/mp4Remux.test.ts` → PASS.

### Task 5: Worker + client + build

**Files:**
- Create: `src/player/mp4Worker.ts`, `src/player/mp4RemuxClient.ts`
- Modify: `build.mjs` (add `mp4-worker` iife entry)
- Test: `tests/mp4RemuxClient.test.ts`

**Interfaces:**
- `createMp4RemuxClient(options?): (file: Blob, options?: { onProgress?: (p: Mp4Progress) => void }) => Promise<Mp4Result>`
- Worker messages: `progress {stage, fraction}`, `done {blob, durationMs, videoSamples, audioFrames}`, `error {message}`.

- [ ] Tests like `remuxClient.test.ts`: worker path, progress, done, error fallback, missing/throwing Worker fallback.
- [ ] Implement worker/client, add build entry.
- [ ] Run `npx vitest run tests/mp4RemuxClient.test.ts` → PASS and `npm run typecheck`.

### Task 6: Converter tab UI

**Files:**
- Create: `src/player/converter.ts`
- Modify: `src/player/player.html`, `src/player/player.css`, `src/player/player.ts`
- Modify: `README.md` (document new tab)
- Modify: `src/manifest.json` version `1.1.17`

**Interfaces:**
- `initConverter({ getFiles, onPickFiles, onRemoveFile, showToast?, createRemuxer? }): { refresh(): void }`
- `player.ts` owns tabs `#tab-player`, `#tab-mp4`, views `#view-player`, `#view-converter`; hash `#mp4` support; file picker adds files without autoplay on MP4 tab; shortcuts disabled on MP4 tab.
- Rows: file name/size, button "Перепаковать в MP4", progress bar + stage label, result "Готово" + "Скачать MP4" (anchor download with `mp4OutputName`), error text; support warning if `checkMp4Support` fails; one active conversion at a time.

- [ ] Add markup/CSS consistent with existing glass/violet design.
- [ ] Implement converter controller + player tab wiring.
- [ ] Run typecheck, full vitest suite, build.
- [ ] Update README.

### Task 7: E2E verification on real recording

- [ ] Create ~10–15 s H.264+Opus Matroska clip from `D:\Downloads\d1pro4-20261229-053617-25m43s.webm` (`ffmpeg -ss 60 -t 15 -c copy -f matroska`).
- [ ] Load `dist` in headless Chromium, open `player.html#mp4`, add clip, click convert, wait for result/download; verify with ffprobe: MP4 `h264` 1920×1080 + `aac` 48k stereo, duration ~15 s, audio/video streams match; decode check with `ffmpeg -v error -i out.mp4 -f null -`.
- [ ] Compare video stream hash/frames with source (video copied, e.g. frame count/duration match; optionally extract frames/stream md5 of H264 bitstream after Annex-B normalization).
- [ ] Capture screenshot of converter tab (optional docs) and confirm no console errors.
- [ ] Final `npm run typecheck`, `npx vitest run`, `npm run build`; commit + push via API as before.
