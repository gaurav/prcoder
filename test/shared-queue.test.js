// One queue for every working copy of a repository: how a page's changes are
// merged into the list as it now stands (mergeQueue), what keeps two prcoders
// from writing it at once (locked), and how a queue from when each working
// copy had its own comes in (takeIn). The file is one a test names; where
// server.js keeps it is sharedQueue.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mergeQueue, readQueue, writeQueue, takeIn } from '../queue.js';
import { locked, pick, sharedQueue } from '../store.js';

let dir;
let file;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-shared-'));
  file = sharedQueue(path.join(dir, '.git'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const item = (id, over = {}) => pick({ id, text: id, ...over });
const list = (...ids) => ids.map((i) => (typeof i === 'string' ? item(i) : i));
const ids = (items) => items.map((i) => i.id).join(' ');
const merged = (base, mine, theirs) => mergeQueue({ base, mine, theirs });

test('the queue is in the git directory every working copy shares', () => {
  assert.equal(sharedQueue('/r/.git'), path.join('/r/.git', 'prcoder', 'queue.json'));
});

test('with nothing changed elsewhere, the page\'s list is what is kept', () => {
  const base = list('a', 'b', 'c');
  assert.equal(ids(merged(base, list('c', 'a', 'b'), base)), 'c a b', 'a move');
  assert.equal(ids(merged(base, list('a', 'c'), base)), 'a c', 'a removal');
  assert.equal(ids(merged(base, list('n', 'a', 'b', 'c'), base)), 'n a b c', 'an addition at the top');
  assert.equal(ids(merged(base, list('a', 'b', 'c', 'n'), base)), 'a b c n', 'and at the bottom');
});

test('an item added elsewhere is kept, by a page that has not heard of it', () => {
  const base = list('a', 'b');
  assert.equal(ids(merged(base, list('a', 'b'), list('a', 'b', 'x'))), 'a b x');
  assert.equal(ids(merged(base, list('b', 'a'), list('a', 'b', 'x'))), 'b a x', 'through a move');
  assert.equal(ids(merged(base, list('b', 'a'), list('x', 'a', 'b'))), 'x b a', 'and at the top');
  assert.equal(ids(merged(base, list('a', 'b', 'n'), list('a', 'b', 'x'))), 'a b x n', 'each end keeps both');
  assert.equal(ids(merged(base, list('n', 'a', 'b'), list('x', 'a', 'b'))), 'n x a b');
  assert.equal(ids(merged([], list('n'), list('x'))), 'x n', 'from a page that had none');
});

test('two items with the same text are two items', () => {
  const out = merged([], [item('n', { text: 'fix the tests' })], [item('x', { text: 'fix the tests' })]);
  assert.equal(out.length, 2);
});

test('changes to different items, or to different parts of one, are all kept', () => {
  const base = list('a', 'b');
  const out = merged(base, [item('a', { done: true }), item('b')], [item('a', { text: 'reworded' }), item('b', { deleted: true, deletedAt: 5 })]);
  assert.deepEqual(out.map((i) => [i.text, i.done, i.deleted]), [['reworded', true, false], ['b', false, true]]);
});

test('an item only one side changed is not put back by the other', () => {
  const base = [item('a', { done: true, doneAt: 5 })];
  const [out] = merged(base, base, [item('a')]);
  assert.deepEqual([out.done, out.doneAt], [false, null], 'unticked elsewhere');
});

test('a tick both sides made keeps the time it already has', () => {
  const [out] = merged(list('a'), [item('a', { done: true })], [item('a', { done: true, doneAt: 5 })]);
  assert.equal(out.doneAt, 5);
});

test('an item removed elsewhere stays removed, unless this page changed it', () => {
  const base = list('a', 'b');
  assert.equal(ids(merged(base, list('a', 'b'), list('b'))), 'b');
  assert.equal(ids(merged(base, [item('a', { text: 'reworded' }), item('b')], list('b'))), 'a b');
});

test('a removal does not take an item that was changed elsewhere since', () => {
  const base = [item('a', { deleted: true, deletedAt: 5 })];
  assert.equal(ids(merged(base, [], [item('a')])), 'a', 'restored in another tab while this one emptied Deleted');
});

test('an item sent again, before the page has heard it was added, is one item', () => {
  const out = merged([], [item('n', { done: true })], [item('n')]);
  assert.deepEqual(out.map((i) => [i.id, i.done]), [['n', true]]);
});

test('a write answers with the merged list, and says which branch a new item was added on', async () => {
  const first = await writeQueue(file, { items: [{ text: 'one' }], base: [] }, { branch: 'topic' });
  assert.match(first[0].id, /^[\w-]{8,}$/);
  assert.equal(first[0].from, 'topic');
  const second = await writeQueue(file, { items: [{ text: 'two' }], base: [] }, { branch: 'main' });
  assert.deepEqual(second.map((i) => [i.text, i.from]), [['one', 'topic'], ['two', 'main']]);
  // An edit on another branch does not move it there.
  const third = await writeQueue(file, { items: [{ ...first[0], done: true }], base: first }, { branch: 'main' });
  assert.deepEqual(third.map((i) => [i.text, i.done, i.from]), [['one', true, 'topic'], ['two', false, 'main']]);
  assert.deepEqual(await readQueue(file), third);
});

test('a write that does not say what list it changed is refused, and changes nothing', async () => {
  await writeQueue(file, { items: [{ text: 'one' }], base: [] });
  for (const body of [{ items: [] }, { items: [], base: null }, { base: [] }, { items: {}, base: [] }]) {
    await assert.rejects(writeQueue(file, body), /must be sent as \{items, base\}/);
  }
  assert.equal((await readQueue(file)).length, 1);
});

// Something else may edit the file, and it will not write ids. They have to
// be the same from one read to the next, or a page's own list would look like
// one it had never seen.
test('items written by hand without an id read with the same one each time', async () => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ version: 1, items: [{ text: 'x' }, { text: 'x' }, { id: 'dup', text: 'y' }, { id: 'dup', text: 'z' }, { id: '../no', text: 'w' }] }));
  const read = await readQueue(file);
  assert.equal(new Set(read.map((i) => i.id)).size, 5);
  assert.deepEqual(await readQueue(file), read);
  const ticked = await writeQueue(file, { items: read.map((i, n) => ({ ...i, done: n === 1 })), base: read });
  assert.deepEqual(ticked.map((i) => i.done), [false, true, false, false, false]);
});

