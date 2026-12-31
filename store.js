// What prcoder keeps on disk: the queue, in the repository's git directory, and
// each working copy's own facts -- its port, its caches, which prcoders are
// running in it -- in `.prcoder/`, a directory that ignores itself. "What it
// writes" in README.md lists every one of these files for the user, so a file
// added or renamed here changes that table too.
//
// Neither is one of the user's files, because a tool's working state should
// not be one of the user's artifacts. FUTURE.md was tracked and the PR
// description is public, so every tick of a checkbox wrote something the user
// owns -- and git.js had to hide FUTURE.md from the dirty-file list to stop the
// branch switcher disabling itself permanently. This is the fix for that whole
// class of problem.
//
// One queue for the repository, one flat array, every item visible whatever is
// checked out and whichever working copy prcoder is in. It has been divided
// twice, per branch and then per working copy, and both ways items went out of
// reach with the thing they were filed under: a merged branch's were never
// shown again (#48), and a removed worktree's were deleted with it (#194). So
// an item says which branch it was added on (`from`), and nothing hides it.

import fs from 'node:fs/promises';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const DIR = '.prcoder';
const FILE = 'queue.json';
const PORT_FILE = 'port.json';

// Bump only when an existing field changes meaning. Adding a field does not
// need one: reads fill in what is missing, so an older prcoder skips a field it
// does not know rather than failing on it.
const VERSION = 1;

const dir = (repo) => path.join(repo, DIR);

/**
 * The repository's queue: `prcoder/queue.json` in `common`, the git directory
 * every working copy shares (commonDir in git.js). There because it is the one
 * place all of them agree on -- a submodule and a bare repository have it too,
 * where neither has a main working copy to name -- and because it moves with
 * the repository: a file elsewhere, filed under a hash of the repository's path,
 * would be lost sight of the first time the directory was renamed. Git leaves
 * a directory it does not know alone, `git gc` included, and never lists it.
 *
 * Every function below takes the queue's file, since `--queue` or
 * PRCODER_QUEUE can name another (server.js's main), which is what
 * tools/browser.mjs uses to drive the pane without writing a real queue (#65).
 */
export const sharedQueue = (common) => path.join(common, 'prcoder', FILE);

/** The queue a working copy had of its own, before the repository's was shared (takeIn in queue.js). */
export const ownQueue = (repo) => path.join(dir(repo), FILE);
const portFile = (repo) => path.join(dir(repo), PORT_FILE);

const EMPTY = { version: VERSION, items: [] };

// GitHub's own characters for `owner/name`, since a repo ends up in an href.
const REPO = /^[\w.-]+\/[\w.-]+$/;
const LINK = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/([1-9]\d{0,9})$/;

/** What an item's link on disk says: the number, the repo and, for a pull
 *  request, the kind. Null for anything else, a hand-edit included. */
function link(u) {
  const m = typeof u === 'string' ? LINK.exec(u) : null;
  return m ? { issue: Number(m[3]), repo: m[1], kind: m[2] === 'pull' ? 'pull' : null } : null;
}

/**
 * The link to an item's issue or PR, or null. An item about another repo's
 * carries that repo, and needs no answer from `gh repo view` to link to it;
 * one about this repo's needs `home`, its `owner/name`. Give it an item that
 * has been through pick(), which is what holds `repo` to characters that are
 * safe in an href.
 */
export function issueUrl(i, home) {
  const where = i.repo ?? home;
  return i.issue && where ? `https://github.com/${where}/${i.kind === 'pull' ? 'pull' : 'issues'}/${i.issue}` : null;
}

/**
 * An item as it is written. `issue` is the link, which says which repo and
 * whether it is a pull request, so `repo` and `kind` are not written beside
 * it. A bare number is what files from before the link hold, and pick() reads
 * it as an issue in this repo; it is also what is written for one when `home`
 * is not known yet, the one time there is no link to write.
 *
 * The link is also why VERSION stayed at 1 when `issue` stopped meaning only
 * this repo's. An older prcoder reads a link as no issue at all: it keeps the
 * item and loses its tag, where a number beside a `repo` it does not know would
 * have linked to this repo's issue of that number.
 */
