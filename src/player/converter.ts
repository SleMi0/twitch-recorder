import { formatBytes, formatTime } from './format';
import {
  checkMp4Support,
  mp4OutputName,
  type Mp4Progress,
  type Mp4Support,
} from './mp4Remux';
import { createMp4RemuxClient, type Mp4RemuxFn } from './mp4RemuxClient';

export interface ConverterFile {
  id: string;
  name: string;
  size: number;
  file: Blob;
  durationMs?: number;
}

export interface ConverterOptions {
  getFiles: () => ConverterFile[];
  onPickFiles: () => void;
  onRemoveFile: (id: string) => void;
  onToast?: (message: string) => void;
  createRemuxer?: () => Mp4RemuxFn;
  checkSupport?: () => Promise<Mp4Support>;
}

export interface ConverterController {
  refresh(): void;
}

interface ConvertResult {
  url: string;
  name: string;
  outputSize: number;
  durationMs: number;
}

interface ConvertState {
  status: 'idle' | 'converting' | 'done' | 'error';
  progress: number;
  stage?: Mp4Progress['stage'];
  result?: ConvertResult;
  error?: string;
}

interface RowRefs {
  li: HTMLLIElement;
  name: HTMLSpanElement;
  meta: HTMLSpanElement;
  status: HTMLSpanElement;
  convertBtn: HTMLButtonElement;
  convertLabel: HTMLSpanElement;
  downloadBtn: HTMLButtonElement;
  removeBtn: HTMLButtonElement;
  progressWrap: HTMLDivElement;
  progressBar: HTMLDivElement;
  progressLabel: HTMLSpanElement;
}

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Converter markup is missing #${id}`);
  return el as T;
}

