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
import { cleanup, idleIn, idleLine, madeWorktrees, moveQueue } from '../worktrees.js';
import { worktreeDir } from '../cli.js';
import { markMade } from '../store.js';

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
// Resolves what to stop; anything but whoami is `other`'s, or a 500.
async function running(where, tabs, other) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (other && req.url !== '/api/whoami') return void other(req, res);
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

const queueOf = (where) => fs.readFile(path.join(where, '.prcoder', 'queue.json'), 'utf8').then((t) => JSON.parse(t).items, () => null);
const texts = async (where) => (await queueOf(where))?.map((i) => i.text) ?? null;
async function putQueue(where, items) {
  await fs.mkdir(path.join(where, '.prcoder'), { recursive: true });
  await fs.writeFile(path.join(where, '.prcoder', 'queue.json'), JSON.stringify({ version: 1, items }));
}
const QUEUE = [{ text: 'to do', issue: 'https://github.com/other/repo/pull/9' }, { text: 'finished', done: true, doneAt: 5 },
  { text: 'thrown out', deleted: true, deletedAt: 6 }, { text: 'also to do' }];

// Only what is on Local, in its order, after what is there; taken off the
// worktree's list as well, so a removal git then refuses leaves one copy.
test('a queue moved with no prcoder in the main working copy is written to its file', async () => {
  const { dir, main, at } = await fixture();
  try {
    await putQueue(at.clean, QUEUE);
    assert.equal(await moveQueue(at.clean, main), 2, 'into a working copy with no queue yet');
    assert.deepEqual(await texts(main), ['to do', 'also to do']);
    assert.equal((await queueOf(main))[0].issue, 'https://github.com/other/repo/pull/9');
    assert.deepEqual(await texts(at.clean), ['finished', 'thrown out']);
    assert.equal(await moveQueue(at.clean, main), 0, 'nothing left to move');
    await putQueue(at.holds, [{ text: 'last' }]);
    assert.equal(await moveQueue(at.holds, main), 1);
    assert.deepEqual(await texts(main), ['to do', 'also to do', 'last']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// With one running there the file is not written behind its back: a page open
// on it would save its own list over the items (POST /api/queue/add).
test('a queue moved while a prcoder is in the main working copy goes through it, or not at all', async () => {
  const { dir, main, at } = await fixture();
  let sent;
  let reply = (res) => res.end('{"added":2}');
  const stop = await running(main, 1, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    sent = { route: `${req.method} ${req.url}`, items: JSON.parse(body).items.map((i) => i.text) };
    reply(res);
  });
  try {
    await putQueue(at.clean, QUEUE);
    // One that refuses, and one from before the route: nothing moves.
    reply = (res) => res.writeHead(500).end('{"error":"disk full"}');
    await assert.rejects(moveQueue(at.clean, main), /disk full/);
    reply = (res) => res.writeHead(404).end('no such route');
    await assert.rejects(moveQueue(at.clean, main), /older prcoder.*restart it/);
    assert.deepEqual(await texts(at.clean), QUEUE.map((i) => i.text));
    reply = (res) => res.end('{"added":2}');
    assert.equal(await moveQueue(at.clean, main), 2);
    assert.deepEqual(sent, { route: 'POST /api/queue/add', items: ['to do', 'also to do'] });
    assert.equal(await queueOf(main), null, 'its file is its own to write');
    assert.deepEqual(await texts(at.clean), ['finished', 'thrown out']);
  } finally {
    stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('cleanup moves a worktree\'s queue before removing it, and keeps the worktree if it cannot', async () => {
  const { dir, root, main, at } = await fixture();
  try {
    await putQueue(at.clean, QUEUE);
    await putQueue(at.holds, [{ text: 'held' }]);
    const clean = dialog();
    const done = cleanup({ root, input: clean.input, output: clean.output });
    // The items are no reason to ask on their own: nothing is lost.
    await clean.until('remove the 2 clean worktrees? [y/N] ');
    assert.match(clean.text, new RegExp(`clean +${at.clean} \\(clean\\): nothing git lacks; its 2 queue items move to the queue in ${main}`));
    clean.type('y');
    await clean.until(`remove ${at.grows}? [y/N]`);
    clean.type('n');
    await clean.until(`remove ${at.holds}? [y/N]  removing it deletes 1 untracked file; its 1 queue item moves to the queue in ${main} `);
    clean.type('n');
    await done;
    assert.match(clean.text, new RegExp(`moved 2 queue items from ${at.clean} to the queue in ${main}`));
    assert.equal(await exists(at.clean), false);
    assert.equal(await exists(at.holds), true);
    assert.deepEqual(await texts(main), ['to do', 'also to do']);

    const stop = await running(main, 1);   // answers 500 to anything but whoami
    try {
      const refused = dialog();
      const again = cleanup({ root, input: refused.input, output: refused.output });
      await refused.until(`remove ${at.grows}? [y/N]`);
      refused.type('n');
      await refused.until(`remove ${at.holds}? [y/N]`);
      refused.type('y');
      await again;
      assert.match(refused.text, new RegExp(`not removed: its queue could not be moved to ${main}: not whoami`));
      assert.deepEqual(await texts(at.holds), ['held']);
      assert.ok(await exists(path.join(at.holds, 'notes.txt')));
    } finally {
      stop();
    }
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