export const toDisk = ({ repo, kind, ...i }, home) =>
  ({ ...i, issue: issueUrl({ ...i, repo, kind }, home) ?? i.issue });

/**
 * Every field, coerced. The client PUTs back the array it was handed, which
 * decorate() in queue.js has added a derived `issueUrl` to — so this
 * constructs rather than spreads. The markdown writer dropped unknown fields
 * for free; JSON would keep them.
 *
 * Constructing is also the whole migration from older prcoders. A `branch` from
 * the per-branch queue goes, and so do `inPr` and `pr` from the description
 * mirror: an item that was mirrored stays in the queue as an ordinary one,
 * because a duplicate of a line already in the description is something you can
 * delete, and an item dropped on the word of a block nobody re-read is not.
 */
export const pick = (i) => ({
  // What makes an item the same one whatever is changed about it, so that a
  // page's changes can be merged into a list others have changed too
  // (mergeQueue in queue.js). Null when it has none that will do; named()
  // gives it one.
  id: typeof i?.id === 'string' && ID.test(i.id) ? i.id : null,
  text: String(i?.text ?? ''),
  done: !!i?.done,
  // The number of the issue or pull request this item is about, if any: one
  // pulled in from the Issues tab, or typed in as a reference (refs() in
  // public/tasks.js). On disk it is the link instead (toDisk), read back here.
  issue: Number.isInteger(i?.issue) ? i.issue : link(i?.issue)?.issue ?? null,
  // Where that is, as `owner/name`, when it is not the repo prcoder is in --
  // null means this one, which is every item from before the field existed.
  // Held to GitHub's own characters, since it ends up in a link's href. A link
  // read from disk always names a repo, this one included; decorate() in
  // queue.js knows which repo that is, and folds it back to null.
  repo: Number.isInteger(i?.issue) && REPO.test(i?.repo ?? '') ? i.repo : link(i?.issue)?.repo ?? null,
  // `issue` or `pull`, so the link goes straight to a pull request's page.
  // Null when nobody asked GitHub, and /issues/N is the link: GitHub
  // redirects it to the pull request when that is what N is. Read back from
  // that link, `issue` is null too, since the two link the same way.
  kind: Number.isInteger(i?.issue) && ['issue', 'pull'].includes(i?.kind) ? i.kind : link(i?.issue)?.kind ?? null,
  // A tombstone, so nothing typed disappears without the Deleted tab to get it
  // back from.
  deleted: !!i?.deleted,
  // When it was ticked, for the Completed tab's order. Meaningless once it is
  // not done, so an untick clears it and a re-tick is stamped afresh.
  doneAt: i?.done && Number.isFinite(i?.doneAt) ? i.doneAt : null,
  // When it was deleted, for the Deleted tab's order, on the same terms.
  deletedAt: i?.deleted && Number.isFinite(i?.deletedAt) ? i.deletedAt : null,
  // The branch checked out where it was added, or null when that is not known.
  // Said on the row, and never used to choose which items are shown. Not
  // called `branch`, which is what the per-branch queue wrote.
  from: typeof i?.from === 'string' && i.from ? i.from : null,
  // When a prcoder began filing it as an issue, while it is at it: what stops
  // another worktree's from filing it too (claimItem in queue.js). The
  // server's alone: a page is never sent it, nor heard about it.
  filing: Number.isFinite(i?.filing) ? i.filing : null,
});

const ID = /^[\w-]{1,64}$/;

/**
 * The items, each with an id no other has. One without -- added by hand, or by
 * whatever else edits the file, or from before there were ids -- or with one
 * already taken gets one worked out from its text, so it is the same at every
 * read until a write puts it in the file: a random one would make a page's own
 * list look like one it had never seen. `salt` keeps apart the same text from
 * two files.
 */
