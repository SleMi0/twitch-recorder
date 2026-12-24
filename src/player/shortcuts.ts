export interface ShortcutKeyEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target?: { tagName?: string; type?: string; isContentEditable?: boolean } | null;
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

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'email',
  'password',
  'url',
  'tel',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
]);

function isTextEntryTarget(target: ShortcutKeyEvent['target']): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName?.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = target.type?.toLowerCase() ?? '';
    return TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

function actionForLetter(letter: string): ShortcutAction | null {
  switch (letter) {
    case 'k':
      return { type: 'toggle' };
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

function actionForKey(key: string): ShortcutAction | null {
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
  // Non-Latin letters from other layouts fall through to the physical key code.
  if (/^[a-z]$/i.test(key)) return actionForLetter(key.toLowerCase());
  return null;
}

function actionForCode(code: string): ShortcutAction | null {
  if (code === 'Space') return { type: 'toggle' };
  if (/^Key[A-Z]$/.test(code)) return actionForLetter(code.slice(3).toLowerCase());
  if (/^Digit[0-9]$/.test(code)) return { type: 'seek-percent', fraction: Number(code.slice(5)) / 10 };
  return null;
}

export function shortcutAction(event: ShortcutKeyEvent): ShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (isTextEntryTarget(event.target)) return null;
  const byKey = actionForKey(event.key);
  if (byKey) return byKey;
  return event.code ? actionForCode(event.code) : null;
}
