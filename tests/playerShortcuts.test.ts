import { describe, expect, it } from 'vitest';
import { shortcutAction } from '../src/player/shortcuts';

const key = (k: string, extra: Record<string, unknown> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...extra,
});

describe('shortcutAction', () => {
  it('maps playback and seek keys', () => {
    expect(shortcutAction(key(' '))).toEqual({ type: 'toggle' });
    expect(shortcutAction(key('k'))).toEqual({ type: 'toggle' });
    expect(shortcutAction(key('K'))).toEqual({ type: 'toggle' });
    expect(shortcutAction(key('ArrowLeft'))).toEqual({ type: 'seek', delta: -5 });
    expect(shortcutAction(key('ArrowRight'))).toEqual({ type: 'seek', delta: 5 });
    expect(shortcutAction(key('j'))).toEqual({ type: 'seek', delta: -10 });
    expect(shortcutAction(key('l'))).toEqual({ type: 'seek', delta: 10 });
    expect(shortcutAction(key('0'))).toEqual({ type: 'seek-percent', fraction: 0 });
    expect(shortcutAction(key('5'))).toEqual({ type: 'seek-percent', fraction: 0.5 });
    expect(shortcutAction(key('9'))).toEqual({ type: 'seek-percent', fraction: 0.9 });
  });

  it('maps volume, view, pip and playlist keys', () => {
    expect(shortcutAction(key('ArrowUp'))).toEqual({ type: 'volume', delta: 0.05 });
    expect(shortcutAction(key('ArrowDown'))).toEqual({ type: 'volume', delta: -0.05 });
    expect(shortcutAction(key('m'))).toEqual({ type: 'mute' });
    expect(shortcutAction(key('f'))).toEqual({ type: 'fullscreen' });
    expect(shortcutAction(key('i'))).toEqual({ type: 'pip' });
    expect(shortcutAction(key('n'))).toEqual({ type: 'next' });
    expect(shortcutAction(key('p'))).toEqual({ type: 'prev' });
  });

  it('ignores typing targets, modifier combos and unknown keys', () => {
    expect(shortcutAction(key(' ', { target: { tagName: 'INPUT', isContentEditable: false } }))).toBeNull();
    expect(shortcutAction(key('k', { target: { tagName: 'SELECT', isContentEditable: false } }))).toBeNull();
    expect(shortcutAction(key('k', { target: { tagName: 'DIV', isContentEditable: true } }))).toBeNull();
    expect(shortcutAction(key('k', { ctrlKey: true }))).toBeNull();
    expect(shortcutAction(key('f', { metaKey: true }))).toBeNull();
    expect(shortcutAction(key('m', { altKey: true }))).toBeNull();
    expect(shortcutAction(key('x'))).toBeNull();
    expect(shortcutAction(key('Enter'))).toBeNull();
  });
});