export function named(items, salt = '') {
  const taken = new Set();
  return items.map((i) => {
    let { id } = i;
    for (let n = 0; !id || taken.has(id); n++) {
      id = createHash('sha1').update(JSON.stringify([salt, i.text, n])).digest('hex').slice(0, 20);
    }
    taken.add(id);
    return { ...i, id };
  });
}

/**
 * What we can make of whatever was on disk. `stale` is bytes that are no queue
 * this prcoder knows — a newer version's, a truncated write, a stray character
 * — and are worth keeping, so a caller stops there (readStore, takeIn). `salt`
 * is named()'s.
 */
export function normalise(raw, salt = '') {
  if (raw === '') return { store: EMPTY, stale: false };

  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { store: EMPTY, stale: true }; }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
    return { store: EMPTY, stale: true };
  }
  // A file from a newer prcoder: read nothing rather than guess at a shape we
  // do not know, and keep the bytes so the newer one still has its queue.
  if (Number(parsed.version) > VERSION) return { store: EMPTY, stale: true };

  return {
    store: { version: VERSION, items: named(parsed.items.map(pick), salt) },
    stale: false,
  };
}

/**
 * The queue's directory made, which is done once, by a start (server.js's main),
 * and by takeIn. From then on it not being there means that the
 * repository has been moved or renamed under a running prcoder, and nothing
 * may make it again (gone). For the same reason only a file named with
 * --queue gets its parents too: the repository's has the git directory for one.
 */
export async function makeQueueDir(file, { parents = false } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: parents }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
}

const gone = (file) => new Error(`the queue's directory, ${path.dirname(file)}, is not there; if the repository has been moved or renamed, start prcoder again where it is now`);

/**
 * The queue in `file`; one that is not there is empty, while its directory is
 * (makeQueueDir). One that is there and
 * cannot be read -- a slip in an edit by hand, a newer prcoder's, no
 * permission, no bytes at all, which prcoder never writes -- throws. It must not read as empty: a write merges a page's
 * change into what is read (mergeQueue in queue.js), where empty means that
 * everything was removed elsewhere, and all but the change would be dropped.
 * Nor is it moved aside for a new one, which every worktree's prcoder would
 * then go on from with the real list out of sight. Whoever broke it can mend
 * it, and the pages keep the list they have until then.
 */
export async function readStore(file) {
  const raw = await fs.readFile(file, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return null;
    throw new Error(`the queue in ${file} cannot be read: ${e.message}`);
  });
  if (raw === null) {
    if (await fs.access(path.dirname(file)).then(() => false, () => true)) throw gone(file);
    return EMPTY;
  }
  const { store, stale } = normalise(raw);
  if (stale || !raw.trim()) throw new Error(`${file} is not a queue this prcoder can read, so it is left as it is: mend it, or move it away to start an empty one`);
  return store;
}

/**
 * Written through a temp file and renamed, so a crash mid-write cannot leave a
 * half-written queue — rename within one directory is atomic. Not durable: no
 * fsync, so a power cut can still lose the last write.
 *
 * The pid in the temp name matters. With a fixed one, two prcoder processes
 * writing one file can interleave and rename each other's bytes into place,
 * which is worse than not doing this at all. What keeps one from writing over
 * the other's change is the lock its caller holds (locked).
 *
 * `home` is this repo's `owner/name`, for the links toDisk writes.
 */
export async function writeStore(file, store, { home } = {}) {
  await writeJson(null, file, { ...store, items: store.items.map((i) => toDisk(i, home)), version: VERSION });
}

/**
 * `fn` run while no other prcoder is reading and rewriting `file`, a queue.
 * Every working copy's prcoder writes the one list, and each write is a read,
 * a merge and a rename: two at once would both start from the same list, and
 * the second rename would drop the first's change.
 *
 * A file beside it, made with `wx` so that only one can. What it guards takes
 * milliseconds, so one whose process has gone, or that is LOCK_STALE old --
 * its pid could be another program's by now -- was left by a crash, and is
 * removed and taken. Two that find such a one at the same moment could both
 * take it, which needs two writes racing a crash and is left be. Reading needs
 * no lock: a rename replaces the file whole.
 */
