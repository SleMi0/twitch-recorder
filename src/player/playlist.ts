export interface PlaylistEntry {
  id: string;
  file: File;
  name: string;
  size: number;
}

export function isSupportedVideoFile(file: { name?: string; type?: string }): boolean {
  const name = (file.name ?? '').toLowerCase();
  const type = (file.type ?? '').toLowerCase();
  return (
    name.endsWith('.webm') ||
    name.endsWith('.mkv') ||
    type.startsWith('video/webm') ||
    type === 'video/x-matroska'
  );
}

/** In-memory playlist for the files opened in this player session. */
export class Playlist {
  readonly items: PlaylistEntry[] = [];
  activeId: string | null = null;
  private sequence = 0;

  get active(): PlaylistEntry | null {
    return this.items.find((item) => item.id === this.activeId) ?? null;
  }

  addFiles(files: Iterable<File>): PlaylistEntry[] {
    const added: PlaylistEntry[] = [];
    for (const file of files) {
      if (!isSupportedVideoFile(file)) continue;
      const entry: PlaylistEntry = {
        id: `file-${++this.sequence}`,
        file,
        name: file.name || 'recording.webm',
        size: file.size ?? 0,
      };
      this.items.push(entry);
      added.push(entry);
      if (this.activeId === null) this.activeId = entry.id;
    }
    return added;
  }

  select(id: string): boolean {
    if (!this.items.some((item) => item.id === id)) return false;
    this.activeId = id;
    return true;
  }

  next(): PlaylistEntry | null {
    if (this.items.length === 0) return null;
    const index = this.items.findIndex((item) => item.id === this.activeId);
    const nextIndex = index < 0 ? 0 : (index + 1) % this.items.length;
    this.activeId = this.items[nextIndex].id;
    return this.items[nextIndex];
  }

  prev(): PlaylistEntry | null {
    if (this.items.length === 0) return null;
    const index = this.items.findIndex((item) => item.id === this.activeId);
    const prevIndex = index < 0 ? this.items.length - 1 : (index - 1 + this.items.length) % this.items.length;
    this.activeId = this.items[prevIndex].id;
    return this.items[prevIndex];
  }

  remove(id: string): PlaylistEntry | null {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const [removed] = this.items.splice(index, 1);
    if (this.activeId === id) {
      const replacement = this.items[index] ?? this.items[index - 1] ?? null;
      this.activeId = replacement ? replacement.id : null;
    }
    return removed;
  }

  clear(): void {
    this.items.length = 0;
    this.activeId = null;
  }
}
