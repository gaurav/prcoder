import { withoutHtml, mention, unmarked, mdLink, bareUrl, opens, repoUrl, urlPath, blocks, sectionize } from './tasks.js';
import { kids, h, btn, ext, debug, tabBtn, writeThrough, fraction, mark, stackMark, kept, fold } from './ui.js';
import { picker, matchRows, closeOrphans } from './picker.js';
import { fileTree, fileGroup, filesProgress, unlisted } from './filelist.js';
import { refLabel, refClass, dueLabel, pullWord, stateWord } from './items.js';
import { milestoneView, tally, tallyLabel, staleBreakdown } from './milestone.js';

// Re-exported for the tests, which read the pane's view of a body through here.
export { withoutHtml };

/** The PR pane's sync light, in the part of the header that survives a poll. */
function paintLight(state) {
  const light = document.getElementById('pr-sync');
  light.hidden = !state;
  if (!state) return;
  light.className = state.className;
  light.textContent = state.text;
}

/**
 * The browser tab title. A row of tabs shows only the first few characters, so
 * the short URL — the one string that identifies this session against every
 * other prcoder tab, and against github.com's own tabs — comes first, and the
 * PR title is trimmed to whatever is left of a tab's width.
 *
 * The repository comes from the PR's own URL, not from the checkout: a PR from
 * a fork, or one opened with `prcoder <url>`, lives somewhere else entirely.
 *
 * `· prcoder` goes last, past what a tab shows, for the places that search
 * titles instead — Firefox's `%` tab search, the Window menu — so one string
 * finds every instance among the github.com tabs named the same way.
 */
const TITLE_MAX = 72;

export function pageTitle(status) {
  // A failed poll keeps the last good title (paint() is not reached), so this
  // is only the very first load, where there is nothing to name the tab with.
  if (!status || status.error) return 'prcoder';

  if (status.pr) {
    const repo = repoName(linkBase(status.pr).repo);
    return `${clamp(`${repo}#${status.pr.number}`, status.pr.title)} · prcoder`;
  }

  const where = status.detached ? 'detached HEAD' : status.branch;
  return `${clamp(status.nameWithOwner ?? 'prcoder', where ? `${where} (no PR)` : 'no PR')} · prcoder`;
}

/** `head · tail`, with the tail cut to fit. The head is never truncated. */
function clamp(head, tail) {
  if (!tail) return head;
  const room = TITLE_MAX - head.length - 3;
  if (room < 8) return head;
  return `${head} · ${tail.length > room ? `${tail.slice(0, room - 1).trimEnd()}…` : tail}`;
}

/**
 * The switcher's rows for the picker (picker.js), top to bottom.
 *
 * Stacked pull requests sit under the one they build on (`depth`). A branch
 * with more than one pull request -- into its fork's main and into the
 * parent, say -- leads with them in a group of their own, **On this branch**,
 * each with what is stacked on it, and the rest of the list follows without
 * them. Picking one of the branch's own (`own`) changes what the pane shows
 * and checks nothing out, since the branch is already this one; every other
 * row is a checkout.
 *
 * Uncommitted work would make that checkout fail, so with any (`blocked`)
 * every row but the branch's own is disabled, and says why on hover.
 *
 * A row is found by its number, its title, its branch and its repository
 * (`search`), and says the repository in front of the number when it is not
 * this checkout's, as the tab's title writes it: `owner/repo#N`. Keyed by
 * URL: the pull request on screen can be in another repository with a number
 * the list has.
 */
export function switcherChoices(status, prs) {
  const blocked = status.dirtyFiles.length > 0;
  const group = branchGroup(status.branchPrs ?? [], prs ?? [], status.pr, status.nameWithOwner);
  const grouped = new Set(group.map(({ pr }) => pr.url));
  const shown = switcherRows(prs ?? [], status.pr, status.nameWithOwner).filter(({ pr }) => !grouped.has(pr.url));
  const row = ({ pr: p, depth, own = false }, inGroup) => {
    const here = prRepo(p) === status.nameWithOwner;
    const text = `${here ? '' : prRepo(p)}#${p.number} ${p.isDraft ? '(draft) ' : ''}${p.title}`;
    const disabled = blocked && !own;
    return {
      key: p.url, text, depth, number: p.number, here, own, disabled,
      search: `${text} ${p.headRefName ?? ''} ${prRepo(p)}`,
      ...(inGroup ? { group: 'On this branch' } : {}),
      ...(disabled ? { title: 'commit or stash your changes to check this out' } : {}),
    };
  };
  return [...group.map((r) => row(r, true)), ...shown.map((r) => row(r, false))];
}

// More digits than any pull request has, and well inside a safe integer.
const PR_NUMBER = /^#?([1-9]\d{0,8})$/;

/**
 * The switcher's rows for what is typed. A number, with or without its `#`,
 * finds by number: the pull request with exactly that one first, then those
 * whose number starts with it, then anything else the digits are in. Other
 * text is matchRows': every word, in the number, title, branch or repository.
 * Either way the matches are flat, since a match's parent may not be one.
 *
 * A whole number that no pull request in this repository's list has gets a
 * last row offering to check it out anyway (`unlisted`): the list is the open
 * ones, and the one wanted may be merged or closed. Disabled with uncommitted
 * work (`blocked`), as every checkout is.
 */
export function switcherFilter(rows, query, blocked = false) {
  const q = query.trim();
  if (!q) return rows;
  const n = PR_NUMBER.exec(q)?.[1];
  if (!n) return matchRows(rows, q);
  const flat = (r) => ({ ...r, depth: 0, group: undefined });
  const by = (test) => rows.filter(test).map(flat);
  const exact = by((r) => String(r.number) === n);
  const starts = by((r) => String(r.number) !== n && String(r.number).startsWith(n));
  const taken = new Set([...exact, ...starts].map((r) => r.key));
  const rest = matchRows(rows, n).filter((r) => !taken.has(r.key));
  const listed = rows.some((r) => r.here && String(r.number) === n);
  return [...exact, ...starts, ...rest, ...(listed ? [] : [{
    key: `#${n}`, number: Number(n), unlisted: true, disabled: blocked, cls: 'unlisted',
    text: `Check out #${n} (not in the open list)`,
    title: blocked ? 'commit or stash your changes to check this out' : 'look this number up on GitHub and check it out: a merged or closed pull request, or one opened since the list was read',
  }])];
}

/**
 * The header is the one part of this pane that is never blown away, so the
 * switcher and the light live there. The switcher is a picker of our own
 * (picker.js): it was a native <select> until #188, which checked out another
 * pull request on a bare arrow or a letter while it had the focus.
 *
 * `prs` is null until app.js has a list, and the button and the empty list
 * say so rather than "no open pull requests" -- the pane below says there is
 * no list yet, and the two sat one above the other disagreeing.
 */
export function renderHeader(status, prs, handlers) {
  const { onSwitch, onSwitchNumber, onChoose, onCommit, onReach } = handlers;
  const commit = document.getElementById('pr-commit');
  const rows = switcherChoices(status, prs);
  const blocked = status.dirtyFiles.length > 0;
  const none = rows.length ? 'no pull request' : prs ? 'no open pull requests' : 'no list of pull requests yet';
  const on = status.pr && rows.find((r) => r.key === status.pr.url);
  // Where the one on screen sits in its stack, in front of its name. Only
  // where the Stack tab has something to say: a list to read the stack from,
  // and a pull request in the repository the list is of.
  const under = on && prs && status.defaultBranch && prRepo(status.pr) === status.nameWithOwner
    ? stackUnder({ pr: status.pr }, prs, handlers.below ?? [], status.defaultBranch) : null;
  const shape = under && stackShape(stackOn(status.pr, prs), under);
  // A branch with no pull request in the chain: git is asked what it is built
  // on, as the Stack tab asks, or the mark would have no ground until that
  // tab had been opened.
  if (under?.ask) handlers.onBelow?.(under.ask);
  const sel = picker('pr-switch', {
    button: document.getElementById('pr-switch'),
    label: 'pull request', text: on ? on.text : none,
    lead: shape && stackMark(shape), leadLabel: shape?.words,
    rows, current: status.pr?.url ?? null,
    // `listed` once there is a list, and how many rows, for a driver to wait
    // on: the rows themselves are drawn only as the list opens.
    dataset: { rows: String(rows.length), ...(prs ? { listed: '' } : {}) },
    filter: (list, query) => switcherFilter(list, query, blocked),
    placeholder: 'number, title or branch',
    empty: prs ? 'no open pull requests — type a number to check one out' : 'no list of pull requests yet — type a number to check one out',
    none: 'no open pull request matches',
    title: blocked ? 'pick one of this branch\'s pull requests; commit or stash to check out another'
      : 'switch to another pull request: open the list and pick, or type a number or some of a title',
    onOpen: () => onReach?.('switcher opened'),
    onPick: (row) => {
      debug('switcher picked', row.key, row.own ? '(this branch)' : row.unlisted ? '(by number)' : '');
      if (row.unlisted) onSwitchNumber(row.number);
      else if (row.own) onChoose(row.key);
      else onSwitch(row.key);
    },
  });

  // Uncommitted work would make `gh pr checkout` fail, so offer the fix instead
  // of the switch. The coding agent is right there in the next pane. The
  // branch's own pull requests are the exception: picking one checks nothing
  // out, so with a group to pick from the switcher stays, beside Commit.
  sel.hidden = blocked && !rows.some((r) => r.own);
  closeOrphans();
  commit.hidden = !blocked;
  commit.onclick = () => onCommit(status.dirtyFiles);
  commit.textContent = `Commit ${status.dirtyFiles.length} file${status.dirtyFiles.length === 1 ? '' : 's'}…`;

  paintLight(headerSync(status));
}

// `ahead` is not in the table because it counts.
const SYNC = { behind: 'pull needed', diverged: 'diverged', unpushed: 'not pushed' };