const LOCK_STALE = 5_000;
const LOCK_WAIT = 10_000;
export async function locked(file, fn) {
  const lock = `${file}.lock`;
  const mine = `${process.pid} ${randomUUID()}\n`;
  for (const until = Date.now() + LOCK_WAIT; ;) {
    try {
      await fs.writeFile(lock, mine, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code === 'ENOENT') throw gone(file);
      if (e.code !== 'EEXIST') throw e;
    }
    let held;
    let at;
    try {
      [held, at] = await Promise.all([fs.readFile(lock, 'utf8'), fs.stat(lock)]);
    } catch (e) {
      if (e.code === 'ENOENT') continue;   // let go between the two
      throw e;
    }
    const pid = Number.parseInt(held, 10);
    if (Date.now() - at.mtimeMs > LOCK_STALE || (pid > 0 && !alive(pid))) {
      await fs.rm(lock, { force: true });
      continue;
    }
    if (Date.now() > until) throw new Error(`the queue is being written by another prcoder (process ${pid}); try again, or delete ${lock} if there is none`);
    await sleep(10 + Math.random() * 20);
  }
  try {
    return await fn();
  } finally {
    if (await fs.readFile(lock, 'utf8').catch(() => '') === mine) await fs.rm(lock, { force: true });
  }
}

/** The temp-then-rename write above, for every file prcoder keeps: one in a
 *  working copy's `.prcoder/` (`repo`) gets the directory its .gitignore, and
 *  a queue, which is in none, passes null, and has its directory already
 *  (makeQueueDir). */
