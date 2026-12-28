import { h, presses, btn, ext, api, toast, notice, dismissNotice, debug, pref, setPref, tabBtn, writeThrough, fold, kept, mark, fraction, actions } from './ui.js';
import { TABS, refLabel, refClass, refKey, refState, dueKeys, REF_STATES_MOST, forClaude, rankMilestones, issueMatches, pullMatches, sortPulls, rootsInOrder, pullWord, sizeChip, age, dueLabel, isNew, PULL_SORTS, REVIEW_WORD, PULLS_FRESH_FOR } from './items.js';
import { refs, resolveRef, blocks } from './tasks.js';
import { blockNode, inline, stackUnder, stackOrder } from './pr.js';
import { tally, pieButton, staleBreakdown, several, milestoneChoices } from './milestone.js';
import { picker, pickerFace, openPicker, closeOrphans } from './picker.js';
import { initHistory } from './history.js';

// The list on screen. Every change is made to it here, and then sent whole
// beside the list it was made to (`basis`), so that the server can tell what
// changed and do only that to the queue as it now stands: other tabs and other
// worktrees' prcoders change it too (mergeQueue in the server's queue.js).
let items = [];
// The list as the server last had it. Every caller changes `items` in place and
// then saves, so a failed save has to put this back: left alone, the change
// stayed on screen as if saved.
let confirmed = [];
// The list `items` was before the change about to be saved: the last one sent,
// while its answer is still to come, and otherwise `confirmed`. Not `confirmed`
// throughout: a box ticked and unticked before the first answer is back would
// read as no change, and stay ticked.
let basis = [];
const settle = (list) => { items = list; confirmed = structuredClone(list); basis = confirmed; };
let tab = 'local';
let deps = {};
// Saves the server has not answered yet. A status that arrives meanwhile was
// read before the write -- the server runs them in order behind one lock -- so
// its list is the one the change was made to, and painting it would take the
// change back until the save's own answer put it back again.
let saving = 0;
// The saves in the order they were sent, by number, and the latest of them
// that has been answered: what `confirmed` is from (save).
let savesSent = 0;
let lastAnswered = 0;
// When the last of them was answered, by this page's clock. A status asked for
// before then may have read the list before the save did, whichever of the two
// answers got here first (setItems).
let savedAt = 0;

// What GitHub last said about the issue or pull request each item is about,
// by refKey, for the tags on Local and Completed: open, a draft, merged,
// closed, each with `at`, when it was true by this page's clock. Kept here
// only -- it is GitHub's fact, not the item's, so it is never saved with the
// list, and a reload
// starts with none. Entries are replaced by a later read and never dropped: a
// read GitHub did not answer says nothing about a reference, and the last
// answer is better than a bare tag.
//
// Filled two ways. Most of it for free, from reads the page makes anyway
// (learnOpen, learnState): the PRs tab's listing, the Issues tab's, its
// mentions, the switcher's list the Stack tab draws from, the pull request on
// the PR pane and the branch's own, and an item's lookup as it is added. The
// rest from /api/queue/states, asked only about the tags on screen whose
// state is missing or stale (dueKeys), since a tag's colour is a
// convenience and the GraphQL budget a read spends is the PR pane's too.
const states = new Map();
const STATE_TABS = new Set(['local', 'done']);
// When each key was last asked about, for dueKeys: when the read was sent, and
// then when it ended (loadStates).
const statesAsked = new Map();
let statesReading = false;
// The repository the tags were last painted for, or null before a status has
// named it (setItems).
let paintedHome = null;
// The tags on Local or Completed that are on screen now, as the observer last
// said; one taken off the page is pruned when next looked at (loadStates).
const tagsInView = new Set();
let tagWatch = null;
let tagSettle = null;
// How long a scroll is left to settle before the tags it brought into view are
// asked about, so a fling past fifty rows asks about where it stopped.
const TAG_SETTLE = 300;

/** The refKey a drawn tag is about, now: see dressTag for why not when drawn. */
const tagKey = (tag) => refKey({ repo: tag.dataset.repo || null, issue: Number(tag.dataset.issue) }, deps.home?.());

/** Watch `tag` for coming on screen, and ask about it once it has, and the scroll has stopped. */
function watchTag(tag) {
  tagWatch ??= new IntersectionObserver((entries) => {
    let came = false;
    for (const e of entries) {
      if (e.isIntersecting) { tagsInView.add(e.target); came = true; } else tagsInView.delete(e.target);
    }
    if (!came) return;
    clearTimeout(tagSettle);
    tagSettle = setTimeout(loadStates, TAG_SETTLE);
  });
  tagWatch.observe(tag);
}

/**
 * Ask about the tags on screen whose state is due (dueKeys): none at all, or
 * open and read more than REF_STATES_FRESH_FOR ago. A merged or closed one is
 * not asked about again while the page is open. Called when tags come into
 * view, from render(), and from setItems, which the page's poll and a return
 * to the browser tab both reach -- so nothing is asked with the page hidden,
 * on any other tab, or about a tag scrolled out of sight.
 *
 * One read at a time, of at most REF_STATES_MOST tags: the server drops any
 * past that without a word, so one sent and marked as asked would stay plain
 * until a later poll. Those left over, and what the server skipped for its
 * call ceiling, are asked about straight after, if still on screen: the screen
 * is the bound. Not after a read GitHub said nothing to: a GitHub that hangs
 * holds each one until gh gives up, so those wait for the next call from
 * outside, the page's poll at the latest. A read that learnt some of what it
 * asked goes on, whatever it could not learn: one repository that never
 * answers this account must not hold back the others.
 *
 * Not while the repository is unknown and a tag on screen is about it: the key
 * would be a guess. The first status brings the name, and setItems comes back.
 */
function loadStates() {
  if (!STATE_TABS.has(tab) || statesReading || document.visibilityState !== 'visible') return;
  const keys = [];
  for (const tag of tagsInView) {
    if (!tag.isConnected) {
      tagsInView.delete(tag);
      tagWatch?.unobserve(tag);
      continue;
    }
    const key = tagKey(tag);
    if (!key) return;
    keys.push(key);
  }
  const at = Date.now();
  const due = dueKeys(keys, states, statesAsked, at).slice(0, REF_STATES_MOST);
  if (!due.length) return;
  for (const key of due) statesAsked.set(key, at);
  statesReading = true;
  let answered = false;
  api('/api/queue/states', { tab, keys: due }).then((answer) => {
    answered = !answer?.unchecked || Object.keys(answer.states ?? {}).length > 0;
    for (const [key, state] of Object.entries(answer?.states ?? {})) {
      // Less its age: the server may have answered from a read another tab
      // started, before a merge this one already knows of.
      keepState(key, state, at - answer.age);
    }
    // Not asked yet, so due again at once.
    for (const key of answer?.skipped ?? []) statesAsked.delete(key);
    // No toast: the tags keeping what they had is the whole of what being
    // offline should look like here.
    if (answer?.unchecked) debug('queue states not read:', answer.unchecked);
    paintStates();
  }, (e) => debug('queue states not read:', e.message)).finally(() => {
    statesReading = false;
    // The wait before a tag is asked about again runs from the end of the read,
    // because a GitHub that hangs holds one for longer than the wait: from the
    // start, the same tags are due the moment it gives up, and one gh follows
    // another with no pause. A skipped key has no entry left to move.
    const ended = Date.now();
    for (const key of due) if (statesAsked.has(key)) statesAsked.set(key, ended);
    if (answered) loadStates();
  });
}

/**
 * A state from a read asked for at `at`, kept unless the one on hand is newer.
 * When it was asked for, not when it landed: a slow read must not overwrite
 * what a quicker one asked later has said. Nor may a read older than the
 * listing that made a tag stale (learnOpen) call it open again; one that says
 * merged or closed agrees with that listing, and is kept.
 *
 * Merged is kept whatever the times say, and nothing replaces it. GitHub need
 * not answer in the order it was asked -- a status poll waits behind the
 * server's lock, where a listing does not -- and a merge is never undone, so
 * of two answers that disagree the merged one is the later.
 */
function keepState(key, state, at) {
  const held = states.get(key);
  if (state.state === 'MERGED') {
    states.set(key, { ...state, at });
    return;
  }
  if (held?.state === 'MERGED' || held?.at > at || (state.state === 'OPEN' && held?.stale > at)) return;
  states.set(key, { ...state, at });
}

/** One state learnt from a read made for something else, asked for at `at` (keepState). */
function learnState(key, state, at) {
  if (!key || !state?.state) return;
  keepState(key, { state: state.state, isDraft: !!state.isDraft, stateReason: state.stateReason ?? null, kind: state.kind }, at);
}

/** The refKey of a github.com issue or pull request link, or null. */
const urlKey = (url) => {
  const [, repo, number] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/(\d+)/.exec(url ?? '') ?? [];
  return repo ? refKey({ repo, issue: Number(number) }) : null;
};

/**
 * A listing of this repository's open issues or pull requests, read at `read`
 * (ms), as states: each row open. Keyed by each row's link, not by the
 * repository the page is in, which the page-load read of the PRs listing can
 * land before the first status has named. One held open from before the
 * listing, in a repository the listing covers, and not in it has changed
 * since, so it is made stale and asked about the next time its tag is on
 * screen -- not taken for closed, since a listing can be cut short. `stale` is
 * the listing's own time and `at` is left alone, so that a read older than the
 * listing cannot pass for news: a repaint learns the last poll's pull requests
 * again straight after the switcher's list lands (loadPrs in app.js).
 *
 * What a listing covers is the repositories its rows are in and `repo`, the one
 * it was read from. An empty listing has only that, so a listing that can land
 * before the first status has to bring its own: until then the page's
 * repository, the default, is unknown.
 */
function learnOpen(rows, kind, read, repo = deps.home?.()) {
  if (!read || !Array.isArray(rows)) return;
  const listed = new Set();
  for (const r of rows) {
    const key = urlKey(r.url);
    if (!key) continue;
    listed.add(key);
    learnState(key, { state: 'OPEN', isDraft: r.isDraft, kind }, read);
  }
  const covered = new Set([...listed].map((k) => k.split('#')[0]));
  if (repo) covered.add(repo.toLowerCase());
  for (const [key, s] of states) {
    if (s.kind === kind && s.state === 'OPEN' && s.at < read && covered.has(key.split('#')[0]) && !listed.has(key)) states.set(key, { ...s, stale: read });
  }
  paintStates();
}

/**
 * Pull requests the PR pane read with their states -- the one on screen, and
 * the branch's own (`branchPrs`), merged and closed ones included -- as
 * states: a merge made in prcoder colours its tag at the next poll. `read` is
 * when the status carrying them was asked for (askStatus in app.js); without
 * one nothing is learnt.
 */
export function learnPrs(list, read) {
  if (!read) return;
  let learnt = false;
  for (const p of list ?? []) {
    if (!p?.state) continue;
    learnState(urlKey(p.url), { state: p.state, isDraft: p.isDraft, kind: 'pull' }, read);
    learnt = true;
  }
  if (learnt) paintStates();
}

/**
 * The switcher's list of this repository's open pull requests, which the
 * Stack tab draws from, read at `read` (ms) from `repo`: each open (learnOpen),
 * and one held open that has dropped out of it made stale.
 */
export const learnPulls = (list, read, repo) => learnOpen(list, 'pull', read, repo);

/**
 * A tag drawn in its reference's state: the colour, the word after the label
 * (`PR #91 · merged`), and the tooltip (refState). The word goes inside the
 * tag, not after the item's text, which is the owner's own words and is saved
 * as it reads when focus leaves it. A reference with no state yet is left as
 * the plain tag it always was.
 *
 * What is already right is not touched, and the word's span is kept while
 * there is a word: every poll comes through here, and a span replaced between
 * the press and the release takes the click on it with it.
 */
function dressTag(tag) {
  // Keyed now, not when the row was drawn: the first rows are drawn from
  // /api/queue before the first status has said which repository this is,
  // and a key fixed then left this repository's own tags bare until something
  // else redrew the list (seen against the real server, 2026-12-06).
  const state = refState(states.get(tagKey(tag)));
  for (const cls of ['open', 'draft', 'done', 'closed']) {
    if (tag.classList.contains(cls) !== (cls === state?.cls)) tag.classList.toggle(cls);
  }
  const span = tag.querySelector('.state');
  const word = state?.word ? ` · ${state.word}` : '';
  if (!word) span?.remove();
  else if (!span) tag.append(h('span', { className: 'state' }, word));
  else if (span.textContent !== word) span.textContent = word;
  const title = state?.title ?? '';
  if (title && tag.title !== title) tag.title = title;
  else if (!title && tag.hasAttribute('title')) tag.removeAttribute('title');
  return tag;
}

/**
 * The states that just arrived, put on the tags already on screen. In place
 * rather than through render(), which rebuilds every row: that would take the
 * caret out of an item being edited, drop a drag in progress, and move focus
 * off a grip mid-reorder, for news that changes none of the rows.
 */
const paintStates = () => document.querySelectorAll('#queue-list a.tag[data-issue]').forEach(dressTag);

/**
 * Replace the list, and the PR its source tabs read, from the server; null for
 * `next` is only the PR, and the list stays as it is, as it does for a status
 * asked for (`read`) before the last save was answered. Skipped
 * while a save is in flight (above); while an item is being edited, because the
 * text is contentEditable and only saves on blur, so a poll landing mid-typing
 * would throw the edit away; and while a row is being dragged, because the
 * repaint replaces the row under the pointer, the drop lands on nothing, and
 * the reorder silently does not happen.
 *
 * Only those put the list at risk, so only they hold it back. Anything else in
 * the pane can keep focus indefinitely -- a clicked tab does, in Chromium -- and
 * freezing on it leaves the queue stale with nothing to unstick it.
 */
