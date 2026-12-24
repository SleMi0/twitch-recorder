import { remuxWebm, type RemuxOptions, type RemuxResult } from './webmRemux';

export interface RemuxWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message' | 'error', listener: (event: any) => void): void;
  terminate?(): void;
}

export type RemuxFn = (file: Blob, options?: RemuxOptions) => Promise<RemuxResult>;

export interface RemuxClientOptions {
  createWorker?: () => RemuxWorkerLike | null;
  fallback?: RemuxFn;
}

function defaultCreateWorker(): RemuxWorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL('./remux-worker.js', import.meta.url));
    return worker as unknown as RemuxWorkerLike;
  } catch {
    return null;
  }
}

interface PendingJob {
  resolve: (result: RemuxResult) => void;
  reject: (error: unknown) => void;
  onProgress?: (fraction: number) => void;
}

/**
 * Offloads WebM remuxing to a dedicated Worker (keeps the player UI responsive
 * on multi-GB files), forwarding progress. Any Worker failure, missing Worker
 * support or clone error transparently falls back to the main-thread remuxer.
 */
export function createRemuxClient(options: RemuxClientOptions = {}): RemuxFn {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const fallback = options.fallback ?? remuxWebm;
  let worker: RemuxWorkerLike | null | undefined;
  let workerUnavailable = false;
  let sequence = 0;
  const pending = new Map<number, PendingJob>();

  const rejectPending = (): void => {
    const jobs = [...pending.values()];
    pending.clear();
    for (const job of jobs) job.reject(new Error('Remux Worker failed'));
  };

  const ensureWorker = (): RemuxWorkerLike | null => {
    if (workerUnavailable) return null;
    if (worker !== undefined) return worker;
    try {
      worker = createWorker();
    } catch {
      worker = null;
    }
    if (!worker) {
      workerUnavailable = true;
      return null;
    }
    worker.addEventListener('message', (event: any) => {
      const data = event?.data;
      if (!data || typeof data.id !== 'number') return;
      const job = pending.get(data.id);
      if (!job) return;
      if (data.type === 'progress') {
        if (typeof data.fraction === 'number') job.onProgress?.(data.fraction);
        return;
      }
      pending.delete(data.id);
      if (data.type === 'done') {
        job.resolve({
          blob: data.blob,
          durationMs: data.durationMs,
          remuxed: data.remuxed,
        });
      } else {
        job.reject(new Error(typeof data.message === 'string' ? data.message : 'Remux Worker error'));
      }
    });
    worker.addEventListener('error', () => {
      workerUnavailable = true;
      worker = null;
      rejectPending();
    });
    return worker;
  };

  return async (file, remuxOptions = {}) => {
    const mainThread = () => fallback(file, remuxOptions);
    const activeWorker = ensureWorker();
    if (!activeWorker) return mainThread();
    const id = ++sequence;
    let promise: Promise<RemuxResult>;
    try {
      promise = new Promise<RemuxResult>((resolve, reject) => {
        pending.set(id, { resolve, reject, onProgress: remuxOptions.onProgress });
        try {
          activeWorker.postMessage({ id, file });
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    } catch {
      return mainThread();
    }
    try {
      return await promise;
    } catch {
      return mainThread();
    }
  };
}
