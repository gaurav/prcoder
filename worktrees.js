// The worktrees `prcoder --worktree` made, once the prcoder that made one has
// gone: `prcoder cleanup`, which lists every one of them and removes what it
// is told to, and the line a start prints about this repository's idle ones.
// A quit offers to remove the worktree it is in, but a prcoder that ends any
// other way -- its terminal closed, a kill, a crash, a second Ctrl-C -- or is
// answered `k` leaves it, and nothing else would ever mention it again
// (docs/Worktrees.md, "Cleaning up").
//
// Run from server.js before term.init(), as choose.js is, so it writes plain
// lines and asks with readline; nothing here touches the terminal at import.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { worktreeLoss, commitsOnlyHere, removeWorktree, linkedWorktree, workTreeTop, worktrees, currentBranch } from './git.js';
import { readRunning, readStore, alive, madeHere } from './store.js';
import { readQueue, writeQueue } from './queue.js';
import { removalCost, removalClauses, stays, queueItems } from './cli.js';
import { TABS } from './public/items.js';

/** Where `--worktree` makes its worktrees: PRCODER_WORKTREES, or ~/.prcoder/worktrees. */
export const worktreesRoot = () => (process.env.PRCODER_WORKTREES
  ? path.resolve(process.env.PRCODER_WORKTREES) : path.join(os.homedir(), '.prcoder', 'worktrees'));

/**
 * What answers `GET /api/whoami` on localhost:`port`, parsed, or a throw when
 * nothing answers in time or the answer is not JSON. The one probe of another
 * port, for whoHasPort and runningHere in server.js, and prcoderIn.
 */
export async function whoami(port) {
  const res = await fetch(`http://localhost:${port}/api/whoami`, { signal: AbortSignal.timeout(2000) });
  return res.json();
}

/**
 * The prcoder running in the working copy at `where`, as `{ url, tabs }` --
 * where it is, and how many tabs it has open, undefined for one from before
 * `whoami` said: read as 0, a prcoder with tabs open would be called
 * forgotten -- or null when none answers there. From that working copy's own running records,
 * each asked who it is: a pid can be reused and a port taken by something
 * else, and only `whoami` saying it is a prcoder in that working copy counts.
 * A record whose process has gone is passed over and left, since it is that
 * working copy's to drop (runningHere in server.js). `where` is the top level
 * as git spells it, which is what `whoami` answers with.
 */
export async function prcoderIn(where) {
  const live = (await readRunning(where)).filter(({ pid, port }) => port && pid !== process.pid && alive(pid));
  const answers = await Promise.all(live.map(({ port }) => whoami(port).then((other) => ({ port, other }), () => null)));
  const found = answers.find((a) => a?.other?.prcoder && (a.other.top ?? a.other.repo) === where);
  return found ? { url: `http://localhost:${found.port}`, tabs: found.other.tabs } : null;
}

/**
 * Whether a prcoder is in the working copy at `where`: prcoderIn's answer, `'starting'`
 * for one whose record has no port yet (it is about to start an agent there),
 * or null. What keeps cleanup's hands off a worktree that is in use.
 */
export async function inUse(where) {
  const records = (await readRunning(where)).filter(({ pid }) => pid !== process.pid && alive(pid));
  if (records.some(({ port }) => !port)) return 'starting';
  return prcoderIn(where);
}

/**
 * Whether removing a worktree whose `lose` (worktreeLosses) is `now` deletes
 * nothing that a question showing `shown` did not name. The agent, or anyone,
 * goes on writing while a question waits, so a yes is held to what it was
 * asked about: deciding from the copy read when the question went up once
 * force-removed twenty files that only one had been named among. `lose` alone
 * is compared: `force` is whether it names uncommitted changes or untracked
 * files, so the same list is the same `force`. That is what lets the page,
 * which is never told `force`, hold its Remove to the list it showed
 * (POST /api/quit in server.js).
 */
export const sameLoss = (shown, now) => Boolean(now) && JSON.stringify(now.lose) === JSON.stringify(shown);

// How long moveQueue waits for the prcoder in the main working copy to take the
// items: its writes queue behind whatever gh or git call it is on.
export const MOVE_TIMEOUT = 10_000;

/**
 * Moves what is on Local in the queue of the worktree at `from` to the end of
 * the queue of `main`, the main working copy, as the worktree is about to be
 * removed, and answers how many went. Completed and Deleted are left: they
 * are done with, and go with the worktree.
 *
 * Through the prcoder in `main` when one is running there, never its file:
 * a page open on it saves its own whole list, and one not told of the items
 * would erase them with its next edit (POST /api/queue/add in server.js). A
 * throw is a queue that was not moved, and the caller must then keep the
 * worktree, which has the only copy.
 *
 * Written there first and taken off here after, as moveOut in server.js does:
 * what fails in between leaves two copies rather than none. Taken off at all,
 * though the worktree is going, because git can still refuse the removal.
 */
