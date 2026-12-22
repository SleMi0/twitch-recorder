import { describe, expect, it } from 'vitest';
import { popupView } from '../src/popup/view';
import { IDLE_SESSION, type SessionState } from '../src/shared/session';

describe('popupView', () => {
  it('idle depends on channel and shows last error', () => {
    expect(popupView(IDLE_SESSION, 'shroud')).toMatchObject({ actions: ['start'] });
    expect(popupView(IDLE_SESSION, null)).toMatchObject({ actions: [] });
    expect(popupView({ ...IDLE_SESSION, error: 'boom' }, 'shroud').message).toBe('boom');
  });
  it('recording shows timer and stop', () => {
    const s: SessionState = { status: 'recording', sessionId: 's', tabId: 1, channel: 'shroud', startedAt: 1 };
    expect(popupView(s, 'shroud')).toMatchObject({ timer: true, actions: ['stop'] });
  });
  it('saved allows a new start and save_failed offers retry and discard', () => {
    expect(popupView({ status: 'saved', filename: 'twitch/a.webm' }, 'shroud').actions).toEqual(['start']);
    expect(popupView({ status: 'save_failed', filename: 'twitch/a.webm', error: 'disk' }, 'shroud').actions)
      .toEqual(['retry', 'discard']);
  });
  it('starting/stopping/saving expose no actions', () => {
    for (const status of ['starting', 'stopping', 'saving'] as const) {
      expect(popupView({ status }, 'shroud').actions).toEqual([]);
    }
  });
});
