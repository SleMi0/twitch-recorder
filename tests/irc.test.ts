import { describe, expect, it } from 'vitest';
import { buildPartsFromEmotes, IrcChatClient, parseIrcLine, unescapeIrcTag } from '../src/chat/irc';

describe('IRC chat parser', () => {
  it('unescapes IRC tag values', () => {
    expect(unescapeIrcTag('a\\sb\\:c\\\\d')).toBe('a b;c\\d');
  });

  it('parses PRIVMSG with tags, colour and native Twitch emotes', () => {
    const line =
      '@badge-info=;color=#FF0000;display-name=Alice\\sA;emotes=25:6-10,12-16/1902:18-20;room-id=1 ' +
      ':alice!alice@alice.tmi.twitch.tv PRIVMSG #shroud :hello Kappa Keepo LUL ok';
    let n = 0;
    const ev = parseIrcLine(line, 1234, () => `id${++n}`);
    expect(ev).toEqual({
      type: 'message',
      message: {
        id: 'id1',
        ts: 1234,
        author: 'Alice A',
        color: '#FF0000',
        parts: [
          { type: 'text', text: 'hello ' },
          { type: 'emote', alt: 'Kappa', src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' },
          { type: 'text', text: ' ' },
          { type: 'emote', alt: 'Keepo', src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' },
          { type: 'text', text: ' ' },
          { type: 'emote', alt: 'LUL', src: 'https://static-cdn.jtvnw.net/emoticons/v2/1902/default/dark/1.0' },
          { type: 'text', text: ' ok' },
        ],
      },
    });
  });

  it('handles missing tags, PING and non-chat lines', () => {
    expect(parseIrcLine('PING :tmi.twitch.tv', 1, () => 'x')).toEqual({ type: 'ping', token: 'tmi.twitch.tv' });
    expect(parseIrcLine(':tmi.twitch.tv 001 justinfan1 :Welcome', 1, () => 'x')).toEqual({ type: 'other' });
    const msg = parseIrcLine(':bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :hi there', 5, () => 'm1');
    expect(msg).toMatchObject({
      type: 'message',
      message: { id: 'm1', ts: 5, author: 'bob', color: '#ffffff', parts: [{ type: 'text', text: 'hi there' }] },
    });
  });

  it('marks a new chatter from the first-msg IRC tag', () => {
    const line =
      '@first-msg=1;display-name=Newbie;color=#00FF00 :newbie!newbie@newbie.tmi.twitch.tv PRIVMSG #shroud :привет';
    const ev = parseIrcLine(line, 77, () => 'm1');
    expect(ev.type).toBe('message');
    if (ev.type === 'message') {
      expect(ev.message.firstMessage).toBe(true);
      expect(ev.message.author).toBe('Newbie');
    }
    const returning = parseIrcLine(
      '@first-msg=0;display-name=Old :old!old@old.tmi.twitch.tv PRIVMSG #shroud :hi',
      78,
      () => 'm2',
    );
    expect(returning.type === 'message' && returning.message.firstMessage).toBeFalsy();
  });

  it('keeps text intact when the emotes tag is empty or out of range', () => {
    expect(buildPartsFromEmotes('hello :)', '')).toEqual([{ type: 'text', text: 'hello :)' }]);
    expect(buildPartsFromEmotes('hello', '25:0-99')).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('replaces 7TV emote words in IRC text while preserving surrounding text', () => {
    const resolver = (name: string) => (name === 'KEKW' ? 'https://cdn.7tv.app/emote/k1/2x.webp' : null);
    const ev = parseIrcLine(
      '@display-name=Bob;color=#00FF00 :bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :hello KEKW world',
      42,
      () => 'm1',
      resolver,
    );
    expect(ev).toEqual({
      type: 'message',
      message: {
        id: 'm1',
        ts: 42,
        author: 'Bob',
        color: '#00FF00',
        parts: [
          { type: 'text', text: 'hello ' },
          { type: 'emote', alt: 'KEKW', src: 'https://cdn.7tv.app/emote/k1/2x.webp' },
          { type: 'text', text: ' world' },
        ],
      },
    });
  });

  it('renders 7TV emotes in /me (CTCP ACTION) messages', () => {
    const resolver = (name: string) => (name === 'KEKW' ? 'https://cdn.7tv.app/emote/k1/2x.webp' : null);
    const ev = parseIrcLine(
      ':bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :\u0001ACTION waves KEKW\u0001',
      7,
      () => 'm1',
      resolver,
    );
    expect(ev).toEqual({
      type: 'message',
      message: {
        id: 'm1',
        ts: 7,
        author: 'bob',
        color: '#ffffff',
        parts: [
          { type: 'text', text: 'waves ' },
          { type: 'emote', alt: 'KEKW', src: 'https://cdn.7tv.app/emote/k1/2x.webp' },
        ],
      },
    });
  });

  it('parses user-id and Twitch badges from tags with a badge resolver', () => {
    const line =
      '@badges=moderator/1,subscriber/12,bogus/9;color=#E8FCFF;display-name=wMRnw;user-id=665637389 ' +
      ':wmrnw!wmrnw@wmrnw.tmi.twitch.tv PRIVMSG #dangerlyoha :hello';
    const ev = parseIrcLine(
      line,
      99,
      () => 'm1',
      undefined,
      (setId, version) =>
        setId === 'moderator'
          ? { alt: 'Moderator', url: 'https://cdn/mod/2' }
          : setId === 'subscriber' && version === '12'
            ? { alt: 'Sub', url: 'https://cdn/sub/1' }
            : null,
    );
    expect(ev).toMatchObject({
      type: 'message',
      message: {
        id: 'm1',
        author: 'wMRnw',
        color: '#E8FCFF',
        userId: '665637389',
        badges: [
          { alt: 'Moderator', url: 'https://cdn/mod/2' },
          { alt: 'Sub', url: 'https://cdn/sub/1' },
        ],
        parts: [{ type: 'text', text: 'hello' }],
      },
    });
  });

  it('extracts the Twitch server send time from tmi-sent-ts', () => {
    const ev = parseIrcLine(
      '@tmi-sent-ts=1798137710637;display-name=Bob :bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :hi',
      123,
      () => 'm1',
    );
    expect(ev).toMatchObject({ type: 'message', message: { sentAt: 1798137710637 } });
  });

  it('keeps native Twitch emotes untouched when a 7TV resolver is active', () => {
    const resolver = (name: string) => (name === 'Kappa' ? 'https://wrong' : null);
    const ev = parseIrcLine(
      '@emotes=25:0-4 :bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :Kappa hi',
      1,
      () => 'm1',
      resolver,
    );
    expect(ev).toMatchObject({
      type: 'message',
      message: {
        parts: [
          { type: 'emote', alt: 'Kappa', src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' },
          { type: 'text', text: ' hi' },
        ],
      },
    });
  });
});

describe('IrcChatClient', () => {
  it('joins anonymously, answers PING and forwards PRIVMSG', () => {
    const sent: string[] = [];
    let socket: any;
    const messages: any[] = [];
    const client = new IrcChatClient('shroud', (m) => messages.push(m), () => {
      socket = {
        onopen: null as any,
        onmessage: null as any,
        onerror: null,
        send: (d: string) => sent.push(d),
        close: () => {},
      };
      return socket;
    });
    client.connect();
    socket.onopen();
    expect(sent[0]).toBe('CAP REQ :twitch.tv/tags twitch.tv/commands');
    expect(sent[1]).toBe('PASS SCHMOOPIIE');
    expect(sent[2]).toMatch(/^NICK justinfan\d+$/);
    expect(sent[3]).toBe('JOIN #shroud');
    socket.onmessage({ data: 'PING :tmi.twitch.tv\r\n' });
    expect(sent).toContain('PONG :tmi.twitch.tv');
    socket.onmessage({
      data: ':bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :hello\r\n',
    });
    expect(messages).toHaveLength(1);
    expect(messages[0].parts).toEqual([{ type: 'text', text: 'hello' }]);
    client.close();
    socket.onmessage({ data: ':bob!bob@bob.tmi.twitch.tv PRIVMSG #shroud :after close\r\n' });
    expect(messages).toHaveLength(1);
  });
});