// Read as empty, a file that cannot be read is one from which everything was
// removed elsewhere, and the merge would write back only what this page changed.
test('a queue that cannot be read is not written over, by a save or an old queue coming in', { skip: process.platform === 'win32' && 'chmod' }, async () => {
  const base = await writeQueue(file, { items: [{ text: 'one' }, { text: 'two' }], base: [] });
  const wt = path.join(dir, 'wt');
  await oldQueue(wt, [{ text: 'old' }]);
  const good = await fs.readFile(file, 'utf8');
  const newer = good.replace('"version": 1', '"version": 99');
  assert.notEqual(newer, good);
  for (const [bytes, mode] of [[good.replace(/}\s*]/, '},]'), 0o644], [newer, 0o644], [good, 0o000]]) {
    await fs.writeFile(file, bytes);
    await fs.chmod(file, mode);
    await assert.rejects(readQueue(file), /queue\.json/);
    await assert.rejects(writeQueue(file, { items: [{ ...base[0], done: true }, base[1]], base }), /queue\.json/);
    await assert.rejects(takeIn(wt, file), /queue\.json/);
    await fs.chmod(file, 0o644);
    assert.equal(await fs.readFile(file, 'utf8'), bytes);
  }
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['queue.json']);
  assert.ok(await fs.readFile(own(wt), 'utf8'), 'the old queue is still where it was');
});

