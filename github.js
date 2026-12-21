// Everything GitHub goes through the `gh` CLI, which is already authenticated.

import { execFile } from 'node:child_process';
import { debug } from './term.js';
import { mentions, repoUrl, resolveRef, printable, blocks } from './public/tasks.js';
import { filesProgress } from './public/filelist.js';
import { refKey, REF_STATES_MOST, REF_STATES_CALLS } from './public/items.js';

// Every gh call and every git call comes through run(), so this is the whole
// count. What it is for: two browser tabs each poll on their own timer against
// one serial lock, and this is how you see that happening.
let calls = 0;
export const runCount = () => calls;

/**
 * `input` has to be written to the child's stdin by hand: execFile accepts the
 * option only in its *Sync* form and silently ignores it otherwise, which makes
 * a `--body-file -` call hang on a stdin that never closes.
 *
 * Every call gets a timeout and no way to prompt, because every call runs
 * behind server.js's one serial lock: a gh or git that waits -- on a stalled
 * network, or on a credential prompt nobody can see, which `gh pr checkout`'s
 * fetch would otherwise wait on -- holds every route behind it. The prompts are
 * turned into errors (GIT_TERMINAL_PROMPT, GH_PROMPT_DISABLED) whatever env a
 * caller passes; the timeout is a default a slow call raises (checkoutPr).
 *
 * A failure is quieter than it looks, so check the real tool's behaviour
 * before writing a new call's error handling. stderr is on the error only
 * because this puts it there; a non-zero exit can still carry a full stdout
 * (issueLinks); and git's codes differ per command (`answer` in git.js).
 */
const RUN_TIMEOUT = 60_000;
export function run(bin, args, { input, env, ...opts } = {}) {
  calls++;
  const started = Date.now();
  const timeout = opts.timeout ?? RUN_TIMEOUT;
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, {
      maxBuffer: 32 * 1024 * 1024,
      ...opts,
      timeout,
      env: { ...(env ?? process.env), GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
    },
      // execFile hands stderr to the callback and does not put it on the error,
      // so every caller matching on gh's complaints — "no pull requests found"
      // above, and the exit-code checks in git.js — was reading undefined.
      (err, stdout, stderr) => {
        // An issue title arrives as an argument, so the line is cut rather than
        // trusted to be short.
        const line = `${bin} ${args.join(' ')}`;
        debug(`${line.length > 110 ? `${line.slice(0, 109)}…` : line}` +
          `  ${err ? `exit ${err.code}` : 'ok'} ${Date.now() - started}ms`);
        if (!err) return resolve(stdout);
        // stdout goes the same way -- and a gh api graphql call that exits 1
        // over a NOT_FOUND still prints the response, partial data and all.
        err.stderr = stderr;
        err.stdout = stdout;
        // What the tool said, rather than Node's `Command failed: <argv>` -- which
        // for an issue title is the whole title. Every catch reads e.message.
        err.message = stderr.trim() || err.message;
        // Killed by the timeout, which says nothing of its own.
        if (err.killed) err.message = `${bin} ${args[0]} took over ${timeout / 1000}s and was stopped`;
        reject(err);
      });
    child.stdin.end(input);
  });
}

const gh = (args, opts) => run('gh', args, opts);

// What the Checks tab is built from, asked for together wherever the checks
// are read: CI's checks, and whether the branch merges, which is a row of that
// tab (rollup). withChecks is what reads them back off the answer.
const CHECK_FIELDS = ['statusCheckRollup', 'mergeable'];

const PR_FIELDS = [
  'number', 'title', 'body', 'url', 'state', 'isDraft', 'headRefName', 'baseRefName',
  ...CHECK_FIELDS, 'closingIssuesReferences', 'reviewDecision', 'comments', 'reviews',
  // updatedAt gates the expensive full reload -- all but the checks, which
  // prHeads reads on every poll.
  'updatedAt', 'isCrossRepository',
  // Where the head branch lives, for the head's `owner:branch` label on a
  // cross-repository pull request. Both, because headRepository is null once
  // the fork is deleted and the owner's login is all that is left.
  'headRepository', 'headRepositoryOwner',
  // Not the files, and not what has to agree with them: the head and base
  // commits and the line counts. prFiles reads those in the same answer as the
  // list, since gh's `files` stops at 100 and two calls can straddle a push.
  // headRefOid is asked for all the same, as the commit the checks above are
  // for, and loadPr keeps it apart from the one the files are at.
  'headRefOid',
  // The milestone the pull request is on, for the head's milestone line:
  // { number, title, description, dueOn }, or null.
  'milestone',
].join(',');

/** The head repository as the page reads it: its slug, or null, and its owner. */
const headSide = ({ headRepository, headRepositoryOwner, ...rest }) => ({
  ...rest,
  headRepo: headRepository?.nameWithOwner ?? null,
  headOwner: headRepositoryOwner?.login ?? null,
});

/**
 * `gh pr view`, or null when there is no PR to view. A detached HEAD -- mid-
 * rebase, mid-bisect -- is one of those: with no target gh has no branch to look
 * up, and says `could not determine current branch: ... not on any branch`
 * (gh 2.x, checked 2026-09-26) without touching the network. Answered here, so
 * no caller has to check for a branch first; a pinned target still works.
 */
async function viewPr(cwd, target, fields) {
  const args = ['pr', 'view', ...(target ? [target] : []), '--json', fields];
  try {
    return JSON.parse(await gh(args, { cwd }));
  } catch (e) {
    if (/no pull requests found|no default remote|not a git repo|could not determine current branch/i
      .test(e.stderr ?? '')) return null;
    throw e;
  }
}

/**
 * The URL of the pull request gh finds for the checked-out branch, or null:
 * `gh pr view` with no argument, which reads the branch config `gh pr
 * checkout` writes -- so a fork's pull request is found on the branch it was
 * checked out to, whatever that is called (isHere in git.js).
 */
export const branchPrUrl = async (cwd) => (await viewPr(cwd, undefined, 'url'))?.url ?? null;

/**
 * The pull request the command line's `<pr>` names, with what startOnPr (git.js)
 * needs to check it out, or an Error saying why there isn't one. gh already
 * takes a number (`42` or `#42`), a URL or a head branch (`gh pr view
 * <branch>`), so recognising one is gh's job; this is what makes an argument
 * that is none of them a refusal at startup, rather than a session that
 * started with nothing to show.
 *
 * `repos` is repoInfo's: where this clone's pull requests can be. One anywhere
 * else is refused, since there is no checking it out here, and the pane shows
 * only the checked-out branch's (docs/Design.md).
 *
 * gh's two noes, verbatim from gh 2.x on 2026-11-06: `no pull requests found
 * for branch "x"`, and `GraphQL: Could not resolve to a PullRequest with the
 * number of 99999. (repository.pullRequest)`, for a number or a URL. Anything
 * else -- offline, signed out, no default remote -- is gh's own words.
 *
 * gh directly, not viewPr: viewPr's null also covers `no default remote` and
 * `not a git repo`, which are gh's setup to fix, not a wrong argument -- and
 * through it they came out as "42 is not a pull request's number".
 */
export async function pullRequestFor(cwd, target, repos) {
  let found;
  try {
    found = JSON.parse(await gh(['pr', 'view', target, '--json', 'url,number,headRefName,isCrossRepository'], { cwd }));
  } catch (e) {
    const said = e.stderr ?? '';
    if (/no pull requests found/i.test(said)) throw new Error(`${target} is not a pull request's number or URL, or the branch of one`);
    if (/could not resolve to a pullrequest/i.test(said)) throw new Error(`there is no pull request ${target}`);
    throw new Error(`could not look up ${target}: ${e.message}`);
  }
  const { owner, repo } = parsePrUrl(found.url);
  // Case-blind: the URL is spelled as GitHub spells the repository, and
  // `repos` as each remote's URL spells it (lookupPrs's `held` is the same).
  if (!inRepos(repos, `${owner}/${repo}`)) {
    throw new Error(`${found.url} is in ${owner}/${repo}, which this clone does not track; run prcoder in a clone of it`);
  }
  return found;
}

/**
 * Just enough to know whether the PR moved, without the file list loadPr pages
 * through (prFiles), which also carries the head, base and line counts.
 *
 * Plus the checks, which move without the PR: a check run belongs to the
 * commit, so finishing one leaves `updatedAt` where it was. On #120 the PR's
 * was 22:43:48Z and its one check completed at 22:45:16Z (2026-10-08), and the
 * Checks tab said pending until something else touched the PR. Same call, so
 * the poll's count is unchanged, but the call is heavier: gh fetches every
 * check on the head commit, on every poll. docs/Verifying.md has the figure.
 *
 * Whether it merges moves without the PR too -- a push to the base is what
 * makes a conflict -- so it is read here with them, and `state` with it, since
 * only an open pull request has an answer (rollup).
 */
export async function prHeads(cwd, target) {
  const heads = await viewPr(cwd, target, ['number', 'url', 'state', 'headRefOid', 'updatedAt', ...CHECK_FIELDS].join(','));
  return heads && withChecks(heads);
}

// How far a lookup reads first, and how far again when that window came back
// full of strangers: one page of gh's, so a fork's clone on `main` pays a page
// more per poll, not the parent's whole history of `main`s (branchPrs). The
// first is small because it carries the checks, and a stranger's are wasted.
const NARROW = 5;
const WIDE = 100;

// What the cheap call reads for a branch's pull requests: prHeads's fields,
// and what the switcher's group and the head's labels need on top.
const BRANCH_FIELDS = ['number', 'title', 'url', 'state', 'isDraft', 'headRefName', 'baseRefName',
  'headRefOid', 'updatedAt', 'headRepository', 'headRepositoryOwner', 'isCrossRepository'];

/**
 * Which of `rows`, each through headSide, are the branch's and not a
 * stranger's of the same name, by branchPrs's rules (`has` and `home` are its
 * options): a head in one of `repos` is the branch's, or -- with a push target
 * -- a stranger unless it is that target; any other is the branch's if this
 * clone has its head commit. `branch`, when given, also holds each row's head
 * to that name, which `gh pr list --head` has already done for branchPrs's.
 * lookupPrs holds a remembered pull request the search did not find to the
 * same rules, so one a looser search let in does not outlive it.
 */
