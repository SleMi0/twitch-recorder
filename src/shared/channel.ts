const RESERVED_PATHS = new Set([
  'directory', 'videos', 'settings', 'downloads', 'search', 'p', 'turbo',
  'subscriptions', 'inventory', 'wallet', 'jobs', 'moderator', 'popout',
]);

const CHANNEL_RE = /^[a-z0-9_]{1,25}$/;

export function channelFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname !== 'www.twitch.tv' && parsed.hostname !== 'twitch.tv') return null;

  const segments = parsed.pathname.split('/').filter(Boolean).map((s) => s.toLowerCase());
  const candidate = segments[0] === 'popout' ? segments[1] : segments[0];
  if (!candidate || RESERVED_PATHS.has(candidate) || !CHANNEL_RE.test(candidate)) return null;
  return candidate;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function buildDownloadFilename(channel: string, startedAt: number): string {
  const d = new Date(startedAt);
  const y = d.getFullYear();
  const mo = pad2(d.getMonth() + 1);
  const da = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mi = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  return `twitch/${channel}-${y}${mo}${da}-${hh}${mi}${ss}.webm`;
}