/** The sync light's words, shared with the terminal's status block in server.js. */
export const syncPhrase = (s) => (s.sync === 'ahead' ? `${s.ahead} unpushed` : SYNC[s.sync] ?? null);

/** Pure: the status -> the PR pane's light, or null for nothing worth saying. */
function headerSync(status) {
  if (status.error) return { className: 'light unknown', text: 'unavailable' };
  const out = syncPhrase(status);
  if (out) return { className: 'light warn', text: out };
  if (status.detached) return { className: 'light', text: 'detached HEAD' };
  return null;
}

/**
 * The open pull requests that merge *into* this branch.
 *
 * Filtered from the list the switcher already fetches rather than asked for:
 * `gh pr list` carries `baseRefName` for free, where a `--base` query of its own
 * would be another call in the one state that already makes an extra one (#19).
 * A detached HEAD is no branch to merge into, not every pull request.
 */
export const prsInto = (prs, branch) =>
  (branch ? prs.filter((p) => p.baseRefName === branch) : []);

/**
 * The same, with every pull request stacked on each one nested under it:
 * `[{ pr, kids }]`, where a kid's base is its parent's head.
 *
 * Still the one list, so a stack costs no call of its own. `seen` is there
 * because two open pull requests can name each other's branches as their bases,
 * and GitHub doesn't stop them.
 */
export function prTree(prs, branch, seen = new Set()) {
  // A fork's head branch lives in the fork, so nothing here can be based on it,
  // whatever it is called -- and it is very often called `main`.
  return prsInto(prs, branch).filter((p) => !seen.has(p.number) && seen.add(p.number))
    .map((pr) => ({ pr, kids: pr.isCrossRepository ? [] : prTree(prs, pr.headRefName, seen) }));
}

/**
 * Every open pull request in switcher order, `[{ pr, depth }]`: each one
 * followed by the ones stacked on it.
 *
 * The roots are the ones whose base is no other open PR's head, grouped by
 * that base. A cycle of bases has no root at all, so whatever the walk didn't
 * reach goes on the end, unnested. Otherwise it would drop out of the switcher.
 */
export function stackOrder(prs) {
  const heads = new Set(prs.filter((p) => !p.isCrossRepository).map((p) => p.headRefName));
  const bases = new Set(prs.map((p) => p.baseRefName).filter((b) => !heads.has(b)));
  const seen = new Set();
  const walk = (nodes, depth) => nodes.flatMap(({ pr, kids }) => [{ pr, depth }, ...walk(kids, depth + 1)]);
  return [
    ...[...bases].flatMap((b) => walk(prTree(prs, b, seen), 0)),
    ...prs.filter((p) => !seen.has(p.number)).map((pr) => ({ pr, depth: 0 })),
  ];
}

/**
 * The switcher's options, `[{ pr, depth }]`: stackOrder over the open pull
 * requests, and the one on screen.
 *
 * gh pr list is open PRs only, so a merged or closed one has no option of its
 * own -- without one the select falls to selectedIndex -1 and renders blank
 * while the pane below it is showing that very PR. It goes into the list the
 * tree is built from rather than in front of the finished order: pinned there,
 * the open PRs based on its branch were roots of their own in the switcher
 * while its Stack tab showed them under it. First in that list, so it still
 * leads its group. One in another repository than the list's (`repo`) leads
 * the whole list instead, unnested: its branches are not the list's, and the
 * walk goes by number, which the two repositories can share.
 */
export function switcherRows(prs, current, repo) {
  const missing = current && !prs.some((p) => p.url === current.url);
  if (!missing) return stackOrder(prs);
  const { number, title, url, headRefName, baseRefName, isCrossRepository } = current;
  const row = { number, title, url, isDraft: false, headRefName, baseRefName, isCrossRepository };
  if (repo && prRepo(current) !== repo) return [{ pr: row, depth: 0 }, ...stackOrder(prs)];
  return stackOrder([row, ...prs]);
}

/**
 * The switcher's "On this branch" group, `[{ pr, depth, own }]`: the branch's
 * own pull requests (`branchPrs` from the status) when there are two or more
 * to pick between, each followed by what is stacked on it from the open list,
 * indented as stackOrder indents. `own` marks the branch's, the ones a pick
 * shows rather than checks out. Nothing with one: the one is the pull request
 * on screen, in the list where it always was.
 *
 * Open ones, and the one on screen -- the merged one a branch is left showing
 * has no other to be picked against. The stack hangs off the first in the
 * list's repository (`repo`), since every one of them has the same head, and
 * never off a fork's: its head is the fork's branch, not one anything here is
 * built on (prTree). Nor off one in another repository between that
 * repository's own branches, whose head is a branch the list does not have.
 */
export function branchGroup(branchPrs, prs, current, repo) {
  const own = branchPrs.filter((p) => p.state === 'OPEN' || p.url === current?.url);
  if (own.length < 2) return [];
  const seen = new Set();
  const walk = (nodes, depth) => nodes.flatMap(({ pr, kids }) => [{ pr, depth }, ...walk(kids, depth + 1)]);
  const here = (p) => !p.isCrossRepository && (!repo || prRepo(p) === repo);
  return own.flatMap((p) => [{ pr: p, depth: 0, own: true },
    ...(here(p) ? walk(prTree(prs, p.headRefName, seen), 1) : [])]);
}

/**
 * What `here` is built on, bottom first: `{ nodes, into, ask }` (#93). `here` is
 * `{ pr }` in a pull request's pane and `{ branch }` in the branch-only one;
 * `nodes` are the pull requests and bare branches under it, `into` the branch
 * the bottom one merges into -- the default branch, or null when the walk ran
 * out -- and `ask` the branch whose base only git can say, and has not yet.
 *
 * A pull request's base comes from the list, as prTree reads it the other way
 * up, so most of a stack costs nothing. A branch with no open pull request --
 * one that merged, or never had one -- has no base on GitHub, and `below` is
 * git's answers for such branches (branchesBelow in git.js, asked for
 * through app.js).
 * `seen` again, because two pull requests can be each other's bases going
 * down as well as up.
 */
export function stackUnder(here, prs, below = [], defaultBranch) {
  const none = { nodes: [], into: null, ask: null };
  if (!prs || !defaultBranch) return none;
  const gitNext = (b) => {
    for (const r of below) {
      const git = [r.branch, ...r.names];
      const i = git.indexOf(b);
      if (i >= 0) return git[i + 1] ?? (r.toDefault ? defaultBranch : null);
    }
    return undefined;
  };
  const start = here.pr ? here.pr.headRefName : here.branch;
  if (!start || (!here.pr && start === defaultBranch)) return none;
  const seen = new Set([start]);
  const nodes = [];
  let b = here.pr ? here.pr.baseRefName : gitNext(start);
  let ask = b === undefined ? start : null;
  // ponytail: a fixed cap, past any stack a person keeps by hand.
  while (b && b !== defaultBranch && !seen.has(b) && nodes.length < 20) {
    seen.add(b);
    // A fork's head is in the fork: nothing here is based on it.
    const pr = prs.find((p) => !p.isCrossRepository && p.headRefName === b);
    nodes.push(pr ? { pr } : { branch: b });
    const next = pr ? pr.baseRefName : gitNext(b);
    if (next === undefined) ask = b;
    b = next;
  }
  return { nodes: nodes.reverse(), into: b === defaultBranch ? b : null, ask };
}

/**
 * The whole stack `here` is in, as nested `[{ pr } | { branch }, kids]`: from
 * the bottom of stackUnder's chain up to `here`, marked, with what is built on
 * it under it as before. Each node on the way also carries the other pull
 * requests built on it, since the list has them for nothing. Null with no
 * chain, which is the pane as it was -- except for a branch git says was cut
 * straight from the default branch: the branch-only pane says what any branch
 * is built on, so that one is a tree of itself, `from main`.
 */
export function stackTree(here, prs, under) {
  if (!under.nodes.length && !(here.branch && under.into)) return null;
  const chain = [...under.nodes, here];
  const seen = new Set(chain.filter((n) => n.pr).map((n) => n.pr.number));
  const build = (i) => {
    const n = chain[i];
    const up = i + 1 < chain.length ? [build(i + 1)] : [];
    const others = n.pr?.isCrossRepository ? [] : prTree(prs, n.pr ? n.pr.headRefName : n.branch, seen);
    return { ...n, here: i === chain.length - 1, kids: [...up, ...others] };
  };
  return [build(0)];
}

/**
 * The line over a stackTree: whose stack it is, and where it bottoms out.
 * Parts, as named() takes them.
 */
export const stackTitle = (who, under) => [
  'The stack ', ...who, ' is in',
  ...(under.into ? [', from ', { branch: under.into }, '.']
    : under.ask ? ['. What ', { branch: under.ask }, ' is built on is not known yet.']
    : ['. Nothing was found below ', { branch: headOf(under.nodes[0]) }, '.']),
];

const headOf = (n) => (n.pr ? n.pr.headRefName : n.branch);

/**
 * The pane with no PR to show. The head is the pull request head's shape with
 * the branch in place of the pull request -- which branch, why there is no PR,
 * and the same way out of the window -- and the body is what merges into here.
 *
 * The way out used to be in the body, under that list, which put it below the
 * fold on `main` with a dozen PRs open: the one branch where issues and
 * milestones are how you choose what to work on next. The head does not
 * scroll, so it is always there.
 */
