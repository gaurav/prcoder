// The queue's server side: read it, merge a page's changes into it, and say
// what changed.
//
// The queue is yours and lives only in the repository's git directory
// (sharedQueue in store.js), one for all its working copies. This
// file's imports are the evidence that it goes nowhere else: nothing here reaches GitHub or git, and
// test/queue-local.test.js checks the routes that read and write the list the
// same way, from outside. The one route that reads the queue and then GitHub
// -- the states on the tags, queueStates in server.js -- is deliberately not
// here: it changes nothing in the list, and it asks nothing for a queue with
// no reference in it.

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readStore, writeStore, replaceItems, issueUrl, normalise, named, pick, ownQueue, locked, makeQueueDir } from './store.js';
import * as term from './term.js';

/** Item text, cut to something a status line can hold. */
export const quote = (t) => `'${t.length > 48 ? `${t.slice(0, 47)}…` : t}'`;

/**
 * What changed in the queue, said out loud, for items that all have an id.
 *
 * Returns the lines rather than printing them, which is the only reason the
 * transitions below can be checked without a terminal.
 */
export function queueChanges(was, now) {
  const before = new Map(was.map((i) => [i.id, i]));
  const after = new Set(now.map((i) => i.id));
  const lines = [];
  for (const i of now) {
    const p = before.get(i.id);
    if (!p) lines.push(`queued ${quote(i.text)}`);
    else {
      if (p.text !== i.text) lines.push(`reworded ${quote(p.text)} as ${quote(i.text)}`);
      if (p.done !== i.done) lines.push(`${i.done ? 'ticked' : 'unticked'} ${quote(i.text)}`);
      if (p.deleted !== i.deleted) lines.push(`${i.deleted ? 'deleted' : 'restored'} ${quote(i.text)}`);
    }
  }
  for (const i of was) if (!after.has(i.id)) lines.push(`dropped ${quote(i.text)}`);
  return lines;
}

/**
 * Every item, as stored, with the link to its issue derived. Moving an item out
 * is a separate, one-way route (moveOut in server.js), not a flag this list
 * keeps in step with anything.
 */
export const readQueue = async (file, nameWithOwner) =>
  decorate((await readStore(file)).items, nameWithOwner);

const byId = (items) => new Map(items.map((i) => [i.id, i]));

// How long a claim holds: past any gh call's timeout (RUN_TIMEOUT in
// github.js), after which it was left by a prcoder that died filing.
const CLAIM_FOR = 3 * 60_000;

/**
 * `item`, on a page's list, marked in the file as being filed as an issue, or
 * a throw saying why it is not to be: its place in the queue is gone, it is
 * worded or ticked otherwise there than in `base`, the list the page last had,
 * or another prcoder is filing it. Every worktree shows the one list and hears
 * of a change up to a minute late, so two pages can both offer to file an
 * item, and filing it is the one thing done to one that merging cannot take
 * back. In the file, since that is all two prcoders share, and before GitHub
 * is asked, since that takes seconds. letGo takes the mark off again.
 */
export const claimItem = (file, item, base, { home, now = Date.now() } = {}) => locked(file, async () => {
  const store = await readStore(file);
  const at = byId(store.items).get(item?.id);
  const then = base.find((i) => i?.id === item?.id);
  if (!at) throw new Error('it has already been moved or removed, in another tab or worktree');
  if (then && changed(pick(then), at)) throw new Error('it has been changed since, in another tab or worktree');
  if (at.filing !== null && now - at.filing < CLAIM_FOR) throw new Error('it is being filed as an issue already, in another tab or worktree');
  await writeStore(file, { ...store, items: store.items.map((i) => (i === at ? { ...i, filing: now } : i)) }, { home });
});

/** claimItem's mark taken off item `id`, if it is still in the queue. */
export const letGo = (file, id, { home } = {}) => locked(file, async () => {
  const store = await readStore(file);
  if (!store.items.some((i) => i.id === id && i.filing !== null)) return;
  await writeStore(file, { ...store, items: store.items.map((i) => (i.id === id ? { ...i, filing: null } : i)) }, { home });
});

