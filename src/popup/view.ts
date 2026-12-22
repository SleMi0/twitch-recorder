import type { SessionState } from '../shared/session';

export type PopupAction = 'start' | 'stop' | 'retry' | 'discard' | null;

export interface PopupView {
  message: string;
  timer: boolean;
  actions: PopupAction[];
}

export function popupView(state: SessionState, channel: string | null): PopupView {
  const startActions: PopupAction[] = channel ? ['start'] : [];

  switch (state.status) {
    case 'idle': {
      const message = state.error
        ? state.error
        : channel
          ? `Готов к записи канала ${channel}`
          : 'Откройте live-канал Twitch';
      return { message, timer: false, actions: startActions };
    }
    case 'starting':
      return { message: 'Запуск…', timer: false, actions: [] };
    case 'recording': {
      const name = state.channel ?? channel ?? '';
      const message = name ? `${name} — идёт запись` : 'Идёт запись';
      return { message, timer: true, actions: ['stop'] };
    }
    case 'stopping':
    case 'saving':
      return { message: 'Сохранение…', timer: false, actions: [] };
    case 'saved':
      return {
        message: state.filename ? `Сохранено: ${state.filename}` : 'Сохранено',
        timer: false,
        actions: startActions,
      };
    case 'save_failed':
      return {
        message: `Ошибка сохранения: ${state.error ?? 'неизвестная ошибка'}`,
        timer: false,
        actions: ['retry', 'discard'],
      };
    default:
      return { message: '', timer: false, actions: [] };
  }
}
