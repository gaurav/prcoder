import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { PassThrough, Writable } from 'node:stream';
import { cleanup, idleIn, idleLine, madeWorktrees } from '../worktrees.js';
import { worktreeDir } from '../cli.js';
import { markMade, readStore, sharedQueue } from '../store.js';

// These run git in throwaway repos, and a git hook's GIT_DIR would aim them
// at the clone the suite runs in (test/CLAUDE.md).
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
process.env.LC_ALL = 'C';
const git = promisify(execFile);
const TEST_CONFIG = ['-c', 'user.name=prcoder tests', '-c', 'user.email=tests@prcoder.invalid', '-c', 'commit.gpgsign=false'];
const run = (cwd, ...args) => git('git', [...TEST_CONFIG, ...args], { cwd });
const exists = (p) => fs.access(p).then(() => true, () => false);

/**
 * A conversation with cleanup: what it has written so far (`text`), a wait
 * for the `n`th time a phrase appears in it, and a line typed back.
 */
function dialog() {
  const input = new PassThrough();
  const d = { input, text: '' };
  d.output = new Writable({ write(chunk, _, done) { d.text += chunk; done(); } });
  d.until = async (phrase, n = 1) => {
    const deadline = Date.now() + 10_000;
    while (d.text.split(phrase).length - 1 < n) {
      if (Date.now() > deadline) throw new Error(`never said ${JSON.stringify(phrase)} ${n} times:\n${d.text}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  d.type = (line) => input.write(`${line}\n`);
  return d;
}

// One repository with a worktree of each kind cleanup tells apart, another
// whose repository is then deleted, a directory prcoder did not make, and an
// empty `<repository>-<hash>` directory as a quit's removal leaves one.
async function fixture() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-cleanup-')));
  const root = path.join(dir, 'worktrees');
  const main = path.join(dir, 'main');
  const make = async (repo, name, files = []) => {
    const at = worktreeDir(root, repo, name);
    await run(repo, 'worktree', 'add', '-q', '-b', name, at);
    await markMade(at);
    for (const f of files) await fs.writeFile(path.join(at, f), 'x');
    return at;
  };
  await git('git', ['init', '-q', '-b', 'main', main]);
  await run(main, 'commit', '-q', '--allow-empty', '-m', 'one');
  const at = {
    clean: await make(main, 'clean'),
    grows: await make(main, 'grows', ['first.txt']),
    holds: await make(main, 'holds', ['notes.txt']),
    busy: await make(main, 'busy'),
  };
  // Made by hand under the root, with no mark: not prcoder's.
  at.byHand = worktreeDir(root, main, 'by-hand');
  await run(main, 'worktree', 'add', '-q', '-b', 'by-hand', at.byHand);
  // A repository deleted from under its worktree.
  const lost = path.join(dir, 'lost');
  await git('git', ['init', '-q', '-b', 'main', lost]);
  await run(lost, 'commit', '-q', '--allow-empty', '-m', 'one');
  at.orphan = await make(lost, 'orphan');
  await fs.rm(lost, { recursive: true });
  at.empty = path.join(root, 'empty-12345678');
  await fs.mkdir(at.empty);
  return { dir, root, main, at };
}

// A prcoder starting in `where`: a live process's record with no port yet.
async function starting(where) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  await fs.mkdir(path.join(where, '.prcoder', 'running'), { recursive: true });
  await fs.writeFile(path.join(where, '.prcoder', 'running', `${child.pid}.json`), JSON.stringify({ version: 'test', port: null }));
  return child;
}

// A prcoder running in `where`, as far as cleanup can tell: a live process's
// record with a port, and `whoami` on that port answering from `where` with
// `tabs` open (a function, called on each ask, for a count that changes).
// Resolves what to stop; anything but whoami is a 500.
async function running(where, tabs) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url !== '/api/whoami') return void res.writeHead(500).end('{"error":"not whoami"}');
    res.end(JSON.stringify({ prcoder: true, repo: where, top: where, tabs: typeof tabs === 'function' ? tabs() : tabs }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  await fs.mkdir(path.join(where, '.prcoder', 'running'), { recursive: true });
  await fs.writeFile(path.join(where, '.prcoder', 'running', `${child.pid}.json`), JSON.stringify({ version: 'test', port: server.address().port }));
  return () => { child.kill(); server.close(); };
}

test('cleanup lists what prcoder made, removes the clean ones on one yes, and asks about the rest', async () => {
  const { dir, root, main, at } = await fixture();
  const child = await starting(at.busy);
  try {
    // Two levels down, by name: the deleted repository's directory sorts
    // first, and the empty one has nothing in it to list.
    assert.deepEqual((await madeWorktrees(root)).map((f) => [path.basename(f.path), f.kind]),
      [['orphan', 'gone'], ['busy', 'made'], ['by-hand', 'other'], ['clean', 'made'], ['grows', 'made'], ['holds', 'made']]);
    const d = dialog();
    const done = cleanup({ root, input: d.input, output: d.output });
    await d.until('remove the clean worktree? [y/N] ');
    assert.match(d.text, new RegExp(`^worktrees prcoder made, under ${root}:$`, 'm'));
    assert.match(d.text, new RegExp(`in use +${at.busy} \\(busy\\): a prcoder is starting there, so left alone`));
    assert.match(d.text, new RegExp(`clean +${at.clean} \\(clean\\): nothing git lacks`));
    assert.match(d.text, new RegExp(`holds +${at.holds} \\(holds\\): removing it deletes 1 untracked file`));
    assert.match(d.text, new RegExp(`orphan +${at.orphan}: its repository is gone, so git has none of it; \`rm -rf ${at.orphan}\` deletes it`));
    assert.match(d.text, /^1 other directory there is not prcoder's worktree, and left alone$/m);
    d.type('y');
    // A file written while it is asked about is not removed with it: it is
    // asked about again, naming both.
    await d.until(`remove ${at.grows}? [y/N]  removing it deletes 1 untracked file `);
    await fs.writeFile(path.join(at.grows, 'second.txt'), 'x');
    d.type('y');
    await d.until(`remove ${at.grows}? [y/N]  removing it deletes 2 untracked files `);
    assert.match(d.text, new RegExp(`${at.grows} has changed since it was listed`));
    d.type('n');
    await d.until(`remove ${at.holds}? [y/N]`);
    d.type('yes');
    assert.equal(await done, 0);
    assert.match(d.text, new RegExp(`removed ${at.clean}; its branch, clean, is kept`));
    assert.match(d.text, new RegExp(`removed ${at.holds}; its branch, holds, is kept`));
    assert.deepEqual(await Promise.all(Object.entries(at).map(async ([k, p]) => [k, await exists(p)])),
      [['clean', false], ['grows', true], ['holds', false], ['busy', true], ['byHand', true], ['orphan', true], ['empty', false]]);
    assert.match((await run(main, 'branch', '--list', 'clean', 'holds')).stdout, /clean[\s\S]*holds/, 'the branches stay');
  } finally {
    child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A worktree nobody has started prcoder in since the queue was shared can
// still have one of its own, which git would delete without a word. It goes to
// the repository's first, and one that cannot be read keeps its worktree.
test('cleanup moves an old queue out of a worktree before removing it, or leaves the worktree', async () => {
  const { dir, root, main, at } = await fixture();
  try {
    const own = (where) => path.join(where, '.prcoder', 'queue.json');
    await fs.writeFile(own(at.clean), JSON.stringify({ version: 1, items: [{ text: 'still to do' }, { text: 'done', done: true }] }));
    await fs.writeFile(own(at.busy), '{ not json');
    const d = dialog();
    const done = cleanup({ root, input: d.input, output: d.output });
    await d.until('remove the 2 clean worktrees? [y/N] ');
    d.type('y');
    await d.until(`remove ${at.grows}? [y/N]`);
    d.input.end();
    await done;
    assert.match(d.text, new RegExp(`moved 2 queue items from ${at.clean} to its repository's queue$`, 'm'));
    assert.match(d.text, new RegExp(`removed ${at.clean};`));
    assert.equal(await exists(at.clean), false);
    assert.deepEqual((await readStore(sharedQueue(path.join(main, '.git')))).items.map((i) => [i.text, i.done, i.from]),
      [['still to do', false, 'clean'], ['done', true, 'clean']]);
    assert.match(d.text, new RegExp(`not removed: ${at.busy} has a queue of its own that could not be moved.*\\n  ${own(at.busy)} could not be read as a queue`, 'm'));
    assert.equal(await fs.readFile(own(at.busy), 'utf8'), '{ not json');
    assert.doesNotMatch(d.text, new RegExp(`--force ${at.busy}`), 'the command that would delete it is not offered');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// No answer is no: with the input at its end (a pipe, `< /dev/null`), the
// questions get nothing back and nothing is removed.
test('cleanup removes nothing when nobody answers', async () => {
  const { dir, root, at } = await fixture();
  try {
    const d = dialog();
    d.input.end();
    assert.equal(await cleanup({ root, input: d.input, output: d.output }), 0);
    for (const p of [at.clean, at.grows, at.holds, at.busy]) assert.ok(await exists(p), p);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('cleanup with nothing under the root says so', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-cleanup-')));
  try {
    const d = dialog();
    d.input.end();
    await cleanup({ root: path.join(dir, 'nowhere'), input: d.input, output: d.output });
    assert.equal(d.text, `no worktrees prcoder made under ${path.join(dir, 'nowhere')}\n`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A start's line: this repository's worktrees that prcoder made and no
// prcoder is in, but for its own. Not one made by hand, not one in use.
test('the idle worktrees a start counts are prcoder\'s, not in use, and not its own', async () => {
  const { dir, main, at } = await fixture();
  const child = await starting(at.busy);
  try {
    assert.deepEqual(await idleIn(main, { except: at.grows }), [at.clean, at.holds]);
    assert.equal(idleLine([at.clean, at.holds]), '2 worktrees prcoder made for this repository are idle; `prcoder cleanup` lists them and removes what you say');
    assert.equal(idleLine([at.clean]), '1 worktree prcoder made for this repository is idle; `prcoder cleanup` lists them and removes what you say');
    assert.equal(idleLine([]), null);
  } finally {
    child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// One with a prcoder in it is left alone, saying where that prcoder is and
// how many tabs it has open: none is a prcoder likely forgotten as well.
test('cleanup says how many tabs a prcoder it leaves alone has open', async () => {
  const { dir, root, at } = await fixture();
  // And one from before whoami said, whose tabs are not known: not "none".
  const stops = [await running(at.clean, 0), await running(at.holds, 2), await running(at.grows, undefined)];
  try {
    const d = dialog();
    d.input.end();
    await cleanup({ root, input: d.input, output: d.output });
    assert.match(d.text, new RegExp(`in use +${at.clean} \\(clean\\): prcoder at http://localhost:\\d+, no tab open, so left alone`));
    assert.match(d.text, new RegExp(`in use +${at.holds} \\(holds\\): prcoder at http://localhost:\\d+, 2 tabs open, so left alone`));
    assert.doesNotMatch(d.text, new RegExp(`clean +${at.clean}`), 'the one with a prcoder in it is not offered');
    assert.match(d.text, new RegExp(`in use +${at.grows} \\(grows\\): prcoder at http://localhost:\\d+, so left alone`));
  } finally {
    for (const stop of stops) stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A tab opened between the listing and the yes is a coding agent session
// someone is in: the quit is not sent.
test('cleanup does not quit a prcoder a tab has been opened on since it was listed', async () => {
  const { dir, root, at } = await fixture();
  let asked = 0;
  const stop = await running(at.clean, () => (asked++ ? 1 : 0));
  try {
    const d = dialog();
    const done = cleanup({ root, input: d.input, output: d.output });
    await d.until('remove the clean worktree? [y/N] ');
    d.type('n');
    await d.until(`remove ${at.grows}? [y/N]`);
    d.type('n');
    await d.until(`remove ${at.holds}? [y/N]`);
    d.type('n');
    await d.until('It has no tab open. [y/N] ');
    d.type('y');
    await done;
    assert.match(d.text, /not quit: a tab has been opened on http:\/\/localhost:\d+ since/);
    assert.ok(await exists(at.clean));
  } finally {
    stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