async function writeJson(repo, target, obj) {
  if (repo !== null) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (path.dirname(target) === dir(repo)) await writeIgnore(repo);
  }
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(obj, null, 2)}\n`);
  await fs.rename(tmp, target);
}

/**
 * `*` ignores the directory's contents and this file with them, so the repo's
 * own .gitignore needs no entry and a user who never opens the directory never
 * learns it is there. Written only if absent: a hand-written one is theirs.
 */
async function writeIgnore(repo) {
  await fs.writeFile(path.join(dir(repo), '.gitignore'), '*\n', { flag: 'wx' })
    .catch((e) => { if (e.code !== 'EEXIST') throw e; });
}

/**
 * `.prcoder/worktree.json`, in a worktree `prcoder --worktree` made: the mark
 * that it is prcoder's own, with when. A quit reads it (madeHere): a worktree
 * prcoder made, with nothing in it that git lacks, is removed without a
 * question, and one somebody made by hand is always asked about. In the
 * worktree's own directory, so it goes when the worktree does and is never
 * left saying something about a directory made again by hand.
 */
const madeFile = (repo) => path.join(dir(repo), 'worktree.json');
export const markMade = (repo) => writeJson(repo, madeFile(repo), { version: VERSION, made: new Date().toISOString() });
export const madeHere = (repo) => fs.readFile(madeFile(repo), 'utf8').then((t) => typeof JSON.parse(t)?.made === 'string', () => false);

/**
 * `.prcoder/running/<pid>.json`: one file for each prcoder running in this
 * working copy, `{ version, port }`, written as it starts -- with no port yet
 * -- again once it listens, and removed as it exits. What startOnPr's guard
 * in server.js (runningHere) reads to find one on any port: port.json names
 * only the port a run is meant to have, and a run pinned to another (--port,
 * PRCODER_PORT), moved aside to a free one, or unable to write port.json is
 * listening somewhere it does not name. And one with no port is still
 * starting, which a port cannot show at all.
 *
 * `repo` here is the working copy's top level, not the directory prcoder
 * runs in: one started in a subdirectory moves the same files, so it has to
 * find, and be found by, one at the top (server.js's `top`).
 *
 * A file per process, so two that start together never write over each
 * other. One a killed run left is only a pid and a port that no longer
 * answer; the reader is the one to tell it apart and drop it (dropRunning).
 */
const runningDir = (repo) => path.join(dir(repo), 'running');
const runningFile = (repo, pid) => path.join(runningDir(repo), `${pid}.json`);
const startLock = (repo) => path.join(runningDir(repo), 'start.lock');

/** Whether process `pid` is there. EPERM is someone else's, and there. */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * `.prcoder/running/start.lock`, taken for the check and the checkout of a
 * start (claim in server.js): null when this process has it, or the pid of
 * the live one that does. Without it two starts in one working copy each
 * found no record of the other, since neither had written one, and both
 * checked out at once -- one on the other's branch, or both on index.lock.
 *
 * `wx`, so only one creates it. One whose holder has gone (killed mid-start)
 * is removed and taken; a second start removing it at the same moment could
 * take it alongside, which needs two starts racing a crash and is left be.
 */
export async function claimStart(repo) {
  await fs.mkdir(runningDir(repo), { recursive: true });
  await writeIgnore(repo);
  let holder = null;
  for (let tries = 0; tries < 3; tries++) {
    try {
      await fs.writeFile(startLock(repo), `${process.pid}\n`, { flag: 'wx' });
      return null;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    holder = Number((await fs.readFile(startLock(repo), 'utf8').catch(() => '')).trim());
    if (Number.isInteger(holder) && holder > 0 && holder !== process.pid && alive(holder)) return holder;
    // Gone, ours from before, or not a pid; or released between the two reads.
    await fs.rm(startLock(repo), { force: true });
  }
  return holder || 'unknown';
}

/**
 * The start lock released, synchronously, for an exit handler too -- and
 * only when it is this process's, so a late release never frees another's.
 */
export function releaseStart(repo) {
  try {
    if (Number(readFileSync(startLock(repo), 'utf8').trim()) === process.pid) rmSync(startLock(repo), { force: true });
  } catch { /* none to release */ }
}

/** This process's record, listening on `port`, or null while it starts. */
export async function writeRunning(repo, port) {
  await fs.mkdir(runningDir(repo), { recursive: true });
  // The directory's `*` covers running/ too; writeJson writes it only for a
  // file at the top of `.prcoder/`.
  await writeIgnore(repo);
  await writeJson(repo, runningFile(repo, process.pid), { version: VERSION, port });
}

/**
 * Removes `pid`'s record, synchronously, so that a `process.on('exit')`
 * handler can call it. Nothing to remove is not a failure.
 */
export function dropRunning(repo, pid = process.pid) {
  try { rmSync(runningFile(repo, pid), { force: true }); } catch { /* best effort */ }
}

/**
 * Every record, `[{ pid, port }]`, whatever their processes are doing now;
 * `port` is null for one still starting. A file that is not one -- a temp
 * file, the start lock, a hand-edit, a newer prcoder's -- is left out.
 */
export async function readRunning(repo) {
  const names = await fs.readdir(runningDir(repo)).catch(() => []);
  const read = await Promise.all(names.map(async (name) => {
    const m = /^([1-9]\d*)\.json$/.exec(name);
    if (!m) return null;
    try {
      const { version, port } = JSON.parse(await fs.readFile(path.join(runningDir(repo), name), 'utf8'));
      if (Number(version) > VERSION) return null;
      if (port === null) return { pid: Number(m[1]), port: null };
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
      return { pid: Number(m[1]), port };
    } catch {
      return null;
    }
  }));
  return read.filter(Boolean);
}

/**
 * `.prcoder/port.json`: the port this working copy listens on.
 *
 * The seed is a hash of the path (`portFor` in server.js), but the answer lives
 * here, so the URL is a property of the directory rather than a sum anyone
 * wanting it has to recompute. Renaming the directory keeps the bookmark;
 * editing this file pins a port for good, where PRCODER_PORT pins one run.
 *
 * The path is deliberately not recorded alongside it. Copying a working copy
 * wholesale carries this file, and both copies then want one port -- but such a
 * copy carries its queue too, which is the larger surprise, and the collision
 * announces itself on the block. Recording the path would trade that for losing
 * the port on the rename this file exists to survive.
 */
const PORT_MIN = 1024;
const PORT_MAX = 65535;

/**
 * The recorded port, or null. Anything else on disk -- missing, truncated, a
 * hand-edit that is not a port -- reads as null and the caller derives one, the
 * same way normalise() reads damaged bytes as an empty queue rather than
 * throwing at startup.
 */
export async function readPort(repo) {
  const raw = await fs.readFile(portFile(repo), 'utf8').catch(() => '');
  let port;
  try { port = JSON.parse(raw)?.port; } catch { return null; }
  if (!Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX) return null;
  return port;
}

/** Written like the queue: temp file, then a rename, which is atomic in one directory. */
export const writePort = (repo, port) => writeJson(repo, portFile(repo), { version: VERSION, port });

/**
 * `.prcoder/prs.json`: each branch's pull requests as the last lookup by name
 * found them, and when it ran, so a poll can read them by URL instead of
 * searching again (lookupPrs in github.js has the rules). Per working copy, as
 * the port is, so two worktrees on different branches each keep their own;
 * and a cache, so a file it cannot read -- damaged, hand-edited, a newer
 * prcoder's -- is read as empty and overwritten, which costs one search.
 *
 * `{ version, branches: { <branch>: { searched, prs: [{ url, repo, state, unread? }] } } }`,
 * `searched` an ISO time, and `unread` the time a read of that pull request
 * first failed, for one that has failed since; `state` is null only beside
 * `unread`, for a chosen one that has never been read. Only a branch with some are kept: one with none is
 * searched on every poll, as it was before this file, since that is the branch
 * a new one is opened from.
 */
const PRS_FILE = 'prs.json';
const prsFile = (repo) => path.join(dir(repo), PRS_FILE);

// A branch not looked at for this long is dropped on the next write, so the
// file does not keep every branch the working copy has ever had. Coming back
// to one costs a search, which is what it cost before this file.
const FORGET = 30 * 24 * 60 * 60_000;

const STATES = ['OPEN', 'CLOSED', 'MERGED'];

/**
 * One branch's entry, or null for anything that is not one. Each URL is held
 * to the whole of a pull request's link, in `repo`, because the URL becomes an
 * argument to `gh pr view` and `repo` is what is compared with the
 * repositories the caller trusts: a hand-edit may not put a flag in the URL,
 * nor pair a trusted `repo` with a URL somewhere else (docs/Security.md). A
 * search only ever records a pull request under the repository it is in. The
 * two are compared case-blind, as GitHub names them: `repo` is spelled as a
 * remote's URL spells it, and the link as GitHub does.
 */
function prsEntry(e) {
  const searched = Date.parse(e?.searched);
  if (!Number.isFinite(searched) || !Array.isArray(e?.prs)) return null;
  const prs = e.prs.filter((p) => {
    const l = link(p?.url);
    // No state is one chosen and never read (lookupPrs), kept only with the
    // time its reads began failing, so that it can lapse like any other.
    return l?.kind === 'pull' && typeof p.repo === 'string' && l.repo.toLowerCase() === p.repo.toLowerCase()
      && (STATES.includes(p.state) || (p.state === null && Number.isFinite(Date.parse(p.unread))));
  }).map(({ url, repo, state, unread }) => {
    const since = Date.parse(unread);
    return { url, repo, state, ...(Number.isFinite(since) && { unread: since }) };
  });
  return prs.length ? { searched, prs } : null;
}

/**
 * Every branch's entry, by name, with whatever could not be read left out. A
 * Map, since a branch's name is anything git allows: on a plain object a
 * branch called `constructor` reads back a function, and one called
 * `__proto__` is never stored at all.
 */
async function readAllPrs(repo) {
  let parsed;
  try { parsed = JSON.parse(await fs.readFile(prsFile(repo), 'utf8')); } catch { return new Map(); }
  if (Number(parsed?.version) > VERSION || !parsed?.branches || typeof parsed.branches !== 'object') return new Map();
  return new Map(Object.entries(parsed.branches)
    .map(([b, e]) => [b, prsEntry(e)]).filter(([, e]) => e));
}

/** The branch's entry, `{ searched, prs }` with `searched` in ms, or null. */
export const readPrs = async (repo, branch) => (branch && (await readAllPrs(repo)).get(branch)) || null;

/**
 * The branch's entry replaced, or removed with null, and every branch not
 * searched within FORGET dropped. A read, a change and a write: callers hold
 * server.js's lock, so two of these do not interleave. A search in the future
 * -- a clock set back, a file from another machine -- is written as now, so
 * it is forgotten a FORGET from now rather than from then; and so is a failed
 * read in the future, for lookupPrs's UNREAD_FOR.
 */
export async function writePrs(repo, branch, entry, now = Date.now()) {
  const all = await readAllPrs(repo);
  if (entry?.prs.length) all.set(branch, entry);
  else all.delete(branch);
  const branches = Object.fromEntries([...all]
    .map(([b, e]) => [b, { ...e, searched: Math.min(e.searched, now) }])
    .filter(([, e]) => now - e.searched < FORGET)
    .map(([b, e]) => [b, { searched: new Date(e.searched).toISOString(), prs: e.prs.map((p) => (p.unread
      ? { ...p, unread: new Date(Math.min(p.unread, now)).toISOString() } : p)) }]));
  await writeJson(repo, prsFile(repo), { version: VERSION, branches });
}

/**
 * `.prcoder/pulls.json`: the repository's open pull requests and milestones as
 * the queue's PRs tab last read them (repoPulls in github.js), and
 * when. The read takes seconds on a repository with many open -- the figure is
 * in docs/Verifying.md -- so the tab opens from this file at once and reads
 * GitHub behind it. One repository's list, named in the file, so a working copy
 * whose pull requests are now looked for elsewhere (a fork's, a renamed one's)
 * reads GitHub rather than opening on the old list. A cache, as prs.json is:
 * a file that cannot be read -- damaged, hand-edited, a newer prcoder's -- is
 * read as none, which costs one read of GitHub.
 *
 * `{ version, nameWithOwner, read, milestones, pulls, total, listed }`, `read`
 * an ISO time, the rest as repoPulls answers. Two values from a row reach gh:
 * a pull request's number and a milestone's title, through /api/pull/milestone's
 * hold on the listing the tab was shown (pullMove in server.js) -- and a hand-edit
 * can put anything in a row. So a pull request is kept only with an integer number
 * and a URL that is the whole of a pull request link in this repository, compared
 * case-blind as prsEntry compares, and a milestone only with an integer number and
 * a string title. The issues a row closes become links, so their URLs are held
 * to GitHub issue links too (closesOf). The rest of a row is drawn as text, or
 * rendered through the description's allowlist (docs/Security.md), and held to
 * the types the tab draws it by (pullOf).
 */
const PULLS_FILE = 'pulls.json';
const pullsFile = (repo) => path.join(dir(repo), PULLS_FILE);

const sameRepo = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/**
 * The issues a row closes, as the row draws them: each `url` an href, so kept
 * only when it is the whole of that issue's link on GitHub -- in any
 * repository, since a pull request can close another's issue -- and dropped
 * otherwise, which the row draws as this repository's issue of that number.
 * An entry without an integer number is left out.
 */
const closesOf = (list) => (Array.isArray(list) ? list : [])
  .filter((i) => i && Number.isInteger(i.number))
  .map((i) => {
    const l = link(i.url);
    return { ...i, url: l && !l.kind && l.issue === i.number ? i.url : null, title: str(i.title) || `#${i.number}`, milestone: str(i.milestone) };
  });

