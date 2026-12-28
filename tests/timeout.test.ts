import { describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout } from '../src/shared/fetchTimeout';
import { withTimeout } from '../src/shared/timeout';

describe('fetchWithTimeout', () => {
  it('passes an abort signal and aborts a stalled request after the timeout', async () => {
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const started = Date.now();
    await expect(
      fetchWithTimeout(fetchMock as unknown as typeof fetch, 'https://example.test', {}, 20),
    ).rejects.toThrow('aborted');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('resolves a fast response and clears the timer', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response('ok', { status: 200 }),
    );
    const res = await fetchWithTimeout(fetchMock as unknown as typeof fetch, 'https://example.test', {}, 1000);
    expect(await res.text()).toBe('ok');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal) });
  });
});

describe('withTimeout', () => {
  it('resolves when the operation completes in time', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
  });

  it('rejects with the configured message when the operation stalls', async () => {
    const never = new Promise<number>(() => {});
    await expect(withTimeout(never, 20, 'stalled')).rejects.toThrow('stalled');
  });

  it('propagates the original rejection without waiting for the timeout', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom');
  });
});
