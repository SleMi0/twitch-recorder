import { remuxWebmToMp4 } from './mp4Remux';

export interface Mp4RemuxRequest {
  id: number;
  file: Blob;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Mp4RemuxRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (event: MessageEvent<Mp4RemuxRequest>) => {
  const request = event.data;
  if (!request || typeof request.id !== 'number') return;
  const { id, file } = request;
  void remuxWebmToMp4(file, {
    onProgress: (progress) =>
      scope.postMessage({
        id,
        type: 'progress',
        stage: progress.stage,
        fraction: progress.fraction,
      }),
  })
    .then((result) => {
      scope.postMessage({
        id,
        type: 'done',
        blob: result.blob,
        durationMs: result.durationMs,
        videoSamples: result.videoSamples,
        audioFrames: result.audioFrames,
      });
    })
    .catch((error: unknown) => {
      scope.postMessage({
        id,
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    });
};
