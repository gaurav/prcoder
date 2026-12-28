// The queue lives in its file and nowhere else: neither reading the list nor
// writing it may reach GitHub, or even git. That used to be false by design --
// a queue write rendered the list into the PR description -- and this is what
// says it has stayed false. The one route that goes on from the queue to
// GitHub reads the states its tags show (POST /api/queue/states), and is held
// here to the rest of the promise: one kind of gh call, no git, nothing asked
// for a queue with no reference in it, and the list left as it was. Driven
// over real HTTP, in a process of its own, because the
// server takes its repo from the working directory at import: this file moves
// into a scratch directory first, so the store it writes is a throwaway one.
//
// `gh` and `git` are shell scripts on PATH that log their arguments and fail.
// A route that shells out either leaves a line in the log or fails on the exit
// code, and both are assertions below. POSIX shell, so not on Windows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withGh } from './stub-gh.js';
import { claimItem, writeQueue } from '../queue.js';

const skip = process.platform === 'win32' ? 'the gh and git stubs are sh scripts' : false;

let base;
let server;
let dir;
let log;

before(async () => {
  if (skip) return;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-queue-local-'));
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);
  log = path.join(dir, 'calls.log');
  for (const name of ['gh', 'git']) {
    await fs.writeFile(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit 1\n`, { mode: 0o755 });
  }
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.chdir(dir);
  await fs.mkdir('.prcoder');   // main makes the queue's directory, and does not run here
  ({ server } = await import('../server.js'));
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (skip) return;
  await new Promise((res) => server.close(res));
  await fs.rm(dir, { recursive: true, force: true });
});

const calls = () => fs.readFile(log, 'utf8').then((s) => s.trim().split('\n'), () => []);
const send = (init) => fetch(`${base}/api/queue`, init).then(async (r) => [r.status, await r.json()]);
// Read, or replaced whole, as a page that had just read it would.
const queue = async (items) => (items === undefined ? send() : send({
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items, base: (await send())[1] }),
}));

test('adding, ticking, reordering and deleting queue items runs neither gh nor git', { skip }, async () => {
  const a = { text: 'first', done: false, issue: null, deleted: false };
  const b = { text: 'second', done: false, issue: null, deleted: false };
  for (const items of [[a], [a, b], [{ ...a, done: true }, b], [b, { ...a, done: true }],
    [{ ...b, deleted: true }, { ...a, done: true }]]) {
    const [status] = await queue(items);
    assert.equal(status, 200);
  }
  const [status, items] = await queue();
  assert.equal(status, 200);
  assert.deepEqual(items.map((i) => [i.text, i.done, i.deleted]), [['second', false, true], ['first', true, false]]);
  assert.deepEqual(await calls(), []);
  // And the list is where it says it is.
  const stored = JSON.parse(await fs.readFile(path.join(dir, '.prcoder', 'queue.json'), 'utf8'));
  assert.equal(stored.items.length, 2);
});

// Every key the tests' items could have, unless a test names its own: the
// page sends the tags it has on screen.
const ALL = ['o/r#7', 'other/repo#9', 'o/r#11'];
const states = (tab, keys = ALL) => fetch(`${base}/api/queue/states`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tab, keys }),
}).then(async (r) => [r.status, await r.json()]);

test('the states of a queue with no reference in it are read without gh or git', { skip }, async () => {
  const before = await calls();
  for (const tab of ['local', 'done']) {
    const [status, answer] = await states(tab);
    assert.equal(status, 200);
    assert.deepEqual([answer.states, answer.unchecked], [{}, null]);
  }
  assert.deepEqual(await calls(), before);
});

// The stub gh exits 1 and prints nothing, which is gh not getting an answer:
// a 200 that says so, since this is asked every minute and an error would be
// a line in the server's terminal each time.
test('the states of a referenced item are one gh api call per repository, no git, and no change to the queue', { skip }, async () => {
  const plain = { text: 'plain', done: false, issue: null, deleted: false };
  const open = { text: 'about a pull request', done: false, issue: 7, repo: 'o/r', kind: 'pull', deleted: false };
  const ticked = { text: 'about an issue', done: true, issue: 9, repo: 'other/repo', kind: 'issue', deleted: false };
  const gone = { text: 'deleted', done: false, issue: 11, repo: 'o/r', kind: 'issue', deleted: true };
  await queue([plain, open, ticked, gone]);
  const [, stored] = await queue();
  const before = await calls();
  const asked = async (tab) => {
    const from = (await calls()).length;
    const [status, answer] = await states(tab);
    assert.equal(status, 200);
    assert.deepEqual(answer.states, {});
    return { answer, lines: (await calls()).slice(from) };
  };
  // Local asks about the open item only: not the ticked one, not the deleted.
  const local = await asked('local');
  assert.match(local.answer.unchecked, /^o\/r: /);
  assert.equal(local.lines.length, 1);
  assert.match(local.lines[0], /^gh api graphql .*\bi7: issueOrPullRequest\(number:7\).* -f owner=o -f repo=r$/);
  assert.doesNotMatch(local.lines[0], /\bi(9|11): /);
  const done = await asked('done');
  assert.equal(done.lines.length, 1);
  assert.match(done.lines[0], /^gh api graphql .*\bi9: .* -f owner=other -f repo=repo$/);
  assert.equal((await calls()).length, before.length + 2);
  // Asking changed nothing.
  assert.deepEqual((await queue())[1], stored);
});

// The page sends the keys of the tags on screen. They narrow what the queue
// file holds and never add to it: a key for something no item on the tab is
// about reaches no gh call, and neither does an empty list.
test('the keys the page sends narrow the file\'s references and never add one', { skip }, async () => {
  const a = { text: 'a', done: false, issue: 7, repo: 'o/r', kind: 'pull', deleted: false };
  const b = { text: 'b', done: false, issue: 8, repo: 'o/r', kind: 'pull', deleted: false };
  await queue([a, b]);
  const asked = async (keys) => {
    const from = (await calls()).length;
    const [status] = await states('local', keys);
    assert.equal(status, 200);
    return (await calls()).slice(from);
  };
  const one = await asked(['O/R#8']);
  assert.equal(one.length, 1);
  assert.match(one[0], /\bi8: /);
  assert.doesNotMatch(one[0], /\bi7: /);
  assert.deepEqual(await asked(['evil/repo#1', 'o/r#99', 'other/repo#9']), []);
  assert.deepEqual(await asked([]), []);
});

// The page puts the tags it asked about longest ago first (dueKeys), and past
// the ceiling on gh calls that is what gets every repository its turn: in the
// file's order, four that always refuse were asked about at every poll and
// the fifth never was (the review of #232).
test('past the ceiling on calls, the repositories asked about are the first the page names, whatever the file\'s order', { skip }, async () => {
  const repos = ['o/a', 'o/b', 'o/c', 'o/d', 'o/e'];
  for (const [tab, done] of [['local', false], ['done', true]]) {
    await queue(repos.map((repo) => ({ text: repo, done, issue: 1, repo, kind: 'pull', deleted: false })));
    const from = (await calls()).length;
    const [status, answer] = await states(tab, ['O/E#1', 'o/d#1', 'o/c#1', 'o/b#1', 'o/a#1']);
    assert.equal(status, 200);
    assert.deepEqual(answer.skipped, ['o/a#1'], tab);
    assert.deepEqual((await calls()).slice(from).map((l) => l.match(/-f repo=(\w+)$/)[1]).sort(), ['b', 'c', 'd', 'e'], tab);
  }
});

test('states are read for the two tabs that draw them and nothing else the page names', { skip }, async () => {
  const before = await calls();
  for (const tab of ['deleted', 'issues', '', undefined, 7, ['local']]) {
    const [status, answer] = await states(tab);
    assert.equal(status, 500, String(tab));
    assert.match(answer.error, /local or done/);
  }
  for (const keys of [null, 'o/r#7', [7], [null]]) {
    const [status, answer] = await states('local', keys);
    assert.equal(status, 500, JSON.stringify(keys));
    assert.match(answer.error, /keys/);
  }
  assert.deepEqual(await calls(), before);
});

// Two tabs asking about the same tags share one read, and the second to ask
// must not take the answer for one as new as its own question: a pull request
// merged in between is still open in it. `age` is how long before the request
// its read began, so the page can date it by its own clock (loadStates).
test('a request that joins a read already under way is told how long before it that read began', { skip }, async () => {
  await queue([{ text: 'a', done: false, issue: 7, repo: 'o/r', kind: 'pull', deleted: false }]);
  await withGh((d) => `echo x >> "${d}/calls"\nwhile [ ! -e "${d}/go" ]; do sleep 0.05; done\n`
    + `echo '{"data":{"repository":{"i7":{"__typename":"PullRequest","title":"t","url":"https://github.com/o/r/pull/7","state":"OPEN","isDraft":false}}}}'`, async (d) => {
    const first = states('local');
    while (!await fs.access(path.join(d, 'calls')).then(() => true, () => false)) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 300));
    const second = states('local');
    await new Promise((r) => setTimeout(r, 100));
    await fs.writeFile(path.join(d, 'go'), '');
    const [[, a], [, b]] = await Promise.all([first, second]);
    assert.equal(await fs.readFile(path.join(d, 'calls'), 'utf8'), 'x\n', 'one read for both');
    assert.deepEqual(b.states, a.states);
    assert.equal(b.states['o/r#7'].state, 'OPEN');
    // The read began for the first request, and at least the wait before the second.
    assert.equal(a.age, 0);
    assert.ok(b.age >= 300 && b.age < 5000, `age ${b.age}`);
    // A time by this clock is no use to a page on another machine's.
    assert.equal('read' in b, false);
  });
});

// Last in the file, with the four after it: they give the server its repository's name, for good.
test('the PRs listing says how long before the request it was read, and a fresh one 0', { skip }, async () => {
  const pulls = (fresh) => fetch(`${base}/api/pulls`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fresh }),
  }).then(async (r) => [r.status, await r.json()]);
  const none = '{"data":{"repository":{"milestones":{"pageInfo":{"hasNextPage":false},"nodes":[]},"pullRequests":{"totalCount":0,"pageInfo":{"hasNextPage":false},"nodes":[]}}}}';
  await withGh(() => `case "$1" in\nrepo) echo '{"nameWithOwner":"o/r","defaultBranchRef":{"name":"main"}}';;\n*) echo '${none}';;\nesac`, async (d) => {
    // Asking for the name asks git for the remotes as well: this git has none.
    await fs.writeFile(path.join(d, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const [status, first] = await pulls(true);
    assert.equal(status, 200, JSON.stringify(first));
    assert.equal(first.age, 0);
    await new Promise((r) => setTimeout(r, 300));
    const [, held] = await pulls(false);
    assert.ok(held.age >= 300 && held.age < 5000, `age ${held.age}`);
    assert.equal('read' in held, false);
  });
});

test('the open pull requests are answered with the repository they are in, so that an empty list still says whose it is', { skip }, async () => {
  await withGh(() => `case "$1" in\nrepo) echo '{"nameWithOwner":"o/r","defaultBranchRef":{"name":"main"}}';;\n*) echo '[]';;\nesac`, async (d) => {
    await fs.writeFile(path.join(d, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const r = await fetch(`${base}/api/prs`);
    assert.deepEqual([r.status, await r.json()], [200, { repo: 'o/r', prs: [] }]);
  });
});

// Every worktree shows the one list, so two pages can both have an item one of
// them has just filed. The stub gh fails, and would leave a line in the log.
test('an item removed or changed elsewhere since the page read it is not filed', { skip }, async () => {
  const [, read] = await queue([{ text: 'filed elsewhere' }, { text: 'reworded elsewhere' }, { text: 'same' }]);
  await withGh(() => `case "$1" in\nrepo) echo '{"nameWithOwner":"o/r","defaultBranchRef":{"name":"main"}}';;\n*) echo x >> "$(dirname "$0")/filed"; echo https://github.com/o/r/issues/5;;\nesac`, async (d) => {
    await fs.writeFile(path.join(d, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const [, now] = await queue([{ ...read[1], text: 'new words' }, read[2]]);
    const file = (index) => fetch(`${base}/api/queue/to-issue`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: read, base: read, index }),
    }).then(async (r) => [r.status, await r.json()]);
    for (const [index, why] of [[0, /already been moved or removed/], [1, /has been changed/]]) {
      const [status, answer] = await file(index);
      assert.equal(status, 500);
      assert.match(answer.error, why);
    }
    await assert.rejects(fs.access(path.join(d, 'filed')), 'nothing was filed');
    assert.deepEqual((await queue())[1], now);
    const [status, left] = await file(2);
    assert.equal(status, 200, JSON.stringify(left));
    assert.deepEqual(left.map((i) => i.text), ['new words']);
  });
});

