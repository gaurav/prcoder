// Check what the coding agent pane assumes of Claude Code against the real
// one, in about twenty seconds. Re-run it after a Claude Code update.
//
//   node tools/tui-probe.mjs            ok, note or FAIL a line, exit 1 on a FAIL
//   node tools/tui-probe.mjs --screen   and the rendered screen, to see why
//
// Not a driver, and not part of `npm test`: it starts the real agent
// (PRCODER_AGENT_BIN, or `claude`), logged in as you, in this repository, at
// the server's 80x24 and with the server's environment, and draws its output
// into a headless xterm. It types a line into the prompt box and never presses
// Enter, so no turn is sent and nothing reaches the prompt history; the agent
// is killed with the line still in its box. It then drags over that line, as
// the page would pass on a drag, and Claude Code copies it: on a Mac that is
// pbcopy as well as OSC 52, so the line ends up on your clipboard, and after
// the double-click below, a word of it. Nothing
// else is written, and the screen, which can carry account details on the
// welcome banner, is printed only with --screen.
//
// What it checks is what public/app.js and docs/Panes.md assume of the agent:
//
// - mouse reporting, which is why the page sets macOptionClickForcesSelection.
//   A note, not a FAIL, when it is off: it follows the `tui` setting, and then
//   a plain drag is xterm's, which the page copies itself;
// - with it on, that a drag over the typed line comes back as OSC 52 with
//   that line in it, which is what the page's OSC 52 handler passes to the
//   browser's clipboard and what "drag, then paste into the queue" rests on,
//   and only one of them, since the page takes one per drag;
// - that a plain click on the line sends no OSC 52 and a double-click does,
//   since the page takes an OSC 52 only after a drag or a double-click.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawn } from 'node-pty';
import xterm from '@xterm/headless';
import { agentEnv } from '../cli.js';

const bin = process.env.PRCODER_AGENT_BIN || 'claude';
const [cols, rows] = [80, 24];
const showScreen = process.argv.includes('--screen');
// Short enough to stay on one row. No digits, `@`, `/` or `!` at the start,
// and no Enter: nothing a dialog or the prompt's own menus would take as a
// choice, if the box is not what has the focus.
const TYPED = 'tuiprobe: typed to be dragged over, never sent';
const SLOW = 40000;

const version = await promisify(execFile)(bin, ['--version']).then((r) => r.stdout.trim(), (e) => `unknown (${e.message})`);
console.log(`${bin} ${version}, ${cols}x${rows}, in ${process.cwd()}`);