export async function ownPrs(rows, repos, { branch = null, has = async () => new Set(), home = null } = {}) {
  const named = branch ? rows.filter((p) => p.headRefName === branch) : rows;
  const vouched = (p) => repos.includes(p.headRepo);
  const asked = [...new Set(named.filter((p) => !vouched(p)).map((p) => p.headRefOid))];
  const held = asked.length ? await has(asked) : new Set();
  return named.filter((p) => (vouched(p) ? !home || p.headRepo === home : held.has(p.headRefOid)));
}

/**
 * The branch's pull requests, in every repository it could have one in, open
 * ones first: the search by name that lookupPrs runs, when what it remembers
 * may be out of date, in place of `gh pr view`.
 *
 * `gh pr view` with no target finds a pull request by its head label, which
 * gh builds from the branch's push config: `owner:branch` with a remote,
 * the bare branch with none. A cross-repository pull request's label is
 * `fork:branch`, so a branch pushed to a fork by URL, with no tracking config,
 * has a pull request gh says it cannot find (nodenorm-es's
 * run-tests-in-github-actions, gh 2.102.0, 2026-10-14). `gh pr list --head
 * <branch>` filters by the branch's name alone, whichever repository the head
 * is in, and carries every field `pr view` does -- so one call per candidate
 * repository finds the lot, and the first candidate costs what `pr view` did.
 *
 * Open ones, with their checks, which is what the poll keeps the Checks tab
 * fresh from (prHeads says why). Only when none of them is the branch's -- a
 * stranger's open one in the parent does not count -- does a second pass ask
 * for merged and closed ones, which is what `gh pr view` falls
 * back to today, so a merged branch keeps showing its pull request; the
 * rollup is left out of that pass, being the heavy part of the call
 * (docs/Verifying.md), and a merged pull request's checks come with loadPr.
 *
 * Strangers are dropped. `--head main` in the parent repository matches every
 * fork's `main`, and any common branch name does the same; a row is this
 * branch's when its head is in one of `repos`, or when `has` says this clone
 * has its head commit -- the fork no remote names is exactly the case where
 * only the commit says so. `home` is the repository a push of the branch goes
 * to (pushRepo in git.js), when there is one: then a head in another of
 * `repos` is that repository's own branch of the same name -- the parent's
 * `main` in a fork's clone on `main` -- and a stranger too, commit or no
 * commit, since the two `main`s often share theirs. gh lists the newest first, so strangers can fill
 * the window and push this branch's past it: microsoft/vscode had 63 open from
 * a `main` and 200 of 200 recent ones (2026-10-14). A full window with none
 * of the branch's in it is asked again, WIDE deep and without the checks,
 * which would be a hundred strangers' rollups; one of the branch's found
 * only there gets its own from prHeads. One past WIDE is missed by this
 * search, though not once found: lookupPrs remembers what a search found, and
 * runs one only now and then, so a crowded name pays the narrow ask and the
 * wide one then, not on every poll.
 *
 * `has(oids)` is asked once per page, for every head no repository vouches
 * for, and answers with the set of them this clone has: one git call for the
 * page, not one per stranger (commitsKnown in git.js). The repositories'
 * order is kept, as the rank pickPr reads it in. The first repository is gh's own base, and a failure
 * there is the poll's; one of the others may be a parent since made private,
 * or a remote to nowhere, and is skipped with a line in the log.
 */
export async function branchPrs(cwd, repos, branch, { has = async () => new Set(), checks = true, home = null } = {}) {
  if (!branch || !repos.length) return [];
  const mine = async (rows) => (await ownPrs(rows.map(headSide), repos, { has, home }))
    .map((p) => ('statusCheckRollup' in p ? withChecks(p) : p));
  const list = async (state, fields) => (await Promise.all(repos.map(async (repo, i) => {
    const ask = async (n, f) => JSON.parse(await gh(['pr', 'list', '--repo', repo, '--head', branch, '--state', state,
      '--limit', String(n), '--json', f.join(',')], { cwd })).map((p) => ({ ...p, repo }));
    try {
      const rows = await ask(NARROW, fields);
      const ours = await mine(rows);
      if (rows.length < NARROW || ours.length) return ours;
      const wide = await mine(await ask(WIDE, BRANCH_FIELDS));
      if (!fields.includes('statusCheckRollup')) return wide;
      return Promise.all(wide.map((p) => headChecks(cwd, p)));
    } catch (e) {
      if (!i) throw e;
      debug(`pull requests in ${repo} not read: ${e.message}`);
      return [];
    }
  }))).flat();
  const open = await list('open', checks ? [...BRANCH_FIELDS, ...CHECK_FIELDS] : BRANCH_FIELDS);
  return open.length ? open : list('all', BRANCH_FIELDS);
}

/**
 * The states (OPEN, MERGED, CLOSED) of every pull request in `repo` whose head
 * is its own `branch`, for whyNotBase in git.js: whether a branch a new pull
 * request would be stacked on is still open. Asked afresh, because the
 * listing compareBase walks with can be `.prcoder/pulls.json` of any age. A
 * fork's branch of the same name is not `repo`'s, so isCrossRepository
 * drops it. `--head=` keeps a name from being read as a flag.
 */
export async function headStates(cwd, repo, branch) {
  const rows = JSON.parse(await gh(['pr', 'list', '--repo', repo, `--head=${branch}`, '--state', 'all',
    '--limit', '100', '--json', 'state,isCrossRepository'], { cwd }));
  return rows.filter((p) => !p.isCrossRepository).map((p) => p.state);
}

/** `name` (`owner/repo`) as `repos` spells it, matched case-blind, or undefined. */
const inRepos = (repos, name) => repos.find((r) => r.toLowerCase() === name.toLowerCase());

/** The entry of `repos` pull request `url` is in, as `repos` spells it, or undefined. */
function repoOfUrl(repos, url) {
  try {
    const { owner, repo } = parsePrUrl(url);
    return inRepos(repos, `${owner}/${repo}`);
  } catch {
    return undefined;
  }
}

/** The row with its checks from prHeads, for one read without them; as it was if that fails. */
async function headChecks(cwd, p) {
  const heads = await prHeads(cwd, p.url);
  return heads ? { ...p, checks: heads.checks } : p;
}

// What gh says for a pull request that is not there, and for a repository it
// cannot see, deleted or private (gh 2.98.0, 2026-10-15): the two read
// failures that mean a remembered pull request is gone, not just unread.
const GONE = /Could not resolve to a (PullRequest|Repository)\b/;

// How long a branch's remembered pull requests are read by URL before the
// search by name runs again, for one opened on the branch since: ten polls of
// a visible tab, so the search costs a tenth of what it did.
export const SEARCH_EVERY = 10 * 60_000;

// How long a remembered pull request is kept through reads that fail, from
// the first: long enough for a passing failure, a timeout or the network, and
// no longer, since one that keeps failing -- an organisation's SAML, a 403 --
// would otherwise cost a failing `gh pr view` on every poll for good.
export const UNREAD_FOR = 60 * 60_000;

/**
 * One remembered pull request read again by its URL, in branchPrs's shape:
 * `repo` is the repository the search found it in, and the checks come only
 * for one that was open, as branchPrs's pass for merged ones leaves them out.
 * One reopened since comes back open without them; its new state sets off a
 * search, which nearly always brings them, and lookupPrs asks prHeads only
 * when that search does not find it.
 */
async function viewKnown(cwd, { url, repo, state }, checks) {
  const fields = checks && state === 'OPEN' ? [...BRANCH_FIELDS, ...CHECK_FIELDS] : BRANCH_FIELDS;
  const p = headSide({ ...JSON.parse(await gh(['pr', 'view', url, '--json', fields.join(',')], { cwd })), repo });
  return 'statusCheckRollup' in p ? withChecks(p) : p;
}

/**
 * The branch's pull requests, as branchPrs finds them, from `known` -- what an
 * earlier search found, `{ searched, prs: [{ url, repo, state }] }` (readPrs
 * in store.js) -- when that can stand: each read again by its URL, which is
 * exact however many forks share the branch's name, and one call per pull
 * request however many repositories it could be in (#147).
 *
 * `search` is the search by name, branchPrs with the caller's arguments. It
 * runs when there may be something the URLs cannot show:
 * - nothing open is known: every branch with no pull request, which is the
 *   branch one is about to be opened from, is searched on every poll as
 *   before, and so is one whose pull requests are all merged or closed, which
 *   is as likely to have a new one opened from it, by the agent still on it;
 * - `fresh`, which the caller passes on a change of branch, `r` and `g`;
 * - the last search is SEARCH_EVERY old, for a second pull request opened on
 *   the branch since -- into the parent, say -- or is in the future, which a
 *   clock set back or a file from another machine can make, and which would
 *   otherwise put the search off until then;
 * - one of them is not in the state it was in: a pull request closed and
 *   another opened in its place is found as soon as the first is seen closed;
 * - one of them is no longer the branch's by `own`, below: its head renamed
 *   on github.com, or the branch given a push target elsewhere;
 * - one of them could not be read. If gh says it is not there, nor its
 *   repository -- gone, or no longer visible to you -- it is forgotten; any
 *   other failure, a timeout or the network, is kept as it was remembered,
 *   unshown until a read works, rather than forgotten over one bad call. It
 *   is remembered `unread` since the first failure, and a read that fails
 *   again before UNREAD_FOR is no news, so it does not search again; past
 *   that it is forgotten. One read again after failing is news, and searches.
 *
 * Only one in `repos` is read, the rule the switch route holds a URL to, so a
 * hand-edit of the file cannot point gh anywhere else; a remote since removed
 * takes its pull requests with it. The URL itself is held to that, not only
 * the `repo` written beside it, since the URL is what gh is given; and one a
 * search finds that fails the rule -- a repository renamed under its remote --
 * is shown but not remembered, so that branch is searched as one with none.
 *
 * A search does not forget what it does not find. gh lists the newest first,
 * and a common name's strangers can push this branch's pull request out of
 * the window (branchPrs) long after the search that found it; it is still the
 * branch's. So one known but not found is read by URL and kept, and then, as
 * branchPrs does, open ones stand alone if there are any. Kept, that is, when
 * `own` -- ownPrs with the search's arguments -- still counts it the branch's:
 * a search's rules can tighten under what an earlier one let in (a fork's
 * clone given a push target after its `main` was handed the parent's), and
 * nothing else would ever let go of it.
 *
 * `chosen` is the URL of the pull request picked for this branch -- in the
 * switcher, or on the command line, or named by the branch's own config
 * (choiceFor in server.js) -- which is the branch's whatever the
 * search says, and is remembered with the rest, so that it is read by URL on
 * every poll as they are. Two the search cannot find need it: a fork's pull
 * request gh checked out to `owner/name` (`gh pr list --head owner/name`
 * matches nothing, and `own` holds a head to the branch's name), and a merged
 * or closed one on a branch that also has an open one, which branchPrs leaves
 * out once anything is open. So it is added the first time, kept past `own`,
 * and shown beside open ones whatever its state. Only one in `repos`, as for
 * the rest. One that stays unread for UNREAD_FOR is given up on, as the rest
 * are, but kept in the file, marked, while it is chosen: forgotten, it would
 * be added again as new and read on every poll. Once another is chosen, the rules apply to it again, and the next
 * search lets it go.
 *
 * Answers `{ prs, remember }`. `remember` is the new `known` after a search --
 * with no pull requests in it when there are none, which removes the branch's
 * entry -- and undefined when there is nothing to write: on a branch with none
 * known and none found, or none open and the same ones found, which is every
 * poll there, it would rewrite the file to say what it already says.
 */
