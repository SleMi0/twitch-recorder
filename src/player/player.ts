import { formatBytes, formatTime } from './format';
import { IDLE_HIDE_MS, shouldAutoHidePlayerUi } from './idle';
import { Playlist, isSupportedVideoFile, type PlaylistEntry } from './playlist';
import { shortcutAction } from './shortcuts';
import { remuxWebm } from './webmRemux';

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Player markup is missing #${id}`);
  return el as T;
}

const video = mustGet<HTMLVideoElement>('video');
const videoShell = mustGet<HTMLDivElement>('video-shell');
const controlsEl = mustGet<HTMLDivElement>('controls');
const centerPlay = mustGet<HTMLButtonElement>('center-play');
const emptyOpen = mustGet<HTMLButtonElement>('empty-open');
const openFilesBtn = mustGet<HTMLButtonElement>('open-files');
const fileInput = mustGet<HTMLInputElement>('file-input');
const dropOverlay = mustGet<HTMLDivElement>('drop-overlay');
const loadingCover = mustGet<HTMLDivElement>('loading-cover');
const loadingText = mustGet<HTMLSpanElement>('loading-text');
const toastEl = mustGet<HTMLDivElement>('toast');
const playlistEl = mustGet<HTMLUListElement>('playlist');
const playlistEmpty = mustGet<HTMLDivElement>('playlist-empty');
const playlistCount = mustGet<HTMLSpanElement>('playlist-count');
const nowName = mustGet<HTMLSpanElement>('now-name');
const chipSize = mustGet<HTMLSpanElement>('chip-size');
const chipResolution = mustGet<HTMLSpanElement>('chip-resolution');

const seekEl = mustGet<HTMLInputElement>('seek');
const timeCurrent = mustGet<HTMLSpanElement>('time-current');
const timeDuration = mustGet<HTMLSpanElement>('time-duration');
const btnPlay = mustGet<HTMLButtonElement>('btn-play');
const btnPrev = mustGet<HTMLButtonElement>('btn-prev');
const btnNext = mustGet<HTMLButtonElement>('btn-next');
const btnBack = mustGet<HTMLButtonElement>('btn-back');
const btnForward = mustGet<HTMLButtonElement>('btn-forward');
const btnMute = mustGet<HTMLButtonElement>('btn-mute');
const btnFullscreen = mustGet<HTMLButtonElement>('btn-fullscreen');
const btnPip = mustGet<HTMLButtonElement>('btn-pip');
const volumeEl = mustGet<HTMLInputElement>('volume');
const speedEl = mustGet<HTMLSelectElement>('speed');

interface PreparedMedia {
  url: string;
  durationMs: number;
  remuxed: boolean;
}

interface RuntimeState {
  prepared?: PreparedMedia;
  preparing?: Promise<PreparedMedia>;
}

interface FilePickerWindow extends Window {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<Array<{ getFile: () => Promise<File> }>>;
}

const playlist = new Playlist();
const states = new Map<string, RuntimeState>();
let playToken = 0;
let draggingSeek = false;
let hideTimer: number | null = null;
let toastTimer: number | null = null;
let lastVolume = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function setLoading(text: string | null): void {
  if (text === null) {
    loadingCover.hidden = true;
    return;
  }
  loadingText.textContent = text;
  loadingCover.hidden = false;
}

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
    toastTimer = null;
  }, 4200);
}

function currentDuration(): number {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  const active = playlist.active;
  const prepared = active ? states.get(active.id)?.prepared : undefined;
  if (prepared && prepared.durationMs > 0) return prepared.durationMs / 1000;
  return Number.NaN;
}

function updateTimeUi(): void {
  const duration = currentDuration();
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const current = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
  const fraction = hasDuration ? clamp(current / duration, 0, 1) : 0;
  seekEl.disabled = !hasDuration;
  if (!draggingSeek) {
    seekEl.value = String(Math.round(fraction * 1000));
    timeCurrent.textContent = formatTime(hasDuration ? current : 0);
  }
  timeDuration.textContent = formatTime(hasDuration ? duration : Number.NaN);
  seekEl.style.setProperty('--played', `${(fraction * 100).toFixed(2)}%`);
  let bufferedEnd = 0;
  try {
    for (let i = 0; i < video.buffered.length; i++) {
      bufferedEnd = Math.max(bufferedEnd, video.buffered.end(i));
    }
  } catch {
    // buffered ranges can be unavailable while loading
  }
  const bufferedFraction = hasDuration ? clamp(bufferedEnd / duration, 0, 1) : 0;
  seekEl.style.setProperty(
    '--buffered',
    `${(Math.max(fraction, bufferedFraction) * 100).toFixed(2)}%`,
  );
}

