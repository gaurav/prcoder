// Drive the running CLI. tools/browser.mjs is the other half; the terminal
// needs its own because none of it exists without a tty -- the block, the keys
// and the quit prompt are all switched off the moment stdout is a pipe, which
// is exactly what a plain `node server.js` from a script gets.
//
//   node tools/cli.mjs
//
// Scratch driver, not a test: add keystrokes for whatever you are looking at.
// The rules from browser.mjs hold. PRCODER_AGENT_BIN is stubbed, because every websocket
// spawns it in a PTY and an unstubbed run leaves a real Claude session behind;
// and this stays read-only, because the queue and the description it would
// write to are this repo's live ones.
//
// Escape sequences are printed as \e so the bookkeeping is legible: `\e[6F` is
// the block claiming to be six rows, and if that number ever disagrees with the
// rows below it, the erase is eating scrollback or leaving a smear.

import { execSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node-pty';
import { WebSocket } from 'ws';
import { free } from './driver.mjs';

// The pty kills below are what let this exit; these are the backstop for a run
// that throws or is killed first. Same three signals as term.js.
for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => process.exit(130));

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// What `t` and `f` run: not a terminal or a file manager, but a command that
// writes down the path it was handed, so pressing them checks the key and that
// the repo's path reaches the override whole, without opening a window. Its own
// output path is text in the command line, not a variable as the repo's is, so
// it is quoted here: a checkout path with a space in it would split in two and
// the check would fail on the recorder, not the key.
const recorded = (what) => path.join(repo, 'data', `cli-${what}-arg`);
const shellQuoted = (s) => `'${s.replaceAll("'", "'\\''")}'`;
const recorder = (what) => `node -e 'require("fs").writeFileSync(process.argv[1], process.argv[2])' ${shellQuoted(recorded(what))}`;
const port = Number(process.env.PRCODER_PORT) || 17455;

// server.js falls back to a free port when the one it is given is taken --
// which is the whole point of `second` below. `first` finding it taken is a
// different thing entirely: it would drive whatever already holds the port, and
// then report that stranger's status block as its own.
await free(port);   // before `first` only: `second` is meant to find it taken

function start(label, cwd = repo, on = port) {
  const p = spawn('node', [path.join(repo, 'server.js')], {
    name: 'xterm-256color',
    cols: 100,
    rows: 30,
    cwd,
    env: { ...process.env, PRCODER_PORT: String(on), PRCODER_NO_OPEN: '1', PRCODER_AGENT_BIN: '/bin/cat',
      PRCODER_TERMINAL: recorder('terminal'), PRCODER_FILE_MANAGER: recorder('folder'), PRCODER_BROWSER: recorder('browser') },
  });
  // See the note in browser.mjs: a throw past this point would otherwise leave
  // the server running. Killing an already-killed pty throws, and the deliberate
  // kills below are the normal path, so this is a best-effort backstop.
  process.on('exit', () => { try { p.kill(); } catch { /* already gone */ } });
  p.buf = '';
  p.onData((d) => { p.buf += d; });
  p.show = (what) => {
    console.log(`\n===== ${label}: ${what} =====\n${p.buf.replaceAll('\x1b', '\\e')}`);
    p.buf = '';
  };
  p.line = (match) => p.buf.split('\n').find((l) => l.includes(match))?.trim();
  return p;
}

const first = start('first');
await wait(6000);
first.show('startup');

first.write('v');
await wait(300);
first.write('v');
await wait(300);
first.show('after v v — quiet, verbose, debug');

// A browser tab. The tab count and the quit prompt both hang off this.
const ws = new WebSocket(`ws://localhost:${port}/pty`);
await wait(1500);
console.log('with a tab: ', first.line('tab'));

// `r` polls without the browser, which is the point of it: the block otherwise
// only moves when a *visible* tab asks for a status.
first.buf = '';
first.write('r');
await wait(4000);
console.log('after r:    ', first.line('refreshing') ?? 'NO refresh line');
console.log('  polled:   ', first.line('poll:') ?? 'NO poll line');

// `t` and `f` open PRCODER_TERMINAL and PRCODER_FILE_MANAGER with the repo's
// path appended; the recorders above stand in for both.
for (const [key, what] of [['t', 'terminal'], ['f', 'folder']]) {
  rmSync(recorded(what), { force: true });
  first.write(key);
  await wait(1500);
  const opened = existsSync(recorded(what)) ? readFileSync(recorded(what), 'utf8') : 'NOTHING recorded';
  console.log(`${key} opened:   `, opened, opened === repo ? '(the repo)' : `(want ${repo})`);
}

// `g` opens GitHub through PRCODER_BROWSER: the PR, the compare page, or the
// repo, depending on where this checkout is -- or a refusal, printed in the log,
// for a branch that is not pushed yet.
rmSync(recorded('browser'), { force: true });
first.buf = '';
first.write('g');
await wait(4000);
console.log('g opened:   ', existsSync(recorded('browser')) ? readFileSync(recorded('browser'), 'utf8')
  : first.line('github:') ?? 'NOTHING recorded or said');

// A second prcoder in the same repo: the case the port note is for.
const second = start('second');
await wait(8000);
console.log('port taken: ', second.line('is taken'));