/** Whether the two differ in anything a person changes about an item: not its place, nor its times. */
const changed = (a, b) => a.text !== b.text || a.done !== b.done || a.deleted !== b.deleted || a.issue !== b.issue;

/**
 * `line`, a list of ids, with those of `source` it lacks put in: each after
 * the one it follows in `source`, one before all that the two have in common
 * at the top, and one after them all at the bottom.
 */
function weave(line, source) {
  const out = [...line];
  const has = new Set(line);
  const last = source.findLastIndex((id) => has.has(id));
  source.forEach((id, n) => {
    if (has.has(id)) return;
    if (n > last) out.push(id);
    else out.splice(n ? out.indexOf(source[n - 1]) + 1 : 0, 0, id);
    has.add(id);
  });
  return out;
}

/**
 * The queue after a page's change: `mine` is the list the page wants, `base`
 * the one it changed to get there, and `theirs` the one in the file, which
 * other tabs and other working copies' prcoders have been changing since the
 * page last looked, up to a minute ago. What the page did is the difference
 * between the first two, and only that is done to the third. Writing `mine`
 * whole, as this once did, took back everything the page had not heard of --
 * rare with one prcoder on the list, and constant with one in each worktree.
 *
 * Per item, by id, and per field: two changes to one item both stand unless
 * they are to the same field, when the later write wins. An item one side
 * removed and the other changed is kept, since a line too many can be deleted
 * and one that has gone cannot be got back. The order is the page's when it
 * moved something, and the file's when it did not.
 */
export function mergeQueue({ base, mine, theirs }) {
  const [was, want, have] = [base, mine, theirs].map(byId);
  const one = (id) => {
    const [b, m, t] = [was.get(id), want.get(id), have.get(id)];
    if (!t) return !b || changed(b, m) ? m : null;
    if (!m) return b && !changed(b, t) ? null : t;
    // No base is an item this page added, in a save whose answer it had not
    // heard when it sent this one: all of it is the page's but the times.
    if (!b) return { ...m, doneAt: m.doneAt ?? t.doneAt, deletedAt: m.deletedAt ?? t.deletedAt, from: t.from, filing: t.filing };
    const mark = (flag, at) => (m[flag] !== b[flag] && m[flag] !== t[flag] ? { [flag]: m[flag], [at]: m[at] } : {});
    return {
      ...t,
      ...(m.text !== b.text && { text: m.text }),
      ...(m.issue !== b.issue && { issue: m.issue, repo: m.repo, kind: m.kind }),
      ...mark('done', 'doneAt'),
      ...mark('deleted', 'deletedAt'),
    };
  };
  const [from, to, now] = [base, mine, theirs].map((l) => l.map((i) => i.id));
  const moved = from.filter((id) => want.has(id)).join() !== to.filter((id) => was.has(id)).join();
  return (moved ? weave(to, now) : weave(now, to)).map(one).filter(Boolean);
}

/**
 * Throws unless a request says what it changed: `items`, the list it wants,
 * and `base`, the one it had, each of its items with an id.
 *
 * The shape is the contract, and it has changed before: a bare array, then
 * `{items, branch}`, then `{items}`. A client that missed a change -- an old
 * tab, a curl copied from somewhere -- is told what to send. Above all one
 * that sends no `base`: its list cannot be told from an order to delete
 * everything it does not mention. In writeQueue rather than at the route,
 * because every write from a page goes through that; and in moveOut
 * (server.js) as well, since by the time its write is refused the issue has
 * been filed.
 */
export function asChange({ items, base }) {
  if (!Array.isArray(items) || !Array.isArray(base)) {
    throw new Error('the queue must be sent as {items, base}, where base is the list as it was before the change; if this is a tab, reload it');
  }
  // One with no id is from a client that read the file itself, where an item
  // added by hand has none. Refused rather than passed over: the merge knows
  // items by id alone, so the same item in `items` would be a new one, and a
  // save that changed nothing would add the whole list again.
  if (!base.every((i) => pick(i).id)) {
    throw new Error('every item in base needs its id: send the list as GET /api/queue gave it, not as the file has it');
  }
}

/**
 * A page's change written: `items`, the list it wants, and `base`, the one it
 * changed (mergeQueue). Answers the list as it now is, which is the page's
 * next base. `branch` is what a new item is marked as added on.
 */
