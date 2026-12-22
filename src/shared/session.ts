export type SessionStatus =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'stopping'
  | 'saving'
  | 'saved'
  | 'save_failed';

export interface SessionState {
  status: SessionStatus;
  sessionId?: string;
  tabId?: number;
  channel?: string;
  startedAt?: number;
  blobUrl?: string;
  filename?: string;
  error?: string;
}

export type SessionEvent =
  | { type: 'START'; sessionId: string; tabId?: number; channel: string; startedAt: number }
  | { type: 'START_FAILED'; error?: string }
  | { type: 'REC_STARTED' }
  | { type: 'STOP' }
  | { type: 'TRACK_ENDED' }
  | { type: 'SAVE_READY'; blobUrl: string; filename: string }
  | { type: 'SAVE_DONE' }
  | { type: 'SAVE_FAILED'; error?: string }
  | { type: 'ERROR'; error: string }
  | { type: 'RETRY' }
  | { type: 'DISCARD' };

export const IDLE_SESSION: SessionState = { status: 'idle' };

export function canStart(state: SessionState): boolean {
  return state.status === 'idle' || state.status === 'saved';
}

export function sessionReducer(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case 'START': {
      if (!canStart(state)) return state;
      return {
        status: 'starting',
        sessionId: event.sessionId,
        ...(event.tabId !== undefined ? { tabId: event.tabId } : {}),
        channel: event.channel,
        startedAt: event.startedAt,
      };
    }
    case 'START_FAILED': {
      if (state.status !== 'starting') return state;
      return event.error ? { status: 'idle', error: event.error } : IDLE_SESSION;
    }
    case 'REC_STARTED': {
      if (state.status !== 'starting') return state;
      return { ...state, status: 'recording' };
    }
    case 'STOP': {
      if (state.status !== 'recording') return state;
      return { ...state, status: 'stopping' };
    }
    case 'TRACK_ENDED': {
      if (state.status === 'recording') return { ...state, status: 'stopping' };
      if (state.status === 'starting') return IDLE_SESSION;
      return state;
    }
    case 'SAVE_READY': {
      if (state.status !== 'stopping' && state.status !== 'saving' && state.status !== 'recording') {
        return state;
      }
      const next: SessionState = {
        ...state,
        status: 'saving',
        blobUrl: event.blobUrl,
        filename: event.filename,
      };
      delete next.error;
      return next;
    }
    case 'SAVE_FAILED': {
      if (state.status !== 'stopping' && state.status !== 'saving') return state;
      const next: SessionState = { ...state, status: 'save_failed' };
      delete next.blobUrl;
      if (event.error !== undefined) next.error = event.error;
      return next;
    }
    case 'SAVE_DONE': {
      if (state.status !== 'saving') return state;
      const next: SessionState = { ...state, status: 'saved' };
      delete next.blobUrl;
      delete next.error;
      return next;
    }
    case 'ERROR': {
      if (
        state.status === 'starting' ||
        state.status === 'recording' ||
        state.status === 'stopping' ||
        state.status === 'saving'
      ) {
        return { status: 'idle', error: event.error };
      }
      return state;
    }
    case 'RETRY': {
      if (state.status !== 'save_failed') return state;
      const next: SessionState = { ...state, status: 'saving' };
      delete next.error;
      return next;
    }
    case 'DISCARD': {
      if (state.status !== 'save_failed') return state;
      return IDLE_SESSION;
    }
    default:
      return state;
  }
}
