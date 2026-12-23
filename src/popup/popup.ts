import { channelFromUrl } from '../shared/channel';
import type { BackgroundRequest, GetStateResponse, OkResponse } from '../shared/messages';
import type { RecordingQuality } from '../recorder/quality';
import { isRecordingQuality } from '../recorder/quality';
import { isChatPlacementMode, type ChatPlacementMode } from '../overlay/placement';
import { IDLE_SESSION, type SessionState } from '../shared/session';
import { popupView, type PopupAction, type PopupView } from './view';

type ActionName = Exclude<PopupAction, null> | 'start-hls';

const statusEl = document.getElementById('status');
const timerEl = document.getElementById('timer');
const actionsEl = document.getElementById('actions');
const hlsChannelEl = document.getElementById('hls-channel') as HTMLInputElement | null;
const qualityEl = document.getElementById('quality') as HTMLSelectElement | null;
const chatPlacementEl = document.getElementById('chat-placement') as HTMLSelectElement | null;
const openPlayerBtn = document.getElementById('open-player') as HTMLButtonElement | null;

if (!statusEl || !timerEl || !actionsEl) {
  throw new Error('Popup markup is incomplete');
}

const statusNode: HTMLElement = statusEl;
const timerNode: HTMLElement = timerEl;
const actionsNode: HTMLElement = actionsEl;

let activeTab: chrome.tabs.Tab | null = null;
let channel: string | null = null;
let latestState: SessionState = IDLE_SESSION;
let notice: string | null = null;
let busy = false;
let quality: RecordingQuality = 'high';
let chatPlacement: ChatPlacementMode = 'auto';

function currentQuality(): RecordingQuality {
  const value = qualityEl?.value;
  return isRecordingQuality(value) ? value : 'high';
}

function currentChatPlacement(): ChatPlacementMode {
  const value = chatPlacementEl?.value;
  return isChatPlacementMode(value) ? value : 'auto';
}

function sendToBackground<T>(message: BackgroundRequest): Promise<T | undefined> {
  return chrome.runtime.sendMessage(message).catch(() => undefined) as Promise<T | undefined>;
}

function formatElapsed(startedAt: number): string {
  const total = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function renderActions(actions: PopupAction[], state: SessionState): void {
  const canStartTabless = state.status === 'idle' || state.status === 'saved';
  actionsNode.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
    const action = btn.dataset.action as ActionName;
    if (action === 'start-hls') {
      btn.hidden = !canStartTabless;
      btn.disabled = busy;
      return;
    }
    btn.hidden = !actions.includes(action);
    btn.disabled = busy;
  });
}

function render(): void {
  let state = latestState;
  if (notice && (state.status === 'idle' || state.status === 'saved')) {
    state = { ...state, error: notice };
  }
  const view: PopupView = popupView(state, channel);
  document.body.dataset.state = state.status;
  statusNode.textContent = view.message;

  if (view.timer && state.startedAt !== undefined) {
    timerNode.textContent = formatElapsed(state.startedAt);
    timerNode.hidden = false;
  } else {
    timerNode.textContent = '';
    timerNode.hidden = true;
  }

  renderActions(view.actions, state);
}

async function refresh(): Promise<void> {
  const res = await sendToBackground<GetStateResponse>({ target: 'background', type: 'GET_STATE' });
  if (res?.state) {
    latestState = res.state;
    if (latestState.status !== 'idle' && latestState.status !== 'saved') {
      notice = null;
    }
  }
  render();
}

async function runAction(action: ActionName): Promise<void> {
  if (action === 'start') {
    if (!activeTab?.id || !channel) return;
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: activeTab.id });
      const res = await sendToBackground<OkResponse>({
        target: 'background',
        type: 'START',
        streamId,
        tabId: activeTab.id,
        channel,
        quality: currentQuality(),
        chatPlacement: currentChatPlacement(),
      });
      if (!res?.ok) notice = res?.error ?? 'Не удалось запустить запись';
    } catch (err) {
      notice = err instanceof Error ? err.message : String(err);
    }
    return;
  }

  if (action === 'start-hls') {
    const raw = (hlsChannelEl?.value ?? '').trim().toLowerCase();
    const targetChannel = channelFromUrl(`https://www.twitch.tv/${raw}`);
    if (!targetChannel) {
      notice = 'Укажите имя канала Twitch (латиница, цифры, _)';
      return;
    }
    const res = await sendToBackground<OkResponse>({
      target: 'background',
      type: 'START_HLS',
      channel: targetChannel,
      quality: currentQuality(),
      chatPlacement: currentChatPlacement(),
    });
    if (!res?.ok) notice = res?.error ?? 'Не удалось запустить запись без вкладки';
    return;
  }

  if (action === 'stop') {
    const res = await sendToBackground<OkResponse>({ target: 'background', type: 'STOP' });
    if (!res?.ok) notice = 'Запись уже останавливается';
    return;
  }

  if (action === 'retry') {
    const res = await sendToBackground<OkResponse>({ target: 'background', type: 'RETRY_SAVE' });
    if (!res?.ok) notice = res?.error ?? 'Не удалось повторить сохранение';
    return;
  }

  if (action === 'discard') {
    await sendToBackground<OkResponse>({ target: 'background', type: 'DISCARD' });
  }
}

openPlayerBtn?.addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('player.html') });
});

actionsNode.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null;
  const button = target?.closest<HTMLButtonElement>('button[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action as ActionName;
  if (busy) return;
  busy = true;
  notice = null;
  render();
  void runAction(action).finally(() => {
    busy = false;
    void refresh();
  });
});

async function init(): Promise<void> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  activeTab = tabs[0] ?? null;
  channel = channelFromUrl(activeTab?.url);
  if (channel && hlsChannelEl && !hlsChannelEl.value) hlsChannelEl.value = channel;
  const saved = await chrome.storage.local.get(['quality', 'chatPlacement']).catch(() => ({}) as Record<string, unknown>);
  const storedQuality = saved ? (saved as { quality?: unknown }).quality : undefined;
  if (isRecordingQuality(storedQuality)) quality = storedQuality;
  if (qualityEl) qualityEl.value = quality;
  const storedPlacement = saved ? (saved as { chatPlacement?: unknown }).chatPlacement : undefined;
  if (isChatPlacementMode(storedPlacement)) chatPlacement = storedPlacement;
  if (chatPlacementEl) chatPlacementEl.value = chatPlacement;
  qualityEl?.addEventListener('change', () => {
    quality = currentQuality();
    void chrome.storage.local.set({ quality }).catch(() => {});
  });
  chatPlacementEl?.addEventListener('change', () => {
    chatPlacement = currentChatPlacement();
    void chrome.storage.local.set({ chatPlacement }).catch(() => {});
  });
  await refresh();
  setInterval(() => {
    void refresh();
  }, 500);
  setInterval(render, 250);
}

void init();