export function setItems(next, prOnScreen = null, read = 0) {
  if (read && read < savedAt) next = null;
  // Before anything below can return: the states are not the list, and a poll
  // held back by an edit or one that brings no news is still a minute gone.
  learnPrs([prOnScreen], read);
  // The states can be in before the status that names this repository, and
  // until it does a tag about it has no key to find its own by (tagKey). With
  // no pull request on the branch nothing else would draw them: learnPrs has
  // learnt nothing, loadStates finds every one fresh, and an unchanged list
  // is not redrawn below.
  const home = deps.home?.() ?? null;
  if (home !== paintedHome) {
    paintedHome = home;
    paintStates();
  }
  loadStates();
  // The Issues tab's search box is the other place a repaint lands under a
  // caret: its text is kept and put back, but the caret and a composition
  // mid-word are not. Safe to hold on by the same argument as the text above
  // -- focus leaves it with the next click anywhere else -- where a tab is not.
  // So is an issue row's milestone select and Move (groupsInUse), and the PRs
  // tab's order and grouping selects, which a repaint would close
  // mid-choice. Not a pull request's row: focus left on its Switch must not
  // keep the checkout's poll from landing, and its milestone chip is a picker,
  // whose list is on <body> and outlives a repaint (pullMilestone).
  if (saving || document.activeElement?.closest?.('#queue-body .text[contenteditable], #queue-search, #queue-pull-search, #queue-body .move-to, #queue-body .pull-controls select')) return;
  if (document.querySelector('#queue-body .item.dragging')) return;
  // What the PR and Issues tabs draw from: a tick on github.com changes the
  // PR #N tab without changing the list, so it has to count as news too.
  const source = (p) => (p ? JSON.stringify([p.number, p.body, p.issues]) : '');
  const samePr = source(prOnScreen) === source(pr);
  // A different pull request is a different checklist: its tab starts at the top.
  if (prOnScreen?.url !== pr?.url) scrolled.pr = 0;
  pr = prOnScreen;
  // The mentions' titles and states come with the listing, looked up for the
  // pull request on screen when it was asked for (askedFor). A different one,
  // or a description that mentions something new -- or the first poll's,
  // after a visit to the tab before it -- needs them asked for again while a
  // tab that draws them is up, and until they land a mention not looked up
  // reads `…` (mentionRow). After `pr` is the new one, since fetchIssues
  // records what it asks about from `pr`: asked before, it recorded the pull
  // request just left, and the next poll read all five pages again.
  // Not after a failure with no listing to keep: the poll comes every minute
  // and on every return to the browser tab, and each read up to five pages
  // and toasted the same error again. That waits for a visit or ⟳, as the
  // page-open read's failure does.
  if (drawsIssues() && !issuesFailed && listingStale()) loadIssues(true);
  // Most polls bring the list already on screen, and a rebuild for nothing
  // costs every row and listener. `items` is kept, not swapped for the equal
  // copy: the rows on screen hold its objects, and a tick on a row whose item
  // was no longer in `items` saved the list without the tick.
  // So is the dirty-tree guard: Switch on a Local item and on the PRs tab is
  // disabled by it when the row is drawn, and a poll that changes nothing but
  // the working tree left a click refused, or a button that would work grey.
  if (samePr && guard() === drawnGuard && branch() === drawnBranch && (!next || JSON.stringify(next) === JSON.stringify(items))) {
    if (next) basis = confirmed = structuredClone(next);
    return;
  }
  if (next) settle(next);
  render();
}

// The sources, read straight from where they live rather than kept in the
// queue: the PR on screen, from the poll, whose description's checkboxes are
// the PR #N tab; and the repository's open issues, fetched when the Issues tab is
// opened, since nothing else needs them. `listing` is /api/issues' answer --
// milestones, issues, and the mentions the description makes without closing,
// which `mentions` indexes by number as it always did; `listed` indexes the
// listing's issues the same way.
let pr = null;
// Whether a checkout would be refused for uncommitted work (deps.blocked), as
// it was when the rows were last drawn: setItems redraws when it changes.
const guard = () => deps.blocked?.() ?? false;
let drawnGuard = false;
// The branch checked out, which decides the rows that say they were added on
// another (row), as it was when they were drawn: null on a detached HEAD, and
// undefined until a status has said, when no row can say it.
const branch = () => deps.branch?.();
let drawnBranch;
let listing = null;
let mentions = null;
let listed = new Map();
// What the listing out, or on hand, was asked about: the pull request and the
// mentions its description made when fetchIssues started. A tab that draws
// the mentions reads again when the one on screen asks something else.
let askedFor = null;
const asks = (p) => JSON.stringify([p?.url ?? null, mentioned(p).map((i) => i.number)]);
// No listing is stale too, unless a read is out to bring one: a read out
// already asked about this pull request, and a poll that took no listing for a
// reason to ask again queued a second read of every page behind it.
const listingStale = () => askedFor !== asks(pr) || (!listing && !issuesLoading);
// The Issues tab's own state, kept across the repaint every poll causes and
// not across a reload, like the file groups' folds: the search, which groups
// are closed, which rows are open, and which groups a listing has had, so a
// new one can be given its starting state (seedGroups).
let query = '';
const closedGroups = new Set();
const expanded = new Set();
const seen = new Set();
// The PRs tab's: its listing (/api/pulls' answer -- milestones,
// pulls, and `age`), when it was read (`pullsRead`), whether a read is out, its
// search, and which groups a listing has had (`seen`'s for this tab); its
// groups share `closedGroups` above under keys of their own. Its rows do not
// open: a row's milestone is a chip on its title line (pullMilestone).
let pullsListing = null;
let pullsRead = 0;
let pullsReading = false;
// The read out, and everything after it (loadPulls), for what waits on it.
let pullsLoading = null;
// A forced read was asked for while one was out (loadPulls).
let pullsStale = false;
// A visit to the tab arrived while a read was out, and is owed its age check.
let pullsVisit = false;
// Why there is no listing at all, as the Issues tab's issuesFailed: the tab
// says it, and its count reads `?`, rather than `…` as if still reading.
let pullsFailed = null;
let pullQuery = '';
const pullsSeen = new Set();
// The one picker every row's milestone chip opens, and the pull request whose
// row holds it (pullMilestone).
const PULL_PICKER = 'pull-milestone';
let pullPicking = null;
// Its order and grouping, remembered as the add-to arrow is (below).
const PULL_SORT_KEY = 'prcoder:pull-sort';
const PULL_GROUP_KEY = 'prcoder:pull-group';
let pullSort = 'smallest';
let pullGroup = 'milestone';
// How long after the page's first status the issues are read for the Issues
// tab's count (primeIssues): past the page-load `gh pr list` and a clone's
// first pull request read, so the one GitHub call that is up to five pages
// does not land on top of them.
const ISSUES_AFTER_POLL = 3000;
// Which end the input adds to. The queue is two things at once -- a backlog in
// the order you mean to work through it, and somewhere to put the thing you
// must not forget to do next -- so the end is the user's to choose, and the
// arrow on the button says which one is live without being clicked.
//
// Stored like the pane sizes, the terminal fold and the diff's outline and
// Wrap, and best-effort like all of them: reading storage throws outright
// where it is disabled, and the origin is a port -- so a repo whose port
// moves, or one opened through PRCODER_PORT, is a different origin and starts
// again from the default. Losing it costs a click.
const ADD_TO_KEY = 'prcoder:add-to';
let addTo = 'bottom';
const readAddTo = () => (pref(ADD_TO_KEY) === 'top' ? 'top' : 'bottom');
/** The button's click, and Alt+Shift+↑ / ↓ in the input (app.js). */
export function setAddTo(where) {
  addTo = where;
  setPref(ADD_TO_KEY, addTo);
  paintWhere();
}

export async function initQueue(d) {
  deps = d;
  initHistory({ type: typeInto, pull: (text) => pull(text) });
  // Read here rather than at module scope: initQueue only ever runs in a
  // browser, so the module stays importable by a node test that has no
  // localStorage to touch.
  addTo = readAddTo();
  sizes = new ResizeObserver(() => { if (owedScroll) placeScroll(document.getElementById('queue-list'), owedScroll.top, owedScroll); });
  pullSort = PULL_SORTS[pref(PULL_SORT_KEY)] ? pref(PULL_SORT_KEY) : 'smallest';
  pullGroup = ['none', 'stack'].includes(pref(PULL_GROUP_KEY)) ? pref(PULL_GROUP_KEY) : 'milestone';
  document.getElementById('queue-where').onclick = () => setAddTo(addTo === 'bottom' ? 'top' : 'bottom');
  // Before the fetch, so a remembered ↑ is not shown as the markup's ↓ for as
  // long as /api/queue takes to answer.
  paintWhere();
  // The last pull request listing, for the PRs tab's count before a visit.
  loadPulls(false, { visit: false });
  // api(), not a bare fetch: a 500 answers `{error}` with a 200-shaped body, and
  // assigning that object to `items` made the very next render() throw on
  // items.filter -- a server-side error taking the whole pane down rather than
  // showing itself.
  try {
    settle(await api('/api/queue', undefined, 'GET'));
  } catch (e) {
    toast(e.message, true);
  }
  render();
}

/**
 * Whether the change reached the server. When it did not, the list goes back to
 * what the server last confirmed, and the toast says why.
 *
 * An answer is the list as its own save had it, so it is put on screen only
 * once no other save is out: a later one carries a change this one does not,
 * and drawing it would take that change off the screen. Nor is a refused
 * change taken back until then: the later save says only what it changed
 * itself, so the refused one is not in its answer. Answers can cross on the
 * way here, and the one to the latest save is the one that stands.
 */
const save = async (url = '/api/queue', method = 'PUT', more = {}) => {
  const n = ++savesSent;
  const body = { items, base: basis, ...more };
  basis = structuredClone(items);
  let data;
  let refused = null;
  saving++;
  try { data = await api(url, body, method); } catch (e) { refused = e.message; } finally { saving--; }
  savedAt = Date.now();
  if (refused != null) toast(refused, true);
  else if (n > lastAnswered) {
    lastAnswered = n;
    confirmed = Array.isArray(data) ? data : structuredClone(body.items);
  }
  if (!saving) settle(structuredClone(confirmed));
  render();
  return refused == null;
};

// `PRs` and `Issues`, the repository's, then `PR #N`, the one on screen: the
// short word for the listing and the number for the one, so the two tabs
// about pull requests are never confused (they were `Pull requests` and
// `PR` until 2026-11-08). tabName() puts the number in.
const LABELS = { local: 'Local', pr: 'PR', issues: 'Issues', pulls: 'PRs', done: 'Completed', deleted: 'Deleted' };
const tabName = (n) => (n === 'pr' && pr ? `PR #${pr.number}` : LABELS[n]);

/**
 * The source tabs, in the strip's order: the repository's pull requests
 * first, since picking the next one is what the queue is most often opened
 * for, then its issues, then the pull request on screen when there is one.
 * History is not among them: it is the column beside the strip (history.js).
 * Pure, for the test.
 */
export const sourcesFor = (prOnScreen) => ['pulls', 'issues', ...(prOnScreen ? ['pr'] : [])];

// Local is always there because an *empty* Local is the thing worth seeing --
// it is how a tidy session ends. Completed is always there because it is where
// the delete-all lives. Deleted hides when it holds nothing.
const ALWAYS = ['local', 'done'];

/**
 * Which tabs the strip draws, and which of them is active: your own list's tabs,
 * with the `sources` that are available (sourcesFor) between Local and the
 * rest. Pure, and exported only so it can
 * be checked without a DOM -- render() is the sole caller and decides neither
 * for itself.
 *
 * The tab you were on can empty and vanish from the strip -- restoring the last
 * tombstone does it -- leaving nothing highlighted and a list with no tab to
 * click back to. Local is never left this way: it is in ALWAYS.
 *
 * tools/browser.mjs leans on the hiding rule from the other side: it seeds a
 * deleted item precisely because a tab with nothing in it is not there to be
 * clicked, and a driver that clicks one that is missing hangs for 30s rather
 * than failing.
 */
export function stripFor(list, active, sources = []) {
  const own = Object.keys(TABS).filter((n) => n !== 'local' && (ALWAYS.includes(n) || list.some(TABS[n])));
  const strip = ['local', ...sources, ...own];
  return { strip, tab: strip.includes(active) ? active : 'local' };
}

/**
 * The PR description's checklist, in the order a tick counts it. Kept per
 * body: render(), every paintCounts after a listing read, and prParts all
 * ask, several times a repaint, and each parsed the whole of a description
 * an agent may have written at length. A tick (or a poll) brings a new body
 * string, which misses the cache by itself.
 */
const prTasks = () => {
  if (!pr) return [];
  if (!tasksOf || tasksOf.body !== pr.body) tasksOf = { body: pr.body, tasks: blocks(pr.body).filter((b) => b.kind === 'task') };
  return tasksOf.tasks;
};
let tasksOf = null;

/**
 * The PR #N tab's count: what the pull request still points at that is open
 * -- its unticked boxes, and the mentions not known to be closed, which is
 * the rule every source's count keeps. A mention counts until the listing
 * says it is closed, so the label never reads `…` and only drops as closed
 * ones are found. The issues it closes are left out: they are what the pull
 * request answers, and would not drop until it merges.
 */
const prCount = () => prTasks().filter((t) => !t.done).length
  + mentioned().filter((i) => { const f = mentions?.get(i.number); return !f || f.state === 'OPEN'; }).length;

/**
 * The issues the description mentions and does not close. The ones it closes
 * are what the PR already answers; a bare `#N` elsewhere is work it points at.
 * The PR #N tab's Mentions fold, looked up with the Issues listing.
 */
const mentioned = (p = pr) => (p?.issues ?? []).filter((i) => !i.closes);

/**
 * The Issues tab's count: the repository's open issues, the matches while
 * searching, `…` before the first listing, and `?` when it could not be read.
 */
const issueCount = () => (!listing ? (issuesFailed ? '?' : '…') : query.trim() ? matching().length : listing.total);