export async function moveQueue(from, main) {
  const { items } = (await readStore(from)).store;
  const moving = items.filter(TABS.local);
  if (!moving.length) return 0;
  const there = await prcoderIn(main);
  if (there) {
    const res = await fetch(`${there.url}/api/queue/add`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: moving }), signal: AbortSignal.timeout(MOVE_TIMEOUT),
    }).catch((e) => {
      throw new Error(e.name === 'TimeoutError' ? `${there.url} did not answer, and may still add the items` : `${there.url}: ${e.message}`);
    });
    if (res.status === 404) throw new Error(`${there.url} is an older prcoder that cannot take them; restart it`);
    if (!res.ok) throw new Error(await res.json().then((r) => r.error, () => `${there.url} answered ${res.status}`));
  } else {
    await writeQueue(main, [...await readQueue(main), ...moving]);
  }
  await writeQueue(from, items.filter((i) => !moving.includes(i)));
  return moving.length;
}

/**
 * What removing the worktree at `where` would cost, as a quit counts it
 * (leaving in server.js): `{ lose, moves, unpushed, force }`. The queue is the
 * worktree's own, in its `.prcoder/`, and `main` is where its items go
 * (removalCost). There is no poll here to give the pull
 * request's head, so a branch checked out from `refs/pull/<n>/head` counts
 * no commits as unpushed (commitsOnlyHere).
 */
export async function survey(where, main) {
  const [loss, commits, queue] = await Promise.all([worktreeLoss(where), commitsOnlyHere(where), readQueue(where)]);
  return {
    ...removalCost({ ...loss, orphaned: commits.orphaned, queue, main }),
    unpushed: commits.unpushed,
    force: loss.changed + loss.untracked > 0,
  };
}

/** POST /api/quit to the prcoder at `url`, with `body`, answering its JSON. */
const quitAt = (url, body) => fetch(`${url}/api/quit`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
}).then((r) => r.json());

/**
 * Quits the prcoder in worktree `w` (`busy` its `{ url, tabs }`), as its own
 * page's Quit would: the first request asks what quitting costs, and the
 * answer -- that prcoder's own risks and what removing its worktree would
 * delete -- is put here as a question, `[r]emove`, `[k]eep` or no; the second
 * sends it, with the list shown, and is asked again when that prcoder says
 * the list has changed (POST /api/quit in server.js). One its own rules call
 * tidy goes on the first request, worktree and all, as a quit at its own
 * terminal would.
 *
 * Every request says `tabs: 0`, so that prcoder refuses the quit if a tab
 * has been opened on it since: one is a page somebody is using, a coding
 * agent session or the exit bar's way back to one. That prcoder checks it
 * itself, as it quits, because the question here can wait any length of time
 * between a look at its whoami and the forced request. The look first is only
 * so a tab opened since the listing is said before anything is asked.
 */
async function quitThere(w, { answer, say }) {
  const now = await prcoderIn(w.path);
  if (!now || now.url !== w.busy.url) return say(`the prcoder at ${w.busy.url} has gone already`);
  if (now.tabs !== 0) return say(`not quit: a tab has been opened on ${now.url} since`);
  try {
    let r = await quitAt(now.url, { tabs: 0 });
    while (!r.quit && !r.error) {
      const clauses = [...(r.risk ?? []), ...(r.worktree ? removalClauses(r.worktree) : [])].join('; ');
      const choice = r.worktree
        ? await answer(`quit it, and [r]emove ${w.path} or [k]eep it? [N]  ${clauses} `)
        : await answer(`quit it? [y/N]  ${clauses} `);
      const worktree = r.worktree && { r: 'remove', k: 'keep' }[choice];
      if (r.worktree ? !worktree : !/^y(es)?$/.test(choice)) return say(`not quit: ${now.url}`);
      r = await quitAt(now.url, { force: true, tabs: 0, ...(worktree && { worktree, lose: r.worktree.lose }) });
    }
    if (r.error) return say(`not quit: ${r.error}`);
    say(`quit the prcoder at ${now.url}${r.removed ? `, which removes ${r.removed} as it goes` : ''}`
      + `${r.moves ? `, moving its ${queueItems(r.moves.items)} to the queue in ${r.moves.to}` : ''}`);
  } catch (e) {
    say(`not quit: ${now.url} did not answer (${e.message})`);
  }
}