export async function lookupPrs(cwd, repos, known, search, { own: ownRows = async (rows) => rows, chosen = null, fresh = false, checks = true, now = Date.now() } = {}) {
  // The chosen one is the branch's whatever `own` says of it (above).
  const own = async (rows) => {
    const mine = new Set((await ownRows(rows.filter((p) => p.url !== chosen))).map((p) => p.url));
    return rows.filter((p) => p.url === chosen || mine.has(p.url));
  };
  // The row, null for one that is gone, or the entry marked unread since the
  // first read of it that failed.
  const read = (k) => viewKnown(cwd, k, checks).catch((e) => {
    debug(`${k.url} not read: ${e.message}`);
    return GONE.test(e.message) ? null : { ...k, unread: k.unread ?? now };
  });
  // Case-blind, since `repo` is spelled as a remote's URL spells it, and the
  // URL as GitHub does; readPrs holds the two together the same way.
  const held = (k) => repos.includes(k.repo) && k.url.toLowerCase().startsWith(`https://github.com/${k.repo}/pull/`.toLowerCase());
  const lapsed = (k) => k.unread && now - k.unread >= UNREAD_FOR;
  const prs = (known?.prs ?? []).filter((k) => held(k) && !lapsed(k));
  // The chosen one, given up on: unread for UNREAD_FOR, as anything else is
  // forgotten after. Forgotten, it would be pinned again below and read on
  // every poll for as long as it is chosen, so it is carried, unread and
  // unshown, in what is remembered instead -- until another is chosen, or a
  // fresh lookup (`r`, `g`, a change of branch) tries it again.
  const gaveUp = !fresh && chosen ? (known?.prs ?? []).find((k) => held(k) && k.url === chosen && lapsed(k)) : undefined;
  const carried = gaveUp ? [gaveUp] : [];
  // The chosen one, the first time: in no state yet, so the first read of it
  // is news and searches, and remembers it.
  const pin = chosen && !gaveUp && !prs.some((k) => k.url === chosen) && repoOfUrl(repos, chosen);
  if (pin) prs.push({ url: chosen, repo: pin, state: null });
  const seen = new Map();
  const age = now - known?.searched;
  if (prs.some((k) => k.state === 'OPEN') && !fresh && age >= 0 && age < SEARCH_EVERY) {
    const rows = await Promise.all(prs.map(read));
    // Each as it was: in the state it was remembered in, or still unread; and
    // still the branch's, by the rules a search would hold it to.
    const shown = rows.filter((p) => p && !p.unread);
    // A closed one beside an open one stands only while it is chosen.
    const stray = shown.some((p) => p.state !== 'OPEN' && p.url !== chosen) && shown.some((p) => p.state === 'OPEN');
    if (rows.every((p, i) => p && (prs[i].unread ? p.unread : !p.unread && p.state === prs[i].state))
      && !stray && (await own(shown)).length === shown.length) {
      const next = [...prs, ...carried];
      return { prs: shown, remember: next.length === known.prs.length ? undefined : { ...known, prs: next } };
    }
    prs.forEach((k, i) => seen.set(k.url, rows[i]));
  }
  // What the search did not find is read after it, not beside it: beside it
  // would be a `gh pr view` for each one the search finds too, which is
  // nearly always all of them, to save a round trip on a crowded name.
  const found = await search();
  const urls = new Set(found.map((p) => p.url));
  const kept = await Promise.all(prs.filter((k) => !urls.has(k.url))
    .map((k) => (seen.has(k.url) ? seen.get(k.url) : read(k))));
  const unread = kept.filter((p) => p?.unread);
  // One reopened since it was remembered was read without its checks, which
  // keepPr takes for an open one; the search, had it found it, had them.
  const mine = await Promise.all((await own(kept.filter((p) => p && !p.unread)))
    .map((p) => (checks && p.state === 'OPEN' && !('checks' in p) ? headChecks(cwd, p) : p)));
  // In the repositories' order, as branchPrs answers, which pickPr ranks by.
  const all = [...found, ...mine]
    .sort((a, b) => repos.indexOf(a.repo) - repos.indexOf(b.repo));
  const open = all.filter((p) => p.state === 'OPEN' || p.url === chosen);
  const shown = open.some((p) => p.state === 'OPEN') ? open : all;
  // One whose URL is in a repository other than the one it was found in --
  // renamed on GitHub since the remote's URL was set -- would be dropped on
  // the next read, and written again by the search that follows, every poll.
  const entries = [...shown, ...unread, ...carried].map(({ url, repo, state, unread: since }) =>
    ({ url, repo, state, ...(since && { unread: since }) })).filter((k) => {
    if (!held(k)) debug(`${k.url} not remembered: not in ${k.repo}, which may have been renamed`);
    return held(k);
  });
  if (!known && !entries.length) return { prs: shown, remember: undefined };
  // With none open the next poll searches whatever is written, so the time of
  // this search is worth nothing, and the same list is not written again.
  const searches = !entries.some((k) => k.state === 'OPEN');
  if (known && searches && JSON.stringify(entries) === JSON.stringify(known.prs)) return { prs: shown, remember: undefined };
  return { prs: shown, remember: { searched: now, prs: entries } };
}

/**
 * Which of a branch's pull requests to show. `chosen` is the one picked in
 * the switcher, for as long as it is in the list; otherwise an open one over
 * a merged or closed one, then the one at this clone's HEAD, then the one
 * shown by the last poll -- two pull requests from the same head, into a
 * fork's main and into its parent, tie on everything above, and a comment on
 * the other must not swap the pane -- then the repositories' order, which is
 * gh's base repository first, then the newest.
 */
export function pickPr(list, { head, chosen, shown, repos = [] } = {}) {
  const picked = chosen && list.find((p) => p.url === chosen);
  if (picked) return picked;
  const rank = (p) => [
    p.state === 'OPEN' ? 0 : 1,
    p.headRefOid === head ? 0 : 1,
    p.url === shown ? 0 : 1,
    repos.indexOf(p.repo),
  ];
  const first = (a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  };
  return [...list].sort(first)[0] ?? null;
}

/**
 * A `gh pr view` answer with its checks summarised. prHeads and loadPr both go
 * through this, so the Checks tab gets one shape whichever of them the poll
 * read the checks from.
 *
 * `mergeable` goes in only for an open pull request: a merged or closed one
 * answers UNKNOWN for good (#226, merged, 2026-12-04), which would be a row
 * that says `checking` and never stops.
 */
const withChecks = ({ statusCheckRollup, mergeable, ...rest }) =>
  ({ ...rest, checks: rollup(statusCheckRollup, rest.state === 'OPEN' ? mergeable : undefined) });

/**
 * A description with LF line endings. One saved from github.com's editor comes
 * back CRLF -- 9 of cli/cli's last 30 on 2026-09-13 -- and every line pattern
 * here ends in `(.*)$`, where `.` stops at the `\r`: no line is a checkbox, a
 * heading or a list, and toggleTask cannot find the box a click in the PR pane
 * means. Both reads come through this, so nothing downstream has to know.
 */
export const lf = (body) => (body ?? '').replace(/\r\n/g, '\n');

/** The description as GitHub has it right now, for a read-modify-write. */
export async function prBody(cwd, prUrl) {
  const { body } = JSON.parse(await gh(['pr', 'view', prUrl, '--json', 'body'], { cwd }));
  return lf(body);
}

/**
 * Open PRs, for the switcher -- and, filtered by `baseRefName`, for the list of
 * pull requests into the branch you are on that the pane with no pull request
 * shows. That field is not spare: it is free here, where a `gh pr list --base`
 * of its own would be one more call on every poll. `url` is for the
 * pane's links, read off GitHub rather than built from a host (#53).
 * `isCrossRepository` is what stops a fork's `main` looking like a base here.
 */
export async function listPrs(cwd) {
  // gh stops at 30 unless told otherwise, and the ones past it simply are not
  // there -- in the switcher, and in the list of pull requests into a branch
  // with none of its own. gh pages up to the limit itself.
  const args = ['pr', 'list', '--state', 'open', '--limit', '1000', '--json',
    'number,title,headRefName,baseRefName,isDraft,url,isCrossRepository'];
  return JSON.parse(await gh(args, { cwd }));
}

/**
 * The PR `target` names -- a URL from branchPrs, or the command line's number,
 * URL or branch -- or null if there isn't one. The files come from a second
 * call, prFiles, not from `gh pr view`: per-file viewed state needs GraphQL,
 * and gh's own list stops at 100 files. The commits the files are at come
 * from that call too, not from `gh pr view`: a push landing between the two
 * left the links to each file at the old head, where a new file 404s, and
 * /api/diff diffing the old head against the new line counts.
 */