function stageLabel(stage: Mp4Progress['stage'], fraction: number): string {
  const percent = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  if (stage === 'reading') return `Чтение WebM… ${percent}%`;
  if (stage === 'encoding') return `Кодирование звука Opus → AAC… ${percent}%`;
  if (stage === 'muxing') return `Сборка MP4… ${percent}%`;
  return 'Готово';
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function initConverter(options: ConverterOptions): ConverterController {
  const listEl = mustGet<HTMLUListElement>('converter-list');
  const emptyEl = mustGet<HTMLDivElement>('converter-empty');
  const countEl = mustGet<HTMLSpanElement>('converter-count');
  const supportEl = mustGet<HTMLParagraphElement>('converter-support');
  const addBtn = mustGet<HTMLButtonElement>('converter-add');
  const emptyOpenBtn = mustGet<HTMLButtonElement>('converter-empty-open');

  const rows = new Map<string, RowRefs>();
  const rowStates = new Map<string, ConvertState>();
  let support: Mp4Support | null = null;
  let activeId: string | null = null;
  let remuxer: Mp4RemuxFn | null = null;

  const getRemuxer = (): Mp4RemuxFn => {
    if (!remuxer) {
      remuxer = options.createRemuxer ? options.createRemuxer() : createMp4RemuxClient();
    }
    return remuxer;
  };

  const buildRow = (file: ConverterFile): RowRefs => {
    const li = document.createElement('li');
    li.className = 'convert-item';
    li.dataset.id = file.id;

    const main = document.createElement('div');
    main.className = 'convert-main';
    const text = document.createElement('div');
    text.className = 'convert-text';
    const name = document.createElement('span');
    name.className = 'convert-name';
    const meta = document.createElement('span');
    meta.className = 'convert-meta';
    const status = document.createElement('span');
    status.className = 'convert-status';
    text.append(name, meta, status);

    const actions = document.createElement('div');
    actions.className = 'convert-actions';

    const convertBtn = document.createElement('button');
    convertBtn.type = 'button';
    convertBtn.className = 'btn btn-primary convert-btn';
    convertBtn.dataset.role = 'convert';
    const convertLabel = document.createElement('span');
    convertLabel.className = 'btn-label';
    convertBtn.append(convertLabel);

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn btn-mint convert-btn';
    downloadBtn.dataset.role = 'download';
    downloadBtn.hidden = true;
    const downloadLabel = document.createElement('span');
    downloadLabel.className = 'btn-label';
    downloadLabel.textContent = 'Скачать MP4';
    downloadBtn.append(downloadLabel);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'convert-remove';
    removeBtn.dataset.role = 'remove';
    removeBtn.title = 'Убрать из списка';
    removeBtn.setAttribute('aria-label', `Убрать ${file.name} из списка`);
    removeBtn.textContent = '×';

    actions.append(convertBtn, downloadBtn, removeBtn);
    main.append(text, actions);

    const progressWrap = document.createElement('div');
    progressWrap.className = 'convert-progress';
    progressWrap.hidden = true;
    const progressTrack = document.createElement('div');
    progressTrack.className = 'progress-track';
    const progressBar = document.createElement('div');
    progressBar.className = 'progress-bar';
    progressTrack.append(progressBar);
    const progressLabel = document.createElement('span');
    progressLabel.className = 'progress-label';
    progressWrap.append(progressTrack, progressLabel);

    li.append(main, progressWrap);

    convertBtn.addEventListener('click', () => {
      void startConversion(file);
    });
    downloadBtn.addEventListener('click', () => {
      const state = rowStates.get(file.id);
      if (!state?.result) return;
      const anchor = document.createElement('a');
      anchor.href = state.result.url;
      anchor.download = state.result.name;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      options.onToast?.(`Скачивание началось: ${state.result.name}`);
    });
    removeBtn.addEventListener('click', () => {
      options.onRemoveFile(file.id);
    });

    return {
      li,
      name,
      meta,
      status,
      convertBtn,
      convertLabel,
      downloadBtn,
      removeBtn,
      progressWrap,
      progressBar,
      progressLabel,
    };
  };

  const updateRow = (file: ConverterFile, refs: RowRefs, state: ConvertState): void => {
    const supportOk = support?.ok === true;
    const isConverting = state.status === 'converting';
    const isDone = state.status === 'done';
    const isError = state.status === 'error';

    refs.name.textContent = file.name;
    refs.name.title = file.name;
    const metaParts = [formatBytes(file.size)];
    if (file.durationMs && file.durationMs > 0) metaParts.push(formatTime(file.durationMs / 1000));
    refs.meta.textContent = metaParts.join(' · ');

    refs.li.classList.toggle('is-converting', isConverting);
    refs.li.classList.toggle('is-done', isDone);
    refs.li.classList.toggle('is-error', isError);

    refs.convertBtn.hidden = isDone;
    refs.convertBtn.disabled = !supportOk || activeId !== null || isConverting;
    refs.convertLabel.textContent = isError ? 'Повторить' : 'Перепаковать в MP4';
    refs.downloadBtn.hidden = !isDone;
    refs.removeBtn.disabled = isConverting;

    refs.progressWrap.hidden = !isConverting;
    if (isConverting) {
      const fraction = Math.max(0, Math.min(1, state.progress));
      refs.progressBar.style.width = `${Math.round(fraction * 100)}%`;
      refs.progressLabel.textContent = stageLabel(state.stage ?? 'reading', fraction);
      refs.status.textContent = stageLabel(state.stage ?? 'reading', fraction);
    } else if (isDone && state.result) {
      refs.status.textContent = `Готово: ${formatBytes(state.result.outputSize)} · ${formatTime(
        state.result.durationMs / 1000,
      )} · видео без перекодирования, звук AAC`;
    } else if (isError) {
      refs.status.textContent = `Ошибка: ${state.error ?? 'не удалось перепаковать файл'}`;
    } else {
      refs.status.textContent = supportOk
        ? 'Видео H.264 + Opus → MP4 (H.264 без перекодирования + AAC 192 кбит/с)'
        : support && !support.ok
          ? 'Перепаковка недоступна в этом браузере'
          : 'Проверка поддержки MP4…';
    }
  };

  const refresh = (): void => {
    const files = options.getFiles();
    const ids = new Set(files.map((file) => file.id));
    for (const [id, refs] of [...rows]) {
      if (ids.has(id)) continue;
      const state = rowStates.get(id);
      if (state?.result?.url) URL.revokeObjectURL(state.result.url);
      rowStates.delete(id);
      refs.li.remove();
      rows.delete(id);
    }

    countEl.textContent = String(files.length);
    emptyEl.hidden = files.length > 0;
    listEl.hidden = files.length === 0;

    for (const file of files) {
      let refs = rows.get(file.id);
      if (!refs) {
        refs = buildRow(file);
        rows.set(file.id, refs);
      }
      const state = rowStates.get(file.id) ?? { status: 'idle', progress: 0 };
      if (!rowStates.has(file.id)) rowStates.set(file.id, state);
      updateRow(file, refs, state);
      listEl.append(refs.li);
    }
  };

  const startConversion = async (file: ConverterFile): Promise<void> => {
    if (activeId !== null || support?.ok !== true) return;
    const previous = rowStates.get(file.id);
    if (previous?.result?.url) URL.revokeObjectURL(previous.result.url);
    rowStates.set(file.id, { status: 'converting', progress: 0, stage: 'reading' });
    activeId = file.id;
    refresh();
    try {
      const result = await getRemuxer()(file.file, {
        onProgress: (progress: Mp4Progress) => {
          const current = rowStates.get(file.id);
          if (!current || current.status !== 'converting') return;
          const next: ConvertState = {
            status: 'converting',
            progress: progress.fraction,
            stage: progress.stage,
          };
          rowStates.set(file.id, next);
          const refs = rows.get(file.id);
          if (refs) updateRow(file, refs, next);
        },
      });
      const url = URL.createObjectURL(result.blob);
      const name = mp4OutputName(file.name);
      rowStates.set(file.id, {
        status: 'done',
        progress: 1,
        result: { url, name, outputSize: result.blob.size, durationMs: result.durationMs },
      });
      options.onToast?.(`Готово: ${name}`);
    } catch (err) {
      rowStates.set(file.id, { status: 'error', progress: 0, error: errorText(err) });
      options.onToast?.(`Не удалось перепаковать: ${errorText(err)}`);
    } finally {
      if (activeId === file.id) activeId = null;
      refresh();
    }
  };

  addBtn.addEventListener('click', () => options.onPickFiles());
  emptyOpenBtn.addEventListener('click', () => options.onPickFiles());

  const check = options.checkSupport ?? checkMp4Support;
  void Promise.resolve()
    .then(check)
    .then((result) => {
      support = result;
      if (result.ok) {
        supportEl.hidden = true;
        supportEl.textContent = '';
      } else {
        supportEl.textContent = result.reason ?? 'Перепаковка в MP4 недоступна в этом браузере';
        supportEl.hidden = false;
      }
      refresh();
    })
    .catch((err: unknown) => {
      support = { ok: false, reason: `Не удалось проверить поддержку MP4: ${errorText(err)}` };
      supportEl.textContent = support.reason ?? 'Перепаковка в MP4 недоступна в этом браузере';
      supportEl.hidden = false;
      refresh();
    });

  refresh();
  return { refresh };
}