function updateVolumeUi(): void {
  const muted = video.muted || video.volume === 0;
  document.body.classList.toggle('is-muted', muted);
  const shown = muted ? 0 : video.volume;
  volumeEl.value = String(shown);
  volumeEl.style.setProperty('--vol', `${(shown * 100).toFixed(1)}%`);
  if (video.volume > 0) lastVolume = video.volume;
}

function updateResolutionChip(): void {
  if (video.videoWidth > 0 && video.videoHeight > 0) {
    chipResolution.textContent = `${video.videoWidth}×${video.videoHeight}`;
    chipResolution.hidden = false;
  } else {
    chipResolution.hidden = true;
  }
}

function updateNowPlaying(entry: PlaylistEntry): void {
  nowName.textContent = entry.name;
  nowName.title = entry.name;
  chipSize.textContent = formatBytes(entry.size);
  chipSize.hidden = false;
  chipResolution.hidden = true;
}

function renderPlaylist(): void {
  playlistEl.replaceChildren();
  playlistCount.textContent = String(playlist.items.length);
  playlistEmpty.hidden = playlist.items.length > 0;
  playlist.items.forEach((entry, index) => {
    const state = states.get(entry.id);
    const li = document.createElement('li');
    li.className = `track${entry.id === playlist.activeId ? ' is-active' : ''}`;
    li.dataset.id = entry.id;

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'track-main';
    main.title = `Воспроизвести ${entry.name}`;

    const idx = document.createElement('span');
    idx.className = 'track-index';
    idx.textContent = String(index + 1);

    const text = document.createElement('span');
    text.className = 'track-text';
    const name = document.createElement('span');
    name.className = 'track-name';
    name.textContent = entry.name;
    const meta = document.createElement('span');
    meta.className = 'track-meta';
    const parts = [formatBytes(entry.size)];
    const durationMs = state?.prepared?.durationMs ?? 0;
    if (durationMs > 0) parts.push(formatTime(durationMs / 1000));
    meta.textContent = parts.join(' · ');
    text.append(name, meta);
    main.append(idx, text);
    main.addEventListener('click', () => {
      void playEntry(entry);
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'track-remove';
    remove.title = 'Убрать из плейлиста';
    remove.setAttribute('aria-label', `Убрать ${entry.name} из плейлиста`);
    remove.textContent = '×';
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      removeEntry(entry.id);
    });

    li.append(main, remove);
    playlistEl.append(li);
  });
  const empty = playlist.items.length === 0;
  btnPrev.disabled = empty;
  btnNext.disabled = empty;
}

function discardEntry(id: string): void {
  const state = states.get(id);
  if (!state) return;
  if (state.prepared) URL.revokeObjectURL(state.prepared.url);
  states.delete(id);
}

function prepareEntry(entry: PlaylistEntry, onProgress: (fraction: number) => void): Promise<PreparedMedia> {
  let state = states.get(entry.id);
  if (!state) {
    state = {};
    states.set(entry.id, state);
  }
  if (state.prepared) return Promise.resolve(state.prepared);
  if (state.preparing) return state.preparing;
  const runtime = state;
  const promise = (async (): Promise<PreparedMedia> => {
    let blob: Blob = entry.file;
    let durationMs = 0;
    let remuxed = false;
    try {
      const result = await remuxWebm(entry.file, { onProgress });
      blob = result.blob;
      durationMs = result.durationMs;
      remuxed = result.remuxed;
    } catch {
      // Fallback: play the original file. Already-seekable WebM/MP4 files work
      // as-is; the metadata/video error handlers surface the rare failures.
      blob = entry.file;
    }
    if (!playlist.items.some((item) => item.id === entry.id)) {
      throw new Error('Файл удалён из плейлиста');
    }
    const prepared: PreparedMedia = { url: URL.createObjectURL(blob), durationMs, remuxed };
    runtime.prepared = prepared;
    return prepared;
  })().finally(() => {
    runtime.preparing = undefined;
  });
  state.preparing = promise;
  return promise;
}