export async function writeQueue(file, { items, base } = {}, { home, branch } = {}) {
  asChange({ items, base });
  return locked(file, async () => {
    const store = await readStore(file);
    const known = new Set([...base.map((i) => i.id), ...store.items.map((i) => i.id)]);
    const mine = named(items.map(pick).map((i) => ({
      ...i, id: i.id ?? randomUUID(), filing: null, from: i.from ?? (known.has(i.id) ? null : branch || null),
    })));
    // What was stored, not what was sent: replaceItems stamps `doneAt` and
    // `deletedAt`, and a client handed back the unstamped list sends it again on
    // its next write, where every item done or deleted since the last poll gets
    // stamped a second time -- all with that write's time, so the Deleted tab's
    // most-recent-first order collapses into a tie.
    const next = replaceItems(store, mergeQueue({ base: base.map(pick), mine, theirs: store.items }));
    for (const line of queueChanges(store.items, next.items)) term.verbose(line);
    await writeStore(file, next, { home });
    return decorate(next.items, home);
  });
}

/**
 * The queue the working copy at `repo` has of its own, from a prcoder older
 * than the shared one, put on the end of `file` -- by a start there, and
 * before its worktree is removed. Its items are marked as added on `from`, and
 * its file is kept beside `file` as `moved-<directory>.json`, not where it
 * was: a removal takes that with the worktree. Answers `{ added, kept }`, or
 * null when it has none.
 *
 * Their ids come from the file's path and their text (named), so the same
 * file read again adds nothing: after a crash between the write and the
 * removal, or when an older prcoder still running there writes its list back.
 * An item whose namesake here has been ticked, deleted or reworded since is
 * added, under an id worked out from that one's: it may be the same work come
 * round again, and a line too many can be deleted.
 * One that cannot be read is left alone and thrown over: its bytes may be a
 * newer prcoder's queue, and a removal must not go ahead on it.
 */
export async function takeIn(repo, file, { from = null } = {}) {
  const own = ownQueue(repo);
  if (own === file || await fs.access(own).then(() => false, () => true)) return null;
  await makeQueueDir(file);
  return locked(file, async () => {
    const raw = await fs.readFile(own, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
    if (raw === null) return null;   // another start took it while this one waited
    const old = normalise(raw, own);
    if (old.stale) throw new Error(`${own} could not be read as a queue, so it is left as it is`);
    const store = await readStore(file);
    const has = byId(store.items);
    const add = [];
    for (const i of old.store.items) {
      let { id } = i;
      while (has.has(id) && changed(has.get(id), i)) id = createHash('sha1').update(id).digest('hex').slice(0, 20);
      if (!has.has(id)) add.push({ ...i, id, from: i.from ?? (from || null) });
    }
    if (add.length) await writeStore(file, { ...store, items: [...store.items, ...add] });
    // Copied and removed, not renamed: a worktree can be on another disk.
    for (let n = 1; ; n++) {
      const kept = path.join(path.dirname(file), `moved-${path.basename(repo)}${n > 1 ? `-${n}` : ''}.json`);
      try {
        await fs.copyFile(own, kept, fs.constants.COPYFILE_EXCL);
      } catch (e) {
        if (e.code === 'EEXIST') continue;
        throw e;
      }
      await fs.rm(own);
      return { added: add.length, kept };
    }
  });
}

/**
 * The link to each item's issue, derived. From nameWithOwner rather than the
 * PR's URL, because that is the repo createIssue actually files into — with a
 * pinned foreign PR the two differ — and because a queue that now works with no
 * PR loaded would otherwise render dead links.
 *
 * The file holds links (toDisk in store.js), so an item read from it names its
 * repo even when that is this one. The page keeps `repo` for another repo's,
 * so this one's is folded back to null here, where nameWithOwner is known.
 */
function decorate(items, nameWithOwner) {
  const home = nameWithOwner?.toLowerCase();
  return items.map(({ filing: _, ...i }) => {
    const here = i.repo?.toLowerCase() === home ? { ...i, repo: null } : i;
    return { ...here, issueUrl: issueUrl(here, nameWithOwner) };
  });
}
