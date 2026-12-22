export interface RecordingFileInfo {
  sessionId: string;
  size: number;
}

type DirProvider = () => Promise<FileSystemDirectoryHandle>;

async function defaultRecordingsDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('recordings', { create: true });
}

export class ChunkStore {
  private readonly dirProvider: DirProvider;
  private handle: FileSystemFileHandle | null = null;
  private name = '';
  private offset = 0;

  constructor(dirProvider: DirProvider = defaultRecordingsDir) {
    this.dirProvider = dirProvider;
  }

  async open(sessionId: string): Promise<void> {
    const dir = await this.dirProvider();
    this.name = `${sessionId}.webm`;
    this.handle = await dir.getFileHandle(this.name, { create: true });
    this.offset = 0;
  }

  async append(chunk: Blob): Promise<void> {
    if (!this.handle) throw new Error('ChunkStore is not open');
    const writable = await this.handle.createWritable({ keepExistingData: true });
    try {
      await writable.seek(this.offset);
      await writable.write(chunk);
      await writable.close();
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
    this.offset += chunk.size;
  }

  async finalize(): Promise<File> {
    if (!this.handle) throw new Error('ChunkStore is not open');
    const handle = this.handle;
    this.handle = null;
    return handle.getFile();
  }

  async delete(): Promise<void> {
    if (!this.name) throw new Error('ChunkStore is not open');
    const dir = await this.dirProvider();
    const name = this.name;
    this.handle = null;
    this.name = '';
    this.offset = 0;
    await dir.removeEntry(name);
  }

  static async list(dirProvider: DirProvider = defaultRecordingsDir): Promise<RecordingFileInfo[]> {
    const dir = await dirProvider();
    const result: RecordingFileInfo[] = [];
    for await (const [name, entry] of dir.entries()) {
      if (!name.endsWith('.webm') || entry.kind === 'directory') continue;
      const file = await (entry as FileSystemFileHandle).getFile();
      result.push({ sessionId: name.slice(0, -'.webm'.length), size: file.size });
    }
    result.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    return result;
  }
}