const term = new xterm.Terminal({ cols, rows, allowProposedApi: true });
const copies = [];
term.parser.registerOscHandler(52, (data) => {
  const payload = data.slice(data.indexOf(';') + 1);
  if (payload && payload !== '?') copies.push(Buffer.from(payload, 'base64').toString('utf8'));
  return true;
});
// As server.js spawns it, so the agent picks its clipboard path as it would there.
const agent = spawn(bin, [], { name: 'xterm-256color', cols, rows, cwd: process.cwd(), env: agentEnv(process.env) });
let exited = null;
agent.onData((d) => term.write(d));
// The terminal's answers, as the page's xterm sends them: Claude Code asks
// for the cursor position every ~200ms for as long as it runs, so its output
// never goes quiet, and waiting for it to is waiting for the deadline
// (tools/CLAUDE.md, "A stub that only echoes is not a session").
term.onData((d) => exited == null && agent.write(d));
agent.onExit(({ exitCode }) => { exited = exitCode; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const drawn = () => new Promise((r) => term.write('', r));
// Until `seen()` holds, the agent exits, or `ms` runs out.
async function until(seen, ms = SLOW) {
  const deadline = Date.now() + ms;
  while (!seen() && Date.now() < deadline && exited == null) await sleep(100);
}
const screen = () => {
  const buf = term.buffer.active;
  return Array.from({ length: rows }, (_, y) => buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
};

let failed = false;
const report = (ok, text) => {
  if (ok === false) failed = true;
  console.log(`${ok === true ? 'ok  ' : ok === false ? 'FAIL' : 'note'} ${text}`);
};

try {
  // Drawn at all, then a moment for the prompt box.
  await until(() => screen().some((row) => row.trim()));
  await sleep(2500);
  if (exited != null) throw new Error(`${bin} exited with ${exited} before it drew a prompt`);
  // In bursts, as a person types: one write of all of it can read as a paste,
  // which Claude Code may fold into a placeholder.
  for (let i = 0; i < TYPED.length; i += 8) {
    agent.write(TYPED.slice(i, i + 8));
    await sleep(15);
  }
  await until(() => screen().some((row) => row.includes(TYPED)));
  await sleep(500);
  await drawn();

  const mouse = term.modes.mouseTrackingMode;
  const y = screen().findIndex((row) => row.includes(TYPED));
  if (y < 0) {
    report(false, 'the typed line never appeared in full: is the agent logged in, and is this folder trusted? --screen shows what it drew');
  } else if (mouse === 'none') {
    report(null, 'mouse reporting off: a plain drag is xterm\'s, which the page copies (the `tui` setting decides; Panes.md covers both)');
  } else {
    report(true, `mouse reporting on (${mouse}): a plain drag is the agent's, and selecting in xterm takes Option-drag on a Mac, Shift-drag elsewhere`);
    // SGR coordinates, 1-based: press on the line's first column, drag to its
    // last, release there, the way xterm reports a drag with ?1006h set.
    const from = screen()[y].indexOf(TYPED) + 1;
    const to = from + TYPED.length - 1;
    agent.write(`\x1b[<0;${from};${y + 1}M`);
    for (let x = from + 1; x <= to; x += 8) agent.write(`\x1b[<32;${x};${y + 1}M`);
    agent.write(`\x1b[<32;${to};${y + 1}M\x1b[<0;${to};${y + 1}m`);
    await until(() => copies.length > 0, 5000);
    const copied = copies.at(-1);
    report(copied?.includes(TYPED) ?? false, copied == null
      ? 'a drag over the typed line sent no OSC 52 in 5s: the page has nothing to pass on (is copyOnSelect off in /config?)'
      : copied.includes(TYPED) ? 'a drag over the typed line comes back as OSC 52 with the line in it'
      : `a drag over the typed line came back as OSC 52 with ${JSON.stringify(copied)}`);
    // The page takes one OSC 52 per drag, the first, so a second would be lost.
    await sleep(1500);
    if (copied != null) {
      report(copies.length === 1, copies.length === 1 ? 'and only one'
        : `and ${copies.length} of them, ${JSON.stringify(copies)}: the page takes only the first for a drag`);
    }
    // The page opens its window for an OSC 52 only after a drag or a
    // double- or triple-click, so a plain click must not copy, and a
    // double-click should. Three seconds each: a drag's copy comes in ~100ms.
    const word = from + 3;
    const click = `\x1b[<0;${word};${y + 1}M\x1b[<0;${word};${y + 1}m`;
    let before = copies.length;
    await sleep(1000);   // past the agent's double-click interval, so the next click is a new one
    agent.write(click);
    await sleep(3000);
    report(copies.length === before, copies.length === before
      ? 'a plain click on the line sends no OSC 52'
      : `a plain click on the line sent OSC 52 with ${JSON.stringify(copies.at(-1))}, which the page drops: it opens no window for a click`);
    before = copies.length;
    await sleep(1000);
    agent.write(click + click);
    await sleep(3000);
    report(copies.length > before || null, copies.length > before
      ? `a double-click on the line comes back as OSC 52 with ${JSON.stringify(copies.at(-1))}`
      : 'a double-click on the line sent no OSC 52: the page still opens a window for one, which nothing then uses');
  }
} catch (e) {
  report(false, e.message);
} finally {
  if (showScreen) console.log(`\n${screen().join('\n')}`);
  agent.kill();
}
process.exit(failed ? 1 : 0);
