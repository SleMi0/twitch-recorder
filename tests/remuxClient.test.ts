import { describe, expect, it, vi } from 'vitest';
import { createRemuxClient, type RemuxWorkerLike } from '../src/player/remuxClient';

type Listener = (event: any) => void;

class FakeWorker implements RemuxWorkerLike {
  posted: any[] = [];
  listeners: Record<string, Listener[]> = {};
  terminated = false;
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  addEventListener(type: 'message' | 'error', listener: Listener): void {
    (this.listeners[type] ??= []).push(listener);
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(type: 'message' | 'error', event: any): void {
    for (const listener of this.listeners[type] ?? []) listener(event);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createRemuxClient', () => {
  it('runs remuxing in a Worker, forwards progress and resolves with the result', async () => {
    const worker = new FakeWorker();
    const fallback = vi.fn();
    const client = createRemuxClient({ createWorker: () => worker, fallback: fallback as any });
    const file = new Blob(['raw']);
    const progress = vi.fn();
    const promise = client(file, { onProgress: progress });
    expect(worker.posted).toHaveLength(1);
    const id = worker.posted[0].id;
    expect(worker.posted[0].file).toBe(file);
    worker.emit('message', { data: { id, type: 'progress', fraction: 0.5 } });
    expect(progress).toHaveBeenCalledWith(0.5);
    const resultBlob = new Blob(['fixed']);
    worker.emit('message', {
      data: { id, type: 'done', blob: resultBlob, durationMs: 1234, remuxed: true },
    });
    await expect(promise).resolves.toEqual({ blob: resultBlob, durationMs: 1234, remuxed: true });
    expect(fallback).not.toHaveBeenCalled();

    const second = client(file, {});
    expect(worker.posted).toHaveLength(2);
    const id2 = worker.posted[1].id;
    worker.emit('message', {
      data: { id: id2, type: 'done', blob: resultBlob, durationMs: 5, remuxed: false },
    });
    await expect(second).resolves.toMatchObject({ durationMs: 5 });
  });

  it('falls back to the main thread when the worker reports an error', async () => {
    const worker = new FakeWorker();
    const fallbackResult = { blob: new Blob(['fb']), durationMs: 9, remuxed: false };
    const fallback = vi.fn(async () => fallbackResult);
    const client = createRemuxClient({ createWorker: () => worker, fallback: fallback as any });
    const file = new Blob(['raw']);
    const promise = client(file, {});
    const id = worker.posted[0].id;
    worker.emit('message', { data: { id, type: 'error', message: 'boom' } });
    await expect(promise).resolves.toBe(fallbackResult);
    expect(fallback).toHaveBeenCalledWith(file, expect.any(Object));
  });

  it('uses the fallback when Workers are unavailable or creation/postMessage throws', async () => {
    const fallbackResult = { blob: new Blob(['fb']), durationMs: 7, remuxed: false };
    const fallback = vi.fn(async () => fallbackResult);
    const file = new Blob(['raw']);

    const noWorker = createRemuxClient({ createWorker: () => null, fallback: fallback as any });
    await expect(noWorker(file)).resolves.toBe(fallbackResult);
    expect(fallback).toHaveBeenCalledTimes(1);

    const throwingFactory = createRemuxClient({
      createWorker: () => {
        throw new Error('blocked');
      },
      fallback: fallback as any,
    });
    await expect(throwingFactory(file)).resolves.toBe(fallbackResult);
    expect(fallback).toHaveBeenCalledTimes(2);

    const badWorker = new FakeWorker();
    badWorker.postMessage = () => {
      throw new Error('DataCloneError');
    };
    const badClient = createRemuxClient({ createWorker: () => badWorker, fallback: fallback as any });
    await expect(badClient(file)).resolves.toBe(fallbackResult);
    expect(fallback).toHaveBeenCalledTimes(3);
  });

  it('falls back when the worker emits an error event for a pending job', async () => {
    const worker = new FakeWorker();
    const fallbackResult = { blob: new Blob(['fb']), durationMs: 3, remuxed: false };
    const fallback = vi.fn(async () => fallbackResult);
    const client = createRemuxClient({ createWorker: () => worker, fallback: fallback as any });
    const file = new Blob(['raw']);
    const promise = client(file, {});
    await tick();
    worker.emit('error', { message: 'worker crashed' });
    await expect(promise).resolves.toBe(fallbackResult);
    expect(fallback).toHaveBeenCalledWith(file, expect.any(Object));
  });
});