async function playEntry(entry: PlaylistEntry): Promise<void> {
  const token = ++playToken;
  playlist.select(entry.id);
  renderPlaylist();
  updateNowPlaying(entry);
  document.body.classList.remove('is-empty', 'ui-idle');
  setLoading('Подготовка файла…');
  try {
    const prepared = await prepareEntry(entry, (fraction) => {
      if (token === playToken) setLoading(`Подготовка файла… ${Math.round(fraction * 100)}%`);
    });
    if (token !== playToken) return;
    renderPlaylist();
    setLoading('Открытие…');
    video.src = prepared.url;
    video.load();
    try {
      video.playbackRate = Number(speedEl.value) || 1;
    } catch {
      // ignore unsupported rate
    }
    updateTimeUi();
    const playPromise = video.play();
    if (playPromise) {
      playPromise.catch((err: unknown) => {
        if (token !== playToken) return;
        setLoading(null);
        const name = (err as DOMException | undefined)?.name;
        if (name !== 'AbortError' && name !== 'NotAllowedError') {
          showToast(`Не удалось воспроизвести: ${errorText(err)}`);
        }
      });
    }
  } catch (err) {
    if (token !== playToken) return;
    setLoading(null);
    showToast(`Не удалось открыть файл: ${errorText(err)}`);
  }
}

function removeEntry(id: string): void {
  const wasActive = playlist.activeId === id;
  playlist.remove(id);
  discardEntry(id);
  if (wasActive) {
    playToken++;
    const next = playlist.active;
    if (next) {
      void playEntry(next);
    } else {
      resetEmpty();
    }
    return;
  }
  renderPlaylist();
}

function resetEmpty(): void {
  playToken++;
  video.pause();
  video.removeAttribute('src');
  video.load();
  document.body.classList.remove('is-playing', 'is-muted', 'ui-idle');
  document.body.classList.add('is-empty');
  setLoading(null);
  nowName.textContent = 'Файл не выбран';
  nowName.removeAttribute('title');
  chipSize.hidden = true;
  chipResolution.hidden = true;
  timeCurrent.textContent = '0:00';
  timeDuration.textContent = '--:--';
  seekEl.value = '0';
  seekEl.disabled = true;
  seekEl.style.setProperty('--played', '0%');
  seekEl.style.setProperty('--buffered', '0%');
  renderPlaylist();
}

function addOpenedFiles(files: File[]): void {
  const supported = files.filter(isSupportedVideoFile);
  if (supported.length === 0) {
    if (files.length > 0) showToast('Поддерживаются только видеофайлы .webm и .mkv');
    return;
  }
  const hadActive = playlist.activeId !== null;
  const added = playlist.addFiles(supported);
  if (added.length === 0) return;
  renderPlaylist();
  if (!hadActive && playlist.active) {
    void playEntry(playlist.active);
  }
  showControls();
}

function pickWithInput(): Promise<File[]> {
  return new Promise((resolve) => {
    fileInput.value = '';
    const onChange = () => {
      fileInput.removeEventListener('change', onChange);
      resolve(Array.from(fileInput.files ?? []));
    };
    fileInput.addEventListener('change', onChange);
    fileInput.click();
  });
}

async function openFilePicker(): Promise<void> {
  const pickerWindow = window as FilePickerWindow;
  let files: File[] = [];
  if (typeof pickerWindow.showOpenFilePicker === 'function') {
    try {
      const handles = await pickerWindow.showOpenFilePicker({
        multiple: true,
        excludeAcceptAllOption: false,
        types: [
          {
            description: 'Записи Twitch',
            accept: { 'video/webm': ['.webm'], 'video/x-matroska': ['.mkv'] },
          },
        ],
      });
      files = await Promise.all(handles.map((handle) => handle.getFile()));
    } catch (err) {
      if ((err as DOMException | undefined)?.name === 'AbortError') return;
      files = await pickWithInput();
    }
  } else {
    files = await pickWithInput();
  }
  if (files.length > 0) addOpenedFiles(files);
}

function togglePlay(): void {
  if (!playlist.active) return;
  if (video.paused || video.ended) {
    if (video.ended) video.currentTime = 0;
    void video.play().catch((err: unknown) => {
      showToast(`Не удалось воспроизвести: ${errorText(err)}`);
    });
  } else {
    video.pause();
  }
}

