// The terminal prcoder is started from. A log that scrolls, and a status block
// pinned under it.
//
// Nothing here knows what prcoder is; server.js hands it lines. The pinning is
// the only trick: the cursor always ends up at column 1 on the line *after* the
// block, so the block is pinned by being the most recent thing written. No
// absolute positioning, no terminal-height arithmetic, and the scrollback above
// it is never touched -- which is the whole point, since the log is the part
// worth reading back.
//
// The alternative, a DECSTBM scroll region, needs row arithmetic redone on
// every resize, and terminals disagree about whether a resize clears it. Worse,
// any write that escapes this module corrupts it for good. Erase-and-redraw is
// stateless: every repaint rebuilds the block, so a smear heals itself on the
// next line.

import fs from 'node:fs';
import { format, styleText } from 'node:util';

const QUIET = 0, VERBOSE = 1, DEBUG = 2;
const NAMES = ['quiet', 'verbose', 'debug'];

// Set before the first key can be pressed, which is the only way to see what
// happens during startup -- by the time there is a prompt to press `v` at, the
// repo has been read, and the PR loaded.
const clamp = (n) => Math.min(DEBUG, Math.max(QUIET, Number(n) || 0));
let level = clamp(process.env.PRCODER_VERBOSE);
/** `-v` on the command line, applied before init(); the env var is the other way in. */
export const setVerbosity = (n) => { level = clamp(n); };

let out = process.stdout;
// Where a log line goes when `out` is not a terminal: `out`, unless logTo
// named another.
let logs = null;
let footer = [];
let painted = 0;     // rows the block occupies right now
let prompt = null;   // { text, keys } while a question is up

/**
 * Tests point the module at a fake stream; nothing else calls this. The
 * verbosity goes back to quiet too, or `npm test` run in a shell that exports
 * PRCODER_VERBOSE fails on assertions about what is printed.
 */
export function sink(stream) {
  out = stream;
  footer = [];
  painted = 0;
  prompt = null;
  level = QUIET;
  logs = null;
}

/**
 * Where log lines go while stdout is not a terminal: `prcoder list`'s stdout
 * is its rows, so `-v` and `-vv` go to stderr instead of into the pipe. On a
 * terminal they stay on stdout, the one screen both share.
 */
export function logTo(stream) {
  logs = stream;
}

const live = (s = out) => Boolean(s.isTTY) && process.env.TERM !== 'dumb';
// hasColors is the tty's own reading of NO_COLOR, FORCE_COLOR and TERM; a
// stream without one (the tests' fakes) is coloured when it is live.
const colour = (s = out) => live(s) && (s.hasColors?.() ?? true);
const cols = () => (out.columns || 80) - 1;
const rows = () => out.rows || 24;

// CPL (up N, column 1) then erase-to-end-of-display. Only when something is
// painted: `CSI 0 F` is coerced to 1 by most terminals, which would eat a line
// of scrollback every time the block was empty.
const ERASE = (n) => (n ? `\x1b[${n}F\x1b[0J` : '');

/**
 * A line as text, never as instructions to the terminal. Every line here
 * carries something prcoder did not write -- a queue item typed into any tab or
 * edited into queue.json, a PR title, a branch name, git's stderr -- and an
 * ESC in any of them is a sequence the terminal would run: a colour that never
 * resets, a cursor move that breaks `painted`, a title set on the window. So
 * control characters are shown as their Unicode pictures (ESC as `␛`) and the
 * C1 range, which some terminals obey as UTF-8 too, as `�`.
 *
 * Done here rather than where item text is formatted because this is the one
 * way out (init() routes console through log()), so a call site added later is
 * covered without knowing to be. A log line keeps its newlines and tabs; a
 * status row keeps neither, since each row has to be exactly one row.
 */
const picture = (c) => {
  const n = c.charCodeAt(0);
  return n < 0x20 ? String.fromCharCode(0x2400 + n) : n === 0x7f ? '\u2421' : '\ufffd';
};
const LOGGED = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const ROW = /[\x00-\x1f\x7f-\x9f]/g;
const visible = (line, re = ROW) => String(line).replace(re, picture);

/**
 * A line cut to `width` terminal columns. slice() counts UTF-16 units, and a PR
 * title with a CJK character or an emoji in it is wider on screen than that
 * count: it wrapped, `painted` undercounted the rows by one, and the next erase
 * left a smear or took a line of scrollback with it.
 *
 * ponytail: wide means CJK scripts, fullwidth forms and pictographs, without an
 * East Asian Width table. It errs wide -- a text-style `©` costs two -- which
 * only cuts a line a column early. A real wcwidth if something still wraps.
 */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
