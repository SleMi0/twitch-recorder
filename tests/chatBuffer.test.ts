import { describe, expect, it } from 'vitest';
import { ChatBuffer } from '../src/recorder/chatBuffer';
import type { ChatMessage } from '../src/shared/types';

const m = (id: string): ChatMessage => ({ id, ts: 0, author: 'a', color: '#fff', parts: [{ type: 'text', text: id }] });

describe('ChatBuffer', () => {
  it('keeps the newest messages up to the limit', () => {
    const buf = new ChatBuffer(200);
    for (let i = 0; i < 205; i++) buf.push(m(`m${i}`));
    const snap = buf.snapshot();
    expect(snap).toHaveLength(200);
    expect(snap[0].id).toBe('m5');
    expect(snap[199].id).toBe('m204');
    snap.pop();
    expect(buf.snapshot()).toHaveLength(200);
  });
  it('clear empties the buffer', () => {
    const buf = new ChatBuffer(2);
    buf.push(m('a'));
    buf.push(m('b'));
    buf.push(m('c'));
    expect(buf.snapshot().map((x) => x.id)).toEqual(['b', 'c']);
    buf.clear();
    expect(buf.snapshot()).toEqual([]);
  });
});