function seekBy(delta: number): void {
  const duration = currentDuration();
  if (!Number.isFinite(duration) || duration <= 0) return;
  video.currentTime = clamp(video.currentTime + delta, 0, duration);
  updateTimeUi();
  showControls();
}

function setVolume(value: number): void {
  const next = clamp(value, 0, 1);
  video.volume = next;
  video.muted = next === 0;
  updateVolumeUi();
}

function adjustVolume(delta: number): void {
  const base = video.muted ? 0 : video.volume;
  setVolume(base + delta);
  showControls();
}

function toggleMute(): void {
  if (video.muted || video.volume === 0) {
    video.muted = false;
    if (video.volume === 0) video.volume = lastVolume > 0 ? lastVolume : 1;
  } else {
    lastVolume = video.volume;
    video.muted = true;
  }
  updateVolumeUi();
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement === videoShell) {
      await document.exitFullscreen();
    } else {
      await videoShell.requestFullscreen();
    }
  } catch {
    showToast('Полноэкранный режим недоступен');
  }
}

async function togglePip(): Promise<void> {
  const doc = document as Document & {
    pictureInPictureEnabled?: boolean;
    pictureInPictureElement?: Element | null;
    exitPictureInPicture?: () => Promise<void>;
  };
  try {
    if (doc.pictureInPictureElement === video && doc.exitPictureInPicture) {
      await doc.exitPictureInPicture();
    } else if (doc.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') {
      await video.requestPictureInPicture();
    } else {
      showToast('Картинка в картинке недоступна');
    }
  } catch {
    showToast('Картинка в картинке недоступна');
  }
}

function clearHideTimer(): void {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function scheduleHide(): void {
  clearHideTimer();
  const canHide = shouldAutoHidePlayerUi({
    playing: !video.paused && !video.ended,
    empty: document.body.classList.contains('is-empty'),
    hasSource: Boolean(video.getAttribute('src')),
  });
  if (!canHide) return;
  hideTimer = window.setTimeout(() => {
    hideTimer = null;
    if (!video.paused && !video.ended) {
      document.body.classList.add('ui-idle');
    }
  }, IDLE_HIDE_MS);
}

function showControls(): void {
  document.body.classList.remove('ui-idle');
  scheduleHide();
}

// Playback events
video.addEventListener('loadedmetadata', () => {
  setLoading(null);
  updateResolutionChip();
  const active = playlist.active;
  const state = active ? states.get(active.id) : undefined;
  if (state?.prepared && state.prepared.durationMs <= 0 && Number.isFinite(video.duration)) {
    state.prepared.durationMs = video.duration * 1000;
    renderPlaylist();
  }
  updateTimeUi();
  scheduleHide();
});
video.addEventListener('loadeddata', () => setLoading(null));
video.addEventListener('canplay', () => setLoading(null));
video.addEventListener('durationchange', updateTimeUi);
video.addEventListener('timeupdate', () => {
  if (!draggingSeek) updateTimeUi();
});
video.addEventListener('progress', () => {
  if (!draggingSeek) updateTimeUi();
});
video.addEventListener('play', () => {
  document.body.classList.add('is-playing');
  showControls();
});
video.addEventListener('pause', () => {
  document.body.classList.remove('is-playing');
  showControls();
});
video.addEventListener('ended', () => {
  document.body.classList.remove('is-playing');
  showControls();
});
video.addEventListener('volumechange', updateVolumeUi);
video.addEventListener('ratechange', () => {
  const option = Array.from(speedEl.options).find((o) => Number(o.value) === video.playbackRate);
  if (option) speedEl.value = option.value;
});
video.addEventListener('error', () => {
  if (!playlist.active) return;
  setLoading(null);
  document.body.classList.remove('is-playing');
  showToast('Не удалось воспроизвести файл — возможно, он повреждён');
});
video.addEventListener('click', togglePlay);
video.addEventListener('dblclick', () => void toggleFullscreen());

// Overlay / control actions
centerPlay.addEventListener('click', togglePlay);
btnPlay.addEventListener('click', togglePlay);
btnBack.addEventListener('click', () => seekBy(-5));
btnForward.addEventListener('click', () => seekBy(5));
btnPrev.addEventListener('click', () => {
  const entry = playlist.prev();
  if (entry) void playEntry(entry);
});
btnNext.addEventListener('click', () => {
  const entry = playlist.next();
  if (entry) void playEntry(entry);
});
btnMute.addEventListener('click', toggleMute);
btnFullscreen.addEventListener('click', () => void toggleFullscreen());
btnPip.addEventListener('click', () => void togglePip());
openFilesBtn.addEventListener('click', () => void openFilePicker());
emptyOpen.addEventListener('click', () => void openFilePicker());

seekEl.addEventListener('pointerdown', () => {
  draggingSeek = true;
});
seekEl.addEventListener('input', () => {
  draggingSeek = true;
  const fraction = Number(seekEl.value) / 1000;
  const duration = currentDuration();
  seekEl.style.setProperty('--played', `${(fraction * 100).toFixed(2)}%`);
  if (Number.isFinite(duration) && duration > 0) {
    timeCurrent.textContent = formatTime(fraction * duration);
    video.currentTime = fraction * duration;
  }
});
seekEl.addEventListener('change', () => {
  draggingSeek = false;
  updateTimeUi();
});
window.addEventListener('pointerup', () => {
  if (!draggingSeek) return;
  draggingSeek = false;
  updateTimeUi();
});

volumeEl.addEventListener('input', () => setVolume(Number(volumeEl.value)));
speedEl.addEventListener('change', () => {
  const rate = Number(speedEl.value);
  if (Number.isFinite(rate) && rate > 0) video.playbackRate = rate;
});

// UI auto-hide: any pointer/keyboard activity brings the whole player chrome back.
window.addEventListener('pointermove', () => {
  if (playlist.active) showControls();
});
window.addEventListener('pointerdown', () => {
  if (playlist.active) showControls();
});
videoShell.addEventListener('pointerleave', scheduleHide);
videoShell.addEventListener('focusin', showControls);
videoShell.addEventListener('focusout', scheduleHide);

// Drag & drop
window.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  dropOverlay.hidden = false;
});
window.addEventListener('dragleave', (event) => {
  if (event.relatedTarget === null) dropOverlay.hidden = true;
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  dropOverlay.hidden = true;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length > 0) addOpenedFiles(files);
});