const str = (v) => (typeof v === 'string' ? v : null);
const count = (v) => (Number.isFinite(v) ? v : 0);

/**
 * A cached row in the shape pullRow (github.js) makes, each field the tab reads
 * held to its type and anything else read as none -- a label that is not a
 * list, a merge word that is a number -- since the tab draws a row by calling
 * string and array methods on them, and one throw there leaves the whole tab
 * undrawn until a read of GitHub replaces the listing. Fields the tab does not
 * read are kept as they are.
 */
const pullOf = (p) => ({
  ...p,
  title: str(p.title) || `#${p.number}`,
  isDraft: p.isDraft === true, isCrossRepository: p.isCrossRepository === true,
  headRefName: str(p.headRefName) ?? '', baseRefName: str(p.baseRefName) ?? '',
  createdAt: str(p.createdAt), updatedAt: str(p.updatedAt), author: str(p.author),
  additions: count(p.additions), deletions: count(p.deletions), changedFiles: count(p.changedFiles), lines: count(p.lines),
  viewed: p.viewed && typeof p.viewed === 'object' && Number.isFinite(p.viewed.p)
    ? { ...p.viewed, full: p.viewed.full === true, label: str(p.viewed.label) ?? '' } : null,
  // MERGE_WORD.UNKNOWN's word: what GitHub not knowing yet reads as.
  merge: str(p.merge) ?? 'checking…',
  reviewDecision: str(p.reviewDecision),
  milestone: Number.isInteger(p.milestone) ? p.milestone : null,
  labels: Array.isArray(p.labels) ? p.labels.filter((l) => typeof l === 'string') : [],
  lead: str(p.lead) ?? '', body: str(p.body) ?? '',
  closes: closesOf(p.closes),
});

