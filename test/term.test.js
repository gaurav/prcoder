import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sink, status, log, paint, verbose, debug, cycleVerbosity, setVerbosity, confirm, ask, press, clip, styled, plain, title } from '../term.js';

/** A stand-in for process.stdout, so the tty path can be exercised anywhere. */
function fake(isTTY, columns = 40, rows = 24) {
  const out = { isTTY, columns, rows, text: '', write(s) { this.text += s; return true; } };
  sink(out);
  return out;
}

// The bookkeeping that actually breaks: `painted` has to match the rows the
// block occupies, or the erase walks up the wrong number of lines and either
// eats a log line or leaves half a block behind.
test('a log line erases exactly the block it is written above', () => {
  const out = fake(true);
  status(['a', 'b']);
  out.text = '';
  log('x');
  // Two status lines plus the rule; erased, the line written, the block redrawn.
  assert.match(out.text, /^\x1b\[3F\x1b\[0Jx\n/);
  assert.equal(out.text.split('a').length - 1, 1, 'block redrawn exactly once');
});

// CSI 0 F is coerced to 1 by most terminals, so an erase with nothing painted
// would walk up into the scrollback and delete a line of it every time.
test('nothing painted means no cursor movement at all', () => {
  const out = fake(true);
  log('first');   // before any status(): no block yet, so nothing to erase
  assert.equal(out.text, 'first\n');
});

// The whole non-tty contract: the shot driver and any pipe get plain lines.
test('without a tty there are no escape sequences and no block', () => {
  const out = fake(false);
  status(['a', 'b']);
  log('x');
  paint();
  assert.equal(out.text, 'x\n');
});

// A footer line that wraps makes `painted` a lie for every erase after it.
test('block lines are cut to the width, so one line stays one row', () => {
  const out = fake(true, 20);
  status(['x'.repeat(80)]);
  for (const line of out.text.split('\n')) {
    assert.ok(line.replaceAll(/\x1b\[[\d?]*[A-Za-z]/g, '').length < 20, line.length);
  }
});

// The same, measured in columns. A CJK character or an emoji takes two, so a
// title cut by UTF-16 length still wrapped, and every erase after it was a row
// short.
test('wide characters count two columns, and nothing is cut in half', () => {
  assert.equal(clip('漢字漢字漢字', 5), '漢字');
  assert.equal(clip('ship it 🚀🚀', 10), 'ship it 🚀');
  assert.equal(clip('e\u0301e\u0301', 2), 'e\u0301e\u0301');   // combining accents are free
  assert.equal(clip('plain', 80), 'plain');
  const out = fake(true, 21);
  status(['PR #1  漢字'.repeat(10)]);
  const [, row] = out.text.split('\n');
  assert.ok([...row].reduce((w, ch) => w + (/\p{Script=Han}/u.test(ch) ? 2 : 1), 0) <= 20, row);
});

// The gate itself: a debug line leaking at quiet is noise on every poll, and a
// verbose line never appearing makes the key look broken.
test('verbosity gates what is printed, and v cycles it', () => {
  const out = fake(false);   // plain path, so the assertions are the lines alone
  verbose('v1');
  debug('d1');
  assert.equal(out.text, '', 'quiet prints neither');

  out.text = '';
  cycleVerbosity();
  verbose('v2');
  debug('d2');
  assert.equal(out.text, 'verbosity: verbose\nv2\n');

  out.text = '';
  cycleVerbosity();
  verbose('v3');
  debug('d3');
  assert.equal(out.text, 'verbosity: debug\nv3\nd3\n');

  out.text = '';
  cycleVerbosity();   // back round to quiet
  verbose('v4');
  assert.equal(out.text, 'verbosity: quiet\n');

  // -vv on the command line: the level, set silently, and clamped.
  out.text = '';
  setVerbosity(5);
  debug('d5');
  assert.equal(out.text, 'd5\n');
  setVerbosity(0);
  debug('d6');
  assert.equal(out.text, 'd5\n');
});

// The prompt is part of the block, which is what stops a poll landing mid-question
// from scribbling over it -- so it has to be inside the erase count.
test('a confirm adds to the block rather than being written past it', () => {
  const out = fake(true);
  status(['a']);
  out.text = '';
  confirm('quit? [y/N] ', () => {});
  assert.match(out.text, /quit\? \[y\/N\]/);
  // Rule + status line + blank + prompt: the next erase must walk up all four.
  log('x');
  assert.match(out.text, /\x1b\[4F\x1b\[0Jx\n/);
});

// A question with more than one way to say yes is the same two lines of the
// block as a confirm, which is one of these with `y` alone.
test('a question with several answers is asked in the block, as a confirm is', () => {
  const out = fake(true);
  status(['a']);
  out.text = '';
  ask('quit, and [r]emove or [k]eep? [N] ', { r: () => {}, k: () => {} });
  assert.match(out.text, /quit, and \[r\]emove or \[k\]eep\? \[N\]/);
  log('x');
  assert.match(out.text, /\x1b\[4F\x1b\[0Jx\n/);
});

// Which key does what, at a question and without one. A quit in a worktree
// asks with two ways to say yes, and one of them deletes the worktree, so:
// each letter does its own thing in either case, every other key is no, and
// the question is gone after any answer, so the next key is an ordinary one.
test('a key at a question is that letter\'s answer or a no, and the question is asked once', () => {
  fake(true);
  const did = [];
  const handlers = { quit: ({ ctrlC }) => did.push(ctrlC ? 'ctrl-c' : 'quit'), key: (ch) => did.push(`key ${ch}`) };
  const question = () => ask('quit, and [r]emove or [k]eep? [N] ', { r: () => did.push('remove'), k: () => did.push('keep') });
  const type = (text) => { for (const ch of text) press(ch.charCodeAt(0), handlers); };
  question();
  type('r');
  question();
  type('K');
  assert.deepEqual(did, ['remove', 'keep']);
  // Anything else is no: y is not an answer here, nor Enter, nor q.
  for (const other of ['y', 'n', '\r', 'q', ' ']) {
    question();
    type(other);
  }
  assert.deepEqual(did, ['remove', 'keep']);
  // With no question up, r and k are ordinary keys, and q asks to quit;
  // Ctrl-C does too, saying it is one, since a second while the question is
  // still being put together is the escape hatch (server.js).
  type('rkq\x03');
  assert.deepEqual(did, ['remove', 'keep', 'key r', 'key k', 'quit', 'ctrl-c']);
  // A confirm is the same with y alone.
  confirm('quit? [y/N] ', () => did.push('yes'));
  type('r');
  confirm('quit? [y/N] ', () => did.push('yes'));
  type('Y');
  assert.deepEqual(did.slice(6), ['yes']);
});

// The timer that keeps the age honest repaints every 30s. If an unchanged block
// were redrawn each time, an idle terminal would take escape sequences forever.
test('an unchanged block is not redrawn', () => {
  const out = fake(true);
  status(['a']);
  out.text = '';
  status(['a']);
  assert.equal(out.text, '');
  status(['b']);
  assert.match(out.text, /b/);
});

// The question is asked with a keypress handler already listening, so a prompt
// that paint() cut off the bottom is a question answered blind. Status rows are
// what give way instead.
test('the confirmation survives a terminal too short for the whole block', () => {
  const out = fake(true, 40, 4);
  status(['a', 'b', 'c', 'd', 'e']);
  out.text = '';
  confirm('quit? 1 browser tab  [y/N] ', () => {});
  assert.match(out.text, /quit\? 1 browser tab {2}\[y\/N\]/);
});

// Down to the floor: even with no room at all the prompt is the line kept.
test('a two-row terminal still shows the question', () => {
  const out = fake(true, 40, 2);
  status(['a', 'b', 'c']);
  out.text = '';
  confirm('quit? [y/N] ', () => {});
  assert.match(out.text, /quit\? \[y\/N\]/);
});

// A styled segment is how the block makes the repository's name stand out.
// The style is applied after the cut, so a line is still one row and no
// escape sequence is cut in half; and not at all where there is no colour.
test('a styled segment is coloured on a tty, cut as text, and plain elsewhere', () => {
  const line = [{ text: 'gaurav/prcoder', style: ['bold', 'cyan'] }, '   main'];
  assert.equal(plain(line), 'gaurav/prcoder   main');
  assert.equal(plain('x'), 'x');
  fake(true);
  assert.equal(styled(line), '\x1b[1m\x1b[36mgaurav/prcoder\x1b[39m\x1b[22m   main');
  assert.equal(styled(line, 8), '\x1b[1m\x1b[36mgaurav/p\x1b[39m\x1b[22m');
  assert.equal(styled(line, 16), '\x1b[1m\x1b[36mgaurav/prcoder\x1b[39m\x1b[22m  ');
  // A style on a segment the cut emptied is not written at all.
  assert.equal(styled(['ab', { text: 'c', style: 'bold' }], 2), 'ab');
  // The text is pictured before it is styled, so it cannot carry a sequence of its own.
  assert.equal(styled([{ text: 'a\x1b[31m', style: 'bold' }]), '\x1b[1ma␛[31m\x1b[22m');
  // The block takes the same lines, and does not redraw one that has not changed.
  const out = fake(true);
  status([line]);
  assert.match(out.text, /\x1b\[36mgaurav\/prcoder\x1b\[39m/);
  out.text = '';
  status([[{ text: 'gaurav/prcoder', style: ['bold', 'cyan'] }, '   main']]);
  assert.equal(out.text, '');
  // The tty's own reading of NO_COLOR and TERM decides, where it has one.
  const mono = fake(true);
  mono.hasColors = () => false;
  assert.equal(styled(line), 'gaurav/prcoder   main');
  fake(false);
  assert.equal(styled(line), 'gaurav/prcoder   main');
});

// The window title is the one sequence written on purpose, and only to a tty.
test('the title is set on a tty, with its text pictured, and not on a pipe', () => {
  const out = fake(true);
  title('gaurav/prcoder · prcoder');
  assert.equal(out.text, '\x1b]0;gaurav/prcoder · prcoder\x07');
  out.text = '';
  title('owned\x07\x1b]0;x');
  assert.equal(out.text, '\x1b]0;owned␇␛]0;x\x07');
  const pipe = fake(false);
  title('gaurav/prcoder');
  assert.equal(pipe.text, '');
});

// A queue item is typed into any tab, so its text reaches this terminal from
// whoever can reach the page. An ESC in it must print, not run.
test('control characters are shown, not sent to the terminal', () => {
  const out = fake(true);
  log('queued \'\x1b]0;owned\x07\x1b[31mred\'');
  status(['PR #1   a\x1b[2Jb\nc']);
  confirm('quit? \x9b2J [y/N] ', () => {});
  const ours = out.text.replaceAll(/\x1b\[(\d*F|0J|\?25[lh]|2m|0m)/g, '');
  assert.doesNotMatch(ours, /[\x07\x1b\x9b]/);
  assert.match(ours, /queued '␛\]0;owned␇␛\[31mred'/);
  assert.match(ours, /a␛\[2Jb␊c/);
  assert.match(ours, /quit\? �2J/);
  // A log line keeps its newlines and tabs: a stack trace is one log line.
  log('Error: x\n\tat y');
  assert.match(out.text, /Error: x\n\tat y/);
});
