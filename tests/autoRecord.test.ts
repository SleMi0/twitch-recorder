import { describe, expect, it } from 'vitest';
import {
  decideAutoRecord,
  DEFAULT_AUTO_RECORD_CONFIG,
  normalizeAutoRecordChannel,
  parseAutoRecordConfig,
  parseAutoRecordRuntime,
  type AutoRecordConfig,
} from '../src/watcher/autoRecord';

const enabledConfig: AutoRecordConfig = { enabled: true, channel: 'shroud' };
const idle = (channel?: string) => ({ status: 'idle' as const, channel });

describe('normalizeAutoRecordChannel', () => {
  it('normalizes valid Twitch channel names and rejects invalid ones', () => {
    expect(normalizeAutoRecordChannel(' Shroud ')).toBe('shroud');
    expect(normalizeAutoRecordChannel('bad name!')).toBeNull();
    expect(normalizeAutoRecordChannel('settings')).toBeNull();
    expect(normalizeAutoRecordChannel('')).toBeNull();
  });
});

describe('parseAutoRecordConfig', () => {
  it('normalizes the stored channel and requires it when enabled', () => {
    expect(parseAutoRecordConfig({ enabled: true, channel: ' Shroud ' })).toEqual({
      enabled: true,
      channel: 'shroud',
    });
    expect(parseAutoRecordConfig({ enabled: true, channel: 'bad name!' })).toEqual({
      enabled: false,
      channel: '',
    });
    expect(parseAutoRecordConfig({ enabled: false, channel: 'shroud' })).toEqual({
      enabled: false,
      channel: 'shroud',
    });
  });

  it('falls back to defaults for non-object values', () => {
    expect(parseAutoRecordConfig(null)).toEqual(DEFAULT_AUTO_RECORD_CONFIG);
    expect(parseAutoRecordConfig('x')).toEqual(DEFAULT_AUTO_RECORD_CONFIG);
  });
});

describe('parseAutoRecordRuntime', () => {
  it('keeps valid runtime fields and drops invalid ones', () => {
    expect(parseAutoRecordRuntime(undefined)).toEqual({ recordedLive: false });
    expect(parseAutoRecordRuntime({})).toEqual({ recordedLive: false });
    expect(parseAutoRecordRuntime({ recordedLive: true, retryAfter: 123 })).toEqual({
      recordedLive: true,
      retryAfter: 123,
    });
    expect(parseAutoRecordRuntime({ recordedLive: 'yes', retryAfter: -5 })).toEqual({
      recordedLive: false,
    });
  });
});

describe('decideAutoRecord', () => {
  const base = {
    config: enabledConfig,
    session: idle('shroud'),
    runtime: { recordedLive: false },
    liveness: 'live' as const,
    now: 1000,
  };

  it('does nothing when auto-record is disabled or the channel is invalid', () => {
    const disabled = decideAutoRecord({
      ...base,
      config: { enabled: false, channel: 'shroud' },
    });
    expect(disabled.start).toBe(false);
    expect(disabled.runtime).toEqual({ recordedLive: false });
  });

  it('marks recordedLive while the watched channel is recording and never starts another', () => {
    for (const status of ['starting', 'recording', 'stopping', 'saving'] as const) {
      const decision = decideAutoRecord({
        ...base,
        session: { status, channel: 'shroud' },
        liveness: 'live',
      });
      expect(decision).toEqual({ start: false, runtime: { recordedLive: true } });
    }
  });

  it('does not mark recordedLive for a different channel', () => {
    const decision = decideAutoRecord({
      ...base,
      session: { status: 'recording', channel: 'other' },
    });
    expect(decision).toEqual({ start: false, runtime: { recordedLive: false } });
  });

  it('does not auto-start while save_failed is unresolved', () => {
    const runtime = { recordedLive: false };
    const decision = decideAutoRecord({
      ...base,
      session: { status: 'save_failed', channel: 'shroud' },
      runtime,
    });
    expect(decision.start).toBe(false);
    expect(decision.runtime).toEqual(runtime);
  });

  it('clears recordedLive and retryAfter once the channel is offline', () => {
    expect(
      decideAutoRecord({
        ...base,
        liveness: 'offline',
        runtime: { recordedLive: true, retryAfter: 999 },
      }),
    ).toEqual({ start: false, runtime: { recordedLive: false } });
  });

  it('keeps runtime unchanged on unknown liveness', () => {
    const runtime = { recordedLive: true };
    const decision = decideAutoRecord({ ...base, liveness: 'unknown', runtime });
    expect(decision.start).toBe(false);
    expect(decision.runtime).toEqual(runtime);
  });

  it('starts when live and not already recorded', () => {
    const saved = decideAutoRecord({
      ...base,
      session: { status: 'saved', channel: 'shroud' },
    });
    expect(saved.start).toBe(true);
    expect(decideAutoRecord(base).start).toBe(true);
  });

  it('does not duplicate while recordedLive is set', () => {
    const decision = decideAutoRecord({
      ...base,
      runtime: { recordedLive: true },
    });
    expect(decision.start).toBe(false);
    expect(decision.runtime).toEqual({ recordedLive: true });
  });

  it('honours the retry cooldown after a failed start', () => {
    const runtime = { recordedLive: false, retryAfter: 5000 };
    expect(decideAutoRecord({ ...base, runtime, now: 4999 }).start).toBe(false);
    expect(decideAutoRecord({ ...base, runtime, now: 5000 }).start).toBe(true);
  });
});
