import { describe, expect, it } from 'vitest';
import { ChatWatcher } from '../src/chat/watcher';

const line = (id: string, text: string) =>
  `<div class="chat-line__message" data-a-target="chat-line-message" data-id="${id}">` +
  `<button data-a-target="chat-message-username">u${id}</button>` +
  `<span class="chat-line__message-body"><span class="text-fragment">${text}</span></span></div>`;
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(options: { seedLimit?: number; observeBody?: boolean } = {}) {
  document.body.innerHTML = `<div class="chat-scroller">${line('old', 'old')}</div>`;
  const root = document.querySelector('.chat-scroller')!;
  const got: string[] = [];
  let n = 0;
  const w = new ChatWatcher(
    options.observeBody ? document.body : root,
    (m) => got.push(`${m.id}:${m.author}:${(m.parts[0] as any).text}`),
    { now: () => 1000, nextId: () => `id${++n}`, seedLimit: options.seedLimit ?? 0 },
  );
  return { root, got, w };
}

describe('ChatWatcher', () => {
  it('emits appended lines once when seeding is disabled', async () => {
    const { root, got, w } = setup();
    w.start();
    root.insertAdjacentHTML('beforeend', line('1', 'hi'));
    await tick();
    root.insertAdjacentHTML('beforeend', line('2', 'yo'));
    await tick();
    expect(got).toEqual(['id1:u1:hi', 'id2:u2:yo']);
  });

  it('seeds recent existing lines on start up to seedLimit', () => {
    document.body.innerHTML =
      `<div class="chat-scroller">${['a', 'b', 'c', 'd'].map((x) => line(x, x)).join('')}</div>`;
    const root = document.querySelector('.chat-scroller')!;
    const got: string[] = [];
    let n = 0;
    const w = new ChatWatcher(root, (m) => got.push(`${m.id}:${m.author}:${(m.parts[0] as any).text}`), {
      now: () => 1000,
      nextId: () => `id${++n}`,
      seedLimit: 2,
    });
    w.start();
    expect(got).toEqual(['id1:uc:c', 'id2:ud:d']);
    root.insertAdjacentHTML('beforeend', line('e', 'e'));
    return tick().then(() => {
      expect(got).toEqual(['id1:uc:c', 'id2:ud:d', 'id3:ue:e']);
    });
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

  it('retries a line that was inserted before its content was ready', async () => {
    const { root, got, w } = setup();
    w.start();
    root.insertAdjacentHTML('beforeend', '<div class="chat-line__message" data-id="late"></div>');
    await tick();
    expect(got).toEqual([]);
    document.querySelector('[data-id="late"]')!.insertAdjacentHTML(
      'beforeend',
      '<button data-a-target="chat-message-username">ulate</button>' +
        '<span class="chat-line__message-body"><span class="text-fragment">ready</span></span>',
    );
    await tick();
    expect(got).toEqual(['id1:ulate:ready']);
    document.querySelector('[data-id="late"] .chat-line__message-body')!
      .insertAdjacentHTML('beforeend', '<span class="text-fragment">!</span>');
    await tick();
    expect(got).toEqual(['id1:ulate:ready']);
  });

  it('keeps watching after the chat container is replaced when attached to the page body', async () => {
    const { got, w } = setup({ observeBody: true });
    w.start();
    document.body.innerHTML = `<div class="chat-room">${line('new', 'fresh')}</div>`;
    await tick();
    expect(got).toEqual(['id1:unew:fresh']);
  });

  it('marks the first DOM message of each author (by login) as firstMessage', async () => {
    document.body.innerHTML = '<div class="chat-scroller"></div>';
    const root = document.querySelector('.chat-scroller')!;
    const got: Array<{ author: string; first: boolean }> = [];
    let n = 0;
    const w = new ChatWatcher(
      root,
      (m) => got.push({ author: m.author, first: m.firstMessage === true }),
      { now: () => 1000, nextId: () => `id${++n}`, seedLimit: 0 },
    );
    const withLogin = (id: string, login: string, author: string, text: string) =>
      `<div class="chat-line__message" data-a-user="${login}">` +
      `<button data-a-target="chat-message-username">${author}</button>` +
      `<span class="chat-line__message-body"><span class="text-fragment">${text}</span></span></div>`;
    w.start();
    root.insertAdjacentHTML('beforeend', withLogin('1', 'alice', 'Alice', 'hi'));
    root.insertAdjacentHTML('beforeend', withLogin('2', 'alice', 'Alice', 'again'));
    root.insertAdjacentHTML('beforeend', withLogin('3', 'bob', 'Bob', 'yo'));
    root.insertAdjacentHTML('beforeend', withLogin('4', 'ALICE', 'Alice', 'case'));
    await tick();
    expect(got).toEqual([
      { author: 'Alice', first: true },
      { author: 'Alice', first: false },
      { author: 'Bob', first: true },
      { author: 'Alice', first: false },
    ]);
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
