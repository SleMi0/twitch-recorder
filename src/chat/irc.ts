import type { ChatBadge, ChatMessage, ChatPart } from '../shared/types';
import type { BadgeResolver } from './twitchBadges';

const EMOTE_BASE = 'https://static-cdn.jtvnw.net/emoticons/v2';

export function emoteUrl(id: string): string {
  return `${EMOTE_BASE}/${encodeURIComponent(id)}/default/dark/1.0`;
}

export function unescapeIrcTag(value: string): string {
  const map: Record<string, string> = { s: ' ', n: '\n', ':': ';', r: '\r', '\\': '\\' };
  return value.replace(/\\([sn:r\\])/g, (_, c: string) => map[c] ?? c);
}

export type IrcEvent =
  | { type: 'message'; message: ChatMessage }
  | { type: 'ping'; token: string }
  | { type: 'other' };

export function buildPartsFromEmotes(text: string, emotesTag: string): ChatPart[] {
  if (!emotesTag) return text ? [{ type: 'text', text }] : [];
  const chars = Array.from(text);
  interface Range { start: number; end: number; id: string; }
  const ranges: Range[] = [];
  for (const group of emotesTag.split('/')) {
    const [id, spans] = group.split(':');
    if (!id || !spans) continue;
    for (const span of spans.split(',')) {
      const [s, e] = span.split('-').map(Number);
      if (Number.isInteger(s) && Number.isInteger(e) && e >= s) ranges.push({ start: s, end: e, id });
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  const parts: ChatPart[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor || range.end >= chars.length) continue;
    if (range.start > cursor) parts.push({ type: 'text', text: chars.slice(cursor, range.start).join('') });
    const alt = chars.slice(range.start, range.end + 1).join('');
    parts.push({ type: 'emote', alt, src: emoteUrl(range.id) });
    cursor = range.end + 1;
  }
  if (cursor < chars.length) parts.push({ type: 'text', text: chars.slice(cursor).join('') });
  return parts;
}

export type EmoteResolver = (name: string) => string | null;

/** Splits remaining text by whitespace and replaces words known to a third-party emote provider (7TV). */
export function applyThirdPartyEmotes(parts: ChatPart[], resolveEmote?: EmoteResolver): ChatPart[] {
  if (!resolveEmote) return parts;
  const out: ChatPart[] = [];
  for (const part of parts) {
    if (part.type !== 'text') {
      out.push(part);
      continue;
    }
    let textBuffer = '';
    const flushText = () => {
      if (textBuffer) {
        out.push({ type: 'text', text: textBuffer });
        textBuffer = '';
      }
    };
    for (const token of part.text.split(/(\s+)/)) {
      if (!token) continue;
      if (/^\s+$/.test(token)) {
        textBuffer += token;
        continue;
      }
      const url = resolveEmote(token);
      if (url) {
        flushText();
        out.push({ type: 'emote', alt: token, src: url });
      } else {
        textBuffer += token;
      }
    }
    flushText();
  }
  return out;
}

export function parseIrcLine(
  line: string,
  ts: number,
  nextId: () => string,
  resolveEmote?: EmoteResolver,
  resolveBadge?: BadgeResolver,
): IrcEvent {
  let rest = line.replace(/\r?\n$/, '');
  const tags: Record<string, string> = {};

  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    if (sp < 0) return { type: 'other' };
    for (const part of rest.slice(1, sp).split(';')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      if (eq < 0) tags[part] = '';
      else tags[part.slice(0, eq)] = unescapeIrcTag(part.slice(eq + 1));
    }
    rest = rest.slice(sp + 1);
  }

  let nick = '';
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    if (sp < 0) return { type: 'other' };
    nick = rest.slice(1, sp).split('!')[0];
    rest = rest.slice(sp + 1);
  }

  if (rest.startsWith('PING')) {
    return { type: 'ping', token: rest.slice(4).trim().replace(/^:/, '') };
  }

  const match = rest.match(/^PRIVMSG\s+#\S+\s+:(.*)$/s);
  if (!match) return { type: 'other' };
  let text = match[1];
  // /me messages arrive wrapped in CTCP ACTION control chars; strip them so
  // whitespace-token emote matching works for the first/last word too.
  const action = text.match(/^\u0001ACTION ([\s\S]*)\u0001$/);
  if (action) text = action[1];
  const parts = applyThirdPartyEmotes(buildPartsFromEmotes(text, tags.emotes ?? ''), resolveEmote);
  if (parts.length === 0) return { type: 'other' };

  const author = tags['display-name'] || nick || 'unknown';
  const color = tags.color ? `#${tags.color.replace(/^#/, '')}` : '#ffffff';
  const badges: ChatBadge[] = [];
  if (resolveBadge && tags.badges) {
    for (const pair of tags.badges.split(',')) {
      const [setId, version = ''] = pair.split('/');
      if (!setId) continue;
      const badge = resolveBadge(setId, version);
      if (badge) badges.push(badge);
    }
  }
  const userId = tags['user-id'] || undefined;
  const firstMessage = tags['first-msg'] === '1';
  const sentAtRaw = Number(tags['tmi-sent-ts']);
  const sentAt = Number.isFinite(sentAtRaw) && sentAtRaw > 0 ? sentAtRaw : undefined;
  return {
    type: 'message',
    message: {
      id: nextId(),
      ts,
      author,
      color,
      parts,
      ...(badges.length ? { badges } : {}),
      ...(firstMessage ? { firstMessage: true } : {}),
      ...(userId ? { userId } : {}),
      ...(sentAt !== undefined ? { sentAt } : {}),
    },
  };
}

