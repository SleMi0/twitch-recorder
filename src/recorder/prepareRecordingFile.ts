import { remuxWebm, type RemuxResult } from '../player/webmRemux';

export interface PreparedRecording {
  file: Blob;
  durationMs: number;
  remuxed: boolean;
}

/**
 * Adds Duration/Cues to a MediaRecorder WebM once, right after recording
 * stops. The saved file is immediately seekable, so the player can open it
 * without scanning clusters. Falls back to the raw file on any failure.
 */
export async function prepareRecordingFile(
  raw: Blob,
  remux: (blob: Blob) => Promise<RemuxResult> = remuxWebm,
): Promise<PreparedRecording> {
  try {
    const result = await remux(raw);
    return { file: result.blob, durationMs: result.durationMs, remuxed: result.remuxed };
  } catch {
    return { file: raw, durationMs: 0, remuxed: false };
  }
}