export async function loadPr(cwd, target, { pause } = {}) {
  const viewed = await viewPr(cwd, target, PR_FIELDS);
  if (!viewed) return null;
  // The commit the checks are for, which must not stand in for prFiles' head.
  const { headRefOid: checkedAt, ...pr } = viewed;
  pr.body = lf(pr.body);

  // Both need only the PR, so they run together: each is a GitHub round trip.
  const [snapshot, issues] = await Promise.all([
    prFiles(cwd, pr.url, pause),
    withLinks(cwd, pr.url, linkedIssues(pr)),
  ]);
  // The raw lists are summarised here and not sent on: every poll carries this
  // object to every tab, and nothing reads them past this point.
  const { closingIssuesReferences, comments, reviews, milestone, ...rest } = withChecks(headSide(pr));
  // Its number, title and due date only: the description can be long, and this
  // goes to every tab on every poll.
  rest.milestone = milestoneOf(milestone);
  // A push between `gh pr view` and the file pages leaves the checks the old
  // head's, beside the new head's files and sync light. They are read again at
  // the files' head; past one more push the next poll has it, since updatedAt
  // has moved and it reloads. updatedAt stays the first call's, so that it does.
  if (checkedAt !== snapshot.headRefOid) {
    const fresh = await prHeads(cwd, pr.url);
    if (fresh?.headRefOid === snapshot.headRefOid) rest.checks = fresh.checks;
  }

  return {
    ...rest,
    ...snapshot,
    issues,
    counts: { comments: comments?.length ?? 0, reviews: reviews?.length ?? 0 },
  };
}

const FILES_QUERY = `query($owner:String!,$repo:String!,$number:Int!,$after:String){
  repository(owner:$owner,name:$repo){ pullRequest(number:$number){
    id headRefOid baseRefOid baseRefName additions deletions changedFiles
    files(first:100,after:$after){
      pageInfo{ hasNextPage endCursor }
      nodes{ path additions deletions viewerViewedState }
    } } } }`;

// How many times prFiles reads a pull request's files before giving up on one
// that keeps moving under it, and how long it waits before each read after the
// first, times the reads so far: a burst of pushes gets a second and a half to
// settle, not three reads back to back that all straddle it. Every gh and git
// call waits behind this one (serial in server.js), so it stays short.
const READS = 3;
const PAUSE = 500;

/**
 * Every changed file, with whether you have marked it viewed; the PR's node id
 * for setViewed; and, from the same answer, what has to agree with the list.
 * headRefOid is GitHub's view of the branch head, which is what lets the sync
 * light work without a fetch and what each file's link is at. baseRefOid is
 * what /api/diff diffs from when GitHub sends a file no patch.
 *
 * `gh pr view --json files` gives the same fields but is GraphQL's
 * files(first: 100) unpaged, so a bigger PR lost the rest without a word:
 * gaurav/taxondna#76 has 110, and gh listed 100 (checked 2026-10-14). This
 * pages, in the order gh lists them.
 *
 * The pages are separate calls, so a push between two of them shifts the list
 * under the cursor, and a file is listed twice or never. Each page says which
 * head it was read at, and which base branch, and one that differs from the
 * first in either starts the read over -- READS times, then it throws, and the
 * poll after tries again -- the error names the pull request (`moving`), so
 * the server keeps the one it is showing rather than failing the poll. The
 * base's commit is not compared: the list is the
 * diff from the merge base, which the base branch moving on does not move, so
 * a busy `main` would only fail reads whose list was never at risk. A
 * retargeted pull request is a different diff, and is read again. A list that is still short of `changedFiles` with nothing
 * moving is one GitHub would not give, and goes out as it is: the Files tab
 * says how many are missing.
 */
async function prFiles(cwd, url, pause = PAUSE) {
  const { owner, repo, number } = parsePrUrl(url);
  read: for (let n = 0; n < READS; n++) {
    if (n) await new Promise((done) => setTimeout(done, pause * n));
    const files = [];
    let snapshot = null;
    let base = null;
    let after = null;
    do {
      // -f for every string, -F only for the Int. -F converts by what a value
      // looks like: an all-digit owner went as an Int and GitHub refused it
      // ("Could not coerce value 12345 to String", checked 2026-09-26), and a
      // value starting with @ is read as a file name.
      const args = ['api', 'graphql', '-f', `query=${FILES_QUERY}`,
        '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`];
      if (after) args.push('-f', `after=${after}`);
      const { data } = JSON.parse(await gh(args, { cwd }));
      const pr = data.repository.pullRequest;
      const { id: nodeId, headRefOid, baseRefOid, baseRefName, additions, deletions, changedFiles } = pr;
      if (!snapshot) [snapshot, base] = [{ nodeId, headRefOid, baseRefOid, additions, deletions, changedFiles }, baseRefName];
      if (headRefOid !== snapshot.headRefOid || baseRefName !== base) continue read;
      for (const { viewerViewedState, ...f } of pr.files.nodes) {
        files.push({ ...f, viewed: viewerViewedState === 'VIEWED' });
      }
      const { hasNextPage, endCursor } = pr.files.pageInfo;
      // Read as "no more pages", a next page with no cursor to it would end the
      // list short with nothing to say so -- the bug this paging is here to fix.
      if (hasNextPage && !endCursor) throw new Error(`GitHub said ${url} has more files, but gave no cursor to them`);
      after = hasNextPage ? endCursor : null;
    } while (after);
    return { ...snapshot, files };
  }
  throw Object.assign(new Error(`${url} moved on GitHub during each of ${READS} reads of its files`), { moving: url });
}

/** Ticking this here ticks the same checkbox on github.com. */
export async function setViewed(cwd, nodeId, path, viewed) {
  const op = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed';
  await gh(['api', 'graphql', '-f', `query=mutation($id:ID!,$path:String!){
    ${op}(input:{pullRequestId:$id,path:$path}){ clientMutationId } }`,
    // -f: a file named `404` or `@types/x.d.ts` is a string (see prFiles).
    '-f', `id=${nodeId}`, '-f', `path=${path}`], { cwd });
}

/**
 * Per-file `{patch, from}`, keyed by path. Shape confirmed against this repo's
 * PR #1 on 2026-08-26: --slurp wraps the pages in one array, the REST field is
 * `filename` where GraphQL says `path` (same string), and `patch` starts
 * at the first @@ with no file header. It is absent for binary and oversized
 * files, and files past GitHub's 300-file cap are missing entirely — both read
 * back as null/undefined and the client falls through to the GitHub link.
 *
 * `from` is `previous_filename`, set only when GitHub saw the file as renamed
 * (cli/cli#14116, checked 2026-09-18: `status: "renamed"`, a patch when it was
 * edited too). Without it a pure rename is a file with no patch, and the pane
 * would call it binary. `deleted` is `status: "removed"`, the one word for a
 * deleted file that has no patch to show it -- the diff header's @ reads it.
 *
 * This is the second read of the PR's file list, beside prFiles, and neither
 * replaces the other: GraphQL has no patches, and REST no viewed state. It is
 * the list the Files tab is *not* drawn from: prFiles' is complete and at a
 * known head, while this one stops at GitHub's cap and is read lazily, once
 * per head, when a diff is first opened (/api/diff keys it by headRefOid). So
 * it is looked up by a path from prFiles' list, and a path it is missing falls
 * through to localPatch like any file with no patch. A push between the two
 * reads can leave its patches a head ahead of the list, until the poll that
 * sees the push moves the key and it is read again.
 */
export async function fetchPatches(cwd, prUrl) {
  const { owner, repo, number } = parsePrUrl(prUrl);
  const out = await gh(['api', '--paginate', '--slurp',
    `repos/${owner}/${repo}/pulls/${number}/files`], { cwd });
  return new Map(JSON.parse(out).flat().map((f) =>
    [f.filename, { patch: f.patch ?? null, from: f.previous_filename, deleted: f.status === 'removed' }]));
}

/**
 * github.com only, as the `gh api` calls this feeds are: they name no host, so
 * widening this alone would read the same owner/repo from github.com instead of
 * refusing. Enterprise is #53.
 */
export function parsePrUrl(url) {
  const m = url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!m) throw new Error(`not a pull request URL: ${url}`);
  return { owner: m[1], repo: m[2], number: Number(m[3]) };
}

export async function setBody(cwd, prUrl, body) {
  await gh(['pr', 'edit', prUrl, '--body-file', '-'], { cwd, input: body });
}

/**
 * A milestone as the PR pane carries one: number, title (rid of control
 * characters, as every title from GitHub is) and due date, from GraphQL's
 * `dueOn` or REST's `due_on`; null for none.
 */
export const milestoneOf = (m) => (m
  ? { number: m.number, title: printable(m.title ?? '').trim() || `#${m.number}`, dueOn: m.dueOn ?? m.due_on ?? null }
  : null);

/**
 * Puts an issue or a pull request -- the issues endpoint is both's, and
 * `{ owner, repo, number }` is what parsePrUrl answers -- on milestone
 * `milestone`, or on none for null, and answers with the milestone GitHub now
 * has it on (milestoneOf).
 *
 * Through the REST endpoint rather than `gh pr edit --milestone`: that takes a
 * title, and resolves it to a number with a listing of its own. This is the
 * one call here that wants -F, whose conversion by shape every string argument
 * is kept from (see the tests on setViewed): `milestone=4` has to reach GitHub
 * as an Int and `milestone=null` as null, and a string of either is refused.
 * The caller has already held `milestone` to a positive integer, so nothing
 * else can be converted. A number the repository has no milestone for is
 * GitHub's 422, "Validation Failed" (tried on #168, 2026-10-21).
 *
 * A caller without push access gets no such refusal: "milestone changes are
 * silently dropped" (the endpoint's docs, read 2026-11-02), so success is the
 * answer naming the milestone asked for, not the exit code. Without this the
 * picker snapped back with nothing said, on the fork-into-parent pull requests
 * its route is written for. The docs don't say what such a drop answers, and
 * trying it takes an account with no push access to a repository of ours.
 */
export async function setIssueMilestone(cwd, { owner, repo, number }, milestone) {
  const out = await gh(['api', '-X', 'PATCH', `repos/${owner}/${repo}/issues/${number}`,
    '-F', `milestone=${milestone ?? 'null'}`], { cwd });
  const now = milestoneOf(JSON.parse(out).milestone);
  if ((now?.number ?? null) !== milestone) {
    throw new Error(`GitHub left #${number} on ${now ? now.title : 'no milestone'}: changing a milestone takes push access to ${owner}/${repo}`);
  }
  return now;
}

/**
 * The issue number out of what `gh issue create` prints. It can emit notices
 * before the URL, so the last line is the one that matters.
 *
 * Failing here rather than returning NaN is the point: output with no issue
 * URL at the end is a filing prcoder cannot vouch for, and reporting it as a
 * move would take the item off the queue on the strength of a link to nothing.
 */
