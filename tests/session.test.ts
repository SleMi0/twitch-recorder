import { describe, expect, it } from 'vitest';
import { canStart, IDLE_SESSION, sessionReducer, type SessionState } from '../src/shared/session';

const start = { type: 'START', sessionId: 's1', tabId: 7, channel: 'shroud', startedAt: 1000 } as const;
const recording = (): SessionState => sessionReducer(sessionReducer(IDLE_SESSION, start), { type: 'REC_STARTED' });

describe('sessionReducer', () => {
  it('happy path: idle -> starting -> recording -> stopping -> saving -> saved', () => {
    const s0 = sessionReducer(IDLE_SESSION, start);
    expect(s0).toMatchObject({ status: 'starting', sessionId: 's1', channel: 'shroud' });
    const s1 = sessionReducer(s0, { type: 'REC_STARTED' });
    const s2 = sessionReducer(s1, { type: 'STOP' });
    expect(s2.status).toBe('stopping');
    const s3 = sessionReducer(s2, { type: 'SAVE_READY', blobUrl: 'blob:x', filename: 'twitch/shroud-20261222-090507.webm' });
    expect(s3).toMatchObject({ status: 'saving', blobUrl: 'blob:x', filename: 'twitch/shroud-20261222-090507.webm' });
    const s4 = sessionReducer(s3, { type: 'SAVE_DONE' });
    expect(s4).toEqual({
      status: 'saved', sessionId: 's1', tabId: 7, channel: 'shroud', startedAt: 1000,
      filename: 'twitch/shroud-20261222-090507.webm',
    });
    expect(canStart(s4)).toBe(true);
  });

  it('rejects START while busy and keeps the same object', () => {
    const rec = recording();
    expect(sessionReducer(rec, start)).toBe(rec);
    expect(canStart(rec)).toBe(false);
  });

  it('track ended finalizes from recording and returns to idle from starting', () => {
    expect(sessionReducer(recording(), { type: 'TRACK_ENDED' }).status).toBe('stopping');
    expect(sessionReducer(sessionReducer(IDLE_SESSION, start), { type: 'TRACK_ENDED' }).status).toBe('idle');
  });

  it('failed save keeps filename, drops blobUrl and supports RETRY and DISCARD', () => {
    let s = recording();
    s = sessionReducer(s, { type: 'TRACK_ENDED' });
    s = sessionReducer(s, { type: 'SAVE_READY', blobUrl: 'blob:x', filename: 'twitch/a-1.webm' });
    s = sessionReducer(s, { type: 'SAVE_FAILED', error: 'disk full' });
    expect(s).toMatchObject({ status: 'save_failed', filename: 'twitch/a-1.webm', error: 'disk full' });
    expect(s.blobUrl).toBeUndefined();
    expect(sessionReducer(s, { type: 'RETRY' })).toMatchObject({ status: 'saving' });
    expect(sessionReducer(s, { type: 'DISCARD' })).toEqual(IDLE_SESSION);
  });

  it('START_FAILED from starting returns to idle with error', () => {
    const s = sessionReducer(sessionReducer(IDLE_SESSION, start), { type: 'START_FAILED', error: 'no stream' });
    expect(s).toMatchObject({ status: 'idle', error: 'no stream' });
  });

  it('ERROR returns every active non-retryable state to idle with an error', () => {
    const states: SessionState[] = [
      sessionReducer(IDLE_SESSION, start),
      recording(),
      sessionReducer(recording(), { type: 'STOP' }),
      sessionReducer(sessionReducer(recording(), { type: 'STOP' }), { type: 'SAVE_READY', blobUrl: 'blob:x', filename: 'twitch/a.webm' }),
    ];
    for (const state of states) {
      const next = sessionReducer(state, { type: 'ERROR', error: 'recorder failed' });
      expect(next).toEqual({ status: 'idle', error: 'recorder failed' });
      expect(canStart(next)).toBe(true);
    }
    const idle = { status: 'idle' as const, error: 'previous' };
    expect(sessionReducer(idle, { type: 'ERROR', error: 'x' })).toBe(idle);
  });
});