export function renderNoPr(status, prs, { onCreate, onSwitch, onBelow, below = [], creating = false, ...handlers }) {
  const host = document.getElementById('pr-body');
  tab = 'detail';
  shownFor = null;
  const onDefault = status.branch === status.defaultBranch;

  // Comparing a branch with itself opens an empty diff, so on main there is
  // nothing to offer — the fix is a branch, not a button.
  const can = !status.detached && !onDefault;
  // Where it looked, when that is more than one repository: a clone of a fork
  // has its pull requests in the parent as often as in the fork, and "no pull
  // request" should say it looked in both.
  const where = (status.repos?.length ?? 0) > 1 ? ` in ${lookedIn(status.repos)}` : '';
  const why = status.detached ? 'No branch to open a pull request for.'
    : onDefault ? 'Default branch. Make a branch to start a pull request.'
    : status.sync === 'unpushed' ? `No pull request for ${status.branch}${where} yet. It is not on GitHub, so Create PR pushes it first.`
    : `No pull request for ${status.branch}${where} yet.`;

  // Create PR takes the pull request's own place in the row, as the one filled
  // button: in both views it is the way to this branch's pull request on
  // GitHub, one that exists and one that is a compare page away. Where no pull
  // request can be made it is left out rather than disabled, since the note
  // already says why. Disabled while a click is still pushing (see createPr in
  // app.js), since this pane is redrawn on every poll.
  const create = can ? [{ text: 'Create PR', className: 'primary', onClick: onCreate, disabled: creating }] : [];

  // The same rows as a pull request's head, down to the class names, through
  // the same HEAD_ORDER. The title is `pr-branch-name` and not `pr-title`
  // because the drivers and the browser suite wait on `.pr-title` to mean a
  // pull request has loaded.
  const out = noPrLinks(status);
  paintHead({
    title: h('h2', { className: 'pr-branch-name' }, status.detached ? 'Detached HEAD' : status.branch),
    note: h('p', { className: 'pr-note' }, why),
    links: create.length || out.links.length ? linkRow([...create, ...out.links], 'meta pr-ways pr-links', out.repo) : null,
    worktree: worktreeRow(handlers),
  });

  // What the branch is built on only git can say, so it is asked for here --
  // app.js asks once per list, which is the schedule this pane already reads.
  const under = stackUnder({ branch: status.branch }, prs, below, status.defaultBranch);
  if (under.ask) onBelow?.(under.ask);
  const opts = { blocked: status.dirtyFiles.length > 0, onSwitch };
  const tree = stackTree({ branch: status.branch }, prs, under);
  host.replaceChildren(...kids([
    tree
      ? h('div', { className: 'pr-into' },
        h('span', { className: 'pr-into-label' }, ...named(stackTitle(['branch ', { branch: status.branch }], under))),
        stackList(tree, opts))
      : intoRow(status, prs ?? [], opts)
        ?? (status.detached ? null : h('p', { className: 'empty' }, ...named(intoEmpty(status.branch, prs)))),
  ]));
  // The milestone viewer's picker is in the body, which this has just replaced.
  closeOrphans();
}

/** `a, b or c`: the repositories the branch's pull request was looked for in. */
export const lookedIn = (repos) => (repos.length < 2 ? repos.join('')
  : `${repos.slice(0, -1).join(', ')} or ${repos.at(-1)}`);

/**
 * Said, as the Stack tab says it, when nothing merges into the branch -- or when
 * prcoder has no list to tell (`prs` is null until app.js has one).
 */
const NO_LIST = ['No list of open pull requests yet.'];

/** What the branch-only pane says with no rows. Parts, as named() takes them. */
export const intoEmpty = (branch, prs) => (prs ? ['No pull requests into branch ', { branch }, '.'] : NO_LIST);

/**
 * The pull requests into this branch, each a row you can read or check out.
 *
 * This is the branch-only pane's reason to exist: on `main` there is nothing to
 * create and nothing to read, and what you actually want to know is which pull
 * requests land here.
 *
 * Reading and moving are two controls because they are two different things.
 * The row used to be one button that ran `gh pr checkout`, so a cmd-click to
 * compare a few pull requests in other tabs moved the working copy instead. The
 * `#N` is a real link now, and Switch goes through the same checkout the header's
 * switcher does.
 *
 * On a dirty tree only Switch is disabled, because that checkout would fail.
 * The header has already swapped the switcher for a Commit button, and the link
 * still works: you don't need a clean tree to read a pull request.
 */
function intoRow(status, prs, opts) {
  const tree = prTree(prs, status.branch);
  if (!tree.length) return null;
  return h('div', { className: 'pr-into' },
    h('span', { className: 'pr-into-label' }, ...named(['Pull requests into branch ', { branch: status.branch }])),
    stackList(tree, opts));
}

/**
 * A sentence that names a branch, as parts: plain strings, and `{ branch }`
 * for the name. Parts rather than a string so the name can be set in the code
 * face -- `main` or `queue-tabs` in running text otherwise reads as a word of
 * the sentence -- and rather than elements so tests can read them in Node,
 * where there is no document to build one in.
 */
const named = (parts) => parts.map((p) => (typeof p === 'string' ? p : h('code', { className: 'branch' }, p.branch)));

/**
 * What a Stack tab's pull requests are built on. The head above already says
 * both, but the tab is read on its own, and "built on pr-stack" left you to
 * remember which pull request pr-stack was.
 *
 * Not a link. The PR's page is the title's link a few lines up, and GitHub's
 * page for a branch shows its files and commits, not what is built on it.
 */
export const stackBase = (pr) => [`PR #${pr.number} (branch `, { branch: pr.headRefName }, ')'];

/**
 * A prTree or stackTree as nested lists. Each pull request's stack sits under
 * it, so the size of a stack is how far its indent runs.
 */
const stackList = (nodes, opts) => h('ul', {},
  ...nodes.map((n) => (n.pr ? prRow : bareRow)(n, opts, n.kids.length ? stackList(n.kids, opts) : null)));

/** The row you are on, for a screen reader: bold is only the mark you see. */
const current = (here) => (here ? { ariaCurrent: 'true' } : {});

/**
 * One open pull request: the link to it, what it is called, and the checkout.
 * The one you are looking at is marked instead of offering to go there: the
 * switcher in the head is the way to check it out.
 */
const prRow = ({ pr: p, here }, { blocked, onSwitch }, kids) => h('li', current(here),
  h('div', { className: here ? 'pr-row here' : 'pr-row' },
    ext(p.url, `#${p.number}`, { className: 'pr-num' }),
    // Open by construction -- the list is of open pull requests and carries no
    // state -- so the only word there is to say is `draft`.
    stateWord({ state: 'OPEN', ...p }) === 'draft' ? badge('draft', 'draft') : null,
    h('span', { className: 'pr-row-title', title: p.title }, p.title),
    here ? null : btn('Switch', () => onSwitch(p.url), {
      className: 'pr-go', disabled: blocked,
      title: blocked ? 'Commit or stash your changes first' : `Check out #${p.number} here`,
    })),
  kids);

/**
 * A branch in a stack with no open pull request: the one you are on in the
 * branch-only pane, or one a stack is built on that has merged or never had
 * one. Nothing to link to or check out -- Switch is `gh pr checkout`.
 */
const bareRow = ({ branch, here }, _opts, kids) => h('li', current(here),
  h('div', { className: here ? 'pr-row pr-bare here' : 'pr-row pr-bare' },
    h('code', { className: 'branch' }, branch),
    h('span', { className: 'pr-row-title' }, here ? 'this branch' : 'no open pull request')),
  kids);

/**
 * Which half of the pane is showing, where each half was scrolled to, and which
 * pull request that was all decided about.
 *
 * It lives out here because renderPr runs on every 60s poll and replaces both
 * roots wholesale, so anything the reader chose about the *view* is gone the
 * moment it does. diff.js and queue.js keep their state in module scope for the
 * same reason.
 *
 * Not localStorage. The tab is a per-pull-request fact, and a browser-wide one
 * would carry a decision about a description you have finished reading onto a
 * description you have not opened yet.
 */
let tab = 'detail';
let shownFor = null;
const scrolled = { detail: 0, files: 0, checks: 0, stack: 0, milestone: 0 };
// The tab the milestone viewer was opened over, which closing it goes back to.
let before = 'detail';
const openSections = new Set();
// Whether the single-section description below is still allowed to open itself.
let autoOpen = true;

// What a relative link and a bare #N in the description are written against.
// Set by renderPr rather than threaded through description(), blockNode(),
// sectionNode() and taskRow(), none of which has any other use for it; inline()
// takes it as an argument so it can still be tested without a pull request.
let links = null;

/**
 * The two things `[README](README.md)` and `#28` need to become links: the
 * repository they are relative to, and the ref a path in it should be read at.
 *
 * The head branch, because a description points at the files the pull request
 * adds as often as at ones that were already there -- except from a fork, where
 * the head branch is in a repository this URL is not. GitHub leaves these hrefs
 * relative and lets the browser resolve them against the page, which on a pull
 * request page is `/owner/repo/pull/` and a 404; prcoder is not on that page,
 * so it has to resolve them itself and may as well resolve them usefully.
 */
const linkBase = (pr) => ({
  repo: repoUrl(pr.url),
  ref: pr.isCrossRepository ? pr.baseRefName : pr.headRefName,
});

/**
 * What GitHub said each mentioned number is (`pr.issues`, by number), so a
 * `#28` can say whether it is a pull request and what it is called -- the
 * `refs` inline() reads beside linkBase's two. Only this repository's: a bare
 * `#28` is never another repository's issue the pull request closes. Apart
 * from linkBase because only the description reads it: the tab title and the
 * header links call that on every paint for the repository alone.
 */
const mentionRefs = (pr) => new Map((pr.issues ?? []).filter((i) => !i.repo).map((i) => [i.number, i]));