// A tab from before a save said what it changed outlives its prcoder, and its
// next poll gives it items with ids. Refused only by the save that follows the
// filing, each press would leave another issue behind it.
test('a filing that does not say what list it changed is refused before GitHub is asked', { skip }, async () => {
  const [, read] = await queue([{ text: 'from an old tab' }]);
  await withGh(() => `case "$1" in\nrepo) echo '{"nameWithOwner":"o/r","defaultBranchRef":{"name":"main"}}';;\n*) echo x >> "$(dirname "$0")/filed"; echo https://github.com/o/r/issues/5;;\nesac`, async (d) => {
    await fs.writeFile(path.join(d, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    for (const body of [{ items: read, index: 0 }, { items: read, base: null, index: 0 }]) {
      const r = await fetch(`${base}/api/queue/to-issue`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(r.status, 500);
      assert.match((await r.json()).error, /must be sent as \{items, base\}/);
      await assert.rejects(fs.access(path.join(d, 'filed')), 'nothing was filed');
    }
  });
  assert.deepEqual((await queue())[1], read);
});

// The filing takes seconds, and another worktree's prcoder has a lock and a
// serial chain of its own: the claim in the file is all the two share.
test('an item another prcoder is filing is refused, and one that could not be filed is let go', { skip }, async () => {
  const [, read] = await queue([{ text: 'to file' }]);
  const press = () => fetch(`${base}/api/queue/to-issue`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: read, base: read, index: 0 }),
  }).then(async (r) => [r.status, await r.json()]);
  const file = path.join(dir, '.prcoder', 'queue.json');
  await withGh((d) => `while [ ! -e "${d}/go" ]; do sleep 0.05; done\ncat "${d}/go" >&2; exit 1`, async (d) => {
    const first = press();
    while (!/"filing": \d/.test(await fs.readFile(file, 'utf8'))) await new Promise((r) => setTimeout(r, 10));
    await assert.rejects(claimItem(file, read[0], read), /being filed/, 'as the other prcoder would ask');
    await fs.writeFile(path.join(d, 'go'), 'no network');
    assert.equal((await first)[0], 500);
  });
  assert.deepEqual((await queue())[1], read);
  await claimItem(file, read[0], read);
});

