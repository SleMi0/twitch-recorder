import { describe, expect, it } from 'vitest';
import { IDLE_HIDE_MS, shouldAutoHidePlayerUi } from '../src/player/idle';

describe('player idle hiding', () => {
  it('hides the player interface after 7 seconds of inactivity', () => {
    expect(IDLE_HIDE_MS).toBe(7000);
  });

  it('auto-hides only while playing a non-empty player', () => {
    expect(shouldAutoHidePlayerUi({ playing: true, empty: false, hasSource: true })).toBe(true);
    expect(shouldAutoHidePlayerUi({ playing: false, empty: false, hasSource: true })).toBe(false);
    expect(shouldAutoHidePlayerUi({ playing: true, empty: true, hasSource: false })).toBe(false);
    expect(shouldAutoHidePlayerUi({ playing: true, empty: false, hasSource: false })).toBe(false);
  });
});