export function issueNumber(out) {
  const url = out.trim().split('\n').pop()?.trim() ?? '';
  const n = Number(url.match(/\/(\d+)$/)?.[1]);
  if (!Number.isInteger(n)) throw new Error(`issue created at ${url || '(no url printed)'}, but its number could not be read — link it by hand`);
  return { url, number: n };
}

export async function createIssue(cwd, nameWithOwner, title, body = '') {
  return issueNumber(await gh(['issue', 'create', '--repo', nameWithOwner,
    '--title', title, '--body', body], { cwd }));
}

/**
 * One check's state, in the three the pane draws. A queued or running check has
 * a `status` but no `conclusion` yet, and a StatusContext has neither -- only a
 * `state` -- so anything unrecognised counts as pending rather than as a pass:
 * the optimistic reading of an unknown is the one that says "merge it".
 *
 * STALE is a finished run GitHub itself gave up on, not one still going, so it
 * is a failure: counted as pending it held the tab yellow, and its fraction
 * short, for a check that was never going to report. STARTUP_FAILURE is caught
 * by FAILURE, since the pattern is not anchored. That covers every value of
 * GitHub's CheckConclusionState and StatusState (read off the GraphQL schema
 * 2026-09-27); StatusState's EXPECTED is a status not yet posted, so pending.
 */
const state = (c) => {
  const s = c.conclusion || c.state || '';
  if (/SUCCESS|NEUTRAL|SKIPPED/i.test(s)) return 'pass';
  if (/FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STALE/i.test(s)) return 'fail';
  return 'pend';
};

/**
 * The one row of the Checks tab that is not CI: whether the branch merges into
 * its base, from GitHub's `mergeable`. It is a check and not a badge in the
 * pane's head because a conflict is a coding agent's quick fix: worth a red
 * mark on a tab, as one more thing between this pull request and done, and no
 * more. It goes first, being about the pull request and not a run, and has no
 * link, since there is no run to read.
 *
 * `word` is what the row says in place of `failed` or `pending`, which would
 * read as a check that ran. UNKNOWN is GitHub not having worked it out yet --
 * it does so when asked, after a push to either branch -- so the next poll
 * usually has the answer; a value not listed here is shown the same way.
 *
 * `mergeable` and not `mergeStateStatus`, which the PRs tab reads (MERGE_WORD):
 * that one also says draft, blocked and checks not passing, and here only
 * conflicts are the question. A draft still answers (#211, 2026-12-04).
 */
const MERGES = {
  MERGEABLE: { state: 'pass' },
  CONFLICTING: { state: 'fail', word: 'conflicts' },
  UNKNOWN: { state: 'pend', word: 'checking' },
};

/**
 * The checks, as counts for the tab label plus one row each for the tab body.
 *
 * A CheckRun and a StatusContext are different shapes for the same thing -- a
 * name and somewhere to go and read it -- so both are flattened here and the
 * pane never sees which it got. The workflow name is kept in front of the job
 * name because `test` on its own says nothing when three workflows all have one.
 *
 * A StatusContext's `targetUrl` is whatever the integration that posted it
 * said, on any repo opened with `prcoder <pr-url>`, so it is held to the rule
 * target() in public/pr.js holds description links to: http(s) or nothing. A
 * `javascript:` URL would otherwise be a live href in the page holding /pty.
 *
 * Given GitHub's `mergeable`, which withChecks passes on only for an open pull
 * request, the Mergeable row (MERGES) leads the list and is counted with the
 * rest.
 */