/** The directories in `dir`, by name, or none when it is not there. */
const subdirs = async (dir) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
  .filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)).sort();

/**
 * One directory under the root, as cleanup sees it: `{ path, kind }`, where
 * `kind` is `made` (a worktree prcoder made, with `common`, its repository's
 * shared git directory, `main`, its main working copy or null, and `path` as
 * git spells it), `gone` (one prcoder
 * made whose repository is no longer there: its `.git` names a git directory
 * that is not) or `other` (anything else, left alone and only counted).
 *
 * `gone` is told from the `.git` file before git is asked anything: run in a
 * worktree whose repository is gone, git walks up and could answer for a
 * repository above it.
 */
async function classify(dir) {
  const dotgit = await fs.readFile(path.join(dir, '.git'), 'utf8').catch(() => null);
  const gitdir = dotgit && /^gitdir: (.+)$/m.exec(dotgit)?.[1]?.trim();
  if (!gitdir || !await madeHere(dir)) return { path: dir, kind: 'other' };
  if (!existsSync(path.resolve(dir, gitdir))) return { path: dir, kind: 'gone' };
  const linked = await linkedWorktree(dir).catch(() => null);
  if (!linked) return { path: dir, kind: 'other' };
  return { path: await workTreeTop(dir), kind: 'made', common: linked.common, main: linked.main };
}

/**
 * Every directory a worktree of prcoder's can be in: two levels under
 * `root`, `<repository>-<hash>/<name>` (worktreeDir in cli.js).
 */
export async function madeWorktrees(root) {
  const found = [];
  for (const repo of await subdirs(root)) {
    for (const dir of await subdirs(repo)) found.push(await classify(dir));
  }
  return found;
}

/**
 * The worktrees of the repository `cwd` is in that prcoder made and no
 * prcoder is in, but for `except` (this run's own): what a start counts in
 * its line. From git's list, not the root, so one made under another
 * PRCODER_WORKTREES counts too. One whose directory is gone is git's to
 * prune, not a leftover on disk.
 */
export async function idleIn(cwd, { except } = {}) {
  const idle = [];
  for (const w of await worktrees(cwd)) {
    if (w.bare || w.prunable || w.path === except || !await madeHere(w.path)) continue;
    if (!await inUse(w.path)) idle.push(w.path);
  }
  return idle;
}

/** The start's line for `idle` (idleIn), or null when there are none. */
export function idleLine(idle) {
  if (!idle.length) return null;
  const many = idle.length > 1;
  return `${idle.length} worktree${many ? 's' : ''} prcoder made for this repository ${many ? 'are' : 'is'} idle; ` +
    '`prcoder cleanup` lists them and removes what you say';
}

/**
 * `prcoder cleanup`: every worktree prcoder made under `root`, listed, and
 * removed as answered. Resolves the exit status.
 *
 * In use -- a prcoder running or starting in it -- is listed with how many
 * tabs that prcoder has open, and not touched. One with no tab open is likely
 * forgotten too, so cleanup offers to quit it (quitThere): through that
 * prcoder's own POST /api/quit, so its own question about its worktree is the
 * one answered, and its own rules decide what goes.
 * The rest are clean (nothing git lacks, no commit on this machine alone),
 * removed together on one yes, or hold something, each asked about with what
 * removing it deletes. Every removal reads the worktree again first and goes
 * ahead only if nothing has been added since it was listed (sameLoss), and a
 * prcoder that has started in it since stops it; anything else is asked about
 * afresh. Its queue's items are moved to the main working copy's first
 * (moveQueue), and one whose items cannot be is not removed. One whose repository is gone is listed with the `rm -rf` that
 * would delete it, and not touched: git has none of it, so nothing could get
 * it back. A `<repository>-<hash>` directory left empty -- a quit's removal
 * leaves one too -- is removed.
 *
 * Every answer is a line (`y` and Enter); anything else, or the end of the
 * input, is no.
 */
