import { describe, expect, it } from 'vitest';
import { Playlist, isSupportedVideoFile } from '../src/player/playlist';

// Fake File objects with deterministic sizes (the playlist only needs name/size/type).
const fakeFile = (name: string, size: number): File =>
  ({ name, size, type: 'video/webm' }) as unknown as File;

describe('isSupportedVideoFile', () => {
  it('accepts webm and mkv files by extension or mime type', () => {
    expect(isSupportedVideoFile({ name: 'recording.WEBM', type: '' })).toBe(true);
    expect(isSupportedVideoFile({ name: 'clip.mkv', type: 'video/x-matroska' })).toBe(true);
    expect(isSupportedVideoFile({ name: 'no-extension', type: 'video/webm' })).toBe(true);
    expect(isSupportedVideoFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
    expect(isSupportedVideoFile({ name: 'movie.mp4', type: 'video/mp4' })).toBe(false);
  });
});

describe('Playlist', () => {
  it('adds files with unique ids and selects the first item', () => {
    const playlist = new Playlist();
    const added = playlist.addFiles([fakeFile('a.webm', 10), fakeFile('b.webm', 20)]);
    expect(added.map((e) => e.name)).toEqual(['a.webm', 'b.webm']);
    expect(new Set(added.map((e) => e.id)).size).toBe(2);
    expect(playlist.activeId).toBe(added[0].id);
    expect(playlist.active?.name).toBe('a.webm');
    expect(playlist.addFiles([fakeFile('c.webm', 30)])[0].id).not.toBe(added[1].id);
    expect(playlist.activeId).toBe(added[0].id);
  });

  it('skips unsupported files on add', () => {
    const playlist = new Playlist();
    const added = playlist.addFiles([
      fakeFile('a.webm', 10),
      { name: 'readme.txt', size: 5, type: 'text/plain' } as unknown as File,
    ]);
    expect(added.map((e) => e.name)).toEqual(['a.webm']);
    expect(playlist.addFiles([])).toEqual([]);
  });

  it('wraps next/previous around the list', () => {
    const playlist = new Playlist();
    const [a, b, c] = playlist.addFiles([
      fakeFile('a.webm', 10), fakeFile('b.webm', 20), fakeFile('c.webm', 30),
    ]);
    expect(playlist.select(b.id)).toBe(true);
    expect(playlist.next()?.id).toBe(c.id);
    expect(playlist.next()?.id).toBe(a.id);
    expect(playlist.prev()?.id).toBe(c.id);
    expect(playlist.activeId).toBe(c.id);
  });

  it('selects a neighbour after removing the active item and clears when empty', () => {
    const playlist = new Playlist();
    const [a, b, c] = playlist.addFiles([
      fakeFile('a.webm', 10), fakeFile('b.webm', 20), fakeFile('c.webm', 30),
    ]);
    playlist.select(b.id);
    playlist.remove(b.id);
    expect(playlist.items.map((e) => e.name)).toEqual(['a.webm', 'c.webm']);
    expect(playlist.activeId).toBe(c.id);
    playlist.remove(c.id);
    expect(playlist.activeId).toBe(a.id);
    playlist.remove(a.id);
    expect(playlist.activeId).toBeNull();
    expect(playlist.active).toBeNull();
  });
});
