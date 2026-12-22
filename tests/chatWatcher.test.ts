import { describe, expect, it } from 'vitest';
import { ChatWatcher } from '../src/chat/watcher';

const line = (id: string, text: string) =>
  `<div class="chat-line__message" data-a-target="chat-line-message" data-id="${id}">` +
  `<button data-a-target="chat-message-username">u${id}</button>` +
  `<span class="chat-line__message-body"><span class="text-fragment">${text}</span></span></div>`;
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  document.body.innerHTML = `<div class="chat-scroller">${line('old', 'old')}</div>`;
  const root = document.querySelector('.chat-scroller')!;
  const got: string[] = [];
  let n = 0;
  const w = new ChatWatcher(root, (m) => got.push(`${m.id}:${m.author}:${(m.parts[0] as any).text}`), {
    now: () => 1000, nextId: () => `id${++n}`,
  });
  return { root, got, w };
}

describe('ChatWatcher', () => {
  it('ignores pre-existing lines and emits appended lines once', async () => {
    const { root, got, w } = setup();
    w.start();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    root.insertAdjacentHTML('beforeend', line('2', 'yo'));
    await tick();
    expect(got).toEqual(['id1:u1:hi', 'id2:u2:yo']);
  });
  it('does not re-emit when a mutated node is inside an already seen line', async () => {
    const { root, got, w } = setup();
    w.start();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    document.querySelector('[data-id="1"] .chat-line__message-body')!
      .insertAdjacentHTML('beforeend', '<span class="text-fragment">!</span>');
    await tick();
    expect(got).toEqual(['id1:u1:hi']);
  });
  it('stop disconnects the observer', async () => {
    const { root, got, w } = setup();
    w.start();
    w.stop();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    expect(got).toEqual([]);
  });
});