test('a lock that cannot be read is an error, not a wait for ever', { skip: process.platform === 'win32' && 'chmod', timeout: 5000 }, async () => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.lock`, 'x', { mode: 0o000 });
  await assert.rejects(locked(file, async () => 'ran'), { code: 'EACCES' });
});

test('writers in several processes lose none of each other\'s items', async () => {
  const code = `
    import { writeQueue } from ${JSON.stringify(new URL('../queue.js', import.meta.url).href)};
    const [, file, name] = process.argv;
    for (let n = 0; n < 15; n++) await writeQueue(file, { items: [{ text: name + n }], base: [] });`;
  const ran = await Promise.all(['a', 'b', 'c', 'd'].map((name) =>
    once(spawn(process.execPath, ['--input-type=module', '-e', code, file, name], { stdio: 'inherit' }), 'exit')));
  assert.deepEqual(ran.map(([c]) => c), [0, 0, 0, 0]);
  assert.equal(new Set((await readQueue(file)).map((i) => i.text)).size, 60);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['queue.json'], 'no lock or temp file left');
});

test('a lock whose holder has gone, or that is far too old, is taken', async () => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const gone = spawn(process.execPath, ['-e', '']);
  await once(gone, 'exit');
  await fs.writeFile(`${file}.lock`, `${gone.pid} x\n`);
  assert.equal(await locked(file, async () => 'ran'), 'ran');
  await fs.writeFile(`${file}.lock`, `${process.pid} x\n`);
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(`${file}.lock`, old, old);
  assert.equal(await locked(file, async () => 'ran'), 'ran');
  await assert.rejects(locked(file, async () => { throw new Error('no'); }), /^Error: no$/);
  await assert.rejects(fs.access(`${file}.lock`), 'let go after a failure too');
});

// Before the queue was shared, each working copy had its own.
const own = (repo) => path.join(repo, '.prcoder', 'queue.json');
async function oldQueue(repo, items) {
  await fs.mkdir(path.dirname(own(repo)), { recursive: true });
  await fs.writeFile(own(repo), typeof items === 'string' ? items : JSON.stringify({ version: 1, items }));
}

test('a working copy\'s own queue goes on the end of the shared one, once, and its file is kept', async () => {
  const wt = path.join(dir, 'wt');
  await writeQueue(file, { items: [{ text: 'shared' }], base: [] }, { branch: 'main' });
  await oldQueue(wt, [{ text: 'open' }, { text: 'shared' }, { text: 'ticked', done: true, doneAt: 5 }]);
  assert.deepEqual(await takeIn(wt, file, { from: 'topic' }), { added: 3, kept: `${own(wt)}.moved` });
  const now = await readQueue(file);
  assert.deepEqual(now.map((i) => [i.text, i.from, i.doneAt]),
    [['shared', 'main', null], ['open', 'topic', null], ['shared', 'topic', null], ['ticked', 'topic', 5]]);
  assert.equal(await takeIn(wt, file), null, 'nothing left to take');
  // A crash after the write and before the rename leaves both.
  await fs.rename(`${own(wt)}.moved`, own(wt));
  assert.equal((await takeIn(wt, file, { from: 'topic' })).added, 0);
  assert.deepEqual(await readQueue(file), now);
  // An older prcoder still running there writes the file again.
  await oldQueue(wt, [{ text: 'open' }, { text: 'later' }]);
  assert.deepEqual(await takeIn(wt, file, { from: 'topic' }), { added: 1, kept: `${own(wt)}.moved-2` });
});

test('an old queue that cannot be read is left where it is, and said', async () => {
  await oldQueue(dir, '{ not json');
  await assert.rejects(takeIn(dir, file), /could not be read/);
  assert.equal(await fs.readFile(own(dir), 'utf8'), '{ not json');
});

test('a queue kept in the old place on purpose is not taken into itself', async () => {
  await oldQueue(dir, [{ text: 'a' }]);
  assert.equal(await takeIn(dir, own(dir)), null);
  assert.equal((await readQueue(own(dir))).length, 1);
});
