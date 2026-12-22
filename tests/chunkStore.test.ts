import { describe, expect, it } from 'vitest';
import { ChunkStore } from '../src/storage/chunkStore';

function fakeDir() {
  const files = new Map<string, Map<number, Blob>>();
  const calls: { keepExistingData?: boolean; seeks: number[] }[] = [];
  const dir = {
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!opts?.create) throw new Error('NotFound');
        files.set(name, new Map());
      }
      const parts = files.get(name)!;
      return {
        async createWritable(options?: { keepExistingData?: boolean }) {
          const call = { keepExistingData: options?.keepExistingData, seeks: [] as number[] };
          calls.push(call);
          let pos = 0;
          let offset = 0;
          return {
            async seek(p: number) { pos = p; offset = p; call.seeks.push(p); },
            async write(blob: Blob) {
              const buf = new Uint8Array(await blob.arrayBuffer());
              parts.set(offset, new Blob([buf]));
              offset += buf.byteLength;
              void pos;
            },
            async close() {},
          };
        },
        async getFile() {
          const entries = [...parts.entries()].sort((a, b) => a[0] - b[0]);
          return new File(entries.map(([, b]) => b), name);
        },
      };
    },
    async removeEntry(name: string) { files.delete(name); },
    async *entries() { for (const [name, parts] of files) yield [name, { getFile: async () => new File([...parts.values()], name) }]; },
  };
  return { dir: dir as unknown as FileSystemDirectoryHandle, calls, files };
}

describe('ChunkStore', () => {
  it('appends chunks at increasing offsets with keepExistingData', async () => {
    const { dir, calls } = fakeDir();
    const store = new ChunkStore(async () => dir);
    await store.open('s1');
    await store.append(new Blob(['abc']));
    await store.append(new Blob(['def']));
    await store.append(new Blob(['ghi']));
    const file = await store.finalize();
    expect(await file.text()).toBe('abcdefghi');
    expect(calls.every((c) => c.keepExistingData === true)).toBe(true);
    expect(calls.flatMap((c) => c.seeks)).toEqual([0, 3, 6]);
  });

  it('deletes the file and lists finished recordings', async () => {
    const { dir } = fakeDir();
    const a = new ChunkStore(async () => dir);
    await a.open('a');
    await a.append(new Blob(['1234']));
    const b = new ChunkStore(async () => dir);
    await b.open('b');
    await b.delete();
    expect(await ChunkStore.list(async () => dir)).toEqual([{ sessionId: 'a', size: 4 }]);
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
});