/**
 * The listed issues the search lets through, worked out once per listing and
 * query: a keystroke paints both the tab's count and the groups from it, over
 * up to 500 issues with their bodies.
 */
const matching = () => {
  if (matched.listing !== listing || matched.query !== query) {
    matched = { listing, query, issues: (listing?.issues ?? []).filter((i) => issueMatches(i, query)) };
  }
  return matched.issues;
};
let matched = { listing: null, query: null, issues: [] };

/** The PRs tab's count, on the same rule as the Issues tab's. */
const pullCount = () => (!pullsListing ? (pullsFailed ? '?' : '…') : pullQuery.trim() ? matchingPulls().length : pullsListing.total);

/** The listed pull requests the tab's search lets through, by the state word each row shows. */
const matchingPulls = () => (pullsListing?.pulls ?? []).filter((p) => pullMatches(p, pullQuery, pullWord(p, underOf(p)).word));

// Each tab's scroll offset, put back when it is drawn again: the list is one
// scroller under a strip that stays put, and a Local row ticked should not
// land you at the top of Local, nor a switch to Issues at the offset you had
// on the PRs tab. As the pull request pane's (renderPrTab in pr.js).
const scrolled = {};
// The offset a tab was drawn wanting and could not have yet, because what it
// drew was shorter than when it was left: `top` is the offset, `at` where the
// clamp left it. Kept until the content grows tall enough (`sizes`, which
// watches the tab's content) or the user scrolls. Defensive: no tab draws
// short and fills in later with an offset saved as of 2026-11-17 -- each draws
// from what it has on hand -- but one that did would open near its top, and
// the clamp's own scroll event would overwrite the offset for good.
// `heard` is that event: only the first one at `at` is the clamp's. Firefox
// can deliver a scroll away and back as one late event that reads `at` again,
// and matched on position alone, that ignored the user, kept the old offset,
// and the list jumped to it when the content grew.
let owedScroll = null;
let sizes = null;
function placeScroll(list, top, was = null) {
  // Assigning forces layout, so this lands against the content as it is now.
  list.scrollTop = top;
  const at = list.scrollTop;
  // Placed again where it already was -- the observer's first callback, which
  // comes on observe() whether or not anything grew -- the list did not move
  // and no event is coming, so one already heard stays heard.
  const heard = !!was?.heard && Math.abs(at - was.at) < 1;
  owedScroll = at < top - 1 ? { top, at, heard } : null;
}

function render() {
  drawnGuard = guard();
  drawnBranch = branch();
  const head = document.getElementById('queue-head');
  const list = document.getElementById('queue-list');
  // Recorded as it happens, not read before the replace: queueTab sets `tab`
  // to the tab being switched to before this runs, so a read here would file
  // the outgoing tab's offset under the incoming one (pr.js has the same note).
  list.onscroll = () => {
    // The clamp's own scroll event, which is not the user moving.
    if (owedScroll && !owedScroll.heard && Math.abs(list.scrollTop - owedScroll.at) < 1) {
      owedScroll.heard = true;
      return;
    }
    owedScroll = null;
    scrolled[tab] = list.scrollTop;
  };
  // PRs and Issues are always there -- a repository has both whatever is
  // checked out -- and PR #N only with a pull request on screen (sourcesFor).
  const { strip, tab: active } = stripFor(items, tab, sourcesFor(pr));
  tab = active;
  // A source's count is what it still holds open; the list's own are its tabs.
  const count = (name) => (name === 'pr' ? prCount()
    : name === 'issues' ? issueCount()
      : name === 'pulls' ? pullCount()
        : items.filter(TABS[name]).length);
  const label = (n) => `${tabName(n)} (${count(n)})`;
  const shown = TABS[tab] ? items.filter(TABS[tab]) : [];
  // Most recent first on Completed and Deleted, so the item you just ticked or
  // deleted by mistake is on top to be taken back. The store stamps the times;
  // one it has not stamped yet (from before the field existed) goes last, and
  // the sort is stable, so ties keep the queue's own order.
  const at = { done: 'doneAt', deleted: 'deletedAt' }[tab];
  if (at) shown.sort((a, b) => (b[at] ?? -Infinity) - (a[at] ?? -Infinity));

  head.replaceChildren(
    h('div', { className: 'tabs' },
      ...strip.map((n) => queueTab(n, label(n))),
      h('span', { className: 'spacer' }),
      ...bulks(),
    ),
  );
  list.replaceChildren(
    tab === 'pr' ? prTab()
      : tab === 'issues' ? issueList()
        : tab === 'pulls' ? pullList()
          : h('ul', { className: 'items' }, ...shown.map((i, n) => row(i, shown[n - 1], shown[n + 1]))),
  );
  placeScroll(list, scrolled[tab] ?? 0);
  // After the rows are replaced, not before: `tab` is already the new tab, and
  // until the old rows leave the page tagsInView still holds their tags, which
  // would be asked about under the new tab's name -- and, being on another
  // tab, answered with nothing and held back as asked.
  loadStates();
  sizes?.disconnect();
  sizes?.observe(list.firstElementChild);
  staleBreakdown();
}

/**
 * The bulk actions, which belong to one tab each: you act on the list in front
 * of you. Both destructive ones confirm and say what they are about to take,
 * because a bulk delete has no single row to have thought twice about.
 */
function bulks() {
  const of = (name) => items.filter(TABS[name]);
  const many = (n) => `${n} item${n === 1 ? '' : 's'}`;

  if (tab === 'done') {
    return [bulk('delete all', () => {
      const done = of('done');
      // A tombstone, like the row's own ✕: these land in Deleted, and the
      // confirm says so rather than implying they are gone.
      if (!done.length || !confirm(`Delete ${many(done.length)} from Completed?\n\nThey move to the Deleted tab, where they can be restored.`)) return;
      done.forEach((i) => { i.deleted = true; });
      save();
    })];
  }
  if (tab === 'deleted') {
    // The only hard delete in the app, and it is behind the tab that shows you
    // what you are about to lose.
    return [bulk('delete forever', () => {
      const gone = of('deleted');
      if (!gone.length || !confirm(`Permanently delete ${many(gone.length)}?\n\nThis cannot be undone.`)) return;
      items = items.filter((i) => !i.deleted);
      save();
    })];
  }
  return [];
}

// The button is static markup in the pane header, which render()'s
// replaceChildren never reaches, so only the two things that change addTo have
// to repaint it. The title says both where items go now and what a click does;
// the accent is there because ↑ is the choice you made, not the default.
function paintWhere() {
  const b = document.getElementById('queue-where');
  const title = addTo === 'bottom'
    ? 'new items go to the bottom — click, or Alt+Shift+↑ in the input, to add to the top'
    : 'new items go to the top — click, or Alt+Shift+↓ in the input, to add to the bottom';
  b.textContent = addTo === 'bottom' ? '↓' : '↑';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.classList.toggle('top', addTo === 'top');
}

/**
 * Drop `from` where `to` currently sits, in place.
 *
 * The correction is the whole of it: the row is removed first, which shifts
 * every index above it down by one, so an unadjusted `to` puts a downward drag
 * *past* the row it was dropped on while an upward one lands before it -- the
 * same gesture meaning two different things depending on direction. Out here
 * rather than inline in the drop handler because it is the one part of a drag
 * that can be checked without a browser.
 */
export function reorder(list, from, to) {
  const [moved] = list.splice(from, 1);
  list.splice(from < to ? to - 1 : to, 0, moved);
  return list;
}

const queueTab = (name, label) => tabBtn(label, tab === name, () => {
  tab = name;
  render();
  if (name === 'issues') {
    issuesVisited = true;
    loadIssues();
  }
  // The mentions come with the Issues listing, read once in the background
  // (primeIssues) and usually on hand: asked for only when it is not, or was
  // asked about another pull request.
  if (name === 'pr' && listingStale()) loadIssues(true);
  if (name === 'pulls') loadPulls();
}, '', { dataset: { tab: name } });

/**
 * A new item always lands on Local, so when you are looking at another tab the
 * Local tab flashes to say where it went -- rather than taking you there, which
 * is what adding used to do, and which threw away whatever you were reading.
 * After the save, because save() repaints the strip and a class set before it
 * would be on a button that no longer exists.
 */
function flashLocal() {
  if (tab !== 'local') document.querySelector('#queue-body .tab[data-tab="local"]')?.classList.add('flash');
}

/**
 * The repository's issues and milestones, and the mentions' titles and states,
 * refetched on every visit to the tab: issues change on GitHub, not here. The
 * listing on screen stays until the new one lands, and stays if it does not.
 * It lands in the groups alone when the tab is drawn: the search box is up
 * before the listing is, and a render() would take it out from under a
 * query being typed.
 *
 * One listing at a time: a listing is up to five pages of GitHub's, and
 * clicking Issues, Local, Issues while one was out started a second, which
 * could land first and be overwritten by the older. A visit while one is out
 * takes that one, which was asked for moments ago. `again` is for a caller
 * that knows the one out is stale, and has another asked for once it lands.
 */
function loadIssues(again = false) {
  if (issuesLoading) {
    issuesStale ||= again;
    return;
  }
  // A try after a failure says it is reading again, rather than still failed.
  if (issuesFailed) {
    issuesFailed = null;
    paintIssues();
  }
  issuesLoading = fetchIssues().finally(() => {
    issuesLoading = null;
    // Painted here, once the read is no longer out, so the line under the
    // groups does not say `updating…` of a listing that has just landed.
    paintAfterRead();
    if (!issuesStale) return;
    issuesStale = false;
    // Whatever tab shows, as loadPulls does: the read that landed was asked
    // for before a write or a switch, and a visit to PR #N reads only when
    // listingStale(), which a Move does not make it. Held to the Issues tab,
    // a Move on PR #N while a read was out kept the row's old milestone.
    loadIssues();
  });
  // And now, so the line says `updating…` while it is.
  if (listing && drawsIssues()) paintGroups();
}

/**
 * After a read lands or fails: the counts whatever tab shows, and the groups
 * on a tab that draws them -- in place when they are up, since the search
 * box is there before the listing and a render() would take it out from
 * under a query being typed; drawn whole otherwise.
 */
function paintAfterRead() {
  if (!drawsIssues()) return paintCounts();
  if (document.querySelector('#queue-body :is(.issue-groups, .pr-parts)')) paintIssues(); else render();
}
let issuesLoading = null;
let issuesStale = false;
// The tab has been visited, so a visit's read is out or in and the page-open
// read (primeIssues) has nothing to add.
let issuesVisited = false;
// When the listing on hand was read, in ms, for the line under the groups.
let issuesRead = 0;

/**
 * One read of the issues a few seconds after the page's first status lands
 * (paint in app.js), so the Issues tab's count is on the strip before a
 * visit -- unless a visit has already asked, a read is out, or the first
 * read failed, which the tab says and a visit tries again; a failure here
 * leaves `?` and says nothing, since nobody asked. After the first status,
 * not before: GET /api/issues looks the mentions up for the pull request
 * the server has, which the first poll is what gives it.
 */
export function primeIssues() {
  setTimeout(() => {
    if (listing || issuesLoading || issuesFailed || issuesVisited) return;
    loadIssues();
  }, ISSUES_AFTER_POLL);
}
// Why the first listing could not be read, so the tab says so after the toast
// has gone: left reading "Reading…" and `…`, it looked as if it still was.
// Once there is a listing, a failed refresh keeps it and only the toast says.
let issuesFailed = null;

async function fetchIssues() {
  askedFor = asks(pr);
  // Asked-for time, for the states learnt from it (learnState).
  const sent = Date.now();
  try {
    const keepMoves = movesSince(MOVES.issues);
    const got = await api('/api/issues', undefined, 'GET');
    listing = got;
    mentions = new Map(got.mentions.map((i) => [i.number, i]));
    listed = new Map(got.issues.map((i) => [i.number, i]));
    keepMoves();
    issuesRead = sent;
    learnOpen(got.issues, 'issue', issuesRead);
    for (const m of got.mentions) learnState(urlKey(m.url) ?? refKey({ issue: m.number }, got.repo), m, issuesRead);
    // Again, for the mentions: learnOpen painted before they were learnt.
    paintStates();
    seedGroups();
  } catch (e) {
    // The toast is for a read someone is waiting on; a read behind another
    // tab (primeIssues) leaves `?` on the strip and keeps quiet.
    if (drawsIssues()) toast(e.message, true);
    if (!listing) issuesFailed = e.message;
  }
}

/**
 * Text into the coding agent's prompt, typed and not sent -- the turn is left
 * for you to edit and submit, which is the whole of what prcoder puts into a
 * session (docs/Design.md). Whether it went: `sendToClaude` answers false on a
 * closed socket, and the one toast for that lives here rather than beside
 * every ▶.
 */
function typeInto(text) {
  const went = deps.sendToClaude(text, false);
  if (!went) toast('The coding agent is not connected — nothing was typed.', true);
  return went;
}

/**
 * The two buttons every source row has, and a Local row too, built here so
 * they say and do the same thing on every tab (actions in ui.js has the
 * order). ▶ types `text` -- or what the function gives, for a row whose text
 * can change under an edit before the click -- and runs `then` only if it
 * went; ↓ copies `text` into Local, tagged with the issue when there is one.
 */
const typeBtn = (text, { title = 'type into the coding agent, with the link', then } = {}) => btn('▶', () => {
  if (typeInto(typeof text === 'function' ? text() : text)) then?.();
}, { title });
const pullBtn = (text, issue = null, kind = null, repo = null) => btn('↓', () => pull(text, issue, kind, repo), { title: 'copy into your queue' });

/**
 * Copied into your queue, and left where it was: a checkbox in the description
 * is the PR's record and an issue is the project's, so pulling an item is taking
 * it on, not taking it away. Something already on Local is not added twice.
 * Whether it was added, for a caller with more to say once it has been.
 */