/** The listing as read from disk, or null for anything that is not this repository's. */
function pullsEntry(parsed, nameWithOwner) {
  if (!parsed || Number(parsed.version) > VERSION || !sameRepo(parsed.nameWithOwner, nameWithOwner)) return null;
  const read = Date.parse(parsed.read);
  if (!Number.isFinite(read) || !Array.isArray(parsed.pulls) || !Array.isArray(parsed.milestones)) return null;
  const pulls = parsed.pulls.filter((p) => {
    const l = link(p?.url);
    return p && Number.isInteger(p.number) && l?.kind === 'pull' && l.issue === p.number && sameRepo(l.repo, nameWithOwner);
  }).map(pullOf);
  // A due date that is not one is none: dueDay (public/items.js) throws on it.
  const milestones = parsed.milestones.filter((m) => m && Number.isInteger(m.number) && typeof m.title === 'string' && m.title)
    .map((m) => ({ ...m, dueOn: typeof m.dueOn === 'string' && Number.isFinite(Date.parse(m.dueOn)) ? m.dueOn : null }));
  const total = Number.isInteger(parsed.total) ? parsed.total : pulls.length;
  return { read, milestones, pulls, total, listed: pulls.length };
}

/** The last listing written for `nameWithOwner`, `read` in ms, or null. */
export async function readPulls(repo, nameWithOwner) {
  let parsed;
  try { parsed = JSON.parse(await fs.readFile(pullsFile(repo), 'utf8')); } catch { return null; }
  return pullsEntry(parsed, nameWithOwner);
}

/** The listing replaced whole, stamped with when it was read. Not under the server's lock: a temp file and a rename, so a reader sees the old file or the new. */
export const writePulls = (repo, nameWithOwner, listing, now = Date.now()) =>
  writeJson(repo, pullsFile(repo), { version: VERSION, nameWithOwner, ...listing, read: new Date(now).toISOString() });

/**
 * The whole list replaced, coerced on the way in -- and where `doneAt` and
 * `deletedAt` are stamped, because every write passes through here. An item
 * arriving done (or deleted) with no time has just been ticked (or deleted);
 * one already so carries the time it was handed back. Items from before either field
 * existed are stamped by the first write, together, and so sit below anything
 * done or deleted after it.
 */
export const replaceItems = (store, items, now = Date.now()) => ({
  ...store,
  items: items.map(pick).map((i) => ({
    ...i,
    doneAt: i.done && i.doneAt == null ? now : i.doneAt,
    deletedAt: i.deleted && i.deletedAt == null ? now : i.deletedAt,
  })),
});