export interface IrcSocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose?: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface IrcReconnectOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
}

/** Anonymous read-only Twitch chat over IRC WebSocket (used in tabless HLS mode). */
export class IrcChatClient {
  private socket: IrcSocketLike | null = null;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly random: () => number;

  constructor(
    private readonly channel: string,
    private readonly onMessage: (message: ChatMessage) => void,
    private readonly socketFactory: (url: string) => IrcSocketLike = (url) => new WebSocket(url) as unknown as IrcSocketLike,
    private readonly resolveEmote?: EmoteResolver,
    private readonly resolveBadge?: BadgeResolver,
    options: IrcReconnectOptions = {},
  ) {
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.random = options.random ?? Math.random;
  }

  connect(): void {
    if (this.socket || this.reconnectTimer !== null) return;
    this.closed = false;
    this.open();
  }

  private open(): void {
    if (this.closed) return;
    const socket = this.socketFactory('wss://irc-ws.chat.twitch.tv:443');
    this.socket = socket;
    socket.onopen = () => {
      if (this.closed || this.socket !== socket) return;
      this.reconnectAttempt = 0;
      const nick = `justinfan${10000 + Math.floor(Math.random() * 80000)}`;
      socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      socket.send('PASS SCHMOOPIIE');
      socket.send(`NICK ${nick}`);
      socket.send(`JOIN #${this.channel}`);
    };
    socket.onmessage = (event) => {
      if (this.closed || this.socket !== socket) return;
      for (const line of String(event.data).split(/\r?\n/)) {
        if (!line) continue;
        if (/^(?::tmi\.twitch\.tv\s+)?RECONNECT\b/i.test(line)) {
          this.handleDisconnect(socket);
          return;
        }
        const ev = parseIrcLine(line, Date.now(), () => crypto.randomUUID(), this.resolveEmote, this.resolveBadge);
        if (ev.type === 'ping') {
          try {
            socket.send(`PONG :${ev.token}`);
          } catch {
            // ignore
          }
        } else if (ev.type === 'message') {
          this.onMessage(ev.message);
        }
      }
    };
    socket.onerror = () => {
      if (this.socket === socket) this.handleDisconnect(socket);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.handleDisconnect(socket);
    };
  }

  private handleDisconnect(socket: IrcSocketLike): void {
    if (this.closed || this.socket !== socket) return;
    this.socket = null;
    try {
      socket.close();
    } catch {
      // ignore
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const exponential = Math.min(
      this.maxDelayMs,
      this.baseDelayMs * 2 ** Math.min(this.reconnectAttempt, 10),
    );
    const delay = Math.round(exponential * (0.75 + 0.5 * this.random()));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) this.open();
    }, delay);
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // ignore
      }
    }
  }
}
