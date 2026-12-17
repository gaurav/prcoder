import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyLabel, keyName, typesSymbol } from '../public/keys.js';

// The shortcut sheet shows a binding's name as the reader's keyboard has it:
// the key, not the code, and on a Mac the Option symbol, since that is what
// the key is called there (docs/Panes.md says Alt is Option).
test('a binding is shown as its key, with Alt on a PC and ⌥ on a Mac', () => {
  assert.equal(keyLabel('Alt+KeyV'), 'Alt+V');
  assert.equal(keyLabel('Alt+KeyV', true), '⌥V');
  assert.equal(keyLabel('Alt+Slash'), 'Alt+/');
  assert.equal(keyLabel('Alt+Slash', true), '⌥/');
  assert.equal(keyLabel('Ctrl+Alt+Shift+Digit2'), 'Ctrl+Alt+Shift+2');
  assert.equal(keyLabel('Ctrl+Alt+Shift+Digit2', true), '⌃⌥⇧2');
  assert.equal(keyLabel('Alt+ArrowDown'), 'Alt+↓');
  assert.equal(keyLabel('Alt+BracketLeft'), 'Alt+[');
  assert.equal(keyLabel('Alt+BracketRight', true), '⌥]');
  assert.equal(keyLabel('Alt+Backslash'), 'Alt+\\');
  assert.equal(keyLabel('Alt+Equal', true), '⌥=');
  // A code with no spelling here is shown as the code, which is wrong enough to notice.
  assert.equal(keyLabel('Alt+Backquote'), 'Alt+Backquote');
});

test('a label round-trips the name a keydown binds under', () => {
  const e = { altKey: true, code: 'KeyX' };
  assert.equal(keyLabel(keyName(e)), 'Alt+X');
});

// On a Mac, bindKeys leaves a terminal press that types an ASCII symbol to
// the agent: Option and the key right of P types [ on an Italian Mac, and
// code needs it. What a US Mac types there, and a dead key, are still the
// shortcut's, and so is a Latin letter, which Option types on a Serbian or
// Korean Mac, and a symbol the key types without Option too, as / on a Greek
// Mac (typesSymbol says why).
test('a press that types an ASCII symbol is told apart from one that types something else', () => {
  for (const key of ['[', ']', '\\', '@', '#', '|', '~', '/', '{', '`']) assert.equal(typesSymbol({ key }), true, key);
  for (const key of ['m', 'g', 'Q', '3', ' ', '“', '‘', '«', '©', 'Dead', 'Enter', 'ArrowUp']) assert.equal(typesSymbol({ key }), false, key);
  assert.equal(typesSymbol({ key: '[' }, 'è'), true, 'Italian: Option gave a bracket the key does not type');
  assert.equal(typesSymbol({ key: '/' }, 'め'), true, 'Kana: Option+/ may be the layout\'s /');
  assert.equal(typesSymbol({ key: '/' }, '/'), false, 'Greek: Option added nothing');
});

// docs/Keys.md is the map of every Alt key and what holds it, and this keeps
// it true of the bindKeys table in app.js, which cannot be imported here (it
// builds the page at module scope), so its keys are read from the source.
// It also refuses the keys no binding may have. A Mac dead key leaves an
// accent pending that a keydown's preventDefault may not clear, so the next
// letter typed comes out accented -- and no test can show that, since
// Playwright's keys arrive below the Mac's input method. Alt+digit switches
// the browser's tabs on Linux. A key Claude Code binds is the agent's loss
// while the shortcut fires, so one is allowed only once it is a cost Keys.md
// argues for: SHARED.
const SHARED = ['Alt+V', 'Alt+W'];   // Alt+W: #242
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const bound = () => {
  const src = read('../public/app.js');
  const table = src.slice(src.indexOf('const KEYS = {'), src.indexOf('\n};', src.indexOf('const KEYS = {')));
  return [...table.matchAll(/^ {2}'([^']+)': \{/gm)].map((m) => keyLabel(m[1]));
};
const rows = () => read('../docs/Keys.md').split('\n')
  .map((l) => l.match(/^\| (Alt\+\S+) +\|(.*)\|$/)).filter(Boolean)
  .map(([, key, rest]) => {
    const [prcoder, claude, browser, mac] = rest.split(' | ').map((c) => c.trim());
    return { key, prcoder, claude, browser, mac };
  });

test('docs/Keys.md lists every key the page binds, and only those, as the page\'s', () => {
  const keys = bound();
  assert.ok(keys.includes('Alt+[') && keys.includes('Alt+/'), 'the bindKeys table is where this reads them');
  assert.deepEqual(rows().filter((r) => r.prcoder).map((r) => r.key).sort(), [...keys].sort());
});

test('no shortcut is on a Mac dead key, a digit, or a key Claude Code binds', () => {
  const byKey = new Map(rows().map((r) => [r.key, r]));
  assert.ok(byKey.get('Alt+I').mac.startsWith('dead key'), 'the table marks the dead keys this reads');
  for (const key of bound()) {
    const row = byKey.get(key);
    assert.ok(row, `${key} has a row in docs/Keys.md`);
    assert.ok(!row.mac.startsWith('dead key'), `${key} is a dead key on a Mac`);
    assert.ok(!/^Alt\+\d$/.test(key), `${key} switches the browser's tab on Linux`);
    if (row.claude) assert.ok(SHARED.includes(key), `${key} is Claude Code's (${row.claude})`);
  }
});