// ...and, having no tab of its own, the case where quitting costs nothing and
// is not worth a question. Only true with the repo clean and pushed, which is
// what `first` says in its own block above.
second.buf = '';
second.write('\x03');
await wait(600);
console.log('no prompt:  ', second.line('quit?') ?? 'exited without asking');
// Asked or not, Local is printed first -- whatever this repo's queue holds.
console.log('  listed:   ', second.line('on Local') ?? 'nothing (Local is empty)');
second.kill();

// Quitting has to say what it costs, and take the PTYs with it.
first.buf = '';
first.write('\x03');
await wait(600);
console.log('quit prompt:', first.line('quit?'));
console.log('  listed:   ', first.line('on Local') ?? 'nothing (Local is empty)');
first.write('n');
await wait(400);
first.show('declined');

// Asked again, the list is not: it is still just above, unchanged.
first.buf = '';
first.write('\x03');
await wait(400);
console.log('  again:    ', first.line('on Local') ?? 'not listed twice');
first.write('y');
await wait(1500);
// The stub stands in for `claude`: anything left here is an orphaned session.
console.log('stubs left: ', execSync('pgrep -f "^/bin/cat$" | wc -l').toString().trim());
ws.close();
first.kill();

// A quit in a git worktree has a third answer, and one of the three deletes a
// directory. In a throwaway repository under data/, not a worktree of this
// one: the answers are k, which must leave it, and r, which must take it and
// leave its branch, unless more is in it by then than the question named. An untracked file is in it, so the question has something
// to name and r has to pass --force. An item is in its queue, which r has to
// move to the main working copy's and the others leave alone. gh has no repository to find there, so
// the block is empty and a `status:` error is in the log; neither is the point.
const scratch = path.join(repo, 'data', 'cli-worktree');
const wt = path.join(scratch, 'topic');
rmSync(scratch, { recursive: true, force: true });
mkdirSync(path.join(scratch, 'main'), { recursive: true });
// Without git's own variables: under a hook they aim git at the clone the
// hook ran in (test/CLAUDE.md).
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (args) => execSync(`git -c user.name=cli -c user.email=cli@prcoder.invalid -c commit.gpgsign=false ${args}`,
  { cwd: path.join(scratch, 'main'), env: gitEnv }).toString().trim();
git('init -q -b main');
git('commit -q --allow-empty -m x');
git('worktree add -q -b topic ../topic');
writeFileSync(path.join(wt, 'notes.txt'), 'not committed\n');
mkdirSync(path.join(wt, '.prcoder'));
writeFileSync(path.join(wt, '.prcoder', 'queue.json'), JSON.stringify({ version: 1, items: [{ text: 'left on Local' }] }));
const queueIn = (where) => {
  try { return JSON.parse(readFileSync(path.join(where, '.prcoder', 'queue.json'), 'utf8')).items.map((i) => i.text).join(', ') || 'empty'; } catch { return 'none'; }
};
await free(port + 1);
// Ctrl-C twice, quickly: the second lands while the question is still being
// put together (leaving() probes ports), and must get out at once, as a
// second Ctrl-C at the question does. It used to be dropped.
{
  const there = start('worktree, double Ctrl-C', wt, port + 1);
  let gone = false;
  there.onExit(() => { gone = true; });
  await wait(6000);
  there.write('\x03');
  await wait(50);
  there.write('\x03');
  await wait(1000);
  console.log('worktree double Ctrl-C:', gone ? 'exited' : 'still running', '|', existsSync(wt) ? 'worktree kept' : 'worktree removed', '(want exited, kept)');
  there.kill();
  await wait(300);
}
// `grown`: a file is written while the question is up, as an agent still at
// work writes one, and r is pressed. That r must not remove what it was not
// told about: it asks again, naming two files, and k then keeps it all.
for (const [answer, want] of [['n', 'still running'], ['k', 'kept'], ['grown', 'asked again, then kept'], ['r', 'removed']]) {
  const there = start(`worktree, ${answer}`, wt, port + 1);
  let gone = false;
  there.onExit(() => { gone = true; });
  await wait(6000);
  there.buf = '';
  there.write('\x03');
  await wait(2000);
  // The keys are first on the line, so a narrow terminal clips the list after them.
  console.log(`worktree quit (${answer}):`, there.line('[r]emove') ?? 'NO question');
  there.buf = '';
  if (answer === 'grown') {
    writeFileSync(path.join(wt, 'later.txt'), 'written while asked\n');
    there.write('r');
    await wait(3000);
    console.log('  again:    ', there.line('asking again') ?? 'NOT asked again', '|', there.line('2 untracked files') ? 'names 2 files' : 'does NOT name 2 files');
    there.buf = '';
    there.write('k');
  } else there.write(answer);
  await wait(3000);
  console.log('  after:    ', gone ? 'exited' : 'still running', '|', existsSync(wt) ? 'worktree kept' : 'worktree removed',
    '|', there.line('removed the worktree') ?? there.line('not removed') ?? 'nothing said about it', `(want ${want})`);
  console.log('  queue:    ', 'worktree:', queueIn(wt), '| main:', queueIn(path.join(scratch, 'main')), '|', there.line('queue item') ?? 'nothing said about it',
    answer === 'r' ? '(want none, left on Local, and moved)' : '(want left on Local, none)');
  there.kill();
  await wait(300);
}
console.log('  branch:   ', git('branch --list topic') || 'GONE', '(want topic, kept after the removal)');
rmSync(scratch, { recursive: true, force: true });
process.exit(0);