const ZERO = /[\p{Mark}\u200d]/u;   // combining marks, variation selectors, ZWJ
const columns = (ch) => (ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1);

export function clip(line, width) {
  let used = 0;
  let out = '';
  for (const ch of line) {
    const w = columns(ch);
    if (used + w > width) break;
    used += w;
    out += ch;
  }
  return out;
}

/** The terminal columns `line` takes, as clip() counts them. */
export const span = (line) => [...line].reduce((n, ch) => n + columns(ch), 0);

/**
 * A line is a string, or an array of segments, each a string or
 * `{ text, style }` with `style` a util.styleText format (`'bold'`,
 * `['bold', 'cyan']`). Styles are how the block makes one thing stand out --
 * the repository's name, so the window for a repo can be told from the
 * others -- and are the only escape sequences a line may carry: everything
 * in `text` goes through visible() like any other line.
 */
export const segments = (line) => (Array.isArray(line) ? line : [line]).map((s) => (typeof s === 'string' ? { text: s } : s));

/** A line's text with its styles dropped: what a non-tty gets, and what a test reads. */
export const plain = (line) => segments(line).map((s) => String(s.text)).join('');

/**
 * A line rendered for the terminal: each segment pictured, the whole cut to
 * `width` columns, and then each styled -- in that order, so clip() stays a
 * width measure (SGR is zero-width, and cutting through an escape sequence
 * would print garbage) and so a style never reaches the terminal from text.
 * No styles at all where colour() says no: a pipe, TERM=dumb, NO_COLOR.
 * colour() asks `to`, stdout unless named: a line bound for stderr is
 * coloured by whether stderr is a terminal, whatever stdout is.
 */
export function styled(line, width = cols(), to = out) {
  let left = width;
  return segments(line).map(({ text, style }) => {
    const cut = clip(visible(text), left);
    left -= span(cut);
    return cut && style && colour(to) ? styleText(style, cut, { validateStream: false }) : cut;
  }).join('');
}

export function paint() {
  if (!live()) return;
  const fit = (l) => styled(l, cols());
  const body = footer.map(fit);
  // The question goes last but is cut first from nothing. A terminal short
  // enough that the rule and the status rows already fill it used to drop the
  // `quit? ... [y/N]` line while `prompt` stayed set -- so the next keypress
  // answered a question nobody was shown. Status rows are what give way.
  const ask = prompt ? ['', fit(prompt.text)] : [];
  // Nothing to say, nothing drawn -- otherwise every line logged before the
  // first status() trails a rule under itself with no block beneath it.
  if (!body.length && !ask.length) return void (out.write(ERASE(painted)), painted = 0);
  // Truncated before the rule is styled, so clip() stays a width measure: SGR
  // is zero-width, and cutting through an escape sequence would print garbage.
  const room = Math.max(1, rows() - 1 - ask.length);
  const lines = [...[`\x1b[2m${'─'.repeat(cols())}\x1b[0m`, ...body].slice(0, room), ...ask];
  out.write(`${ERASE(painted)}\x1b[?25l${lines.map((l) => `${l}\n`).join('')}\x1b[?25h`);
  painted = lines.length;
}

/**
 * The status block. Lines only; paint() owns the rule and the truncation.
 *
 * Identical lines are dropped rather than redrawn, which is what lets the
 * caller repaint on a timer to keep an age honest without writing escape
 * sequences at an idle terminal every thirty seconds.
 */
export function status(lines) {
  const next = lines.map(segments);
  const key = (l) => JSON.stringify(l);
  if (next.length === footer.length && next.every((l, i) => key(l) === key(footer[i]))) return;
  footer = next;
  paint();
}

/**
 * A log line, at or above the current verbosity. Errors keep stderr when the
 * output is piped, because docs/Terminal.md promises the busy-port note there; on a
 * real terminal the two are the same screen and the split buys nothing.
 */
export function log(raw, min = QUIET, err = false) {
  if (min > level) return;
  const line = visible(raw, LOGGED);
  if (!live()) return void (err ? process.stderr : logs ?? out).write(`${line}\n`);
  out.write(ERASE(painted));
  painted = 0;
  out.write(`${line}\n`);
  paint();
}

export const verbose = (line) => log(line, VERBOSE);
export const debug = (line) => log(line, DEBUG);