async function pull(text, issue = null, kind = null, repo = null) {
  if (items.some((i) => TABS.local(i) && i.text === text)) {
    toast('already in your queue');
    return false;
  }
  const item = { id: crypto.randomUUID(), text, done: false, issue, repo, kind, deleted: false };
  if (addTo === 'top') items.unshift(item); else items.push(item);
  // A refusal has already taken it back out.
  if (!await save()) return false;
  toast(`added to your queue: ${text}`);
  flashLocal();
  return true;
}

/**
 * The PR #N tab: everything the pull request's description points at, in
 * three folds -- its own checklist, ticked through to GitHub; the issues and
 * pull requests it mentions without closing, drawn as the Issues tab draws a
 * mention; and the issues it closes, dimmed, since they are what it answers.
 * Folds rather than headings, as every listing tab is: an agent-written
 * checklist can run to dozens of lines and would bury the mentions, and a
 * fold carries its count and remembers being closed across the poll's
 * repaints (closedGroups, under keys no milestone has). The parts are
 * repainted on their own as the listing lands (paintIssues), so an open row
 * stays open.
 */
function prTab() {
  return h('div', { className: 'pr-pane' }, groupsList('pr-parts', prParts()));
}

function prParts() {
  if (!pr) return [];
  const tasks = prTasks();
  const ment = newestFirst(mentioned(), mentions);
  const closes = (pr.issues ?? []).filter((i) => i.closes);
  // `milestone` is the groups' face in style.css, `part` what the PR #N tab
  // adds to it; the suite's groupsOf reads the Issues tab by the first.
  const part = (key, title, n, label, rows, progress) => fold({
    className: 'milestone part', dataset: { group: key },
    title: [title, ' ', badge(n, label)], progress, ...kept(closedGroups, key, 'closed'),
  }, [h('ul', { className: 'items' }, ...rows)]);
  const out = [];
  if (tasks.length) {
    const done = tasks.filter((t) => t.done).length;
    out.push(part('tasks', 'Checklist', tasks.length - done, `${tasks.length - done} of ${tasks.length} ${tasks.length - done === 1 ? 'box' : 'boxes'} still to tick`,
      tasks.map((t) => taskRow(t)), { ...fraction({ done, total: tasks.length }), label: `${done} of ${tasks.length} ticked` }));
  }
  if (ment.length) out.push(part('mentioned', 'Mentions', ment.length, `${ment.length} ${several(ment.length, 'issues')} or pull requests the description mentions without closing`, ment.map((i) => mentionRow(i)).flat()));
  if (closes.length) out.push(part('closes', 'Closes', closes.length, `${closes.length} ${several(closes.length, 'issues')} this pull request closes`, closes.map((i) => closesRow(i)).flat()));
  if (!out.length) out.push(h('p', { className: 'empty' }, `Nothing in PR #${pr.number}'s description to point at: no checkboxes, no mentions.`));
  return out;
}

/** A checklist line: its box, ticked through to GitHub, and the row's ways. */
function taskRow(t) {
  // Named by its line, or every box in the list is called by the one title.
  const box = h('input', { type: 'checkbox', checked: t.done, title: 'tick this on GitHub', ariaLabel: t.text });
  writeThrough(box, (v) => deps.onTask({ index: t.index, done: v, text: t.text }));
  // ▶ types the line and ticks nothing: the box is GitHub's, and typing a
  // task to the agent is not doing it.
  return h('li', { className: 'item source' },
    box,
    h('span', { className: 'text', textContent: t.text }),
    actions(typeBtn(t.text, { title: 'type into the coding agent' }), pullBtn(t.text)));
}

/**
 * Mentions, most recently updated on GitHub first, so the issue with news on it
 * is on top. `found` is the lookup, number -> { updatedAt, ... }, or null until
 * it answers. A mention with no time -- before then, or a number GitHub did not
 * find -- goes last, and the sort is stable, so those keep the order they came
 * in (by number). The timestamps are ISO strings, which compare as they read.
 */
export function newestFirst(list, found) {
  const updated = (i) => found?.get(i.number)?.updatedAt ?? '';
  return [...list].sort((a, b) => updated(b).localeCompare(updated(a)));
}

/**
 * The Issues tab: a search over the repository's open issues, and the issues
 * in groups -- the issues on no milestone first, which are the ones to
 * triage, then one group per milestone in the owner's order (rankMilestones);
 * what the pull request on screen mentions is the PR #N tab's (prParts), read
 * with this listing. Each row can open to show the issue's body and a way to it
 * on GitHub, be typed to the coding agent with its link (▶), or be copied
 * into Local (↓). The groups are repainted on their own as the search and the
 * rows change, so the search box keeps its focus.
 */
function issueList() {
  const search = h('input', {
    id: 'queue-search', type: 'search', placeholder: 'Search issues', value: query,
    autocomplete: 'off', spellcheck: false, ariaLabel: 'search the repository\'s open issues',
  });
  search.oninput = () => {
    query = search.value;
    paintIssues();
  };
  // ⟳ as the PRs tab and the History column have it, `again` so that one pressed while
  // a read is out still causes a read after it.
  const reload = btn('⟳', () => loadIssues(true), { className: 'issue-reload', title: 'read the issues again from GitHub', ariaLabel: 'read the issues again from GitHub' });
  return h('div', { className: 'issues-pane' }, h('div', { className: 'pull-controls' }, search, reload), groupsList('issue-groups', issueGroups()));
}

/**
 * Whether a repaint would take something out from under the user: the row being
 * dragged, with the group's line it is over and the drag's end event, or a row's
 * select, which closes when it is replaced. Each visit to the tab and each move
 * reads a listing that takes seconds, so one landing mid-gesture is ordinary.
 * Safe to hold on for the reason setItems holds on the search box: both end with
 * the next click anywhere else. Move counts with its select, since focus crosses
 * to it on the way to what it acts on. And a press in the groups holds until it
 * is let go: a button replaced between the two gets no click, and the press that
 * takes the focus off a select is the very thing that pays what it held.
 */
const groupsInUse = () => !!(press.held() || document.querySelector('#queue-body .item.dragging')
  || document.activeElement?.closest?.('#queue-body .move-to'));
// A repaint held back, drawn once what held it is over.
let groupsOwed = false;
// A press on something in the groups (groupsList).
const press = presses(() => payGroups());
// What each tab that draws from the Issues listing paints its groups into,
// and with what: the Issues tab its milestone groups, the PR #N tab its parts.
const GROUPS = { issues: ['.issue-groups', issueGroups], pr: ['.pr-parts', prParts] };
/**
 * Whether the tab showing draws from the Issues listing, so a read of it is
 * one someone is looking at: what its painting, its toasts and its re-reads
 * ask. Read from GROUPS, so a new tab that draws the listing is one entry
 * there and not a check to find in every caller -- written out by hand, the
 * stale re-read was the copy that missed the PR #N tab.
 */
const drawsIssues = () => tab in GROUPS;
const drawGroups = () => {
  groupsOwed = false;
  const [host, groups] = GROUPS[tab] ?? [];
  if (host) keepingFocus(() => document.querySelector(`#queue-body ${host}`)?.replaceChildren(...groups()));
  staleBreakdown();
};
/**
 * `draw`, which replaces a tab's groups, with the focus handed on to what was
 * drawn in place of the control that had it: a control on a row (sameControl),
 * or a group's line. Without it a poll or a listing landing drops the focus on
 * <body>, seconds after a move put it on the next row (focusNext). The list is
 * not scrolled to it: nobody asked for this redraw, and they may have scrolled
 * on. Except that a control in view stays in view, where it was: an opened
 * issue moved away takes its body with it, which can be taller than the pane,
 * and everything under it goes up by that much. Only then, since otherwise the
 * offset is best left alone: a row leaving brings the next one up to the
 * pointer, for a run of moves. A line that has gone was a group a search no longer finds anything in,
 * and the search is the way on from there. The picker's own button hands its
 * own focus on (picker in picker.js), and a select in use holds the redraw.
 */
function keepingFocus(draw) {
  const was = document.activeElement;
  const row = was?.closest?.('#queue-body .item');
  const group = was?.matches?.('#queue-body [data-group] > summary') ? was.parentElement.dataset.group : null;
  const find = row && sameControl(was);
  const at = (row || group) && inList(was);
  draw();
  if (!focusLost()) return;
  if (find) {
    // An issue by its repository and number (issueRow's key): the PR #N tab can
    // list another repository's #3 beside this one's, and ▶ on the wrong row
    // types the wrong issue.
    const [kind, id] = row.dataset.pull ? ['pull', row.dataset.pull] : ['key', row.dataset.key];
    const now = document.querySelector(`#queue-body .item[data-${kind}="${id}"]`);
    if (now) find(now)?.focus({ preventScroll: true });
  } else if (group) {
    (document.querySelector(`#queue-body [data-group="${group}"] > summary`)
      ?? document.querySelector('#queue-body .pull-controls input[type=search]'))?.focus({ preventScroll: true });
  }
  if (!at?.inView || focusLost() || document.activeElement.matches('input[type=search]')) return;
  const now = inList(document.activeElement);
  if (!now.inView) document.getElementById('queue-list').scrollTop += now.top - at.top;
}
/**
 * Where `el` is down the queue's list as it is scrolled, and whether all of it
 * is in view: not behind the search, which stays at the top of the list.
 */
function inList(el) {
  const box = document.getElementById('queue-list').getBoundingClientRect();
  const from = document.querySelector('#queue-body .pull-controls')?.getBoundingClientRect().bottom ?? box.top;
  const { top, bottom } = el.getBoundingClientRect();
  // A pixel's leeway, since focus() scrolls a control to the very edge.
  return { top: top - box.top, inView: top >= from - 1 && bottom <= box.bottom + 1 };
}
/**
 * How to find a row's control again on the row drawn in its place: a link by
 * where it goes, ▶ and ↓ by their order, and the rest by name. By what it is
 * and not where it comes in the row, which gains and loses links as a stack or
 * an issue to close does. Nothing for Switch on a row that has become `here`,
 * or a chip that is disabled while its move is out.
 */
function sameControl(el) {
  if (el.matches('a[href]')) return (row) => [...row.querySelectorAll('a[href]')].find((a) => a.href === el.href);
  if (el.matches('.actions button')) {
    const at = [...el.parentElement.children].indexOf(el);
    return (row) => row.querySelector('.actions')?.children[at];
  }
  const name = ['.disclose', '.pull-ms', '.pr-go'].find((c) => el.matches(c));
  return name ? (row) => row.querySelector(`${name}:not(:disabled)`) : null;
}
/** Whether the focus is on nothing, as it is once a redraw has replaced what had it. */
const focusLost = () => !document.activeElement || document.activeElement === document.body;
const paintGroups = () => { if (groupsInUse()) groupsOwed = true; else drawGroups(); };
/**
 * The element a tab's groups are repainted into. A repaint held back is paid on
 * the next task after focus leaves: during focusout the new focus is not settled
 * yet, and may be the other half of the same control.
 */
const groupsList = (className, groups) => {
  const list = h('div', { className }, ...groups);
  list.addEventListener('focusout', () => setTimeout(payGroups));
  return press.watch(list);
};
const payGroups = () => { if (groupsOwed) MOVES[tab]?.paint(); };

/**
 * The groups of whichever tab draws from the Issues listing, and both tabs'
 * counts, leaving the search box, its focus and its caret alone.
 */
function paintIssues() {
  paintGroups();
  paintCounts();
}

/** The two tabs' counts drawn from the Issues listing, whatever tab shows. */
function paintCounts() {
  const t = document.querySelector('#queue-body .tab[data-tab="issues"]');
  if (t) t.textContent = `${LABELS.issues} (${issueCount()})`;
  const p = document.querySelector('#queue-body .tab[data-tab="pr"]');
  if (p) p.textContent = `${tabName('pr')} (${prCount()})`;
}

/** The group an issue with no milestone is in. */
const NONE = 'none';

/** No milestone's badge, when it holds something: the issues or pull requests not yet triaged. */
const triage = (list) => (list.length ? [h('span', { className: 'triage', title: 'on no milestone yet, so not triaged: it could belong at any level' }, 'to triage')] : []);

/**
 * A group's count, as the badge right after its title: the rows it lists,
 * which while searching are the ones that match. Beside the title and not at
 * the line's end, where on a wide pane it was too far off to read as the
 * milestone's (2026-10-24). `noun` is the plural, `issues` or `pull requests`.
 */
const countBadge = (n, noun, searching) => badge(n,
  `${n} open ${several(n, noun)} ${searching ? (n === 1 ? 'matches the search' : 'match the search') : 'listed'}`);
/** The badge itself: the digits, hollow at 0, with `title` saying what they count. */
const badge = (n, title) => h('span', { className: n ? 'count' : 'count none', title }, String(n));

/**
 * What follows a milestone's count on its line, from its tally: how many of
 * the other kind are open on it -- `9 issues` on the PRs tab, `2 PRs`
 * on the Issues tab, `noun` being the tab's own rows -- so the line says what
 * the milestone holds beyond the rows listed; the pie of how much of it is
 * done; how many pull requests have merged into it, which is what says whether
 * a release is ready, and which a pie mostly of issues would hide; then when
 * it is due (dueLabel), and `closed` for a closed one still holding rows. The
 * two figures are left out at 0, and with the pie when there is no tally.
 */
function milestoneExtra(m, noun) {
  const t = tally(m.counts);
  const [other, them, short] = noun === 'issues' ? [t?.pulls.open, 'pull requests', 'PRs'] : [t?.issues.open, 'issues', 'issues'];
  return [
    ...(other ? [h('span', { className: 'other-kind', title: `${other} open ${several(other, them)} on this milestone on GitHub` },
      `${other} ${several(other, short)}`)] : []),
    ...(t ? [pieButton(m, t)] : []),
    ...(t?.pulls.merged ? [h('span', { className: 'merged', title: `${t.pulls.merged} ${several(t.pulls.merged, 'pull requests')} merged into this milestone` },
      `${t.pulls.merged} merged`)] : []),
    ...(m.dueOn ? [h('span', dueLabel(m.dueOn))] : []),
    ...(m.closed ? [h('span', { className: 'closed-milestone', title: `closed on GitHub, with open ${noun} still on it` }, 'closed')] : []),
  ];
}