const web = (url) => (/^https?:\/\//.test(url ?? '') ? url : null);

export function rollup(checks, mergeable) {
  const counts = { passed: 0, failed: 0, pending: 0 };
  const count = (s) => { counts[{ pass: 'passed', fail: 'failed', pend: 'pending' }[s]]++; };
  const list = (checks ?? []).map((c) => {
    const s = state(c);
    count(s);
    return {
      name: [c.workflowName, c.name ?? c.context].filter(Boolean).join(' / '),
      state: s,
      url: web(c.detailsUrl ?? c.targetUrl),
    };
  });
  const merges = mergeable ? MERGES[mergeable] ?? MERGES.UNKNOWN : null;
  if (merges) count(merges.state);
  return { ...counts, list: merges ? [{ name: 'Mergeable', url: null, ...merges }, ...list] : list };
}

/**
 * Issues the PR closes, plus any bare #N mentioned in the body.
 *
 * A closing reference can be in another repository (`Fixes other/repo#3`). That
 * one carries its `repo`, as `owner/name`, and is kept apart from this
 * repository's #3: by number alone, a bare `#3` in the body was folded into it,
 * and the pane linked that `#3` to the other repository.
 *
 * Which repository is GitHub's `repository` on the reference, set against the
 * last two segments of the PR's repository URL by resolveRef, as the queue
 * compares them. Not by URL prefix: a remote spelled `www.github.com`, which
 * GitHub's issue URL does not match, made this repository's own issue another's.
 * A reference with no `repository` is taken as this one's.
 */
export function linkedIssues(pr) {
  const seen = new Map();
  const repo = repoUrl(pr.url);
  const home = repo.split('/').slice(-2).join('/');
  for (const i of pr.closingIssuesReferences ?? []) {
    const { owner, name } = i.repository ?? {};
    const other = owner?.login && name
      ? resolveRef({ owner: owner.login, name, number: i.number }, home).repo : null;
    if (other) {
      seen.set(`${other}#${i.number}`, { number: i.number, url: i.url, closes: true, repo: other });
    } else {
      seen.set(i.number, { number: i.number, url: i.url, closes: true });
    }
  }
  for (const number of mentions(pr.body ?? '')) {
    if (!seen.has(number)) seen.set(number, { number, url: `${repo}/issues/${number}`, closes: false });
  }
  return [...seen.values()].sort((a, b) => a.number - b.number);
}

/**
 * The same list with GitHub's own title and URL on every entry it could get
 * them for, falling back to the number and the derived URL for the rest.
 *
 * They are their own call because no `gh pr view --json` field carries a title:
 * `closingIssuesReferences` gives number, url and repository and nothing else
 * (checked 2026-09-18), and a bare `#N` out of the body is only ever a number.
 * It rides on loadPr, which status() runs on a reload rather than on every
 * poll, so the poll's call count is unchanged and a reload costs one more, and
 * one for each other repository a closing reference is in.
 *
 * `issueOrPullRequest`, not `issue`: a `#N` in a description is as often a pull
 * request as an issue -- #27 in this repo's own -- and `issue(number:)` on one
 * resolves to nothing.
 */
async function withLinks(cwd, prUrl, issues) {
  const { owner, repo } = parsePrUrl(prUrl);
  // One query per repository, since the query asks one: asked of this one,
  // another's #3 came back titled and linked as this one's. Another is only
  // ever a closing reference's (`Fixes other/repo#3`), and a description names
  // few, so a reload costs a call for each and they run together.
  const byRepo = Map.groupBy(issues, (i) => i.repo ?? `${owner}/${repo}`);
  await Promise.all([...byRepo].map(async ([where, list]) => {
    const [o, r] = where.split('/');
    // ponytail: 50 aliases is plenty for a description; if a body ever needs
    // more, chunk the numbers rather than growing one query.
    const links = await repoLinks(cwd, o, r, list.map((i) => i.number).slice(0, 50));
    for (const i of list) {
      const found = links.get(i.number);
      i.title = found?.title ?? null;
      // Which a bare #N is, for the pane's `PR #N`: closingIssuesReferences is
      // only ever issues, but a mention is as often a pull request.
      i.kind = found?.kind ?? null;
      // linkedIssues can only guess `/issues/N` from the repository URL, and half
      // the numbers in a description like this one are pull requests. GitHub
      // redirects, so the guess works -- but it is a guess, and the answer is
      // already in the response the title came out of.
      if (found?.url) i.url = found.url;
    }
  }));
  return issues;
}

/**
 * What GitHub knows about a list of numbers in the PR's own repository, as
 * number -> { title, url }.
 *
 * One aliased query for the lot, so a description mentioning a dozen issues is
 * still one subprocess. Only the numbers are interpolated into it; owner and
 * repo go through variables, as FILES_QUERY's do.
 *
 * A number that resolves to nothing -- a typo, or an issue that lives in
 * another repo -- comes back as a NOT_FOUND *error* beside the data rather than
 * a null inside it, and gh exits 1 over it with the whole response still on
 * stdout. Confirmed against the real API on 2026-09-18. So the failure is read
 * for its data: one bad number must not cost every other title.
 */
export async function issueLinks(cwd, prUrl, numbers) {
  const { owner, repo } = parsePrUrl(prUrl);
  return repoLinks(cwd, owner, repo, numbers);
}

/**
 * issueLinks, in any repository gh can read: another's closing references.
 *
 * Safe integers only. From 1e21 a number prints as `1e+21`, which is no alias,
 * and a query that does not parse has no data for any number. Below that GitHub
 * takes any digits and answers NOT_FOUND (checked 2026-11-02), but past 2^53 the
 * number has already been rounded, so its answer would be another number's.
 */
async function repoLinks(cwd, owner, repo, numbers) {
  const asked = numbers.filter((n) => Number.isSafeInteger(n));
  if (!asked.length) return new Map();
  try {
    return linksFrom(await gh(linksArgs(owner, repo, asked), { cwd }));
  } catch (e) {
    return linksFrom(e.stdout);
  }
}

// What a milestone holds, for its line: pull requests open, merged and
// closed without merging, and issues open and closed. Both tabs read all five,
// so a milestone's pie is the whole milestone and the same on either tab.
// Milestone.issues is issues only, and pullRequests(states:CLOSED) leaves out
// the merged ones -- both checked against this repository on 2026-10-24.
const MILESTONE_COUNTS = 'openPulls: pullRequests(states:OPEN){ totalCount } mergedPulls: pullRequests(states:MERGED){ totalCount } '
  + 'closedPulls: pullRequests(states:CLOSED){ totalCount } openIssues: issues(states:OPEN){ totalCount } closedIssues: issues(states:CLOSED){ totalCount }';

/**
 * A milestone node in the listings' shape, `closed` when GitHub says so, and
 * `counts` its MILESTONE_COUNTS as `{ pulls: { open, merged, closed }, issues:
 * { open, closed } }`, or null for a node without all five -- a pulls.json
 * written before they were read.
 */
const milestoneRow = (m, description = '') => ({ ...milestoneOf(m), description, closed: m.state === 'CLOSED', counts: countsOf(m) });

const countsOf = (m) => {
  const n = (alias) => m?.[alias]?.totalCount;
  const counts = {
    pulls: { open: n('openPulls'), merged: n('mergedPulls'), closed: n('closedPulls') },
    issues: { open: n('openIssues'), closed: n('closedIssues') },
  };
  return [...Object.values(counts.pulls), ...Object.values(counts.issues)].every(Number.isInteger) ? counts : null;
};

/**
 * The listing's milestones with MILESTONE_COUNTS read for the ones a row
 * brought along -- closed, or past openMilestones' pages -- in one call after
 * the listing. The listings' queries do not ask for them on each row's
 * milestone: that was five count connections on every issue and pull request,
 * up to 2,500 a listing, for the few milestones not among the open ones.
 * Numbers only are interpolated. The pie is the only thing the counts draw,
 * so a call that fails leaves those milestones without one rather than
 * failing the listing.
 */
async function strayCounts(cwd, owner, repo, milestones) {
  const missing = milestones.filter((m) => !m.counts && Number.isInteger(m.number));
  if (!missing.length) return milestones;
  const query = `query($owner:String!,$repo:String!){ repository(owner:$owner,name:$repo){ ${
    missing.map((m) => `m${m.number}: milestone(number:${m.number}){ ${MILESTONE_COUNTS} }`).join(' ')} } }`;
  let got;
  try {
    got = JSON.parse(await gh(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`], { cwd })).data?.repository;
  } catch { return milestones; }
  return milestones.map((m) => (m.counts ? m : { ...m, counts: countsOf(got?.[`m${m.number}`]) }));
}

// Milestones come on every page, since the query is one text; repoIssues keeps
// the first page's. `issueFieldValues` -- GitHub's per-issue custom fields,
// where a priority would live -- is not asked for: on 2026-10-15 it answered
// "Something went wrong while executing your query" for this repository, so
// there is no priority here, and labels are the nearest thing (#66).
const ISSUES_QUERY = `query($owner:String!,$repo:String!,$after:String){
  repository(owner:$owner,name:$repo){
    milestones(first:100,states:OPEN){ pageInfo{ hasNextPage endCursor } nodes{ number title dueOn description ${MILESTONE_COUNTS} } }
    issues(first:100,after:$after,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){
      totalCount pageInfo{ hasNextPage endCursor }
      nodes{ number title url updatedAt body milestone{ number title dueOn state } labels(first:10){ nodes{ name } } } } } }`;

// The rest of the open milestones, for a repository with more than ISSUES_QUERY
// or PULLS_QUERY read: the opened row's select offers every one, so they cannot
// stop at a page.
const MILESTONES_QUERY = `query($owner:String!,$repo:String!,$after:String){
  repository(owner:$owner,name:$repo){
    milestones(first:100,after:$after,states:OPEN){ pageInfo{ hasNextPage endCursor } nodes{ number title dueOn description ${MILESTONE_COUNTS} } } } }`;

/** Every open milestone's node, from the first page the listing's query brought. */
async function openMilestones(cwd, owner, repo, first) {
  const nodes = [...first.nodes];
  let { pageInfo } = first;
  // ponytail: five pages, 500 open milestones, past which one can only be
  // reached by an issue already on it (repoIssues).
  for (let page = 1; page < 5 && pageInfo?.hasNextPage && pageInfo.endCursor; page++) {
    const { data } = JSON.parse(await gh(['api', 'graphql', '-f', `query=${MILESTONES_QUERY}`,
      '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-f', `after=${pageInfo.endCursor}`], { cwd }));
    nodes.push(...data.repository.milestones.nodes);
    ({ pageInfo } = data.repository.milestones);
  }
  return nodes;
}

/**
 * The repository's open issues and open milestones, for the queue's Issues
 * tab: `{ milestones: [{ number, title, dueOn, description, closed, counts }], issues:
 * [{ number, title, url, updatedAt, body, milestone, labels }], total, listed }`.
 * An issue's `milestone` is the milestone's number or null, and `labels` is
 * names only, rid of control characters as the titles are (printable). Most
 * recently updated first, as GitHub orders them. A
 * milestone an open issue is on but that is not among the open ones read --
 * closed with the issue still open, or past openMilestones' pages -- is added
 * from the issue, `closed` if it is, so that every listed issue has a group to
 * be drawn in; it has no description, and its counts are read after the
 * listing (strayCounts). The body
 * comes too, LF-ended like a description (lf), so the tab can show one and
 * search them; the pane renders it through the same allowlist as a
 * description (docs/Security.md).
 *
 * Owner and repo go as variables (-f, the prFiles note), and the pages by
 * cursor as prFiles pages. Unlike issueLinks this throws when gh does: a
 * listing that failed is a toast, not an empty tab.
 */
export async function repoIssues(cwd, owner, repo) {
  const issues = [];
  let milestones = null;
  let total = 0;
  let after = null;
  // ponytail: five pages, 500 open issues; `listed` under `total` says so.
  for (let page = 0; page < 5; page++) {
    const args = ['api', 'graphql', '-f', `query=${ISSUES_QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`];
    if (after) args.push('-f', `after=${after}`);
    const { data } = JSON.parse(await gh(args, { cwd }));
    const r = data.repository;
    milestones ??= (await openMilestones(cwd, owner, repo, r.milestones)).map((m) => milestoneRow(m, printable(m.description ?? '').trim()));
    total = r.issues.totalCount;
    for (const i of r.issues.nodes) {
      issues.push({
        number: i.number, title: printable(i.title ?? '').trim() || `#${i.number}`, url: i.url,
        updatedAt: i.updatedAt ?? null, body: lf(i.body),
        milestone: i.milestone?.number ?? null,
        labels: (i.labels?.nodes ?? []).map((l) => printable(l.name ?? '').trim()).filter(Boolean),
      });
      const m = i.milestone;
      if (m && !milestones.some((k) => k.number === m.number)) milestones.push(milestoneRow(m));
    }
    const { hasNextPage, endCursor } = r.issues.pageInfo;
    if (hasNextPage && !endCursor) throw new Error(`GitHub said ${owner}/${repo} has more issues, but gave no cursor to them`);
    after = hasNextPage ? endCursor : null;
    if (!after) break;
  }
  return { milestones: await strayCounts(cwd, owner, repo, milestones), issues, total, listed: issues.length };
}

const PULLS_QUERY = `query($owner:String!,$repo:String!,$after:String){
  repository(owner:$owner,name:$repo){
    milestones(first:100,states:OPEN){ pageInfo{ hasNextPage endCursor } nodes{ number title dueOn description ${MILESTONE_COUNTS} } }
    pullRequests(first:100,after:$after,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){
      totalCount pageInfo{ hasNextPage endCursor }
      nodes{ number title url isDraft isCrossRepository headRefName baseRefName createdAt updatedAt
        author{ login } additions deletions changedFiles mergeStateStatus reviewDecision body
        milestone{ number title dueOn state } labels(first:10){ nodes{ name } }
        closingIssuesReferences(first:10){ nodes{ number title url milestone{ title } } }
        files(first:100){ nodes{ additions deletions viewerViewedState } } } } } }`;

/**
 * GitHub's mergeStateStatus as the one word the PRs tab shows.
 * `mergeable` is not asked for: DIRTY already says conflicts. HAS_HOOKS is a
 * CLEAN that waits on a pre-receive hook, which reads as ready here. UNKNOWN
 * is GitHub still working it out, which a fresh read a minute later settles.
 * UNSTABLE is "mergeable with non-passing commit status", which a check still
 * running is as much as one that failed -- this branch's own pull request
 * read `checks failing` while CI was starting (2026-10-19) -- so the word is
 * `checks not passing`, which is true of both.
 */
export const MERGE_WORD = {
  CLEAN: 'ready', HAS_HOOKS: 'ready', DIRTY: 'conflicts', BEHIND: 'behind base', BLOCKED: 'blocked',
  UNSTABLE: 'checks not passing', DRAFT: 'draft', UNKNOWN: 'checking…',
};

// ponytail: a lead longer than this is cut; the row shows two lines of it.
// The cut can split a `**` pair, and the tab's inline() then shows the half
// left over as written -- past the two lines, so cut at a word if it shows.
const LEAD_MAX = 300;

/**
 * One node of PULLS_QUERY as the row the PRs tab draws. The first
 * seven fields are the ones `gh pr list` gives the switcher, under the same
 * names, so a row here can stand in for one there. The rest is what picking
 * the next pull request turns on: when it was opened and last moved, whose it
 * is, its size (`lines`, additions and deletions together, which the tab sorts
 * by and chips as GitHub's size labels do), how much of it is viewed
 * (filesProgress, the Files tab's own pie, over the first hundred files and
 * counted against changedFiles as that tab counts), whether it can merge
 * (MERGE_WORD), whether it was reviewed, its milestone by number as an issue's
 * is, its labels by name (rid of control characters, as repoIssues has them), its first paragraph for the row and its whole body
 * for the opened row and the search, and the issues it closes with each one's
 * milestone -- the hint for a pull request on none.
 */
export function pullRow(node) {
  const { body, files, closingIssuesReferences, mergeStateStatus, milestone, labels, author, ...pr } = node;
  const listed = (files?.nodes ?? []).map(({ viewerViewedState, ...f }) => ({ ...f, viewed: viewerViewedState === 'VIEWED' }));
  const additions = pr.additions ?? 0;
  const deletions = pr.deletions ?? 0;
  const text = lf(body);
  // The whole body, not sectionize()'s lead: a description that opens with a
  // heading still has a first paragraph, and the row wants it.
  const lead = blocks(text).find((b) => b.kind === 'p')?.text ?? '';
  return {
    ...pr,
    title: printable(pr.title ?? '').trim() || `#${pr.number}`,
    author: author?.login ?? null,
    additions, deletions, changedFiles: pr.changedFiles ?? 0, lines: additions + deletions,
    viewed: filesProgress(listed, { additions, deletions, changedFiles: pr.changedFiles ?? 0 }),
    merge: MERGE_WORD[mergeStateStatus] ?? MERGE_WORD.UNKNOWN,
    reviewDecision: pr.reviewDecision ?? null,
    milestone: milestone?.number ?? null,
    labels: (labels?.nodes ?? []).map((l) => printable(l.name ?? '').trim()).filter(Boolean),
    lead: printable(lead.replace(/\s+/g, ' ')).trim().slice(0, LEAD_MAX),
    body: text,
    closes: (closingIssuesReferences?.nodes ?? []).map((i) => ({
      number: i.number, url: i.url ?? null,
      title: printable(i.title ?? '').trim() || `#${i.number}`,
      milestone: i.milestone?.title ? printable(i.milestone.title).trim() : null,
    })),
  };
}

/**
 * The repository's open pull requests and open milestones, for the queue's
 * PRs tab: `{ milestones, pulls, total, listed }`, the milestones as
 * repoIssues has them and each pull request as pullRow has it, most recently
 * updated first. A milestone a pull request is on that is not among the open
 * ones read is added from it, `closed` if it is, as repoIssues adds one.
 *
 * One GraphQL call rather than `gh pr list --json`, because the viewed pie is
 * per-file state only GraphQL carries. The call is slow where the list is
 * long, and the slow fields are the computed ones -- additions, deletions and
 * changedFiles, and mergeStateStatus -- not the bodies or the files
 * (docs/Verifying.md has the figures). So the switcher keeps its own cheap
 * list (listPrs), this is read only for the tab, and the server caches the
 * answer in `.prcoder/pulls.json` (store.js) so the tab opens from the last
 * read while this runs behind it. Nothing here costs a connection per pull
 * request: `reviewThreads` would.
 *
 * Owner and repo go as variables (-f, the prFiles note), and the pages by
 * cursor as repoIssues pages. Throws when gh does: a read that failed is a
 * toast, and the tab keeps what it was showing.
 */
export async function repoPulls(cwd, owner, repo) {
  const pulls = [];
  let milestones = null;
  let total = 0;
  let after = null;
  // ponytail: five pages, 500 open pull requests; `listed` under `total` says so.
  for (let page = 0; page < 5; page++) {
    const args = ['api', 'graphql', '-f', `query=${PULLS_QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`];
    if (after) args.push('-f', `after=${after}`);
    const { data } = JSON.parse(await gh(args, { cwd }));
    const r = data.repository;
    milestones ??= (await openMilestones(cwd, owner, repo, r.milestones)).map((m) => milestoneRow(m, printable(m.description ?? '').trim()));
    total = r.pullRequests.totalCount;
    for (const node of r.pullRequests.nodes) {
      pulls.push(pullRow(node));
      const m = node.milestone;
      if (m && !milestones.some((k) => k.number === m.number)) milestones.push(milestoneRow(m));
    }
    const { hasNextPage, endCursor } = r.pullRequests.pageInfo;
    if (hasNextPage && !endCursor) throw new Error(`GitHub said ${owner}/${repo} has more pull requests, but gave no cursor to them`);
    after = hasNextPage ? endCursor : null;
    if (!after) break;
  }
  return { milestones: await strayCounts(cwd, owner, repo, milestones), pulls, total, listed: pulls.length };
}

// Not MILESTONES_QUERY, which has no order. By due date, so that past the last
// page what is missing is the milestones due furthest off. GitHub puts the
// undated ones first on this order (gaurav/prcoder's own, 2026-11-10), so a
// bucket like Critical is never cut. The counts are for the pie on the PR
// pane's milestone line, which is drawn before the viewer has read anything.
const PICKER_MILESTONES_QUERY = `query($owner:String!,$repo:String!,$after:String){
  repository(owner:$owner,name:$repo){
    milestones(first:100,after:$after,states:OPEN,orderBy:{field:DUE_DATE,direction:ASC}){
      pageInfo{ hasNextPage endCursor } nodes{ number title dueOn ${MILESTONE_COUNTS} } } } }`;

/**
 * The repository's open milestones, for the PR pane's milestone picker:
 * `[{ number, title, dueOn, counts }]` (milestoneOf, and countsOf's
 * MILESTONE_COUNTS or null), undated then soonest due -- the
 * page ranks them again. Every one, to openMilestones' five pages of a hundred, as
 * the queue's listings do: it took the first fifty in GitHub's own order at
 * first, which could leave out the one due soonest on a repository with more,
 * and the pane could not offer what the Issues and PRs tabs did. A
 * repository with more still has the pull request's own added by the pane.
 */
export async function repoMilestones(cwd, owner, repo) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < 5; page++) {
    const { data } = JSON.parse(await gh(['api', 'graphql', '-f', `query=${PICKER_MILESTONES_QUERY}`,
      '-f', `owner=${owner}`, '-f', `repo=${repo}`, ...(after ? ['-f', `after=${after}`] : [])], { cwd }));
    const { nodes: got, pageInfo } = data.repository.milestones;
    nodes.push(...got);
    if (!pageInfo?.hasNextPage || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }
  return nodes.map((m) => ({ ...milestoneOf(m), counts: countsOf(m) }));
}

