import { describe, expect, it } from 'vitest';
import { ChunkStore } from '../src/storage/chunkStore';

function fakeDir(opts: { failClose?: boolean } = {}) {
  const files = new Map<string, Map<number, Blob>>();
  const calls: { keepExistingData?: boolean; seeks: number[]; closed: number; aborted: number }[] = [];
  const failClose = { value: opts.failClose ?? false };
  const dir = {
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!options?.create) throw new Error('NotFound');
        files.set(name, new Map());
      }
      const parts = files.get(name)!;
      return {
        async createWritable(options?: { keepExistingData?: boolean }) {
          const call = {
            keepExistingData: options?.keepExistingData,
            seeks: [] as number[],
            closed: 0,
            aborted: 0,
          };
          calls.push(call);
          let pos = 0;
          let offset = 0;
          return {
            async seek(p: number) {
              pos = p;
              offset = p;
              call.seeks.push(p);
            },
            async write(blob: Blob) {
              const buf = new Uint8Array(await blob.arrayBuffer());
              parts.set(offset, new Blob([buf]));
              offset += buf.byteLength;
              void pos;
            },
            async close() {
              if (failClose.value) throw new Error('close boom');
              call.closed++;
            },
            async abort() {
              call.aborted++;
            },
          };
        },
        async getFile() {
          const entries = [...parts.entries()].sort((a, b) => a[0] - b[0]);
          return new File(entries.map(([, b]) => b), name);
        },
      };
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
    async *entries() {
      for (const [name, parts] of files) {
        yield [
          name,
          {
            kind: 'file',
            async getFile() {
              return new File([...parts.values()], name);
            },
          },
        ] as unknown as [string, FileSystemHandle];
      }
    },
  };
  return {
    dir: dir as unknown as FileSystemDirectoryHandle,
    calls,
    files,
    failClose,
  };
}

describe('ChunkStore', () => {
  it('appends all chunks through one writable opened once per recording', async () => {
    const { dir, calls } = fakeDir();
    const store = new ChunkStore(async () => dir);
    await store.open('s1');
    await store.append(new Blob(['abc']));
    await store.append(new Blob(['def']));
    await store.append(new Blob(['ghi']));
    // Regression: per-chunk createWritable copied the whole file every time
    // (O(file size) per append), breaking long recordings.
    expect(calls).toHaveLength(1);
    expect(calls[0].keepExistingData).toBe(false);
    expect(calls[0].closed).toBe(0);
    const file = await store.finalize();
    expect(await file.text()).toBe('abcdefghi');
    expect(calls[0].closed).toBe(1);
  });

  it('deletes the file and lists finished recordings', async () => {
    const { dir } = fakeDir();
    const a = new ChunkStore(async () => dir);
    await a.open('a');
    await a.append(new Blob(['1234']));
    await a.finalize();
    const b = new ChunkStore(async () => dir);
    await b.open('b');
    await b.delete();
    expect(await ChunkStore.list(async () => dir)).toEqual([{ sessionId: 'a', size: 4 }]);
  });

  it('aborts the open writable before deleting an unfinished recording', async () => {
    const { dir, calls } = fakeDir();
    const store = new ChunkStore(async () => dir);
    await store.open('partial');
    await store.append(new Blob(['ab']));
    await store.delete();
    expect(calls).toHaveLength(1);
    expect(calls[0].aborted).toBe(1);
    expect(calls[0].closed).toBe(0);
    expect(await ChunkStore.list(async () => dir)).toEqual([]);
  });

  it('allows deleting a finalized recording and refuses append afterwards', async () => {
    const { dir } = fakeDir();
    const s = new ChunkStore(async () => dir);
    await s.open('x');
    await s.append(new Blob(['ab']));
    await s.finalize();
    await s.delete();
    expect(await ChunkStore.list(async () => dir)).toEqual([]);
    await expect(s.append(new Blob(['z']))).rejects.toThrow('ChunkStore is not open');
  });

  it('aborts and rejects when closing the writable fails', async () => {
    const { dir, calls, failClose } = fakeDir();
    failClose.value = true;
    const s = new ChunkStore(async () => dir);
    await s.open('x');
    await s.append(new Blob(['ab']));
    await expect(s.finalize()).rejects.toThrow('close boom');
    expect(calls[0].aborted).toBe(1);
    await s.delete();
    expect(await ChunkStore.list(async () => dir)).toEqual([]);
  });
});