/**
 * What starts closed, as each listing lands. On the first, every group but
 * the mentions and the first in the drawn order with an issue on it, which is
 * the one to focus on: No milestone whenever it holds anything, since those
 * are the issues to triage, or else the first milestone in rank -- chosen
 * from every issue, not the ones a query typed before the listing came lets
 * through. On a later one, a milestone not had
 * before, such as one made on GitHub since, joins the rest folded. A group
 * opened or closed by hand is remembered over all of it.
 */
function seedGroups() {
  const keys = [NONE, ...rankMilestones(listing.milestones).map((m) => m.number)];
  const focus = seen.size ? null : keys.find((k) => listing.issues.some((i) => (i.milestone ?? NONE) === k));
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (key !== focus) closedGroups.add(`m:${key}`);
  }
}

function issueGroups() {
  if (!listing && issuesFailed) {
    return [h('p', { className: 'empty' }, `Could not read the repository's issues: ${issuesFailed} `,
      btn('try again', () => loadIssues(), { title: 'ask GitHub for the issues again' }))];
  }
  if (!listing) return [h('p', { className: 'empty' }, 'Reading the repository\'s issues…')];
  const searching = !!query.trim();
  const byMilestone = new Map();
  for (const i of matching()) {
    const key = i.milestone ?? NONE;
    if (!byMilestone.has(key)) byMilestone.set(key, []);
    byMilestone.get(key).push(i);
  }
  const ranked = rankMilestones(listing.milestones);
  // While searching every group drawn has a match and is open, without
  // touching what was chosen: fold() reports its initial state too. One
  // without a match is left out -- drawn, it said "no open issues" of a
  // milestone that has them.
  const state = (key) => (searching ? { open: true, onToggle: () => {} } : kept(closedGroups, key, 'closed'));
  const home = deps.home?.();
  // `list` is the group's issues and `rows` what they draw, which is more
  // than one element per issue once a row is open: the count is the issues'.
  // `target` is the milestone the group stands for -- a title, or null for
  // none -- and makes its summary somewhere an issue row can be dropped; a
  // closed milestone has none. No milestone with anything on it is marked as
  // the pile to triage (untriaged in style.css).
  const group = (key, title, list, rows, extra = [], target) => {
    const d = fold({
      className: target === null && list.length ? 'milestone untriaged' : 'milestone', dataset: { group: key }, title: [h('span', { className: 'group-name' }, title), ' ', countBadge(list.length, 'issues', searching), ...extra.flatMap((e) => [' ', e])],
      ...state(key),
    }, list.length ? [h('ul', { className: 'items' }, ...rows)] : [h('p', { className: 'empty' }, 'no open issues')]);
    if (target !== undefined) dropTarget(d.querySelector('summary'), target);
    return d;
  };

  const out = [];
  // No milestone before the milestones: an issue on none is untriaged, and
  // could belong at any level, Critical included.
  const none = byMilestone.get(NONE) ?? [];
  if (!searching || none.length) out.push(group(`m:${NONE}`, 'No milestone', none, none.map((i) => issueRow(i)).flat(), triage(none), null));
  for (const m of ranked) {
    const title = home ? ext(`https://github.com/${home}/milestone/${m.number}`, m.title, { title: m.description || undefined }) : m.title;
    // A closed one is on the tab only because an open issue is still on it (repoIssues).
    const extra = milestoneExtra(m, 'issues');
    const list = byMilestone.get(m.number) ?? [];
    if (searching && !list.length) continue;
    // A closed one is on the tab for the issues still on it; nothing moves onto it.
    out.push(group(`m:${m.number}`, title, list, list.map((i) => issueRow(i)).flat(), extra, m.closed ? undefined : m.title));
  }
  if (!out.length) out.push(h('p', { className: 'empty' }, 'No open issues match.'));
  // When the listing was read, and that a read is out, as the PRs and
  // History column say it under their groups.
  out.push(h('p', { className: 'pull-note' },
    `Read ${age(new Date(issuesRead).toISOString())}${issuesLoading ? ' · updating…' : ''}`
    + (listing.listed < listing.total ? `. The ${listing.listed} most recently updated of ${listing.total} open issues.` : '')));
  return out;
}

/**
 * What a row is dragged onto a milestone by. A grip and not the row: a draggable
 * row takes a press on its title for a drag, so the title could not be selected
 * to copy, and every drag starting in it -- the #N link's, a selection's -- would
 * have been tagged as the row and moved it when dropped on a group.
 */
const dragGrip = () => h('span', { className: 'grip', draggable: true, ariaHidden: 'true', title: 'drag onto a milestone to move it there' }, '⠿');

/** `grip`'s drag as `row`'s: it carries `number` as `type`, and the row follows the pointer. */
function carries(grip, row, type, number) {
  grip.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(type, String(number));
    const at = row.getBoundingClientRect();
    e.dataTransfer.setDragImage(row, e.clientX - at.left, e.clientY - at.top);
    row.classList.add('dragging');
  });
  // The press ended in the drag: not every browser sends its pointercancel.
  grip.addEventListener('dragend', () => { row.classList.remove('dragging'); press.end(); payGroups(); });
}

/**
 * An opened issue row's way to the move its drag makes, for the keyboard (a
 * pull request's row has a chip and a picker instead, pullMilestone): a select of
 * none and every open milestone in rank, and Move. A closed milestone is listed
 * only to show that the row is on it, and cannot be picked -- the server refuses
 * a move onto it (heldMove) -- as a closed group's line is not somewhere to drop
 * a row.
 *
 * Written by Move, not on change. On Linux and Windows, Chromium and Firefox
 * fire change for every arrow key on a closed select, so stepping to a milestone
 * two down wrote the one in between to GitHub on the way. What a repaint does to
 * a choice not yet moved is put it back: nothing was written. While a move is
 * out both are disabled, on where the row is going, and Move says so.
 */
function moveControl(name, number, current, ariaLabel) {
  const kind = MOVES[name];
  const out = kind.moving.get(number);
  const at = out ? out.target : current;
  const pick = h('select', { className: 'milestone', ariaLabel, disabled: !!out, dataset: { move: String(number) } },
    h('option', { value: '' }, 'No milestone'),
    ...rankMilestones(kind.milestones()).filter((m) => !m.closed || m.number === current).map((m) => h('option',
      { value: m.title, selected: m.number === at, disabled: !!m.closed }, m.closed ? `${m.title} (closed)` : m.title)));
  const was = pick.value;
  const go = btn(out ? 'Moving…' : 'Move', async () => {
    const moved = moveRow(name, number, pick.value || null);
    if (kind.leaves()) return focusNext(kind, number);
    // The row is staying where it is, and so does the keyboard, once the
    // select can have it: the repaint took it.
    await moved;
    if (MOVES[tab] === kind && focusLost()) document.querySelector(`#queue-body select.milestone[data-move="${number}"]`)?.focus();
  }, { title: 'set this milestone on GitHub', disabled: true });
  pick.onchange = () => { go.disabled = pick.value === was; };
  return h('span', { className: 'move-to' }, pick, go);
}

/**
 * A group's summary as somewhere to drop a row: lit while one is over it, and
 * the drop is `mover(number, milestone)`. Only a grip's drag of `type` counts --
 * ISSUE on the Issues tab, PULL on the PRs tab -- so a link or a text selection dragged across the pane is not a row, nor is a row from the
 * other tab.
 */
function dropTarget(summary, milestone, type = ISSUE, mover = move) {
  const carrying = (e) => e.dataTransfer.types.includes(type);
  summary.addEventListener('dragover', (e) => { if (carrying(e)) { e.preventDefault(); summary.classList.add('over'); } });
  summary.addEventListener('dragleave', () => summary.classList.remove('over'));
  summary.addEventListener('drop', (e) => {
    summary.classList.remove('over');
    if (!carrying(e)) return;
    e.preventDefault();
    mover(Number(e.dataTransfer.getData(type)), milestone);
  });
}

/**
 * A mention as a row. A bare `#N` is an issue or a pull request on GitHub, and
 * the tag says which (`PR #N`). One that is no longer open -- a closed issue, a
 * merged or closed pull request, or a number GitHub does not know -- is dimmed
 * rather than disappearing, since the description still points at it, and its
 * title is followed by its state: `· merged`, `· closed`. An open one, issue or
 * pull request, is still work in flight and is drawn at full strength; one that
 * is an open issue here is the listing's own row, body and all.
 */
function mentionRow(i) {
  const found = mentions?.get(i.number);
  const repo = mentionRepo(i);
  const own = listedAs(i);
  // Never dragged: mentions are drawn only on the PR #N tab (prParts), which
  // has no milestone lines to drop on. Move in the opened row is the way.
  // The tag in its state's colour, as Local's are (refState), on top of the
  // dimmed title and its `· merged`: the word is already said there, so the
  // tag takes the colour and the tooltip and not the word a second time. One
  // of this repository's listed issues is open, which is what listed means.
  if (own) return issueRow(own, { drag: false, state: refState({ state: 'OPEN', kind: 'issue' }) });
  const title = found?.title;
  const open = found?.state === 'OPEN';
  // Not in the lookup is not looked up yet: every mention it was asked
  // about has an entry, with no title when GitHub did not know the number.
  const text = !found ? '…'
    : !title ? 'not found on GitHub'
      : open ? title : `${title} · ${found.state?.toLowerCase() ?? 'state unknown'}`;
  return issueRow({ number: i.number, url: i.url, title: text, body: null }, {
    repo, kind: found?.kind ?? null, closed: !open && !!found, text: title ?? `#${i.number}`,
    state: title ? refState(found) : null,
  });
}

/**
 * An issue the pull request closes, as a row on the PR #N tab: the listing's
 * own row when it is one of this repository's open issues, body and all, or
 * else the number and the title the description's links carry (withLinks in
 * github.js), with no state to look up -- GitHub's closing references are
 * open issues. Dimmed and under the Closes heading, since it is what the pull
 * request answers, and with no grip: nothing on this tab is dropped anywhere.
 */
function closesRow(i) {
  const own = listedAs(i);
  if (own) return issueRow(own, { closes: true, drag: false });
  const text = i.title ?? `#${i.number}`;
  return issueRow({ number: i.number, url: i.url, title: text, body: null }, {
    repo: i.repo ?? mentionRepo(i), kind: i.kind ?? 'issue', closes: true, drag: false, text,
  });
}

/**
 * The listed issue a mention is, if any. A mention is the pull request's
 * repository's, and the listing is the one prcoder is in (`listing.repo`):
 * in a fork-headed checkout the two differ, and by number alone a bare `#12`
 * in upstream's description would be drawn as the fork's #12. Read against the
 * listing's own name rather than `home`, which is not known until the first
 * poll has answered.
 */
function listedAs(i) {
  const [r] = refs(i.url ?? '');
  if (!listing?.repo || !r?.owner || resolveRef(r, listing.repo).repo) return null;
  return listed.get(i.number) ?? null;
}

/**
 * One issue as a row, and the body under it when the row is open. ▶ types the
 * title with the link, unsent, and ticks nothing -- there is no item to tick;
 * ↓ copies it into Local (pull). The body is the description renderer's,
 * written against this repository, with Open on GitHub under it: reading the
 * issue is the point, and the button is the way to the rest of it.
 */
function issueRow(i, { repo = null, kind = 'issue', closed = false, closes = false, drag = true, text = i.title, state = null } = {}) {
  // Shared between the Issues and PR #N tabs: a row opened on one is open on
  // the other, which is the same issue either way.
  const key = `${repo ?? ''}#${i.number}`;
  const open = expanded.has(key);
  const can = i.body != null;
  const disclose = can ? btn(open ? '▾' : '▸', () => {
    if (open) expanded.delete(key); else expanded.add(key);
    // Not held: this is the user's own click, which some browsers answer
    // without moving focus off another row's select.
    drawGroups();
  }, { className: 'disclose', title: open ? 'hide the issue' : 'show the issue', ariaExpanded: String(open) }) : h('span', { className: 'disclose' });
  // A listed issue can be dragged onto a milestone group; a mention that is
  // not listed cannot, since the move is held to the listing, and gets an empty
  // grip so the rows still line up.
  const grip = can && drag ? dragGrip() : h('span', { className: 'grip' });
  const row = h('li', { className: `item source${closed ? ' closed' : ''}${closes ? ' closes' : ''}`, dataset: { issue: String(i.number), key } },
    grip,
    disclose,
    // With the repo when it is another's, as the item ↓ makes is tagged: the
    // link, ▶ and ↓ all go there, and docs/Security.md has ▶'s link match the tag.
    ext(i.url, refLabel({ issue: i.number, kind, repo }), { className: `${tagClass(kind)}${state?.cls ? ` ${state.cls}` : ''}`, ...(state ? { title: state.title } : {}) }),
    h('span', { className: 'text', textContent: i.title }),
    ...(i.labels ?? []).map((l) => h('span', { className: 'tag label' }, l)),
    actions(typeBtn(() => forClaude({ text, issue: i.number, repo, kind, issueUrl: i.url }, deps.home?.())), pullBtn(text, i.number, kind, repo)));
  if (can && drag) carries(grip, row, ISSUE, i.number);
  if (!open) return [row];
  const home = deps.home?.();
  const where = home ? { repo: `https://github.com/${home}`, ref: 'HEAD' } : null;
  const body = h('li', { className: 'issue-body md' },
    ...(i.body ? blocks(i.body).map((b) => blockNode(b, null, where)) : [h('p', { className: 'empty' }, 'No description.')]),
    h('div', { className: 'issue-ways' }, moveControl('issues', i.number, i.milestone, `milestone of #${i.number}`), ext(i.url, 'Open on GitHub', { className: 'primary open-issue' })));
  return [row, body];
}