// What the milestone viewer reads of a pull request and of an issue: enough
// to order them and to choose one by, and no bodies. The pull request's fields
// are a subset of PULLS_QUERY's under the same names, so pullRow maps both.
const VIEW_PULL = 'number title url isDraft isCrossRepository headRefName baseRefName createdAt updatedAt author{ login } '
  + 'additions deletions changedFiles mergeStateStatus reviewDecision labels(first:20){ nodes{ name } }';
const VIEW_ISSUE = 'number title url createdAt updatedAt labels(first:20){ nodes{ name } } '
  + 'closedByPullRequestsReferences(first:5){ nodes{ number url isDraft state } }';

/**
 * One milestone's open issues, its open pull requests, or both -- whichever
 * still has a page to read, each by its own cursor. The pull requests take no
 * `orderBy`: Milestone.pullRequests answered "Something went wrong while
 * executing your query" to `orderBy:{field:UPDATED_AT,direction:DESC}` on
 * gaurav/prcoder on 2026-11-15, where Milestone.issues took the same argument
 * and the same connection without it answered. The page orders the rows
 * itself, so the order only decides which are left out past the last page.
 */
const milestoneQuery = (issues, pulls) => `query($owner:String!,$repo:String!,$n:Int!${issues ? ',$ia:String' : ''}${pulls ? ',$pa:String' : ''}){
  repository(owner:$owner,name:$repo){ milestone(number:$n){ number title dueOn description state ${MILESTONE_COUNTS}${
  issues ? `
    issues(first:100,after:$ia,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){ totalCount pageInfo{ hasNextPage endCursor } nodes{ ${VIEW_ISSUE} } }` : ''}${
  pulls ? `
    pullRequests(first:100,after:$pa,states:OPEN){ totalCount pageInfo{ hasNextPage endCursor } nodes{ ${VIEW_PULL} } }` : ''} } } }`;

// What is open on no milestone, issues and pull requests in one list, which
// only the search has: Repository.pullRequests cannot be asked for the ones
// without a milestone. Read against gaurav/prcoder on 2026-11-15.
const UNMILESTONED_QUERY = `query($q:String!,$after:String){
  search(query:$q,type:ISSUE,first:100,after:$after){ issueCount pageInfo{ hasNextPage endCursor }
    nodes{ __typename ... on Issue{ ${VIEW_ISSUE} } ... on PullRequest{ ${VIEW_PULL} } } } }`;

/** An issue as the milestone viewer draws one; `pulls` is the open pull requests that close it. */
const viewIssue = (i) => ({
  number: i.number, title: printable(i.title ?? '').trim() || `#${i.number}`, url: i.url,
  createdAt: i.createdAt ?? null, updatedAt: i.updatedAt ?? null,
  labels: (i.labels?.nodes ?? []).map((l) => printable(l.name ?? '').trim()).filter(Boolean),
  pulls: (i.closedByPullRequestsReferences?.nodes ?? []).filter((p) => p?.state === 'OPEN')
    .map((p) => ({ number: p.number, url: p.url ?? null, isDraft: !!p.isDraft })),
});

// ponytail: five pages of a hundred of each kind; `listed` under `total` says so.
const VIEW_PAGES = 5;

/**
 * What is open on one milestone, for the PR pane's milestone viewer:
 * `{ milestone, pulls, issues, total, listed }`. `milestone` is as the
 * listings have one (milestoneRow, with its counts), or null for `number`
 * null, which reads what is open on no milestone instead. `pulls` are pullRow's
 * rows without the fields that take a body or the files -- `lead` and `body`
 * empty, `closes` empty, `viewed` of nothing -- and `issues` are viewIssue's.
 * `total` is how many are open there and `listed` how many came, issues and
 * pull requests together.
 *
 * A milestone is one call, or one per further page of whichever kind has more
 * than a hundred; no milestone is the search, a hundred to a page of both
 * kinds mixed. Owner and repo go as variables on a milestone (-f, the prFiles
 * note) and the number as an Int (-F). The search has no variables for them --
 * they are words in its query, itself a variable -- so a name that could not
 * be a GitHub owner or repository is refused before it gets there. Throws when
 * gh does, and for a milestone GitHub does not have.
 */
export async function milestoneItems(cwd, owner, repo, number) {
  const pulls = [];
  const issues = [];
  if (number == null) {
    if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) throw new Error(`${owner}/${repo} is not a repository's name`);
    let total = 0;
    let after = null;
    for (let page = 0; page < VIEW_PAGES; page++) {
      const args = ['api', 'graphql', '-f', `query=${UNMILESTONED_QUERY}`, '-f', `q=repo:${owner}/${repo} is:open no:milestone sort:updated-desc`];
      if (after) args.push('-f', `after=${after}`);
      const { search } = JSON.parse(await gh(args, { cwd })).data;
      total = search.issueCount;
      for (const { __typename: kind, ...node } of search.nodes.filter(Boolean)) {
        if (kind === 'PullRequest') pulls.push(pullRow(node));
        else if (kind === 'Issue') issues.push(viewIssue(node));
      }
      after = search.pageInfo?.hasNextPage ? search.pageInfo.endCursor : null;
      if (!after) break;
    }
    return { milestone: null, pulls, issues, total, listed: pulls.length + issues.length };
  }
  let milestone = null;
  let total = 0;
  // Each kind's cursor: undefined until its first page, null once it has no more.
  const at = { issues: undefined, pulls: undefined };
  for (let page = 0; page < VIEW_PAGES && (at.issues !== null || at.pulls !== null); page++) {
    const args = ['api', 'graphql', '-f', `query=${milestoneQuery(at.issues !== null, at.pulls !== null)}`,
      '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `n=${Number(number)}`];
    if (at.issues) args.push('-f', `ia=${at.issues}`);
    if (at.pulls) args.push('-f', `pa=${at.pulls}`);
    const m = JSON.parse(await gh(args, { cwd })).data?.repository?.milestone;
    if (!m) throw new Error(`${owner}/${repo} has no milestone #${number}`);
    if (!milestone) {
      milestone = milestoneRow(m, printable(m.description ?? '').trim());
      total = (m.issues?.totalCount ?? 0) + (m.pullRequests?.totalCount ?? 0);
    }
    issues.push(...(m.issues?.nodes ?? []).map(viewIssue));
    pulls.push(...(m.pullRequests?.nodes ?? []).map(pullRow));
    const next = (c) => (c?.pageInfo?.hasNextPage && c.pageInfo.endCursor ? c.pageInfo.endCursor : null);
    at.issues = next(m.issues);
    at.pulls = next(m.pullRequests);
  }
  return { milestone, pulls, issues, total, listed: pulls.length + issues.length };
}

