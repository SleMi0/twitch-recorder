import { describe, expect, it } from 'vitest';
import { prepareRecordingFile } from '../src/recorder/prepareRecordingFile';
import { remuxWebm } from '../src/player/webmRemux';
import { buildRawWebm } from './webmFixture';

describe('prepareRecordingFile', () => {
  it('remuxes a MediaRecorder WebM once so the saved file opens with seekable metadata', async () => {
    const rawBytes = buildRawWebm();
    const raw = new File([rawBytes as unknown as BlobPart], 'raw.webm', { type: 'video/webm' });
    const prepared = await prepareRecordingFile(raw);
    expect(prepared.remuxed).toBe(true);
    expect(prepared.durationMs).toBe(1060);
    expect(prepared.file).not.toBe(raw);
    expect(prepared.file.size).toBeGreaterThan(raw.size);

    // The saved file is already seekable: opening it in the player takes the fast path.
    const reopened = await remuxWebm(prepared.file);
    expect(reopened.remuxed).toBe(false);
    expect(reopened.blob).toBe(prepared.file);
    expect(reopened.durationMs).toBe(1060);
  });

  it('falls back to the raw file when remuxing is not possible', async () => {
    const raw = new File(['not a webm'], 'broken.webm', { type: 'video/webm' });
    const prepared = await prepareRecordingFile(raw);
    expect(prepared.remuxed).toBe(false);
    expect(prepared.file).toBe(raw);
    expect(prepared.durationMs).toBe(0);
  });
});