/** A reference's chip, drawn as its kind (refClass), whose label also says `PR` (refLabel). */
const tagClass = (kind) => `tag ${refClass(kind)}`;

/**
 * The repo a mention is in, as an item's `repo`: null for this one. A bare #N
 * in a description is the PR's repo, which is not always the one prcoder is in
 * -- so it is read off the mention's link rather than assumed, or the item
 * would link to this repo's issue of the same number and hide ◎.
 */
function mentionRepo(i) {
  const [r] = refs(i.url ?? '');
  const home = deps.home?.();
  if (!r?.owner || !home) return null;
  return resolveRef(r, home).repo;
}

/**
 * What a row's drag carries. Its own type, not text/plain: a link or a text
 * selection dropped on a row carries text/plain too, and Number() of that is
 * NaN -- which splice() reads as 0, so the first item moved and was saved.
 */
const ROW = 'application/x-prcoder-row';
// And what a grip's drag carries, its row's number, for a milestone group to
// take; the same reason for a type of its own. One per tab, so the two tabs'
// groups take only their own rows.
const ISSUE = 'application/x-prcoder-issue';
const PULL = 'application/x-prcoder-pull';

/**
 * What differs between the two tabs that move a row onto a milestone: the route,
 * which listing holds its milestones and rows, and how that listing is painted
 * and read again. `moving` is the rows a move is out for, each with where it
 * is going (`title`, and `target`, its number), which the row says meanwhile;
 * `written` the moves GitHub has that a listing on hand may not (movesSince).
 * `leaves` is whether a move takes a row out of where it is drawn, and `rows`
 * and `control` which rows there are and what of one takes the focus then
 * (focusNext).
 */
const MOVES = {
  issues: {
    route: '/api/issue/milestone',
    milestones: () => listing?.milestones ?? [],
    row: (number) => listed.get(number),
    paint: () => paintGroups(),
    read: () => loadIssues(true),
    name: (number) => `#${number}`,
    moving: new Map(),
    written: new Map(),
    // The PR #N tab's parts -- Mentions, Closes -- hold a row whatever its
    // milestone, so a row moved from one is still there; from a milestone's
    // group on the Issues tab, it has gone.
    leaves: () => tab === 'issues',
    rows: 'issue',
    control: '.disclose',
  },
  pulls: {
    route: '/api/pull/milestone',
    milestones: () => pullsListing?.milestones ?? [],
    row: (number) => pullsListing?.pulls.find((p) => p.number === number),
    paint: () => paintPulls(),
    read: () => loadPulls(true),
    name: (number) => `PR #${number}`,
    // One list and by stack have no groups for a row to leave.
    leaves: () => pullGroup === 'milestone',
    rows: 'pull',
    control: '.pull-ms',
    moving: new Map(),
    written: new Map(),
  },
};
// The PR #N tab's rows are the Issues listing's, and move through its entry:
// MOVES[tab] is how a painter or a Move finds the kind the tab showing draws.
MOVES.pr = MOVES.issues;

/** Row `number` of the listing on hand put on a milestone GitHub has it on, if both are listed. */
function place(kind, number, milestone) {
  const row = kind.row(number);
  if (row && (milestone === null || kind.milestones().some((m) => m.number === milestone))) row.milestone = milestone;
}

/**
 * For a read of a listing, called as it is asked for: what it returns is called
 * once the new listing is on hand, and puts the rows moved since on the
 * milestones they were moved to. A read sent before a write can land after it,
 * and would put the row back where it was until the next one. A move written
 * before the read was sent is in it, so from then on GitHub's listing is
 * believed: the row may have been moved again since, by someone else. A read
 * that fails calls nothing, and forgets nothing.
 */
function movesSince(kind) {
  const had = new Set(kind.written.values());
  return () => kind.written.forEach((w, number) => {
    if (had.has(w)) kind.written.delete(number); else place(kind, number, w.milestone);
  });
}

/**
 * A row onto a milestone, or off one with null, on a drop, an issue's Move or
 * a pick in a pull request's chip: the one write
 * each of the Issues and PRs tabs makes, which GitHub's own rules call
 * triage. The row moves group once GitHub has the write and not before, in the
 * listing on hand, and a toast says where it went. The listing is then read
 * again behind it, for what the move changed besides (a milestone's counts)
 * and whatever else has moved; nothing waits for that, since it is seconds
 * long on a large repository and triage is one move after another.
 *
 * A refusal is a notice and not a toast, since the next move is often out by
 * then, and its toast would take the refusal's place before it was read, with
 * the focus gone on and the row looking like any other. It is one for each row,
 * and goes when the row does move.
 *
 * The listing is read after a refusal too. The one the server holds the move to
 * can differ from the one drawn -- it starts empty after a restart, and a
 * milestone can be renamed on GitHub -- and left alone every move stays refused
 * until the tab is left and come back to. The repaint is for the row's select or chip, which is
 * still showing what was refused, and which the listing may take seconds to put back.
 */
async function moveRow(name, number, milestone) {
  const kind = MOVES[name];
  // Off the select, or the repaint this is for would be held back until the
  // user next clicks somewhere (groupsInUse).
  if (document.activeElement?.closest?.('#queue-body .move-to')) document.activeElement.blur();
  // Where it already is, or is already going: a row dropped on its own group,
  // which is easily done with the group's line just above it, is not worth a
  // write and a re-list.
  const target = milestone === null ? null : kind.milestones().find((m) => m.title === milestone)?.number;
  const before = kind.moving.get(number);
  if ((before ? before.target : kind.row(number)?.milestone ?? null) === target) return;
  // The row says where it is going while the write is out, since it stays in
  // its old group until then and would otherwise look unmoved.
  const out = { title: milestone ?? 'No milestone', target };
  kind.moving.set(number, out);
  kind.paint();
  // Its own entry only: a second move of the row may have been made meanwhile.
  const over = () => { if (kind.moving.get(number) === out) kind.moving.delete(number); };
  const refused = `not-moved-${name}-${number}`;
  try {
    await api(kind.route, { number, milestone });
  } catch (e) {
    over();
    notice(`${kind.name(number)} not moved: ${e.message}`, { bad: true, kind: refused });
    kind.paint();
    kind.read();
    return;
  }
  over();
  // No number for a title the listing has lost since: the read below has it.
  if (target !== undefined) {
    kind.written.set(number, { milestone: target });
    place(kind, number, target);
  }
  dismissNotice(refused);
  toast(`${kind.name(number)} ${milestone === null ? 'taken off its milestone' : `moved to ${milestone}`}`);
  kind.paint();
  // The milestone viewer and the line's pie count what is on each milestone too.
  deps.onMoved?.();
  kind.read();
}
const move = (number, milestone) => moveRow('issues', number, milestone);

/**
 * The focus on from row `number`, which has just been sent to another
 * milestone: to the row below it in its group, or the one above, or the
 * group's line when it was the last. The list stays where it is and is not
 * taken to the row's new group, since a move is mostly one of a run -- working
 * down the issues on no milestone, or what will not make a release -- and the
 * next one is here. At once, not when the write lands, so the next can be
 * begun while it is out; a row with a write of its own out is passed over, as
 * it is leaving too. Not when the focus has gone elsewhere.
 */
function focusNext(kind, number) {
  if (MOVES[tab] !== kind || !focusLost()) return;
  const row = document.querySelector(`#queue-body .item[data-${kind.rows}="${number}"]`);
  const group = row?.closest('[data-group]');
  if (!group) return;
  const rows = [...group.querySelectorAll('.item')];
  const at = rows.indexOf(row);
  const next = [...rows.slice(at + 1), ...rows.slice(0, at).reverse()].find((r) => !kind.moving.has(Number(r.dataset[kind.rows])));
  (next?.querySelector(kind.control) ?? group.querySelector('summary')).focus();
}

/**
 * A pull request onto a milestone, by a drop on a group's line or a pick in
 * its row's chip (`follow`). After a pick the keyboard goes on to the next row
 * (focusNext), or, where the row is staying -- in one list, or by stack --
 * back to its chip once the move has landed and it can be pressed again. A
 * drop leaves the focus alone.
 */
async function movePull(number, milestone, { follow = false } = {}) {
  const moved = moveRow('pulls', number, milestone);
  if (!follow) return;
  if (MOVES.pulls.leaves()) return focusNext(MOVES.pulls, number);
  await moved;
  if (tab === 'pulls' && focusLost()) document.querySelector(`#queue-body .item[data-pull="${number}"] .pull-ms`)?.focus();
}

/**
 * A pull request's milestone, as a chip at the end of its title line that
 * opens a picker to move it: the one way to do that from the row, and the
 * practical one, since a drag by the grip has to cross every group between.
 *
 * What it says depends on the grouping. By milestone the group's line has
 * already named the milestone, so a dated one's chip is only when it is due
 * (`due in 3 days`, in dueLabel's colour, the title and the date on hover) and
 * an undated one's is its title, which is short and says what the chip is for
 * where a bare `move` did not. In one list and by stack nothing else on the
 * row says where it is, so the chip is the title and then the due date.
 *
 * A picker and not a select, since a pick writes to GitHub at once
 * (docs/Design.md, "A choice that acts is made in an open list"): the closed
 * chip only opens, and arrows and letters only move through the open list, so
 * there is no Move button and no second step to confirm. The rows are the
 * milestone viewer's (milestoneChoices), each with when it is due; a closed
 * milestone is listed only when the row is on it, and cannot be picked, as the
 * server would refuse it (heldMove). First come the milestones of the issues
 * the pull request closes, when it is not on them, each under `where #N is`:
 * a pull request usually belongs where its issue is, so the likely pick is
 * the top row.
 *
 * One picker for every row, not one each: a picker's list is kept on <body>
 * by id for good (picker.js), and a repository has dozens of rows. The row
 * that holds it (`pullPicking`) is the one whose chip was last opened, and its
 * chip is the picker's button on every redraw, so a poll neither shuts the
 * open list nor loses the focus a pick hands back; every other row's chip is
 * the same face with nothing behind it (pickerFace) until it is pressed.
 */
function pullMilestone(p) {
  const list = pullsListing.milestones;
  const m = list.find((x) => x.number === p.milestone) ?? null;
  const name = m ? m.title : p.milestone == null ? 'No milestone' : `milestone #${p.milestone}`;
  const label = `milestone of pull request #${p.number}`;
  const out = MOVES.pulls.moving.get(p.number);
  if (out) {
    return pickerFace(h('button', { type: 'button' }), { text: `moving to ${out.title}…`, label, cls: 'pull-ms moving', disabled: true });
  }
  const due = m?.dueOn ? dueLabel(m.dueOn) : null;
  const short = pullGroup === 'milestone' && due;
  const face = {
    text: short ? due.textContent : name,
    detail: due && !short ? { text: due.textContent, cls: due.className, title: due.title } : null,
    // Yellow on a row with no milestone only where no group's line is: by
    // milestone the triage group's own line is, and a chip a row repeated it.
    cls: ['pull-ms', p.milestone == null && pullGroup !== 'milestone' ? 'untriaged' : '', short ? due.className : ''].filter(Boolean).join(' '),
    label: short ? `${label}, ${name}` : label,
    title: `${short ? `${name}, ${due.title}. ` : ''}Move #${p.number} to another milestone`,
  };
  if (pullPicking !== p.number) {
    const b = pickerFace(h('button', { type: 'button' }), face);
    // The redraw makes this row's chip the picker's button, which then opens.
    const open = () => { pullPicking = p.number; drawPulls(); openPicker(PULL_PICKER); };
    b.onclick = open;
    // ↓ and ↑ open it, as they do a picker's own button.
    b.onkeydown = (e) => {
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      open();
    };
    return b;
  }
  const byKey = new Map(list.map((x) => [String(x.number), x]));
  const wanted = new Map();
  for (const i of p.closes ?? []) {
    const at = i.milestone && list.find((x) => x.title === i.milestone && !x.closed);
    if (!at || at.number === p.milestone) continue;
    wanted.set(String(at.number), [...(wanted.get(String(at.number)) ?? []), `#${i.number}`]);
  }
  const rows = milestoneChoices(null, list.filter((x) => !x.closed || x.number === p.milestone)).map((r) => {
    if (!r.key) return { ...r, title: undefined };
    if (byKey.get(r.key)?.closed) return { ...r, text: `${r.text} (closed)`, disabled: true };
    const issues = wanted.get(r.key);
    return issues ? { ...r, group: `where ${issues.join(', ')} ${issues.length > 1 ? 'are' : 'is'}`, search: `${r.text} ${issues.join(' ')}` } : r;
  });
  return picker(PULL_PICKER, {
    ...face, rows: [...rows.filter((r) => r.group), ...rows.filter((r) => !r.group)],
    current: String(p.milestone ?? ''), scope: String(p.number), dataset: { pull: String(p.number) },
    placeholder: 'search milestones', none: 'no such milestone',
    onPick: (row) => movePull(p.number, row.key ? byKey.get(row.key)?.title ?? null : null, { follow: true }),
  });
}

/**
 * The repository's open pull requests, for picking the next one to work on:
 * the last listing first -- the server's, or the one `.prcoder/pulls.json`
 * kept from an earlier run -- so the tab opens at once, and then GitHub's
 * behind it, since the read is seconds long on a repository with many open,
 * unless the listing is under a minute old. `force` is the tab's ⟳, which
 * reads whatever the age. The listing on screen stays until the new one
 * lands, and stays if it does not; the note under the groups says which.
 *
 * Not a `visit` when the page opens (initQueue): the last listing is read
 * then too, so the tab's count is there before a visit -- a millisecond from
 * the file, or GitHub once in a clone that has none, which the file then
 * keeps -- but the fresh read behind it waits for a visit, since nobody is
 * looking yet.
 */
