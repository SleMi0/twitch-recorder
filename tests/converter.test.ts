import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initConverter } from '../src/player/converter';
import type { Mp4Progress, Mp4RemuxResult } from '../src/player/mp4Remux';

function markup(): void {
  document.body.innerHTML = `
    <button id="converter-add" type="button">Add</button>
    <p id="converter-support" hidden></p>
    <span id="converter-count">0</span>
    <div id="converter-empty"><button id="converter-empty-open" type="button">Pick</button></div>
    <ul id="converter-list"></ul>
  `;
}

function file(id: string, name = 'clip.webm', size = 1000): { id: string; name: string; size: number; file: File } {
  return { id, name, size, file: new File(['x'], name, { type: 'video/webm' }) };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe('initConverter', () => {
  beforeEach(() => {
    markup();
    vi.restoreAllMocks();
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:x', configurable: true });
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', { value: () => {}, configurable: true });
    }
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  it('renders shared files, converts with progress and exposes the MP4 download', async () => {
    const files = [file('f1', 'd1pro4-20261229-053617-25m43s.webm', 2048)];
    const hooks: { onProgress: ((p: Mp4Progress) => void) | null } = { onProgress: null };
    let release!: (value: Mp4RemuxResult) => void;
    const remuxer = vi.fn((_file: Blob, opts?: { onProgress?: (p: Mp4Progress) => void }) => {
      hooks.onProgress = opts?.onProgress ?? null;
      return new Promise<Mp4RemuxResult>((resolve) => {
        release = resolve;
      });
    });
    const toast = vi.fn();
    const removeFile = vi.fn();
    const onPick = vi.fn();
    const controller = initConverter({
      getFiles: () => files,
      onPickFiles: onPick,
      onRemoveFile: removeFile,
      onToast: toast,
      createRemuxer: () => remuxer as any,
      checkSupport: async () => ({ ok: true }),
    });
    controller.refresh();
    await flush();

    const list = document.getElementById('converter-list')!;
    expect(list.querySelectorAll('li')).toHaveLength(1);
    expect(list.textContent).toContain('d1pro4-20261229-053617-25m43s.webm');
    expect(document.getElementById('converter-empty')!.hidden).toBe(true);
    expect(document.getElementById('converter-count')!.textContent).toBe('1');

    const convertBtn = list.querySelector<HTMLButtonElement>('button[data-role="convert"]')!;
    expect(convertBtn.disabled).toBe(false);
    convertBtn.click();
    expect(remuxer).toHaveBeenCalledTimes(1);
    expect(list.textContent).toContain('Чтение WebM');

    hooks.onProgress?.({ stage: 'encoding', fraction: 0.5 });
    expect(list.textContent).toContain('Кодирование звука');
    expect(list.querySelector<HTMLElement>('.progress-bar')!.style.width).toBe('50%');

    const result: Mp4RemuxResult = {
      blob: new Blob(['mp4']),
      durationMs: 60000,
      videoSamples: 10,
      audioFrames: 4,
    };
    release(result);
    await flush();

    expect(list.textContent).toContain('Готово');
    const download = list.querySelector<HTMLButtonElement>('button[data-role="download"]')!;
    expect(download.hidden).toBe(false);
    expect(convertBtn.hidden).toBe(true);
    expect(toast).toHaveBeenCalled();

    // Download uses an <a download> with the .mp4 name.
    const clicked: HTMLAnchorElement[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      clicked.push(this);
    };
    try {
      download.click();
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('d1pro4-20261229-053617-25m43s.mp4');
    expect(clicked[0].href).toBe('blob:test');

    // Removing the row revokes the object URL.
    list.querySelector<HTMLButtonElement>('button[data-role="remove"]')!.click();
    expect(removeFile).toHaveBeenCalledWith('f1');
    files.length = 0;
    controller.refresh();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  });

  it('shows the support warning and disables conversion when AAC WebCodecs is unavailable', async () => {
    const files = [file('f1')];
    const controller = initConverter({
      getFiles: () => files,
      onPickFiles: () => {},
      onRemoveFile: () => {},
      createRemuxer: () => vi.fn() as any,
      checkSupport: async () => ({ ok: false, reason: 'Нет AAC' }),
    });
    controller.refresh();
    await flush();
    const support = document.getElementById('converter-support')!;
    expect(support.hidden).toBe(false);
    expect(support.textContent).toContain('Нет AAC');
    const convertBtn = document.querySelector<HTMLButtonElement>('button[data-role="convert"]')!;
    expect(convertBtn.disabled).toBe(true);
  });

  it('shows conversion errors in the row and allows retrying', async () => {
    const files = [file('f1')];
    let attempt = 0;
    const remuxer = vi.fn(async () => {
      attempt++;
      if (attempt === 1) throw new Error('Видео в файле — VP9, а не H.264');
      return { blob: new Blob(['mp4']), durationMs: 1000, videoSamples: 1, audioFrames: 1 };
    });
    const controller = initConverter({
      getFiles: () => files,
      onPickFiles: () => {},
      onRemoveFile: () => {},
      createRemuxer: () => remuxer as any,
      checkSupport: async () => ({ ok: true }),
    });
    controller.refresh();
    await flush();
    const convertBtn = document.querySelector<HTMLButtonElement>('button[data-role="convert"]')!;
    convertBtn.click();
    await flush();
    expect(document.querySelector('.convert-item')!.textContent).toContain('VP9');
    expect(convertBtn.hidden).toBe(false);
    expect(convertBtn.disabled).toBe(false);
    convertBtn.click();
    await flush();
    expect(document.querySelector('.convert-item')!.textContent).toContain('Готово');
  });
});