/** `owner/repo`, from a repository URL on any host. */
const repoName = (repoUrl) => repoUrl.replace(/^https?:\/\/[^/]+\//, '');

/** The repository a pull request is in, `owner/repo`, off its own URL. */
export const prRepo = (pr) => repoName(repoUrl(pr.url));

/**
 * One side of `head → base`, labelled the way GitHub labels a branch in
 * another repository: the bare branch when its repository is origin's,
 * `upstream:main` when a remote names the repository, `owner:branch` when
 * none does -- a fork no remote names, or a pull request opened with
 * `prcoder <url>`. So a pull request between origin's own branches reads as
 * it always has, and only a side that is somewhere else says where.
 *
 * `remotes` is repository -> remote name, from the status. `slug` is null for
 * a deleted fork, whose owner GitHub still knows.
 */
export function sideLabel(branch, { slug, owner }, remotes = {}) {
  const origin = Object.keys(remotes).find((r) => remotes[r] === 'origin');
  if (slug && slug === origin) return branch;
  const remote = slug && remotes[slug];
  if (remote) return `${remote}:${branch}`;
  const who = owner ?? slug?.split('/')[0];
  return who ? `${who}:${branch}` : branch;
}

/** Both sides of a pull request, for its head row and the terminal's block. */
export const sides = (pr, remotes) => {
  const base = prRepo(pr);
  return {
    head: sideLabel(pr.headRefName, { slug: pr.headRepo ?? (pr.isCrossRepository ? null : base), owner: pr.headOwner }, remotes),
    base: sideLabel(pr.baseRefName, { slug: base }, remotes),
  };
};

/**
 * The head's way out of the pane, in two parts: the links -- this pull request
 * on GitHub and the three lists people leave for -- and the repository they are
 * all in, which ends the same row.
 *
 * At the end, and nowhere else in it. The repository is the only part of the
 * row whose width has no bound: `heal-data-stewards/heal-vlmd-AI-pipeline` is a
 * real one, and at 12px it is most of the pane at its 375px default. It used
 * to sit between `PR #62` and `issues`, where it wrapped the row and moved
 * `issues`/`pulls`/`milestones` from one repository to the next; the four links
 * you aim at are the four that are always the same length, and they stay
 * findable only while nothing ahead of them varies. It then had a line of its
 * own under the state for a while, which cost the head a line even for a slug
 * as short as `gaurav/prcoder`. Last in the row, a short slug shares the line
 * and a long one wraps whole onto the next and clips only there (see .pr-repo
 * in the stylesheet), so neither case moves the four.
 *
 * Built from the PR's own URL rather than from the `nameWithOwner` the status
 * carries, which says nothing about the host. That keeps these links right for
 * a GitHub Enterprise host, and points a fork's pull request at the repository
 * it was opened *against*, which is where its issues are. The rest of prcoder
 * does not run against an Enterprise host yet -- `parsePrUrl`, the `gh api`
 * calls and two hard-coded github.com URLs all assume it (#53) -- so this is
 * the part not to undo, not proof that the whole works.
 *
 * No ↗ on any of them. Every link out of prcoder opens a new tab, so marking
 * one (it used to be the first of each row) only raised the question of what
 * the unmarked ones did.
 *
 * The pull request is the one marked `primary`, and drawn as a button: of
 * everything in the head it is the link actually clicked, and it used to look
 * exactly like `milestones`. The number on it is not what earns it the button
 * -- it is kept because it is short and is how the PR gets named out loud.
 */
export const headLinks = (pr) => {
  const { repo } = linkBase(pr);
  return {
    links: [{ text: `PR #${pr.number}`, href: pr.url, className: 'primary' }, ...listLinks(repo)],
    repo: repoCrumb(repo),
  };
};

/** The three lists people leave for. */
const listLinks = (repo) =>
  ['issues', 'pulls', 'milestones'].map((p) => ({ text: p, href: `${repo}/${p}` }));

/**
 * The repository itself, as a chip rather than a fifth link, split at the
 * first slash so it can be truncated on purpose.
 *
 * `rest` carries the slash. The owner is the half that gives way when the slug
 * will not fit -- it is the same all day, where the name is what tells you
 * which checkout you are looking at -- and `heal-data-…heal-vlmd-AI-pipeline`
 * would be the result of clipping a span that ended with the separator.
 *
 * A slug with no slash at all should not reach here, but if one does it is all
 * name and no owner, which clips the way any other unsplittable name does.
 */
const repoCrumb = (repo) => {
  const slug = repoName(repo);
  const cut = slug.indexOf('/');
  return cut < 0
    ? { href: repo, slug, owner: '', rest: slug }
    : { href: repo, slug, owner: slug.slice(0, cut), rest: slug.slice(cut) };
};

/**
 * The same way out, for the pane that has no pull request to build it from.
 *
 * The host is hard-coded here where the head's is not, because there is no PR
 * URL to read one off -- `nameWithOwner` is all `gh repo view` was asked for.
 * That makes this the third of the github.com assumptions #53 is about, not a
 * new kind of one; the head's is still the part not to undo.
 *
 * Same shape as headLinks minus the pull request, and rendered by the same
 * linkRow -- before this the two panes laid the same links out differently.
 */
export const noPrLinks = ({ nameWithOwner }) => {
  if (!nameWithOwner) return { links: [], repo: null };
  const repo = `https://github.com/${nameWithOwner}`;
  return { links: listLinks(repo), repo: repoCrumb(repo) };
};

/**
 * One row of links, dot-separated.
 *
 * The dots are their own elements rather than an `a::before`, which is what
 * they were: a pseudo-element lives inside the link's box, so the separator was
 * underlined with it and a click on the gap followed the link to its right.
 * `pointer-events: none` does not help -- the point is still over the <a>
 * itself once the pseudo-element declines it.
 *
 * No dot beside a link with a class of its own (the pull request's button):
 * its box already separates it, and a dot hanging off a pill reads as debris.
 *
 * An entry with `onClick` in place of `href` is a button, handed itself so it
 * can disable itself while it works: Create PR, which pushes before it opens
 * anything.
 *
 * The repository chip, when there is one, goes last and without a dot either:
 * the chip's border separates it the way the button's fill does.
 */
const linkRow = (list, className, crumb) => h('div', { className },
  ...list.map((l, i) => [
    i && !l.className && !list[i - 1].className ? h('span', { className: 'sep' }, '·') : null,
    l.onClick
      ? btn(l.text, (e) => l.onClick(e.currentTarget), { className: l.className, disabled: !!l.disabled })
      : ext(l.href, l.text, l.className ? { className: l.className } : {}),
  ]),
  crumb ? repoChip(crumb) : null);

/**
 * The repository, at the end of that row.
 *
 * One link in two spans, because the CSS shrinks them differently: the owner
 * ellipsises and the name is held whole. `title` is the slug uncut, which is
 * the only way back to an owner the pane has clipped.
 */
const repoChip = (crumb) => ext(crumb.href, [
  crumb.owner ? h('span', { className: 'owner' }, crumb.owner) : null,
  h('span', { className: 'name' }, crumb.rest),
], { title: crumb.slug, className: 'pr-repo' });

/**
 * The pull request pane, in two roots.
 *
 * #pr-head is the identity -- which pull request, on what branch, passing or
 * not -- and does not scroll. #pr-body is one of four views of it: the argument
 * (Detail), the work (Files), CI and whether it merges (Checks, drawn only when
 * there is a row for it, as there is on every open pull request) and
 * the stack it is in (Stack). They are tabs rather than one column
 * because they are different things to be doing, they each want the whole
 * pane, and an agent-written description is long enough to bury a file list
 * entirely. docs/Panes.md has what each shows.
 */
export function renderPr(pr, handlers) {
  links = { ...linkBase(pr), refs: mentionRefs(pr) };
  // A different pull request is a different set of sections and a different
  // amount of scroll; none of the old numbers mean anything against it.
  if (shownFor !== pr.url) {
    shownFor = pr.url;
    scrolled.detail = 0;
    scrolled.files = 0;
    scrolled.checks = 0;
    scrolled.stack = 0;
    scrolled.milestone = 0;
    openSections.clear();
    autoOpen = true;
    // The viewer is where the next pull request is chosen, and a Switch from
    // it lands here: on the one chosen, which is what there is to read now.
    if (tab === 'milestone') tab = 'detail';
  }
  // A poll can take the tab out from under the reader: checks that have been
  // deleted from the workflow, or a force-push that has not queued any yet,
  // leave nothing for the Checks tab to show and no tab to leave it by.
  if (tab === 'checks' && !pr.checks.list.length) tab = 'detail';
  if (before === 'checks' && !pr.checks.list.length) before = 'detail';
  // The viewer has no way back but its line, so it does not outlive it: a pull
  // request on no milestone in a repository whose last open one has gone.
  if (tab === 'milestone' && !pr.milestone && handlers.milestones && !handlers.milestones.length) tab = before;
  // Parsed once for both: the Detail tab's count and the description itself.
  const parsed = blocks(pr.body);
  renderPrHead(pr, parsed, handlers);
  renderPrTab(pr, parsed, handlers);
}

function renderPrHead(pr, parsed, handlers) {
  const switchTo = (name) => {
    if (name === 'milestone' && tab !== 'milestone') before = tab;
    tab = name;
    // The Stack tab says what is and is not built on this branch, and the list
    // it says it from is fetched only now and then (see loadPrs in app.js).
    // Opening it asks for a fresh one, which repaints the pane when it lands.
    if (name === 'stack') handlers.onStackOpen?.();
    // The viewer reads its milestone as it opens, for the same reason.
    if (name === 'milestone') handlers.milestone?.onOpen?.();
    renderPrHead(pr, parsed, handlers);
    renderPrTab(pr, parsed, handlers);
  };
  const paneTab = (name, label, extra, props) => tabBtn(label, tab === name, () => switchTo(name), extra, props);
  const ways = headLinks(pr);
  const state = stateWord(pr) ?? String(pr.state).toLowerCase();
  // The base is often another pull request's branch, and which one is the
  // thing you want next to it. From the list, so it costs nothing.
  const under = handlers.prs?.find((p) => !p.isCrossRepository && p.headRefName === pr.baseRefName);
  const arrow = sides(pr, handlers.remotes);

  const files = filesProgress(pr.files, pr);
  const tasks = taskCount(parsed);
  const checks = checkCount(pr.checks);
  // A tab's accessible name and its tooltip, which say the same thing.
  const said = (name) => ({ ariaLabel: name, title: name });

  // Each row stands alone -- no row's spacing depends on which one is above it
  // -- so the order is HEAD_ORDER and nothing else.
  const rows = {
    title: h('h2', { className: 'pr-title' }, pr.title),
    // `pr-links` carries no style of its own -- it is the hook tools/browser.mjs
    // measures the row by, so it is not dead CSS to clean up.
    links: linkRow(ways.links, 'meta pr-ways pr-links', ways.repo),
    milestone: milestoneLine(pr, handlers, tab === 'milestone', () => switchTo(tab === 'milestone' ? before : 'milestone')),
    worktree: worktreeRow(handlers),
    state: h('div', { className: 'meta pr-state' },
      badge(state, state),
      h('span', {}, `${arrow.head} → ${arrow.base}`, under ? ' (' : null,
        under ? ext(under.url, `#${under.number}`) : null, under ? ')' : null),
      h('span', { className: 'add' }, `+${pr.additions}`),
      h('span', { className: 'del' }, `−${pr.deletions}`),
    ),
    // Each tab that counts work left leads with its mark (tabLabel says why in
    // front). The mark is hidden from a screen reader, so whatever it says that
    // the label does not goes in the button's name -- filesName, checksName.
    tabs: h('div', { className: 'tabs' },
      paneTab('detail', [tasks.total ? mark(fraction(tasks)) : null,
        tabLabel('Detail', tasks)]),
      paneTab('files', [files.count.total ? mark({ p: files.p, full: files.full }) : null,
        tabLabel('Files', files.count)], '', said(filesName(files))),
      pr.checks.list.length
        ? paneTab('checks', [mark({ ...fraction(checks), state: worst(pr.checks) }),
          tabLabel('Checks', checks)], '', said(checksName(pr.checks)))
        : null,
      paneTab('stack', stackLabel(stackOn(pr, handlers.prs), stackUnder({ pr }, handlers.prs, handlers.below, handlers.defaultBranch).nodes))),
  };
  paintHead(rows);
}

/**
 * The milestone line, between the links and the state: which milestone the
 * pull request is on, in one line, as the button that opens the milestone
 * viewer in the pane's body (milestoneView in milestone.js) and closes it
 * again. On a milestone it is the pie of how much of that milestone is done,
 * its title and when it is due; on none it is a yellow dot and `No
 * milestone`, a nudge and no more. There is no line at all on a pull request
 * with no milestone in a repository with none open: nothing there could be
 * chosen, so there is nothing to nudge toward.
 *
 * It was a picker that moved the pull request the moment a row was picked,
 * on every pull request, and in the warning colour on one with no milestone
 * -- which is most of them in a repository that uses milestones for some
 * things only. Now the choosing is in the viewer, where what a milestone
 * holds can be seen before anything is moved onto it, and the line only says
 * where things stand. It is a button of the head and not a fifth tab: four
 * tabs fill the row at the pane's default width (`#pr-head .tabs` in
 * style.css), and a fifth would wrap them.
 *
 * The pie is drawn from the counts the picker's list carries (`milestones`,
 * read when the pull request's repository changes), so a milestone the list
 * lacks -- a closed one -- has its title and no pie; app.js reads it again
 * as the pointer or the focus reaches the line (`onMilestoneReach`). `open` is
 * whether the viewer is showing, and `toggle` what a press does.
 */
const milestoneLine = (pr, { milestones = null, onMilestoneReach } = {}, open, toggle) => {
  const m = pr.milestone;
  if (!m && milestones && !milestones.length) return null;
  const t = m ? tally(milestones?.find((x) => x.number === m.number)?.counts) : null;
  const due = m?.dueOn ? dueLabel(m.dueOn) : null;
  const says = m ? [m.title, t ? tallyLabel(t) : null, due?.textContent].filter(Boolean).join(', ') : 'On no milestone';
  const line = btn([
    m ? (t ? mark(fraction(t)) : null) : h('span', { className: 'ms-dot', ariaHidden: 'true' }),
    h('span', { className: 'ms-name' }, m ? m.title : 'No milestone'),
    due ? h('span', due) : null,
    h('span', { className: 'caret', ariaHidden: 'true' }, open ? '▾' : '▸'),
  ], toggle, {
    className: `pr-milestone${m ? '' : ' untriaged'}${open ? ' on' : ''}`, ariaExpanded: String(open),
    // `listed` once the repository's list is in, for a driver to wait on.
    dataset: { pr: pr.url, on: String(m?.number ?? ''), ...(milestones ? { listed: '' } : {}) },
    title: `${says}. ${open ? 'Close the milestone viewer' : m ? 'See what else is on it, or on another milestone' : 'See what is on each milestone, and put this pull request on one'}`,
  });
  // The list is read again as the line is reached, as it is for the viewer's
  // picker: its counts are what the pie is drawn from.
  line.onpointerenter = () => onMilestoneReach?.();
  line.onfocus = () => onMilestoneReach?.();
  return line;
};

// The server serves only public/, so the docs are linked where they live.
const WORKTREES_DOC = 'https://github.com/gaurav/prcoder/blob/main/docs/Worktrees.md';

/**
 * The worktree picker's rows, one for each of the repository's working copies
 * as `GET /api/worktrees` lists them: its directory's name, then the branch it
 * is on and whether a prcoder is running there, with how many tabs it has
 * open when it says: one with none is likely forgotten, and a pick of it says
 * so (pickWorktree in app.js). Found by the path too, since two can share a name.
 */
/** `, 2 tabs open`, `, no tab open`, or nothing for a count not known. */
export const tabsOpen = (n) => (n === undefined || n === null ? ''
  : n ? `, ${n} tab${n > 1 ? 's' : ''} open` : ', no tab open');

export const worktreeChoices = (list) => list.map((w) => ({
  key: w.path,
  text: w.main ? `${w.name} (main working copy)` : w.name,
  detail: {
    text: `${w.branch ?? 'detached HEAD'} · ${w.here ? 'here' : w.prunable ? 'directory gone'
      : w.url ? `prcoder running${tabsOpen(w.tabs)}` : 'no prcoder running'}`,
  },
  search: `${w.name} ${w.branch ?? ''} ${w.path}`,
  title: w.path,
}));

/**
 * The worktree line: which of the repository's working copies this prcoder
 * is in, and the others. There only when there is more than one -- a
 * repository nobody has run `git worktree add` in has no line.
 *
 * A prcoder is one working copy's for as long as it runs: its coding agent
 * was started in that directory, and its queue, port and running record are
 * kept there. So a pick does not move this one. It goes to `onWorktree`,
 * which says where that working copy's prcoder is, or how to start one
 * (docs/Worktrees.md, which the word links to). The list is app.js's, read
 * when the page loads and again as the line is reached (`onWorktreeReach`).
 */
const worktreeRow = ({ worktrees = null, onWorktree, onWorktreeReach } = {}) => {
  if (!worktrees || worktrees.length < 2) return null;
  const rows = worktreeChoices(worktrees);
  const here = worktrees.find((w) => w.here);
  const sel = picker('worktree', {
    label: 'working copy', text: rows.find((r) => r.key === here?.path)?.text ?? 'not one git lists',
    rows, current: here?.path ?? null,
    // For a driver to wait on: how many there are, and how many have a prcoder.
    dataset: { copies: String(worktrees.length), running: String(worktrees.filter((w) => w.url).length) },
    title: 'the working copies of this repository: pick another to find its prcoder',
    placeholder: 'find a working copy', none: 'no working copy matches',
    onOpen: () => onWorktreeReach?.(),
    onPick: (row) => onWorktree?.(row.key),
  });
  sel.onpointerenter = () => onWorktreeReach?.();
  sel.onfocus = () => onWorktreeReach?.();
  return h('div', { className: 'meta pr-worktree' },
    ext(WORKTREES_DOC, 'worktree', { title: 'each working copy has a prcoder of its own: what that means, on GitHub' }),
    sel);
};

/**
 * The head, top to bottom, in the order it is read: what this is, the way to
 * it on GitHub with the lists beside it and the repository they are in, the
 * milestone it is on, which working copy this is when the repository has
 * more than one, whether it is open, and what it changes. Rearranging the
 * head is reordering this.
 *
 * Both views of the pane draw their head through it. The one with no pull
 * request has no milestone, state or tabs, and those rows fall out.
 */
const HEAD_ORDER = ['title', 'note', 'links', 'milestone', 'worktree', 'state', 'tabs'];

/**
 * The head, redrawn whole. The worktree picker's open list is
 * not in it (picker.js keeps them on <body>), so a redraw neither shuts one
 * nor takes the focus from its search field; one whose button this redraw did
 * not draw again -- the pane has turned to a branch with no pull request, or
 * the last other worktree was removed -- is shut.
 */
const paintHead = (rows) => {
  document.getElementById('pr-head').replaceChildren(...kids(HEAD_ORDER.map((k) => rows[k])));
  closeOrphans();
};

/**
 * The count each tab carries is what it can tell you while you are on the other
 * one: how many description checkboxes are still open, how many files are still
 * unviewed.
 *
 *   Detail          nothing to count
 *   Detail (3/10)   seven outstanding, done over total as the file groups read
 *   Detail (10/10)  there were things, and they are all done (tabDone, in ui.js)
 *
 * The count stays on when it runs out. It used to become a bare `Detail ✓`, on
 * the grounds that `(10/10)` alone reads as a proportion you would want to be
 * larger; but `(11/11)` is what says all eleven files were viewed rather than
 * that some rule decided it was finished, and the ✓, a 12px glyph in the tab's
 * dim grey, was too faint to notice (2026-09-27). So the count says how many,
 * and the tab's mark (mark()) turns into a green ✓ circle to say none are left.
 *
 * The mark goes in front of the name, on every tab. For a while Files and
 * Detail carried theirs after the count and Checks carried its own in front,
 * so one tab moved its mark across the label when it went green, and the eye
 * had two places to look (2026-10-06). In front it sits beside the word it is
 * about rather than the parenthesis, at a place that does not move with the
 * count's width, and it is where a check row's mark already was.
 */
export const tabLabel = (name, { done, total }) => (total ? `${name} (${done}/${total})` : name);

/** Over blocks() rather than the body, so a caller that has parsed it once reuses that. */
export const taskCount = (list) => {
  const tasks = list.filter((b) => b.kind === 'task');
  return { done: tasks.filter((b) => b.done).length, total: tasks.length };
};

/**
 * The open pull requests built on this one's branch, from the switcher's list.
 * None for a fork: its head branch is in another repository, so a base here
 * with the same name -- a fork's `main`, often -- is not it.
 *
 * This one starts out seen. prTree's own `seen` only stops a cycle of bases
 * recursing forever; it would still reach round the loop back to this pull
 * request and list it under its own Stack tab, with a Switch to where you are.
 */
export const stackOn = (pr, prs) => (!prs || pr.isCrossRepository ? []
  : prTree(prs, pr.headRefName, new Set([pr.number])));

/**
 * What the Stack tab says when it has no rows, which is four different facts:
 * nothing is built on this branch, nothing *can* be (a fork's branch), prcoder
 * does not look (a pull request in another repository), or it has no list to
 * look in yet (`prs` is null until app.js has one). The last two both arrive as
 * a null list, which is why `otherRepo` is its own argument -- see paint() in
 * app.js. Parts, as named() takes them.
 */
export const stackEmpty = (pr, prs, otherRepo = false) => (otherRepo
  ? ['Stacks are listed only for pull requests in this repository.']
  : !prs ? NO_LIST
  : pr.isCrossRepository
    ? ['Nothing here can be built on ', ...stackBase(pr), ': the branch is in a fork.']
    : ['Nothing is stacked on ', ...stackBase(pr), '.']);

const stackSize = (nodes) => nodes.reduce((n, k) => n + 1 + stackSize(k.kids), 0);

/**
 * `Stack (↓1 ↑2)`: the pull requests under this one, and every one built on it.
 * A part that is nothing is left out, and a stack of one is plain `Stack`.
 * Bare branches under it are drawn and not counted -- there is nothing to
 * switch to -- and neither are the other stacks on the ones under it.
 */
export const stackLabel = (above, under = []) => {
  const parts = stackCounts(above, under).map(([arrow, n]) => `${arrow}${n}`);
  return parts.length ? `Stack (${parts.join(' ')})` : 'Stack';
};

// The tab's two numbers, and the switcher mark's: one count, so the two
// cannot say different things about the same stack.
const stackCounts = (above, under) => [['↓', under.filter((n) => n.pr).length, 'under'], ['↑', stackSize(above), 'built on']]
  .filter(([, n]) => n);

const stackHeight = (nodes) => nodes.reduce((n, k) => Math.max(n, 1 + stackHeight(k.kids)), 0);

// What fits inside the button's line of text, measured in both engines
// (2026-11-14): five 2px bars, or eight of 1px, with the ground under them.
const THICK_BARS = 5;
const MOST_BARS = 8;

/**
 * Where a pull request sits in its stack, for the mark on the switcher's
 * button (stackMark in ui.js): `above` is stackOn's tree and `under`
 * stackUnder's answer. The select the switcher was showed the chosen row's
 * indent on its closed face, and the picker's button, which shows the value
 * alone, lost it (#191).
 *
 * `bars` is the column, bottom first: `ground` for the default branch, and
 * only when the chain is known to reach it; `under` for each pull request
 * below and `bare` for a branch there with none; `here`; then one `over` for
 * each *level* built on this one. Levels, not pull requests: a column cannot
 * draw two stacks side by side, and the count is in `words` and on the tab.
 *
 * A column taller than the line of text it sits in would grow the header, so
 * past THICK_BARS the bars are `thin`, and past MOST_BARS the ones furthest
 * from `here` go: all but two levels over it, then the bottom of what is
 * under it. The ground stays, since where the stack bottoms out is still true.
 *
 * `words` is the same in the tab's notation, for the tooltip and the button's
 * name: `↓2 under, ↑1 built on, from main`.
 */
export function stackShape(above, under) {
  const counts = stackCounts(above, under.nodes);
  const bare = under.nodes.filter((n) => !n.pr).length;
  let below = under.nodes.map((n) => (n.pr ? 'under' : 'bare'));
  let over = stackHeight(above);
  if (below.length + 1 + over > MOST_BARS) {
    over = Math.min(over, Math.max(2, MOST_BARS - 1 - below.length));
    below = below.slice(Math.max(0, below.length - (MOST_BARS - 1 - over)));
  }
  const bars = [...(under.into ? ['ground'] : []), ...below, 'here', ...Array(over).fill('over')];
  const parts = [
    ...counts.map(([arrow, n, what]) => `${arrow}${n} ${what}`),
    ...(bare ? [`${bare} ${bare > 1 ? 'branches' : 'branch'} with no pull request under`] : []),
  ];
  const from = under.into ? `from ${under.into}` : 'what it is built on is not known';
  const words = parts.length ? `${parts.join(', ')}, ${from}`
    : under.into ? `into ${under.into}, with nothing stacked on it` : from;
  return { bars, thin: bars.length - (under.into ? 1 : 0) > THICK_BARS, words };
}

/**
 * The Files tab's accessible name and tooltip: its label, then what its pie
 * says that the label does not -- `Files (2/5): 40 of 120 changed lines
 * viewed`. The pie was its own tooltip once, a 12px target; on the button the
 * whole tab is. Plain label once every file is viewed, or when there are no
 * lines to weigh, since the pie then says nothing the count does not. Takes
 * filesProgress, so the tab walks its files once and says what the pie says.
 */
export const filesName = ({ count, lines, full }) => {
  const label = tabLabel('Files', count);
  return lines && !full ? `${label}: ${lines}` : label;
};

/**
 * The checks as the same done-over-total the other two tabs carry, so a run in
 * progress reads as `Checks (1/3)` and a green one as `Checks (3/3)` with the
 * done circle, and the mark in front fills by the same fraction.
 *
 * A failure is not "done": it is counted in the total and not in the done, so
 * the fraction stays short of the total for as long as something is red. That
 * leaves a pending 1/3 and a failed 1/3 as the same fraction: the mark in
 * front tells them apart on screen -- a yellow ring round the pie, or a red ✕
 * in place of it -- and checksName in words.
 */
export const checkCount = ({ passed, failed, pending }) =>
  ({ done: passed, total: passed + failed + pending });

/**
 * The Checks tab's accessible name and tooltip: its label, then what the mark
 * in front of it means -- `Checks (1/3): 1 failed, 1 pending`. The mark is shape and
 * colour, which a screen reader does not get, and the fraction alone cannot say
 * whether what is missing failed or is still running.
 *
 * A row that brings its own word (checkWord) is named by it, as the row reads,
 * and left out of the counts: `Checks (1/2): Mergeable conflicts`, since `1
 * failed` sends a listener looking for a CI run that never failed.
 *
 * Not the visible label. `Checks (1/3, 1 failed)` on the tab itself was tried
 * (2026-09-27) and at the pane's 375px default it wrapped every tab's label
 * onto two lines, which is the head growing back the height this pane has been
 * giving up. The name starts with the label as written, so speech input that
 * says what is on screen still finds the button.
 */
export const checksName = (checks) => {
  const label = tabLabel('Checks', checkCount(checks));
  const own = (checks.list ?? []).filter((c) => c.word);
  const ran = (n, s) => n - own.filter((c) => c.state === s).length;
  const failed = ran(checks.failed, 'fail');
  const pending = ran(checks.pending, 'pend');
  const words = [...own.map((c) => `${c.name} ${c.word}`), failed && `${failed} failed`, pending && `${pending} pending`];
  return words.some(Boolean) ? `${label}: ${words.filter(Boolean).join(', ')}` : label;
};

/**
 * The word a check row carries beside its mark. A pass carries none: it is the
 * state you stop reading at. A screen reader still needs one, since the mark is
 * otherwise hidden from it, so a passed row's mark is named instead -- an image
 * called `passed` -- and the ✓ is what a sighted reader gets for the word.
 */
const CHECK_WORD = { pend: 'pending', fail: 'failed' };

/**
 * That word for one row. A row that is not a CI run brings its own -- the
 * Mergeable row's `conflicts` and `checking` (MERGES in github.js) -- since
 * `failed` and `pending` would say something ran.
 */
const checkWord = (c) => c.word ?? CHECK_WORD[c.state];

/**
 * The one state a row of checks is worth reporting as. Red beats yellow beats
 * green: a single failure is the thing to know about, whatever else passed.
 */
export const worst = ({ failed, pending }) => (failed ? 'fail' : pending ? 'pend' : 'pass');

function renderPrTab(pr, parsed, handlers) {
  const host = document.getElementById('pr-body');
  // Recorded as it happens rather than read before the replace: a tab switch
  // sets `tab` to the tab being switched *to* before it re-renders, so reading
  // scrollTop here filed the outgoing tab's offset under the incoming one and
  // restored it four lines later. The listener only ever fires while the DOM
  // and `tab` agree, and reassigning the one handler every render is
  // idempotent -- there is never a second one to remove.
  host.onscroll = () => { scrolled[tab] = host.scrollTop; };
  // A <summary> is a keyboard control, and a poll landing a second after you
  // tabbed onto one would otherwise drop focus on the floor. queue.js decided
  // not to freeze a whole pane over focus and that still holds -- this restores
  // it instead.
  const focused = document.activeElement?.closest?.('.md-section')?.dataset.key;
  const selected = selectionIn(host);

  const stack = tab === 'stack' ? stackOn(pr, handlers.prs) : null;
  // The switcher's stack mark (renderHeader) asks git the same thing on every
  // paint, so this ask is normally already made and `loadBelow` drops it as a
  // repeat; it stays so the tab does not depend on the header to be drawn. Few
  // pull requests ask at all: most are on the default branch, and the ones
  // that aren't mostly sit on another PR, which the list has.
  const under = stack && stackUnder({ pr }, handlers.prs, handlers.below, handlers.defaultBranch);
  if (under?.ask) handlers.onBelow?.(under.ask);
  const tree = under && stackTree({ pr }, handlers.prs, under);
  // What the viewer is drawn from, and what it can ask for (app.js's `milestone`).
  const { onOpen: _opened, onView, onType, onKinds, onRefresh, ...looking } = handlers.milestone ?? {};
  host.replaceChildren(...kids(tab === 'milestone' ? milestoneView({
    pr, repoUrl: linkBase(pr).repo, milestones: handlers.milestones ?? null, moving: handlers.picking ?? null,
    blocked: handlers.blocked, ...looking,
    // A row's merge word against the stack it is in, from the list the Stack
    // tab reads and what git has already said. It asks git nothing: a bare
    // branch nobody has asked about ends the walk there, and the count is of
    // what is known.
    wordOf: (p) => pullWord(p, stackUnder({ pr: p }, handlers.prs, handlers.below, handlers.defaultBranch)),
  }, { onMove: handlers.onMilestone, onSwitch: handlers.onSwitch, onReach: handlers.onMilestoneReach, onView, onType, onKinds, onRefresh }) : stack ? [
    tree
      ? h('div', { className: 'pr-into' },
        h('span', { className: 'pr-into-label' }, ...named(stackTitle(stackBase(pr), under))),
        stackList(tree, handlers))
      : stack.length
      ? h('div', { className: 'pr-into' },
        h('span', { className: 'pr-into-label' }, ...named(['Pull requests built on ', ...stackBase(pr)])),
        stackList(stack, handlers))
      : h('p', { className: 'empty' }, ...named(stackEmpty(pr, handlers.prs, handlers.otherRepo))),
  ] : tab === 'checks' ? [
    ...pr.checks.list.map((c) => h('div', { className: 'check' },
      mark({ full: c.state === 'pass', state: c.state, label: checkWord(c) ? undefined : 'passed' }),
      // A check GitHub gave no URL for is rare and not worth a dead link, so it
      // stays plain text rather than becoming an <a> to nowhere.
      c.url ? ext(c.url, c.name, { className: 'check-name' }) : h('span', { className: 'check-name' }, c.name),
      checkWord(c) ? h('span', { className: 'check-state' }, checkWord(c)) : null)),
  ] : tab === 'files' ? [
    unlisted(pr),
    ...fileTree(pr.files).map((g) => fileGroup(g, handlers)),
    h('div', { className: 'meta' },
      ext(`${pr.url}#issuecomment`, `${pr.counts.comments} comments · ${pr.counts.reviews} reviews`)),
  ] : [
    h('div', { className: 'body md' }, ...description(parsed, handlers.onTask)),
    issueRow(pr.issues, true, 'Closes'),
    issueRow(pr.issues, false, 'Mentions'),
  ]));

  // Assigning forces layout, so this lands against the new content rather than
  // the old. Nothing reflows underneath it afterwards -- the description's
  // serif stack is all system faces, deliberately, because a webfont arriving
  // late would move every line under a scroll position already restored.
  host.scrollTop = scrolled[tab];
  // A pie the redraw took away leaves its breakdown anchored to nothing, and
  // the viewer's picker, when the body has turned to another tab, its list.
  staleBreakdown();
  closeOrphans();
  if (focused) host.querySelector(`.md-section[data-key="${CSS.escape(focused)}"] > summary`)?.focus();
  // After the focus, which can take a selection with it.
  if (selected) selectAgain(host, selected);
}

/**
 * The selection inside `host`, as what a repaint can't invalidate: how far into
 * the text it starts, and what it says. A repaint replaces every node, and a
 * poll repaints when anything on the pull request moved, so a line selected to
 * copy could vanish before the copy.
 *
 * Put back rather than holding the repaint until the selection ends, as the
 * PRs tab holds its own during a drag: that is over in a moment, and a
 * selection can sit there for as long as nobody clicks, with the description and
 * a line just ticked left stale behind it.
 */
function selectionIn(host) {
  const selection = getSelection();
  if (!selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.commonAncestorContainer)) return null;
  const before = document.createRange();
  before.selectNodeContents(host);
  before.setEnd(range.startContainer, range.startOffset);
  return { start: before.toString().length, text: range.toString() };
}