// Keyboard shortcuts
window.addEventListener('keydown', (event) => {
  if (playlist.items.length > 0) showControls();
  if (event.defaultPrevented) return;
  const action = shortcutAction(event as unknown as Parameters<typeof shortcutAction>[0]);
  if (!action) return;
  if (playlist.items.length === 0) return;
  event.preventDefault();
  showControls();
  switch (action.type) {
    case 'toggle':
      togglePlay();
      break;
    case 'seek':
      seekBy(action.delta);
      break;
    case 'seek-percent': {
      const duration = currentDuration();
      if (Number.isFinite(duration) && duration > 0) {
        video.currentTime = clamp(action.fraction * duration, 0, duration);
        updateTimeUi();
      }
      break;
    }
    case 'volume':
      adjustVolume(action.delta);
      break;
    case 'mute':
      toggleMute();
      break;
    case 'fullscreen':
      void toggleFullscreen();
      break;
    case 'pip':
      void togglePip();
      break;
    case 'next': {
      const entry = playlist.next();
      if (entry) void playEntry(entry);
      break;
    }
    case 'prev': {
      const entry = playlist.prev();
      if (entry) void playEntry(entry);
      break;
    }
  }
});

document.addEventListener('fullscreenchange', () => {
  const active = document.fullscreenElement === videoShell;
  btnFullscreen.title = active ? 'Выйти из полноэкранного режима (F)' : 'Во весь экран (F)';
  btnFullscreen.setAttribute(
    'aria-label',
    active ? 'Выйти из полноэкранного режима' : 'Во весь экран',
  );
});
video.addEventListener('enterpictureinpicture', () => {
  btnPip.title = 'Выйти из картинки в картинке (I)';
});
video.addEventListener('leavepictureinpicture', () => {
  btnPip.title = 'Картинка в картинке (I)';
});

window.addEventListener('beforeunload', () => {
  for (const id of [...states.keys()]) discardEntry(id);
});

// Initial state
video.volume = 1;
video.muted = false;
updateVolumeUi();
renderPlaylist();
resetEmpty();