export function cycleVerbosity() {
  level = (level + 1) % NAMES.length;
  log(`verbosity: ${NAMES[level]}`);
}

/**
 * The terminal's window and tab title (OSC 0, which Terminal.app and iTerm2
 * both show), so the window for a repo can be found from the Window menu or
 * Mission Control without reading its block. The text is pictured first: a
 * BEL or an ESC in a repository's name would end the title early or run.
 *
 * ponytail: not put back on exit. No terminal lets a program read the title
 * it had (xterm's push and pop, OSC 22 and 23, are not Terminal.app's), and
 * a shell sets one at its next prompt anyway. A restore if a shell that does
 * not turns up.
 */
export function title(text) {
  if (live()) out.write(`\x1b]0;${visible(text)}\x07`);
}

/**
 * A yes/no question, asked as two more lines of the status block rather than as
 * a write of its own. That is what makes it safe: a poll landing mid-question
 * repaints the question along with everything else, instead of scribbling over
 * it.
 */
export function confirm(text, onYes) {
  ask(text, { y: onYes });
}

/**
 * A question with more answers than yes: `keys` is what each letter does,
 * lower case, and any other key is no, as it is for confirm. The quit in a
 * worktree asks one, since removing the worktree and keeping it are both
 * ways of quitting.
 */
export function ask(text, keys) {
  prompt = { text: visible(text), keys };
  paint();
}

/**
 * Raw mode turns ISIG off, so Ctrl-C arrives as byte 3 and *no SIGINT is
 * delivered* -- this handler is the only Ctrl-C there is. Which is the point:
 * quitting kills the browser's Claude session, so it gets asked about first.
 * It also means a bug in this handler makes the process impossible to
 * interrupt, hence the unconditional second Ctrl-C below.
 *
 * With no tty there is nobody to ask, and the default death is right. The
 * drivers split along that line: tools/browser.mjs spawns the server with
 * `stdio: 'ignore'` and never reaches this, and tools/cli.mjs runs it in a
 * real PTY to check it.
 */
export function keys(handlers) {
  if (!process.stdin.isTTY) return;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (buf) => { for (const b of buf) press(b, handlers); });
}

/**
 * One byte from the keyboard. With a question up it is the answer: the
 * letter's own action (ask), in either case, and any other key is no. With
 * none, `q` and Ctrl-C are `quit`, told which by `ctrlC` -- a second Ctrl-C
 * while the question is still being put together has to be the escape hatch
 * too -- and the rest go to `key`. Apart from keys()
 * so that which key does what can be checked without a terminal -- one of
 * those answers removes a worktree.
 */
export function press(b, { quit, key }) {
  const ch = String.fromCharCode(b);
  if (prompt) {
    // The escape hatch. A second Ctrl-C goes, no matter what is wrong with
    // the rest of this: nothing here may make the process unkillable.
    if (b === 3) process.exit(130);
    const answer = prompt.keys[ch.toLowerCase()];
    prompt = null;
    paint();
    answer?.();
  } else if (b === 3 || ch === 'q') quit({ ctrlC: b === 3 });
  else key(ch);
}

let restored = false;
function restore() {
  if (restored) return;
  restored = true;
  try { if (process.stdin.isTTY) process.stdin.setRawMode(false); } catch { /* already gone */ }
  // Synchronous: an exit handler is too late for the stream's own queue.
  if (live()) try { fs.writeSync(1, `${ERASE(painted)}\x1b[?25h`); } catch { /* closed */ }
}

/**
 * Called once from server.js, never on import, so a test can load this module
 * without inheriting a patched console and a fistful of signal handlers.
 *
 * ponytail: patching console rather than editing the eleven call sites in
 * server.js. The eleven are not the problem -- a twelfth added later is, and it
 * would smear the block at exactly the moment something had gone wrong.
 */
export function init({ leave = process.exit } = {}) {
  console.log = (...a) => log(format(...a));
  console.error = (...a) => log(format(...a), QUIET, true);
  // `exit` covers a normal return, process.exit() and an uncaught exception
  // (node prints the stack, then fires it). A signal with a default action
  // never runs exit handlers at all, hence the three below, which go through
  // `leave` so the server can tell its tabs first (server.js).
  process.on('exit', restore);
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => leave(130));
  // A shrink can reflow the block and leave `painted` a line or two out. The
  // smear is one-off and the next log line clears it; reflow accounting is not
  // worth what it costs to get right.
  if (live()) process.stdout.on('resize', paint);
}
