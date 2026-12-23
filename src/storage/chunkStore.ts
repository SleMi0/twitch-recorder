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
  private writable: FileSystemWritableFileStream | null = null;
  private name = '';
  private offset = 0;

  constructor(dirProvider: DirProvider = defaultRecordingsDir) {
    this.dirProvider = dirProvider;
  }

  async open(sessionId: string): Promise<void> {
    const dir = await this.dirProvider();
    this.name = `${sessionId}.webm`;
    const handle = await dir.getFileHandle(this.name, { create: true });
    try {
      // Keep ONE writable open for the whole recording. Every
      // createWritable({ keepExistingData: true }) call copies the entire
      // existing file into a .crswap file before writing; opening/closing per
      // chunk is O(file size) per append, so multi-GB recordings copy
      // gigabytes every 2s, fall behind and can fill the disk. A single open
      // writable appends in O(chunk size) and swaps the file on close.
      this.writable = await handle.createWritable({ keepExistingData: false });
    } catch (err) {
      await dir.removeEntry(this.name).catch(() => {});
      this.name = '';
      throw err;
    }
    this.handle = handle;
    this.offset = 0;
  }

  async append(chunk: Blob): Promise<void> {
    const writable = this.writable;
    if (!writable) throw new Error('ChunkStore is not open');
    await writable.write(chunk);
    this.offset += chunk.size;
  }

  async finalize(): Promise<File> {
    const handle = this.handle;
    const writable = this.writable;
    if (!handle || !writable) throw new Error('ChunkStore is not open');
    this.handle = null;
    this.writable = null;
    try {
      await writable.close();
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
    return handle.getFile();
  }

  async delete(): Promise<void> {
    if (!this.name) throw new Error('ChunkStore is not open');
    const writable = this.writable;
    this.writable = null;
    const dir = await this.dirProvider();
    const name = this.name;
    this.handle = null;
    this.name = '';
    this.offset = 0;
    if (writable) await writable.abort().catch(() => {});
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