// The issue is there by then, so the message has its link: without one, the
// natural next press files a second.
test('an item changed elsewhere while it was being filed stays, and the error links the issue', { skip }, async () => {
  const [, read] = await queue([{ text: 'old words' }]);
  const file = path.join(dir, '.prcoder', 'queue.json');
  await withGh((d) => `while [ ! -e "${d}/go" ]; do sleep 0.05; done\necho https://github.com/o/r/issues/5`, async (d) => {
    const filing = fetch(`${base}/api/queue/to-issue`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: read, base: read, index: 0 }),
    }).then(async (r) => [r.status, await r.json()]);
    while (!/"filing": \d/.test(await fs.readFile(file, 'utf8'))) await new Promise((r) => setTimeout(r, 10));
    await writeQueue(file, { items: [{ ...read[0], text: 'new words' }], base: read });
    await fs.writeFile(path.join(d, 'go'), '');
    const [status, { error }] = await filing;
    assert.equal(status, 500);
    assert.match(error, /^moved to https:\/\/github\.com\/o\/r\/issues\/5, but the queue still lists it: it was changed meanwhile/);
  });
  const [, left] = await queue();
  assert.deepEqual(left.map((i) => i.text), ['new words']);
  await claimItem(file, left[0], left);   // let go, so it is not held for three minutes
});