function loadPulls(force = false, { visit = true } = {}) {
  // A forced read asked for during another -- a move, whose write that read
  // was sent before -- runs once that one is in, as loadIssues's `again` does;
  // and a visit during the page-open read gets its age check once that is in.
  if (pullsLoading) {
    pullsStale ||= force;
    pullsVisit ||= visit;
    return pullsLoading;
  }
  pullsLoading = readPulls(force, visit).finally(() => {
    pullsLoading = null;
    paintPulls();
    if (pullsStale) {
      pullsStale = false;
      loadPulls(true);
    } else if (pullsVisit) {
      pullsVisit = false;
      loadPulls();
    }
  });
  return pullsLoading;
}

/**
 * The PRs tab's listing asked for and put on hand, with `pullsRead`, when it
 * was read by this page's clock: when it was asked for, less the `age` it had
 * by then. Never a time the server gives, whose clock may not be this one.
 */
async function askPulls(fresh) {
  const sent = Date.now();
  pullsListing = await api('/api/pulls', { fresh });
  pullsRead = sent - pullsListing.age;
}

async function readPulls(force, visit) {
  pullsReading = true;
  try {
    if (!pullsListing) {
      // A try after a failure says it is reading again.
      if (pullsFailed) { pullsFailed = null; paintPulls(); }
      // With nothing to open from, the server reads GitHub itself, and a
      // listing it answers is as fresh as the read below would be. A failure
      // is toasted only on the tab, as fetchIssues' is: the page-open read
      // is behind another tab, and leaves `?` on the strip and keeps quiet
      // until a visit, whose own read says why.
      try { await askPulls(false); } catch (e) {
        pullsFailed = e.message;
        if (tab === 'pulls') toast(e.message, true);
        return;
      }
      // At when it was read: one from pulls.json days ago is stale already,
      // and says nothing a tag on screen would not ask again.
      learnOpen(pullsListing.pulls, 'pull', pullsRead);
      paintPulls();
    }
    if (force || (visit && Date.now() - pullsRead >= PULLS_FRESH_FOR)) {
      paintPulls();
      const keepMoves = movesSince(MOVES.pulls);
      try {
        await askPulls(true);
        keepMoves();
        learnOpen(pullsListing.pulls, 'pull', pullsRead);
      } catch (e) { toast(e.message, true); }
    }
  } finally {
    pullsReading = false;
  }
}

/**
 * The groups and the tab's count repainted on their own, so the search box
 * keeps its focus. Exported for app.js, which calls it when git's answer about
 * a bare branch in a stack lands (loadBelow), as the PR pane is repainted then.
 */
const drawPulls = () => {
  groupsOwed = false;
  keepingFocus(() => document.querySelector('#queue-body .pull-groups')?.replaceChildren(...pullGroups()));
  staleBreakdown();
  // The milestone chip's list, when the row that held it has gone.
  closeOrphans();
};

export function paintPulls() {
  // The count whatever tab shows -- the listing is read before a visit -- and
  // the groups only on this one.
  const t = document.querySelector('#queue-body .tab[data-tab="pulls"]');
  if (t) t.textContent = `${LABELS.pulls} (${pullCount()})`;
  if (tab !== 'pulls') return;
  if (groupsInUse()) groupsOwed = true; else drawPulls();
}

/**
 * The PRs tab: a search, the order within a group and whether to
 * group at all, ⟳, and the pull requests -- the ones on no milestone, to
 * triage, and then one group per open milestone in the owner's order
 * (rankMilestones), as the Issues tab groups, or one list. Each row carries what picking the next one turns
 * on (pullRow), can be typed to the coding agent
 * with its link (▶), copied into Local (↓), or checked out (Switch), and is
 * put on a milestone by its chip's picker (pullMilestone) or by dragging its
 * grip onto a group. A row does not open: its description is read on GitHub.
 */
function pullList() {
  const search = h('input', {
    id: 'queue-pull-search', type: 'search', placeholder: 'Search pull requests', value: pullQuery,
    autocomplete: 'off', spellcheck: false, ariaLabel: 'search the repository\'s open pull requests',
  });
  search.oninput = () => { pullQuery = search.value; paintPulls(); };
  const order = h('select', { className: 'pull-sort', ariaLabel: 'the order within a group' },
    ...Object.entries(PULL_SORTS).map(([k, { label }]) => h('option', { value: k, selected: k === pullSort }, label)));
  order.onchange = () => { pullSort = order.value; setPref(PULL_SORT_KEY, pullSort); paintPulls(); };
  const grouping = h('select', { className: 'pull-group', ariaLabel: 'how the pull requests are grouped' },
    h('option', { value: 'milestone', selected: pullGroup === 'milestone' }, 'by milestone'),
    h('option', { value: 'none', selected: pullGroup === 'none' }, 'one list'),
    h('option', { value: 'stack', selected: pullGroup === 'stack' }, 'by stack'));
  grouping.onchange = () => { pullGroup = grouping.value; setPref(PULL_GROUP_KEY, pullGroup); paintPulls(); };
  const reload = btn('⟳', () => loadPulls(true), { className: 'pull-reload', title: 'read the pull requests again from GitHub', ariaLabel: 'read the pull requests again from GitHub' });
  return h('div', { className: 'pulls-pane' },
    h('div', { className: 'pull-controls' }, search, order, grouping, reload),
    groupsList('pull-groups', pullGroups()));
}

function pullGroups() {
  if (!pullsListing && pullsFailed) {
    return [h('p', { className: 'empty' }, `Could not read the repository's pull requests: ${pullsFailed} `,
      btn('try again', () => loadPulls(), { title: 'ask GitHub for the pull requests again' }))];
  }
  if (!pullsListing) return [h('p', { className: 'empty' }, 'Reading the repository\'s pull requests…')];
  const searching = !!pullQuery.trim();
  const rows = sortPulls(matchingPulls(), pullSort);
  const out = [];
  if (pullGroup !== 'milestone') {
    // By stack: the switcher's walk (stackOrder), each pull request followed
    // by the ones built on it, indented a step deeper. The rows are sorted
    // first, and the walk keeps that order among siblings; the stacks are
    // then put in their roots' order (rootsInOrder), since the walk lists
    // roots base by base. So the roots and each stack's branches both come in
    // the chosen order. A parent the
    // search hides leaves its children roots of their own, which is what a
    // narrowed list should show. A stack cannot nest across milestone groups,
    // so this is a grouping of its own and not a mode of the other.
    const list = pullGroup === 'stack' ? rootsInOrder(stackOrder(rows), rows) : rows.map((pr) => ({ pr, depth: 0 }));
    out.push(list.length ? h('ul', { className: 'items' }, ...list.map(({ pr: p, depth }) => pullRow(p, depth)))
      : h('p', { className: 'empty' }, searching ? 'No matching pull requests.' : 'No open pull requests.'));
  } else {
    const byMilestone = new Map();
    for (const p of rows) {
      const key = p.milestone ?? NONE;
      if (!byMilestone.has(key)) byMilestone.set(key, []);
      byMilestone.get(key).push(p);
    }
    const ranked = rankMilestones(pullsListing.milestones);
    // What starts closed, as seedGroups chooses on the Issues tab: on the
    // first listing, everything but the first group with a pull request in it
    // -- No milestone when it has one, or else the first milestone in rank --
    // chosen from every pull request, not the ones a search lets through; on a
    // later one, a milestone not had before joins the rest folded.
    const keys = [NONE, ...ranked.map((m) => m.number)];
    const focus = pullsSeen.size ? null
      : keys.find((k) => pullsListing.pulls.some((p) => (p.milestone ?? NONE) === k)) ?? NONE;
    for (const key of keys) {
      if (pullsSeen.has(key)) continue;
      pullsSeen.add(key);
      if (key !== focus) closedGroups.add(`p:${key}`);
    }
    // While searching, as on the Issues tab: only the groups with a match, open.
    const state = (key) => (searching ? { open: true, onToggle: () => {} } : kept(closedGroups, key, 'closed'));
    const home = deps.home?.();
    const group = (key, title, list, extra, target) => {
      const d = fold({
        className: target === null && list.length ? 'milestone untriaged' : 'milestone', dataset: { group: key },
        title: [h('span', { className: 'group-name' }, title), ' ', countBadge(list.length, 'pull requests', searching), ...extra.flatMap((e) => [' ', e])],
        ...state(key),
      }, list.length ? [h('ul', { className: 'items' }, ...list.map((p) => pullRow(p)))] : [h('p', { className: 'empty' }, 'no open pull requests')]);
      if (target !== undefined) dropTarget(d.querySelector('summary'), target, PULL, movePull);
      return d;
    };
    const none = byMilestone.get(NONE) ?? [];
    if (!searching || none.length) out.push(group(`p:${NONE}`, 'No milestone', none, triage(none), null));
    for (const m of ranked) {
      const list = byMilestone.get(m.number) ?? [];
      if (searching && !list.length) continue;
      const title = home ? ext(`https://github.com/${home}/milestone/${m.number}`, m.title, { title: m.description || undefined }) : m.title;
      // A closed one is listed only because an open pull request is still on it (repoPulls).
      const extra = milestoneExtra(m, 'pull requests');
      out.push(group(`p:${m.number}`, title, list, extra, m.closed ? undefined : m.title));
    }
    if (!out.length) out.push(h('p', { className: 'empty' }, 'No matching pull requests.'));
  }
  const { listed, total } = pullsListing;
  out.push(h('p', { className: 'pull-note' },
    `Read ${age(new Date(pullsRead).toISOString())}${pullsReading ? ' · updating…' : ''}`
    + (listed < total ? `. The ${listed} most recently updated of ${total} open pull requests.` : '')));
  return out;
}


/**
 * What a listed pull request is built on (stackUnder in pr.js), for its row and
 * the search alike. Asking git about a bare base is the row's to do (onBelow),
 * so this only reads. Kept per pull request until the listing, git's answers
 * or the default branch change: the search asks for every row on each
 * keystroke, two or three times over (the count, the groups), and each
 * stackUnder walks the list at every step down.
 */
let unders = null;
function underOf(p) {
  const pulls = pullsListing.pulls;
  const below = deps.below?.() ?? [];
  const def = deps.defaultBranch?.();
  if (!unders || unders.pulls !== pulls || unders.def !== def
    || unders.below.length !== below.length || unders.below.some((b, i) => b !== below[i])) {
    unders = { pulls, below, def, by: new Map() };
  }
  if (!unders.by.has(p.number)) unders.by.set(p.number, stackUnder({ pr: p }, pulls, below, def));
  return unders.by.get(p.number);
}

/**
 * One pull request as a row, with nothing to open: its description is read on
 * GitHub, since the row is for picking and the lead says enough to pick by.
 * The first line is `PR #N`, the title, what it is built on, Switch, and its
 * milestone as a chip that moves it (pullMilestone); the second, under
 * the title, is what the choice turns on:
 * whether it can merge in a word, the review decision when there is one, its
 * size as a size label, XS to XXL (hover for the counts) coloured green to red by
 * band, the Files tab's pie (filled by changed lines viewed, so an empty
 * one is probably still being written and a full one is reviewed and waiting
 * on something else), its labels, `new` within a week of opening, whose it
 * is, and how long since it
 * was opened and last moved, a dot between each pair of plain words. Under
 * the line, the description's first paragraph, clipped to two lines and
 * through inline(), so its bold, code and links are drawn as the opened
 * description draws them rather than as their markdown; and under that the
 * issues it closes, each linked, with its milestone after it when that is not
 * the pull request's own -- the one on no milestone usually belongs where its
 * issue is, and one on the wrong milestone reads the same way. The chip is
 * the way to the pull request on GitHub (the title is not a second one), and
 * switching is the other thing a row is for, so the one on screen is marked
 * `here` right after its title and every other row has the PR pane's Switch
 * there, under its guard, in sight -- once: a second Switch and an `Open on
 * GitHub` under an opened row only repeated those two. ▶ and ↓ wait on hover
 * at the end, as every queue row's do.
 */
