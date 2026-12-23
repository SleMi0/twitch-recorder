export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
}

export type ShortcutAction =
  | { type: 'toggle' }
  | { type: 'seek'; delta: number }
  | { type: 'seek-percent'; fraction: number }
  | { type: 'volume'; delta: number }
  | { type: 'mute' }
  | { type: 'fullscreen' }
  | { type: 'pip' }
  | { type: 'next' }
  | { type: 'prev' };

export function shortcutAction(event: ShortcutKeyEvent): ShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const tag = event.target?.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || event.target?.isContentEditable) {
    return null;
  }
  const key = event.key;
  if (key === ' ' || key === 'Spacebar' || key.toLowerCase() === 'k') return { type: 'toggle' };
  switch (key) {
    case 'ArrowLeft':
      return { type: 'seek', delta: -5 };
    case 'ArrowRight':
      return { type: 'seek', delta: 5 };
    case 'ArrowUp':
      return { type: 'volume', delta: 0.05 };
    case 'ArrowDown':
      return { type: 'volume', delta: -0.05 };
    default:
      break;
  }
  if (/^[0-9]$/.test(key)) return { type: 'seek-percent', fraction: Number(key) / 10 };
  switch (key.toLowerCase()) {
    case 'j':
      return { type: 'seek', delta: -10 };
    case 'l':
      return { type: 'seek', delta: 10 };
    case 'm':
      return { type: 'mute' };
    case 'f':
      return { type: 'fullscreen' };
    case 'i':
      return { type: 'pip' };
    case 'n':
      return { type: 'next' };
    case 'p':
      return { type: 'prev' };
    default:
      return null;
  }
}
