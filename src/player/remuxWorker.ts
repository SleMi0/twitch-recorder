import { remuxWebm } from './webmRemux';

export interface RemuxRequest {
  id: number;
  file: Blob;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RemuxRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (event: MessageEvent<RemuxRequest>) => {
  const request = event.data;
  if (!request || typeof request.id !== 'number') return;
  const { id, file } = request;
  void remuxWebm(file, {
    onProgress: (fraction) => scope.postMessage({ id, type: 'progress', fraction }),
  })
    .then((result) => {
      scope.postMessage({
        id,
        type: 'done',
        blob: result.blob,
        durationMs: result.durationMs,
        remuxed: result.remuxed,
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