function pullRow(p, depth = 0) {
  const here = !!pr && pr.url === p.url;
  const now = Date.now();
  const home = deps.home?.();
  const where = home ? { repo: `https://github.com/${home}`, ref: 'HEAD' } : null;
  const review = REVIEW_WORD[p.reviewDecision];
  // `p.milestone` is a number and an issue's is a title (pullRow in github.js).
  const mine = pullsListing.milestones.find((m) => m.number === p.milestone)?.title ?? null;
  const closes = (p.closes ?? []).length ? h('p', { className: 'pull-closes' }, 'Closes ', ...(p.closes).flatMap((i, n) => [
    n ? ', ' : '', ext(i.url ?? `https://github.com/${home}/issues/${i.number}`, `#${i.number} ${i.title}`),
    i.milestone && i.milestone !== mine ? ` (${i.milestone})` : ''])) : null;
  const blocked = guard();
  const files = `${p.changedFiles ?? 0} file${p.changedFiles === 1 ? '' : 's'}`;
  const go = here ? null : btn('Switch', () => deps.onSwitch?.(p.url), {
    className: 'pr-go', disabled: blocked,
    title: blocked ? 'Commit or stash your changes first' : `Check out #${p.number} here`,
  });
  const classes = ['item', 'source', 'pull', here ? 'here' : '', pullGroup === 'milestone' ? 'gripped' : ''].filter(Boolean).join(' ');
  // What it is built on, nearest first, down to the branch the bottom one
  // merges into: `on main`, or `on #13 › #12 › main`. The first word says
  // whether it can merge straight away, and the rest how far the stack runs.
  // Each #N is a link to that pull request on GitHub -- another pull request,
  // not a second way to this one -- with its title on hover. A base with no
  // open pull request is a bare branch, and what is under that is git's to
  // say: the row asks as the PR pane's Stack tab asks (onBelow), draws the
  // line as far as it goes meanwhile, and is painted again when the answer
  // lands. Nothing until the status has said which branch is the default.
  // Nothing at a depth either: by stack, the indent already says it.
  // A stacked one's line is `.stacked`, and each #N in it the tinted chip the
  // row's own `PR #N` is, so a stack stands out where `on main` stays quiet.
  const under = underOf(p);
  if (under.ask) deps.onBelow?.(under.ask);
  const stack = !depth && (under.nodes.length || under.into) ? h('span', { className: under.nodes.length ? 'pr-stack stacked' : 'pr-stack' }, 'on ', ...[
    ...under.nodes.slice().reverse().map((n) => (n.pr ? ext(n.pr.url, `#${n.pr.number}`, { className: 'tag pull', title: n.pr.title }) : h('code', { className: 'branch' }, n.branch))),
    ...(under.into ? [h('code', { className: 'branch' }, under.into)] : []),
  ].flatMap((node, i) => (i ? [' › ', node] : [node]))) : null;
  // The facts, each marked plain (a word) or not (a chip, the pie): a dot goes
  // between two plain neighbours and nowhere near a chip, as linkRow (pr.js)
  // sets dots -- a chip's border already separates it.
  // In three runs: the state (the merge word, the review), then what makes
  // this one worth taking or not (the size, coloured by band, the pie, labels,
  // new), then whose it is and when.
  const size = sizeChip(p.lines);
  const state = pullWord(p, under);
  const facts = [
    [state.word ? h('span', { className: `pr-merge ${state.cls}` }, state.word) : null, true],
    [review ? h('span', { className: 'pr-review' }, review) : null, true],
    [h('span', { className: `size ${size.toLowerCase()}`, title: `+${p.additions ?? 0} −${p.deletions ?? 0} · ${files}` }, size), false],
    [p.viewed ? mark({ p: p.viewed.p, full: p.viewed.full, label: p.viewed.label }) : null, false],
    ...(p.labels ?? []).map((l) => [h('span', { className: 'tag label' }, l), false]),
    [isNew(p, now) ? h('span', { className: 'tag new' }, 'new') : null, false],
    [p.author ? h('span', { className: 'who', title: 'opened by' }, p.author) : null, true],
    [h('span', { className: 'age', title: `opened ${p.createdAt ?? ''}` }, `opened ${age(p.createdAt, now)}`), true],
    [h('span', { className: 'age', title: `last updated ${p.updatedAt ?? ''}` }, `updated ${age(p.updatedAt, now)}`), true],
  ].filter(([node]) => node);
  // `depth` is the by-stack list's indent, a CSS variable the row carries (--depth).
  // Only where there are groups to drop it on.
  const grip = pullGroup === 'milestone' ? dragGrip() : null;
  const row = h('li', { className: classes, dataset: { pull: String(p.number) }, style: `--depth:${depth}`, ...(here && { ariaCurrent: 'true' }) },
    grip,
    ext(p.url, `PR #${p.number}`, { className: 'tag pull' }),
    // The title and what follows it in one box, so a long title wraps inside it
    // and Switch follows its last word; apart, the title took a line of its own.
    h('span', { className: 'pull-title' }, h('span', { className: 'text', textContent: p.title }), ' ', stack, stack ? ' ' : null,
      here ? h('span', { className: 'tag here', title: 'the pull request on screen' }, 'here') : go, ' ', pullMilestone(p)),
    actions(typeBtn(() => forClaude({ text: p.title, issue: p.number, repo: null, kind: 'pull', issueUrl: p.url }, home)), pullBtn(p.title, p.number, 'pull', null)),
    h('div', { className: 'pr-facts' }, ...facts.flatMap(([node, plain], i) => [i && plain && facts[i - 1][1] ? h('span', { className: 'sep' }, '·') : null, node])),
    p.lead ? h('p', { className: 'pr-lead', innerHTML: inline(p.lead, where) }) : null,
    closes);
  if (grip) carries(grip, row, PULL, p.number);
  return row;
}

const bulk = (label, fn) => btn(label, fn, { className: 'bulk' });

/**
 * An item's tag: the link to what it is about, in that one's state on the two
 * tabs whose states are read (loadStates). Not on Deleted, where a state left
 * over from the item's time on Local would never be read again.
 */
function refTag(item) {
  const tag = ext(item.issueUrl ?? '#', refLabel(item), { className: tagClass(item.kind) });
  if (!STATE_TABS.has(tab)) return tag;
  tag.dataset.issue = item.issue;
  tag.dataset.repo = item.repo ?? '';
  watchTag(tag);
  return dressTag(tag);
}

function row(item, above, below) {
  const idx = items.indexOf(item);
  // Order is the backlog's meaning, and only Local is a backlog -- Completed is
  // sorted by when each item was finished, and Deleted is a filtered view where
  // a drop would splice the item to a position nobody on it can see.
  const ordered = tab === 'local';

  // The keyboard's way to reorder, which a drag has no equivalent of. Moves
  // past the next row *shown*, not the next in the array: the tab filters, so
  // the array neighbour may be a done or deleted item you cannot see move.
  const grip = h('span', { className: 'grip', title: 'drag, or focus and press ↑ ↓, to reorder', tabIndex: 0 }, '⠿');
  grip.setAttribute('role', 'button');
  grip.setAttribute('aria-label', `reorder “${item.text}”: up or down arrow moves it`);
  grip.onkeydown = async (e) => {
    const past = { ArrowUp: above, ArrowDown: below }[e.key];
    if (!past) return;
    e.preventDefault();
    // reorder() drops in front of its target, so going down targets the row after.
    reorder(items, idx, items.indexOf(past) + (e.key === 'ArrowDown' ? 1 : 0));
    // save() repaints every row, and the list it answers with can have others'
    // rows in it, so the focus goes to this item's grip wherever it is now.
    if (await save()) [...document.querySelectorAll('#queue-body .item')].find((li) => li.dataset.id === item.id)?.querySelector('.grip')?.focus();
  };

  // Named by the item, as the grip is. Its text can be edited in place, but an
  // edit ends in save(), which redraws this row whether or not it was accepted.
  const box = h('input', { type: 'checkbox', checked: item.done, ariaLabel: item.text });
  box.onchange = () => { item.done = box.checked; save(); };

  // An item about one of this repository's pull requests gets the PRs tab's
  // Switch (pullRow), in sight after its text, so the pull request a Local
  // item names is a click away. Only on Local, which is the list being worked
  // through: a Completed item is one already handed over. Under the same
  // guard, since a checkout is a checkout wherever it is asked for; and in
  // its place `here` when it is the pull request on screen. Nothing for one in
  // another repository, which no checkout here can reach, nor for an item
  // whose kind is unknown (refLabel says when that is).
  //
  // `here` by link, not by number, as pullRow's is: in a fork-headed checkout
  // the pull request on screen can be the parent repository's, whose #12 is
  // not this one's. An item saved without its link is this repository's.
  const ownPull = ordered && item.kind === 'pull' && item.issue && !item.repo;
  const home = deps.home?.();
  const link = item.issueUrl ?? (home ? `https://github.com/${home}/pull/${item.issue}` : null);
  const here = ownPull && !!pr?.url && !!link && pr.url.toLowerCase() === link.toLowerCase();
  const blocked = guard();
  const go = !ownPull ? null
    : here ? h('span', { className: 'tag here', title: 'the pull request on screen' }, 'here')
      : btn('Switch', () => deps.onSwitch?.(item.issueUrl ?? { number: item.issue }), {
        className: 'pr-go', disabled: blocked,
        title: blocked ? 'Commit or stash your changes first' : `Check out #${item.issue} here`,
      });

  const text = h('span', { className: 'text', contentEditable: 'true', textContent: item.text });
  text.onblur = () => { if (text.textContent.trim() !== item.text) { item.text = text.textContent.trim(); save(); } };
  text.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); text.blur(); } };

  // The tag before the text, as every source row and the PR pane's Closes list
  // draw it: after a text that takes the row's width it sat at the far right,
  // beside the buttons, away from the words it labels.
  const li = h('li', { className: 'item', draggable: ordered, dataset: { id: item.id } },
    ordered ? grip : null,
    box,
    item.issue ? refTag(item) : null,
    text,
    // One added on another branch says so: the queue is every worktree's, and
    // ▶ hands the item to the agent on this one.
    item.from && drawnBranch !== undefined && item.from !== drawnBranch
      ? h('span', { className: 'tag from', title: `added on the branch ${item.from}` }, item.from) : null,
    go,
    actions(
      // Typed, not sent: the turn is left in the prompt for you to edit, which
      // is the whole of what prcoder puts into a session (docs/Design.md).
      // Handing it over is what doing an item looks like here, so it ticks the
      // box the way finishing it would: the row leaves Local for Completed, and
      // the Local tab stays a list of what has not been handed over yet. Not a
      // delete -- Completed is where you go to see what you handed over, and its
      // own checkbox puts an item back if the agent turned out not to do it.
      //
      // Only if it went (typeBtn): an item ticked off after a refused send is
      // work nobody has done and nothing will remind you of. The text is read
      // at the click, since an edit can change it after the row is drawn.
      //
      // With the link to the issue or PR it is about, where the text does not
      // already say which (forClaude in items.js).
      typeBtn(() => forClaude(item, deps.home?.()), {
        title: 'type into the coding agent, and check it off',
        then: () => { item.done = true; save(); },
      }),
      // A move, not a flag: the issue is filed and the item leaves the queue.
      // Nothing moves into the PR description -- prcoder does not write one,
      // bar a box you tick on the PR #N tab. Disabled while the issue is filed: a
      // second click filed a second issue for the same item.
      //
      // Not for an item about an issue or PR in this repo, which already has a
      // home here. One about another repo's files an issue in this one, with
      // the link to the other in its body (the to-issue route).
      item.issue && !item.repo ? null : btn('◎', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        if (!await save('/api/queue/to-issue', 'POST', { index: idx })) b.disabled = false;
      }, { title: 'move into a new issue' }),
      item.deleted
        ? btn('↩', () => { item.deleted = false; save(); }, { title: 'restore' })
        // A tombstone, not a splice: the Deleted tab is where it goes.
        : btn('✕', () => { item.deleted = true; save(); }, { title: 'delete' }),
    ),
  );

  // Firefox hands a mousedown inside a draggable element to its drag machinery
  // instead of to the caret, so a click in the middle of an item's text landed
  // at the start of it. Confirmed in Firefox and *not* in Chromium, which is
  // why it survived being looked at. Nothing else fixes it — draggable=false on
  // the span, and -moz-user-select, both leave the caret at 0 — so the row
  // gives up being draggable for exactly as long as the pointer is on its text,
  // and the grip above is the handle that always drags.
  li.addEventListener('pointerdown', (e) => { li.draggable = ordered && !text.contains(e.target); });
  // By id: an answer to a save can put another list on screen mid-drag.
  li.addEventListener('dragstart', (e) => { e.dataTransfer.setData(ROW, item.id); li.classList.add('dragging'); });
  li.addEventListener('dragend', () => li.classList.remove('dragging'));
  li.addEventListener('dragover', (e) => e.preventDefault());
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!e.dataTransfer.types.includes(ROW)) return;
    const id = e.dataTransfer.getData(ROW);
    const from = items.findIndex((i) => i.id === id);
    if (from === -1 || from === idx) return;
    reorder(items, from, idx);
    save();
  });

  return li;
}

/**
 * True once the server has it, so the caller knows whether to clear the input.
 *
 * Text with an issue or PR reference in it -- `#91`, `cli/cli#123`, a link --
 * is asked about first (POST /api/queue/ref). The item is about the first
 * reference, which is the row's tag, and an input that is nothing but the
 * reference takes the issue's title as its text: `#91` is no reminder of what
 * #91 was. One GitHub does not know is refused with GitHub's reason, and the
 * input keeps the text to be fixed; so is one already on Local. When GitHub
 * could not be asked at all, the text is added as it is, untagged.
 */
export async function addItem(text) {
  if (!text.trim()) return false;
  const item = { id: crypto.randomUUID(), text: text.trim(), done: false, issue: null, repo: null, kind: null, deleted: false };
  if (refs(text, deps.home?.()).length) {
    let ref, unchecked;
    const sent = Date.now();
    try {
      ({ ref, unchecked } = await api('/api/queue/ref', { text }));
    } catch (e) {
      toast(e.message, true);
      return false;
    }
    if (unchecked) toast(`Added as plain text — GitHub could not be asked about it: ${unchecked}`, true);
    if (ref) {
      Object.assign(item, { issue: ref.issue, repo: ref.repo, kind: ref.kind });
      // The lookup read its state too, so the tag is drawn in it at once
      // rather than a poll later. Into `states`, not onto the item.
      const key = refKey(item, deps.home?.());
      learnState(key, ref, sent);
      // And a row already about it, which is all there is if this one is refused.
      paintStates();
      if (ref.whole) {
        if (items.some((i) => TABS.local(i) && i.issue === ref.issue && (i.repo ?? null) === ref.repo)) {
          toast(`${refLabel(item)} is already in your queue`);
          return false;
        }
        item.text = ref.title;
      }
    }
  }
  // The end of the whole array, past any done or deleted rows: Local filters
  // without reordering, so a new item still shows last there.
  if (addTo === 'top') items.unshift(item); else items.push(item);
  // A refusal has already taken it back out; the input keeps the text.
  if (!await save()) return false;
  if (tab !== 'local') {
    flashLocal();
    return true;
  }
  // Either end can be off-screen in a list taller than the pane, and an item
  // you cannot see reads as a save that did not happen. Not scrollIntoView:
  // save() has already repainted from the server's echo, so the object above no
  // longer exists as a row -- but the end it went to is known, and that is all
  // this needs. It stays out of save() itself, which every checkbox and drag
  // also calls; the viewport should not jump for those.
  const host = document.getElementById('queue-list');
  host.scrollTop = addTo === 'top' ? 0 : host.scrollHeight;
  return true;
}