/**
 * Selects it again if the same words are still at the same place. If not -- text
 * added above it, or another tab showing -- it stays gone, since the same offset
 * is now somebody else's words. Forwards always: a selection dragged backwards
 * comes back the other way round, which only shift-arrow would notice.
 */
function selectAgain(host, { start, text }) {
  const end = start + text.length;
  const range = document.createRange();
  const nodes = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let opened = false;
  for (let at = 0, n = nodes.nextNode(); n; at += n.length, n = nodes.nextNode()) {
    if (!opened && start < at + n.length) { range.setStart(n, start - at); opened = true; }
    if (opened && end <= at + n.length) {
      range.setEnd(n, end - at);
      if (range.toString() !== text) return;
      // Emptied first: Chromium keeps a collapsed range where the old nodes were,
      // and addRange does nothing while there is a range.
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
  }
}

const badge = (text, kind) => h('span', { className: `badge ${kind}` }, text);

/**
 * One list of issues, labelled with what this pull request does about them.
 *
 * Both lists sit below the description, `Closes:` first. The closing ones were
 * above it, from before a description reliably said which issues it closed:
 * they are now named in the abstract's own prose -- and inline() links every
 * `#N` in it -- so a row of the same numbers a line above that sentence was
 * saying it twice, in the one place the pane is trying to keep clear.
 *
 * A line per issue, titled, rather than a wrapped row of bare-number chips:
 * `#41` says nothing about what it is, and a description that discusses its own
 * backlog carries a dozen of them. The title is what makes the list readable,
 * and it is also what makes a chip the wrong shape -- a pill does not hold a
 * sentence. A number with no title left is still a link.
 *
 * The number and the title are separate spans inside the one link so the
 * stylesheet can treat them apart: thirteen rows that were one colour and one
 * weight end to end gave the eye nowhere to land, and a wrapped title came back
 * to the margin under the `#` and read as a fourteenth. The row is still the
 * whole link -- the split is for the grid and the colour, not the click. The
 * space between them is what keeps `textContent` reading `PR #27 Make the …`,
 * which is how tools/browser.mjs finds a row; the grid never renders it.
 *
 * A pull request's number says `PR #27`, as the queue's tag does -- refLabel,
 * so the two cannot disagree; a bare `#N` is either on GitHub. An issue in
 * another repository that this one closes says `owner/repo#3`, and is the one
 * label that may wrap (`.num.other`), having no bound on its length. The column
 * is right-aligned, so the digits still line up under an issue's.
 */
function issueRow(list, closes, label) {
  const kind = list.filter((i) => i.closes === closes);
  if (!kind.length) return null;
  return h('div', { className: 'issues' },
    h('span', { className: 'issues-label' }, label),
    ...kind.map((i) => ext(i.url, [
      h('span', { className: i.repo ? 'num other' : 'num' }, refLabel({ issue: i.number, kind: i.kind, repo: i.repo })),
      ...(i.title ? [' ', h('span', { className: 'ttl' }, i.title)] : []),
    ])));
}

/** fraction, with the figure as the mark's name -- for a fold, where no label beside it says it. */
const counted = (count, what) => ({ ...fraction(count), label: `${count.done} of ${count.total} ${what}` });

/**
 * One block as an element: the DOM half of blocks(), which is in tasks.js.
 * Exported for the queue's Issues tab, which shows an issue's body through
 * the same allowlist as a description -- the one renderer there is
 * (docs/Security.md). `where` is what a relative link and a bare `#N` are
 * written against, the pull request's by default (`links`); an issue passes
 * its repository. With no `onTask` a checklist box is drawn disabled: an
 * issue's boxes are GitHub's to tick.
 */
export const blockNode = (b, onTask, where = links) => ({
  // textContent, not inline(): the point of a fence is that what is inside it
  // is not markdown.
  code: () => h('pre', {}, h('code', { textContent: b.code })),
  p: () => h('p', { innerHTML: inline(b.text, where) }),
  // Offset by two: the page's <h1> is prcoder's, in the corner, and the PR
  // title is the <h2>, so a description's top-level heading sits under both.
  heading: () => h(`h${Math.min(b.level + 2, 6)}`, { innerHTML: inline(b.text, where) }),
  quote: () => h('blockquote', { innerHTML: inline(b.text, where) }),
  task: () => taskRow(b, onTask, where),
  list: () => h(b.ordered ? 'ol' : 'ul', b.start > 1 ? { start: b.start } : {},
    ...b.items.map((t) => h('li', { innerHTML: inline(t, where) }))),
}[b.kind]());

/**
 * One section, collapsed behind its heading.
 *
 * A native <details> rather than a toggle of our own, for one reason above the
 * free keyboard operation and disclosure semantics: a closed <details> keeps its
 * subtree in the DOM. The obvious hand-rolled version builds a section's body
 * when it is first opened, and that is exactly the thing that would break the
 * checklist index -- an unopened section's task lines would never be counted,
 * and every tick after it would address the line above. Native removes the
 * temptation.
 *
 * Not `name=`, which would make these an accordion. The decision was that each
 * section folds, not that only one may be open: closing what someone is reading
 * because they opened the next one is worse than either.
 */
function sectionNode(s, onTask) {
  const count = taskCount(s.nodes);
  return fold({
    className: 'md-section', dataset: { key: s.key }, title: s.title,
    // So a fold never hides work without saying so.
    progress: count.total ? counted(count, 'done') : null,
    ...kept(openSections, s.key, 'open'),
  }, s.nodes.map((b) => blockNode(b, onTask)));
}

/**
 * The description: the lead as it is, everything after the first heading folded.
 *
 * Collapsed by default, and the open set is deliberately not persisted -- a
 * description you finished reading yesterday reopening itself today is how the
 * pane becomes what this was written to fix.
 */
function description(parsed, onTask) {
  const { lead, sections } = sectionize(parsed);
  // A description that is one heading and nothing else would fold to a single
  // line showing nothing at all.
  // Once per pull request, not once per poll. renderPr runs every 60s, and
  // without the flag a reader who collapses that one section watches it reopen
  // a minute later, every minute.
  if (autoOpen && !lead.length && sections.length === 1) openSections.add(sections[0].key);
  autoOpen = false;
  return [
    ...lead.map((b) => blockNode(b, onTask)),
    ...sections.map((sec) => sectionNode(sec, onTask)),
  ];
}

/**
 * A checkbox in the description, ticked through to GitHub.
 *
 * The row is a div, not a <label>: in a label a click anywhere on the text
 * ticks the box, so a line could not be selected to copy without writing a
 * tick to GitHub. Only the box ticks, as in the queue's PR #N tab.
 *
 * So the box has to be given the name the label gave it, or a screen reader says
 * `tick this on GitHub` for every line of a list and each tick is a guess. From
 * the drawn text rather than `text`, which would read out its tildes and link
 * targets. aria-label, not aria-labelledby: that wants an id, and more than one
 * description can be on the page at once, in the queue's Issues tab, with the
 * same indices.
 */
function taskRow({ done, text, index }, onTask, where = links) {
  const label = h('span', { innerHTML: inline(text, where) });
  const box = h('input', { type: 'checkbox', checked: done, ariaLabel: label.textContent });
  const row = h('div', { className: `task${done ? ' done' : ''}` }, box, label);
  if (onTask) {
    box.title = 'tick this on GitHub';
    writeThrough(box, (v) => onTask({ index, done: v, text }));
  } else {
    // On the row, not the box: a disabled input's own title is not shown in
    // every browser, and this one is the only word on why it will not tick.
    box.disabled = true;
    row.title = 'tick this on GitHub itself';
  }
  return row;
}

/**
 * The rules that wrap text in a tag and add nothing else, which inline() runs
 * once everything with an href is out of their reach.
 *
 * Emphasis comes after bold, so `**x**` is already <strong> by the time the
 * single-asterisk rule looks. The underscore form needs a non-word character
 * either side or it eats snake_case; the asterisk form needs no such guard,
 * because a bare `*` mid-word is vanishingly rare in prose and common only in
 * globs, which live in code spans and are already out of reach.
 *
 * Strikethrough takes GitHub's `~x~` as well as `~~x~~`, with no space just
 * inside either end, as GFM has it. See strikes() for the rest of it.
 */
const styled = (s) => strikes(s
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
  .replace(/(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g, '<em>$1</em>'));

/**
 * The two spellings of strikethrough, which are not equally likely to be meant.
 *
 * `~~` is hardly ever anything else, so it takes GitHub's rule and no more: nothing
 * is asked of what is outside it, and a single tilde inside it is fine only if it
 * could not be a delimiter itself, between two word characters or two spaces.
 * Any other stops the strike, so `~~rm ~/x~~` and `~~see ~1 hr~~` show their
 * tildes, here as on GitHub (test/pr.test.js has the date that was checked). They
 * look as if they should strike, and reading GFM's rules says they do. A pair
 * inside is struck first and nests.
 *
 * A paired tilde is what prose has by accident: a home directory, a backup file,
 * an approximate figure. So `~x~` also wants no word character or `/` just outside
 * either end and no `/` just inside the first, which leaves `~/a,~/b`,
 * `PATH=~/a:~/b`, `~/foo~` and the `~user` in a path alone. GitHub strikes those
 * and `a~b~c`; the cost is that `~/x~` meant as strikethrough shows its tildes.
 *
 * Both may run across a line: inline() is handed one block at a time, so a pair
 * cannot reach into the next paragraph.
 *
 * Neither may cross a tag emphasis wrote: `*~a*~` would give
 * `<em><del>a</em></del>`, which the parser repairs into a strike over some other
 * range than the tildes said, so those tildes stay tildes. Everything else is
 * escaped by now, so the only `<` left is a tag this file wrote.
 */
const strikes = (s) => {
  const strike = (m, text) => (balanced(text) ? `<del>${text}</del>` : m);
  return s
    .replace(/(?<![\w/~])~(?![\s~/])([^~]*?[^\s~])~(?![\w/~])/g, strike)
    .replace(/(?<!~)~~(?![\s~])((?:[^~]|(?<=\w)~(?=\w)|(?<=\s)~(?=\s))*?[^\s~])~~(?!~)/g, strike);
};

/** Whether every tag in `html` closes inside it, and none closes what opened before it. */
const balanced = (html) => {
  let open = 0;
  for (const [, close] of html.matchAll(/<(\/?)\w+>/g)) {
    open += close ? -1 : 1;
    if (open < 0) return false;
  }
  return open === 0;
};

/**
 * Code spans are lifted out before anything else runs and put back last, so no
 * other rule can reach inside one. Without that `PRCODER_NO_OPEN` italicises
 * its own middle, and a URL in backticks becomes a link inside a <code>.
 *
 * Everything with an href is held aside next, and styled() runs only then, over
 * what is left and over a link's own text. In the other order a `~`, `*` or `_`
 * in a URL was markup: `https://y.test/?v=~1~` went out with a <del> in its
 * href, and a pair could span a link's delimiters, with one half in its text and
 * the other in its href. A pair around a whole link still works, because to
 * styled() the held link is one character.
 */
export const inline = (s, where = links) => {
  const code = [];
  const held = [];
  const a = (href, text, attrs = '') => `<a href="${href}"${attrs} target="_blank" rel="noopener">${text}</a>`;
  const hold = (html) => `\u0001${held.push(html) - 1}\u0001`;
  const lifted = escape(unmarked(s))
    .replace(/`([^`]+)`/g, (_, c) => `\u0000${code.push(c) - 1}\u0000`)
    // Held aside until the mentions are done, so a `#5` in `[see #5](…)` does
    // not become a link inside the link: the browser closes the outer one
    // early, and a click on the `#5` opened the pull request. Only a link this
    // draws: one it will not open stays its source, where the `#5` in its text
    // is a mention like any other, and mentions() lists it. Its `](href)` is
    // still held: the `(#5` in `[x](#5)` is an anchor, not pull request 5.
    .replace(mdLink(), (m, text, href) => {
      const url = target(href, where);
      return url ? hold(a(url, styled(text))) : `[${text}${hold(`](${href})`)}`;
    })
    // Held as well: the mention rule took the `(#5` in `https://a.com/(#5/x`
    // for a mention, in the href this had just built, and the anchor it wrote
    // there closed the attribute.
    .replace(bareUrl(), (_, pre, url) => pre + hold(a(url, url)))
    // mentions() in tasks.js reads the same pattern over the same shown text,
    // less the same links, which is what puts the same numbers in the Mentions
    // row. Held because its title is a pull request's, which can hold a `~x~`.
    .replace(mention(), (m, pre, n) => (where ? pre + hold(mentionLink(n, where, a)) : m));
  return styled(lifted)
    .replace(/\u0001(\d+)\u0001/g, (_, i) => held[i])
    .replace(/\n/g, '<br>')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${code[i]}</code>`);
};

/**
 * A bare `#N` in the description as a link. What the title lookup found for it
 * (`where.refs`) gives the URL GitHub has for it -- `/pull/N` for a pull
 * request, where `/issues/N` is a guess GitHub redirects -- its title on
 * hover, numbered by refLabel as the rows below are, and refClass's class,
 * which tints a pull request like the queue's `PR #N` tag (`.md a.ref.pull`;
 * an issue's is unstyled). The text stays the author's `#N`: it is their
 * sentence, and `Builds on PR #149` where they wrote `Builds on #149` is the
 * pane rewriting it.
 *
 * A number the lookup did not answer is a plain link, called neither. The title
 * is what says so: withLinks leaves every number in `pr.issues`, its title and
 * kind null for a typo, a failed call or one past the cap, and linksFrom keeps
 * nothing that has no title.
 *
 * The title and the URL are GitHub's, so anyone's text, going into attributes
 * in a string set with innerHTML: both go through escape(), and the URL through
 * target() as every other link does -- with no `where`, so only an absolute
 * http(s) one is used and anything else falls back to the guess.
 */
function mentionLink(n, where, a) {
  const found = where.refs?.get(Number(n));
  const github = target(found?.url ?? '', null);
  const url = github ? escape(github) : `${escape(where.repo)}/issues/${n}`;
  if (!found?.title) return a(url, `#${n}`);
  const title = escape(`${refLabel({ issue: n, kind: found.kind })}: ${found.title}`);
  return a(url, `#${n}`, ` class="ref ${refClass(found.kind)}" title="${title}"`);
}

/**
 * Where a link in a description actually points, or null for one this pane will
 * not open -- which stays as its own source, the way everything else it does
 * not know does.
 *
 * The null is the guard as much as the fallback: this href is interpolated into
 * an `href="..."` and set with innerHTML, so `javascript:` and `data:` targets
 * are a typed turn into the running claude session away (see escape() below).
 * Only http(s) and repository-relative paths get through (opens() in tasks.js,
 * which mentions() reads too); a bare `#anchor` is a position on a page prcoder
 * is not, so it is left alone too.
 */
const target = (href, where) => {
  if (!opens(href)) return null;
  if (/^https?:\/\//.test(href)) return href;
  // `href` has been through escape() with the rest of the description, but the
  // ref comes from the pull request: raw, a branch named `a"/style="...` closed
  // the href and added an attribute to the page that holds the /pty socket.
  return where ? `${escape(where.repo)}/blob/${urlPath(where.ref)}/${href.replace(/^\.?\//, '')}` : null;
};

// Quotes as well as angle brackets. inline() interpolates a link's URL into an
// href="..." attribute and blockNode() sets the result with innerHTML, so a `"`
// left raw closes the attribute and whatever follows is parsed as another one --
// including an inline event handler, which innerHTML does fire. The page holding
// this pane is the page holding the /pty socket, so that is a typed turn into
// the running claude session, from a description anyone can write.
const escape = (s) => s.replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