export async function cleanup({ root = worktreesRoot(), input = process.stdin, output = process.stdout } = {}) {
  const say = (line) => output.write(`${line}\n`);
  const found = await madeWorktrees(root);
  const made = found.filter((f) => f.kind === 'made');
  for (const w of made) {
    w.branch = await currentBranch(w.path).catch(() => '');
    w.busy = await inUse(w.path);
    if (!w.busy) Object.assign(w, await survey(w.path, w.main));
  }
  const on = (w) => (w.branch ? ` (${w.branch})` : '');
  const others = found.filter((f) => f.kind === 'other').length;
  const free = made.filter((w) => !w.busy);
  const clean = free.filter((w) => !w.lose.length && !w.unpushed);
  const holding = free.filter((w) => w.lose.length || w.unpushed);
  if (!made.length && !found.some((f) => f.kind === 'gone')) say(`no worktrees prcoder made under ${root}`);
  else say(`worktrees prcoder made, under ${root}:`);
  // The tabs said, since a prcoder with none open is likely one forgotten
  // too. It is still left: its queue and its working tree are its own, and
  // quitting it is for its own question, at its own terminal or page.
  const tabs = (n) => (n === undefined ? '' : n ? `, ${n} tab${n > 1 ? 's' : ''} open` : ', no tab open');
  for (const w of made.filter((m) => m.busy)) {
    say(`  in use   ${w.path}${on(w)}: ${w.busy === 'starting' ? 'a prcoder is starting there' : `prcoder at ${w.busy.url}${tabs(w.busy.tabs)}`}, so left alone`);
  }
  for (const w of clean) say(`  clean    ${w.path}${on(w)}: ${['nothing git lacks', ...stays(w)].join('; ')}`);
  for (const w of holding) say(`  holds    ${w.path}${on(w)}: ${removalClauses(w).join('; ')}`);
  for (const g of found.filter((f) => f.kind === 'gone')) say(`  orphan   ${g.path}: its repository is gone, so git has none of it; \`rm -rf ${g.path}\` deletes it`);
  if (others) say(`${others} other director${others > 1 ? 'ies' : 'y'} there ${others > 1 ? 'are' : 'is'} not prcoder's worktree${others > 1 ? 's' : ''}, and left alone`);

  const rl = readline.createInterface({ input, output });
  // End of input settles nothing in readline/promises: the interface closes
  // and the question's promise is left hanging, so the close is the answer.
  // And once closed, asking throws (ERR_USE_AFTER_CLOSE), so a question
  // after the end of the input is answered no without being asked.
  let ended = false;
  const closed = new Promise((resolve) => rl.once('close', () => { ended = true; resolve(null); }));
  const answer = async (question) => (ended ? '' : ((await Promise.race([rl.question(question), closed])) ?? '').trim().toLowerCase());
  const yes = async (question) => /^y(es)?$/.test(await answer(question));
  // Removes `w` if nothing has been added since `shown` was read, and
  // answers whether it is settled: false is a worktree to ask about again.
  const remove = async (w, shown) => {
    if (await inUse(w.path)) {
      say(`not removed: a prcoder has started in ${w.path} since`);
      return true;
    }
    const now = await survey(w.path, w.main);
    if (!sameLoss(shown.lose, now) || (now.unpushed && !shown.unpushed)) {
      Object.assign(w, now);
      say(`${w.path} has changed since it was listed`);
      return false;
    }
    try {
      const moved = w.main ? await moveQueue(w.path, w.main) : 0;
      if (moved) say(`moved ${queueItems(moved)} from ${w.path} to the queue in ${w.main}`);
    } catch (e) {
      say(`not removed: its queue could not be moved to ${w.main}: ${e.message}\n  it is still at ${w.path}, with its queue`);
      return true;
    }
    try {
      await removeWorktree(w.common, w.path, { force: now.force });
      say(`removed ${w.path}${w.branch ? `; its branch, ${w.branch}, is kept` : ''}`);
    } catch (e) {
      say(`not removed: ${e.message.trim()}\n  it is still at ${w.path}; \`git worktree remove --force ${w.path}\` removes it`);
    }
    return true;
  };
  try {
    const ask = [...holding];
    if (clean.length && await yes(`remove the ${clean.length > 1 ? `${clean.length} clean worktrees` : 'clean worktree'}? [y/N] `)) {
      for (const w of clean) if (!await remove(w, { lose: [], unpushed: 0 })) ask.push(w);
    }
    for (const w of ask) {
      for (;;) {
        const shown = { lose: w.lose, unpushed: w.unpushed };
        if (!await yes(`remove ${w.path}? [y/N]  ${removalClauses(w).join('; ')} `)) break;
        if (await remove(w, shown)) break;
      }
    }
    for (const w of made.filter((m) => m.busy?.tabs === 0)) {
      if (await yes(`quit the prcoder at ${w.busy.url}, in ${w.path}? It has no tab open. [y/N] `)) {
        await quitThere(w, { answer, say });
      }
    }
  } finally {
    rl.close();
  }
  // Empty ones only: rmdir refuses the rest, which is the point.
  for (const repo of await subdirs(root)) await fs.rmdir(repo).catch(() => {});
  return 0;
}
