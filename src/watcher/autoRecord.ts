import type { SessionState } from '../shared/session';
import { channelFromUrl, type ChannelLiveness } from '../shared/channel';

export const AUTO_RECORD_ALARM = 'auto-record-check';
export const AUTO_RECORD_POLL_MINUTES = 0.5;
export const AUTO_RECORD_RETRY_MS = 60_000;
export const AUTO_RECORD_STORAGE_KEY = 'autoRecord';
export const AUTO_RECORD_RUNTIME_STORAGE_KEY = 'autoRecordRuntime';

export interface AutoRecordConfig {
  enabled: boolean;
  channel: string;
}

export interface AutoRecordRuntime {
  /** A recording of the watched channel ran while live; wait for offline before starting again. */
  recordedLive: boolean;
  /** Timestamp before which auto-start must not be retried after a failure. */
  retryAfter?: number;
}

export const DEFAULT_AUTO_RECORD_CONFIG: AutoRecordConfig = { enabled: false, channel: '' };
export const DEFAULT_AUTO_RECORD_RUNTIME: AutoRecordRuntime = { recordedLive: false };

export function normalizeAutoRecordChannel(raw: string): string | null {
  return channelFromUrl(`https://www.twitch.tv/${raw.trim().toLowerCase()}`);
}

export function parseAutoRecordConfig(value: unknown): AutoRecordConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_AUTO_RECORD_CONFIG };
  const raw = value as { enabled?: unknown; channel?: unknown };
  const channel = typeof raw.channel === 'string' ? normalizeAutoRecordChannel(raw.channel) : null;
  return { enabled: raw.enabled === true && channel !== null, channel: channel ?? '' };
}

export function parseAutoRecordRuntime(value: unknown): AutoRecordRuntime {
  if (!value || typeof value !== 'object') return { ...DEFAULT_AUTO_RECORD_RUNTIME };
  const raw = value as { recordedLive?: unknown; retryAfter?: unknown };
  const runtime: AutoRecordRuntime = { recordedLive: raw.recordedLive === true };
  if (typeof raw.retryAfter === 'number' && Number.isFinite(raw.retryAfter) && raw.retryAfter > 0) {
    runtime.retryAfter = raw.retryAfter;
  }
  return runtime;
}

export interface AutoRecordDecisionInput {
  config: AutoRecordConfig;
  session: Pick<SessionState, 'status' | 'channel'>;
  runtime: AutoRecordRuntime;
  liveness: ChannelLiveness;
  now: number;
}

export interface AutoRecordDecision {
  start: boolean;
  runtime: AutoRecordRuntime;
}

const ACTIVE_STATUSES = new Set(['starting', 'recording', 'stopping', 'saving']);

export function decideAutoRecord(input: AutoRecordDecisionInput): AutoRecordDecision {
  const { config, session, runtime, liveness, now } = input;
  if (!config.enabled || !config.channel) return { start: false, runtime };

  const status = session.status;
  if (status === 'save_failed') return { start: false, runtime };
  if (ACTIVE_STATUSES.has(status)) {
    if (session.channel === config.channel && !runtime.recordedLive) {
      return { start: false, runtime: { ...runtime, recordedLive: true } };
    }
    return { start: false, runtime };
  }

  if (liveness === 'offline') {
    if (!runtime.recordedLive && runtime.retryAfter === undefined) return { start: false, runtime };
    return { start: false, runtime: { recordedLive: false } };
  }
  if (liveness !== 'live') return { start: false, runtime };
  if (runtime.recordedLive) return { start: false, runtime };
  if (runtime.retryAfter !== undefined && now < runtime.retryAfter) return { start: false, runtime };
  return { start: true, runtime };
}