/**
 * The one query issueLinks, lookupRef and refStates share. Numbers only are
 * interpolated. `nameWithOwner` is GitHub's spelling of the repo, for
 * lookupRef; linksFrom passes over it, having no title.
 *
 * `isDraft` and `stateReason` are for the queue's tags: a pull request's state
 * is OPEN whether or not it is a draft, and an issue's is CLOSED whether it was
 * done or turned down. Each exists on its own type only, hence the fragments.
 */
function linksArgs(owner, repo, numbers) {
  const query = `query($owner:String!,$repo:String!){ repository(owner:$owner,name:$repo){ nameWithOwner ` +
    numbers.map((n) => `i${n}: issueOrPullRequest(number:${Number(n)})` +
      `{ __typename ... on Issue { title url state stateReason updatedAt } ... on PullRequest { title url state isDraft updatedAt } }`).join(' ') + ` } }`;
  return ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`];
}

/**
 * One issue or pull request in any repo gh can read, for a reference typed
 * into the queue: `{ title, url, state, kind, updatedAt, ... }` as linksFrom has it,
 * and `repo`, GitHub's own spelling of `owner/repo` -- so `CLI/CLI#1`, or a
 * repo since renamed, is stored the way GitHub will link it. (Asked for as
 * jashkenas/coffee-script on 2026-10-11, it said jashkenas/coffeescript.)
 *
 * Unlike issueLinks, which is decoration and swallows its failures, this is
 * the answer to "is that a real issue?", so it throws with the reason. GitHub
 * gives a good one -- "Could not resolve to a Repository with the name 'o/r'",
 * which is also what a private repo you cannot see says, and "...an issue or
 * pull request with the number of 99999" -- as a NOT_FOUND in the JSON gh
 * prints on stdout before exiting 1 (checked 2026-09-27). Read from there, so
 * it arrives without gh's `gh: ` in front; anything else keeps run()'s message.
 * `notFound` on the error says which: GitHub's no, or gh not getting an answer
 * at all -- offline, logged out, rate-limited -- which is no reason to refuse.
 */
export async function lookupRef(cwd, owner, repo, number) {
  const where = `${owner}/${repo}#${number}`;
  let out;
  try {
    out = await gh(linksArgs(owner, repo, [number]), { cwd });
  } catch (e) {
    let reason = e.message;
    let missing = false;
    try {
      const [error] = JSON.parse(e.stdout).errors;
      reason = error.message ?? reason;
      missing = error.type === 'NOT_FOUND';
    } catch { /* not GitHub's JSON */ }
    throw Object.assign(new Error(`${where}: ${reason}`), { notFound: missing });
  }
  const found = linksFrom(out).get(number);
  if (!found) throw new Error(`${where}: GitHub answered, but not with an issue or pull request`);
  let canonical = null;
  try { canonical = JSON.parse(out).data.repository.nameWithOwner ?? null; } catch { /* linksFrom read it */ }
  return { ...found, repo: canonical };
}

/**
 * The state of each of `refs` (`{ repo: 'owner/name', number }`), for the tags
 * on the queue's items: `states`, keyed as refKey has it, each
 * `{ state, isDraft, stateReason, kind }` as linksFrom read it or
 * `{ missing: true }`; and `unchecked`, why GitHub did not answer about some
 * of them, or null.
 *
 * The same query as issueLinks, but that one is decoration for a pane that
 * reads it once and so takes every failure for nothing found. This is read
 * again while the tag is on screen, and a tag that lost its colour whenever
 * the network blinked would be worse than one that never had any. So three
 * answers are told apart, as gh printed them on 2026-12-05:
 *
 *   - a number GitHub has none of: `"i999999":null` beside the rest of the
 *     data, a NOT_FOUND error whose path is `["repository","i999999"]`, and
 *     exit 1. That number is `missing`; the others are read.
 *   - a repository GitHub has none of, or will not show this account:
 *     `"repository":null`, a NOT_FOUND whose path is `["repository"]`, exit 1.
 *     Every number asked of it is `missing`.
 *   - anything else -- offline, logged out, rate-limited, timed out, a null
 *     with no NOT_FOUND to explain it: no entry at all for those numbers, so
 *     the pane keeps what it last knew, and the reason in `unchecked`.
 *
 * One call per repository per fifty numbers: fifty aliases is what a query
 * has been seen to carry here (withLinks). Two ceilings keep it cheap, since
 * the tags are a convenience and the GraphQL budget they spend is the one the
 * PR pane's polls need: REF_STATES_MOST different references, and REF_STATES_CALLS
 * calls, which are all that run at once. One call costs a point of the
 * 5,000 an hour whether it asks about one number or fifty (2026-12-14: add
 * `rateLimit { cost }` to the query and run it with `gh api graphql` to see it
 * again). `refs` is in the order to keep, so
 * what falls off the end is what matters least. A reference past
 * REF_STATES_MOST is dropped; one in a call past REF_STATES_CALLS comes back
 * in `skipped`, by refKey, for the page to ask about in a read of its own --
 * a queue about many repositories then takes several small reads, not one
 * burst of a call each.
 * Never throws: a reference that names no repository, or a number that is no
 * safe positive integer (repoLinks says why), is not asked about.
 */
export async function refStates(cwd, refs) {
  const valid = refs.filter((r) => Number.isSafeInteger(r?.number) && r.number > 0 && /^[^/\s]+\/[^/\s]+$/.test(r.repo ?? ''));
  // Repeats go before the ceiling is applied: a queue may hold fifty items
  // about one pull request, and they are one reference to ask about.
  const asked = [...new Map(valid.map((r) => [refKey({ repo: r.repo, issue: r.number }), r])).values()].slice(0, REF_STATES_MOST);
  const states = {};
  const reasons = [];
  const calls = [];
  for (const [where, list] of Map.groupBy(asked, (r) => r.repo.toLowerCase())) {
    const [owner, name] = where.split('/');
    const numbers = list.map((r) => r.number);
    for (let at = 0; at < numbers.length; at += 50) calls.push({ where, owner, name, numbers: numbers.slice(at, at + 50) });
  }
  const skipped = calls.slice(REF_STATES_CALLS).flatMap(({ where, numbers }) => numbers.map((issue) => refKey({ repo: where, issue })));
  await Promise.all(calls.slice(0, REF_STATES_CALLS).map(async ({ where, owner, name, numbers }) => {
    let out;
    let reason = 'GitHub answered, but not with a repository';
    try {
      out = await gh(linksArgs(owner, name, numbers), { cwd });
    } catch (e) {
      out = e.stdout;
      reason = e.message;
    }
    let answer = null;
    try { answer = JSON.parse(out || 'null'); } catch { /* not GitHub's JSON */ }
    const gone = new Set((Array.isArray(answer?.errors) ? answer.errors : [])
      .filter((e) => e?.type === 'NOT_FOUND' && Array.isArray(e.path))
      .map((e) => e.path.join('/')));
    const repository = answer?.data?.repository;
    const noRepo = repository === null && gone.has('repository');
    if (!noRepo && (repository === null || typeof repository !== 'object')) {
      reasons.push(`${where}: ${reason}`);
      return;
    }
    const found = noRepo ? new Map() : linksFrom(out);
    for (const number of numbers) {
      const key = refKey({ repo: where, issue: number });
      const { state, isDraft, stateReason, kind } = found.get(number) ?? {};
      if (state) states[key] = { state, isDraft, stateReason, kind };
      else if (noRepo || gone.has(`repository/i${number}`)) states[key] = { missing: true };
    }
  }));
  return { states, unchecked: reasons[0] ?? null, skipped };
}

/** The `iN: { title, url, state, isDraft, stateReason, kind, updatedAt }`
 *  aliases of a response, whether or not it also carried errors. `kind` is
 *  `issue` or `pull`; `state` is GitHub's own -- OPEN or CLOSED, and MERGED for
 *  a pull request; `isDraft` is a pull request's, and stays true on one closed
 *  as a draft (#82 here, on 2026-12-05); `stateReason` is an issue's --
 *  COMPLETED, NOT_PLANNED, DUPLICATE or REOPENED, and null on one never
 *  closed; `updatedAt` is an ISO timestamp, which any comment, label or edit
 *  moves. Anything unparseable is nothing -- these are decoration and a
 *  redirect, and a lookup that fails may not fail the pane. */
export function linksFrom(out) {
  let repo;
  try {
    repo = JSON.parse(out || '{}')?.data?.repository;
  } catch {
    return new Map();
  }
  return new Map(Object.entries(repo ?? {})
    .filter(([, v]) => v?.title)
    .map(([alias, v]) => [Number(alias.slice(1)), {
      // Anyone's text, which becomes a queue item's text through the Issues
      // tab's ↓ or a typed reference. sendToClaude cleans what ▶ types too;
      // this keeps it out of the stored item and the pane (docs/Security.md).
      // One that was nothing else would be a blank row: it is the number then.
      title: printable(v.title).trim() || alias.replace('i', '#'),
      url: v.url ?? null,
      state: v.state ?? null,
      isDraft: v.isDraft === true,
      stateReason: v.stateReason ?? null,
      kind: { Issue: 'issue', PullRequest: 'pull' }[v.__typename] ?? null,
      updatedAt: v.updatedAt ?? null,
    }]));
}
