const RESERVED_PATHS = new Set([
  'directory', 'videos', 'settings', 'downloads', 'search', 'p', 'turbo',
  'subscriptions', 'inventory', 'wallet', 'jobs', 'moderator', 'popout',
]);

export type ChannelLiveness = 'live' | 'offline' | 'unknown';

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

/**
 * Formats a recording duration for use in a filename: `15s`, `1m05s`,
 * `2h03m04s`. Returns null when the duration is missing or invalid.
 */
export function formatRecordingDuration(durationMs: number): string | null {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;
  const totalSeconds = Math.round(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h${pad2(minutes)}m${pad2(seconds)}s`;
  if (minutes > 0) return `${minutes}m${pad2(seconds)}s`;
  return `${seconds}s`;
}

export function buildDownloadFilename(
  channel: string,
  startedAt: number,
  durationMs?: number,
): string {
  const d = new Date(startedAt);
  const y = d.getFullYear();
  const mo = pad2(d.getMonth() + 1);
  const da = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mi = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  const duration = durationMs === undefined ? null : formatRecordingDuration(durationMs);
  const suffix = duration ? `-${duration}` : '';
  // Chrome ignores chrome.downloads filename for blob URLs and saves the blob
  // UUID; the offscreen document triggers an anchor download instead, which
  // keeps this exact name (a path separator would be replaced with "_").
  return `${channel}-${y}${mo}${da}-${hh}${mi}${ss}${suffix}.webm`;
}
