import type { Mp4Progress, Mp4RemuxResult } from './mp4Remux';
import { remuxWebmToMp4 } from './mp4Remux';

export interface Mp4WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message' | 'error', listener: (event: any) => void): void;
  terminate?(): void;
}

export type Mp4RemuxProgress = (progress: Mp4Progress) => void;

export type Mp4RemuxFn = (
  file: Blob,
  options?: { onProgress?: Mp4RemuxProgress },
) => Promise<Mp4RemuxResult>;

export interface Mp4RemuxClientOptions {
  createWorker?: () => Mp4WorkerLike | null;
  fallback?: Mp4RemuxFn;
}

function defaultCreateWorker(): Mp4WorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL('./mp4-worker.js', import.meta.url));
    return worker as unknown as Mp4WorkerLike;
  } catch {
    return null;
  }
}

interface PendingJob {
  resolve: (result: Mp4RemuxResult) => void;
  reject: (error: unknown) => void;
  onProgress?: Mp4RemuxProgress;
}

/**
 * Offloads WebM→MP4 remuxing to a dedicated Worker (keeps the player UI
 * responsive on multi-GB files). Any Worker failure falls back to the
 * main-thread remuxer transparently.
 */
export function createMp4RemuxClient(options: Mp4RemuxClientOptions = {}): Mp4RemuxFn {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const fallback = options.fallback ?? remuxWebmToMp4;
  let worker: Mp4WorkerLike | null | undefined;
  let workerUnavailable = false;
  let sequence = 0;
  const pending = new Map<number, PendingJob>();

  const rejectPending = (): void => {
    const jobs = [...pending.values()];
    pending.clear();
    for (const job of jobs) job.reject(new Error('MP4 Worker failed'));
  };

  const ensureWorker = (): Mp4WorkerLike | null => {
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
        job.onProgress?.({ stage: data.stage, fraction: data.fraction });
        return;
      }
      pending.delete(data.id);
      if (data.type === 'done') {
        job.resolve({
          blob: data.blob,
          durationMs: data.durationMs,
          videoSamples: data.videoSamples,
          audioFrames: data.audioFrames,
        });
      } else {
        job.reject(new Error(typeof data.message === 'string' ? data.message : 'MP4 Worker error'));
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
    let promise: Promise<Mp4RemuxResult>;
    try {
      promise = new Promise<Mp4RemuxResult>((resolve, reject) => {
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
