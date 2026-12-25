// What a queue item is, as predicates. Shared by the pane that draws the tabs
// and the server that counts them into the status block and the quit prompt.
//
// It lives under public/ for the same reason tasks.js does: the browser can
// only import what the static route serves, and the server can import anything.
// A *task* in this codebase is a checklist line in a PR description (tasks.js);
// an *item* is a row of the queue, which is this.
//
// The queue is yours, so these tabs are states of your own list and nothing
// else. Work carried to the PR description or an issue is not a flag here: it
// has left the queue (moveOut in server.js), which is what drains Local, and a
// session that ended tidily leaves it empty.

import { refs, resolveRef } from './tasks.js';

/**
 * Exclusive: every item is on exactly one tab, a tombstone shadowing everything
 * else, so the counts sum to the list. They could not while an item could be
 * both done and mirrored into a description (#43); a move is not a state, so
 * nothing is both any more.
 */
export const TABS = {
  local: (i) => !i.deleted && !i.done,
  done: (i) => !i.deleted && !!i.done,
  deleted: (i) => !!i.deleted,
};

/** How many items are in each tab, for a caller that wants several at once. */
export const counts = (items = []) =>
  Object.fromEntries(Object.entries(TABS).map(([name, f]) => [name, items.filter(f).length]));

/**
 * What the row's tag says: `#91` in this repo, `cli/cli#123` in another, and
 * `PR ` ahead of either for a pull request -- a bare `#91` is either on GitHub,
 * and `PR #N` is what the PR pane's head already calls one. An issue, and an
 * item whose kind is not known, stays a bare number.
 */
export const refLabel = (i) => `${i.kind === 'pull' ? 'PR ' : ''}${i.repo ? `${i.repo}#${i.issue}` : `#${i.issue}`}`;

/**
 * The class that draws a reference as what it is, beside refLabel: tinted for
 * a pull request, outlined for an issue -- the queue's tag and the PR pane's
 * `#N` both. An unknown kind is drawn as an issue, as every tag was before the
 * two were told apart.
 */
export const refClass = (kind) => (kind === 'pull' ? 'pull' : 'issue');

/**
 * What a reference's state is filed under, on the server that reads it and in
 * the pane that draws it: `owner/name#N`, lower-cased, since GitHub's names are
 * case-blind and an item stores the spelling it was typed or pasted with.
 * `home` is the repo prcoder is in, which an item with no `repo` is about; null
 * when neither is known, or the item is about nothing.
 */
export const refKey = (i, home) => {
  const repo = i?.repo ?? home;
  return repo && i?.issue ? `${String(repo).toLowerCase()}#${i.issue}` : null;
};

/**
 * The one word for a pull request's state, wherever it is said: the PR pane's
 * badge, a row of the Stack tab, a queue tag. `merged` and `closed` come
 * before `draft`, because `isDraft` stays true on a pull request closed while
 * it was one (#82 here), and that one is closed: read the other way round, as
 * the badge once did, its head said `draft` for good. Null for a state that
 * is none of GitHub's.
 */
export const stateWord = (s) => ({ MERGED: 'merged', CLOSED: 'closed', OPEN: s?.isDraft ? 'draft' : 'open' }[s?.state] ?? null);

/**
 * How a reference's state is drawn on a queue item's tag, from what linksFrom
 * read: `cls` colours it, `word` is said inside it, `title` is its tooltip.
 * Null for a state not read yet, which leaves the tag as it was.
 *
 * The colours are the PR pane's badge's, which are GitHub's: open green,
 * merged purple, closed without merging red, and a draft the plain grey its
 * badge has always been. `done` is the purple: a merged pull request and an
 * issue closed as completed are both the work having happened, and red on an
 * issue that was done would read as the opposite. An issue closed any other
 * way -- not planned, a duplicate -- is red, as a pull request closed unmerged
 * is.
 *
 * Open has no word: it is what a reference is until something happens, and a
 * list of `· open` says nothing. Every other state says its word as well as
 * showing its colour, since a colour alone is no use to someone who cannot
 * tell the two apart (docs/Panes.md, on the sync light).
 */
export function refState(s) {
  if (!s) return null;
  if (s.missing) return { cls: '', word: '', title: 'not found on GitHub' };
  const word = stateWord(s);
  if (word === 'merged') return { cls: 'done', word, title: 'merged' };
  if (word === 'closed') {
    if (s.kind === 'pull') return { cls: 'closed', word, title: 'closed without merging' };
    const why = { NOT_PLANNED: 'closed as not planned', DUPLICATE: 'closed as a duplicate' }[s.stateReason];
    return why ? { cls: 'closed', word, title: why } : { cls: 'done', word, title: 'closed as completed' };
  }
  if (word === 'draft') return { cls: 'draft', word, title: 'draft' };
  return word ? { cls: 'open', word: '', title: 'open' } : null;
}

/**
 * What ▶ types for an item: its text, and the link to the issue or pull
 * request it is about, unless the text already refers to that one -- an item
 * whose text is the title says nothing about which issue it came from, and
 * `Fix #93` already does. `home` is the repo prcoder is in, as `owner/name`,
 * which a bare `#93` or a `name#93` in the text is read against; unknown, only
 * a reference that names its owner and repo can count.
 */
export function forClaude(i, home) {
  if (!i.issue || !i.issueUrl) return i.text;
  const target = (i.repo ?? home ?? '').toLowerCase();
  const named = refs(i.text, home).some((r) => {
    if (r.number !== i.issue) return false;
    if (!home) return !!(r.owner && r.name) && `${r.owner}/${r.name}`.toLowerCase() === target;
    return (resolveRef(r, home).repo ?? home).toLowerCase() === target;
  });
  return named ? i.text : `${i.text} (${i.issueUrl})`;
}

// The standing buckets, after every release or deadline milestone and in
// decreasing urgency, as MILESTONES.md in gaurav/milestones has them (read
// 2026-10-15). `Critical` is the one bucket ahead of the releases. Matched
// case-blind: another repository may spell them a little differently.
const BUCKETS = ['needed soon', 'needed later', 'not urgent', 'upstream'];

/**
 * Open milestones in the order the Issues tab groups by: Critical; releases
 * and deadlines, the ones with a due date first and soonest first, then the
 * undated by name; then the buckets, Needed soon to Upstream. The ISO dates
 * sort as they read. "No milestone" is the caller's, and comes first: those
 * are the untriaged, which could belong at any level.
 */
export function rankMilestones(list) {
  const rank = ({ title, dueOn }) => {
    const name = (title ?? '').trim().toLowerCase();
    if (name === 'critical') return [0, ''];
    const i = BUCKETS.indexOf(name);
    if (i >= 0) return [3 + i, ''];
    return dueOn ? [1, dueOn] : [2, name];
  };
  return [...list].sort((a, b) => {
    const [x, p] = rank(a);
    const [y, q] = rank(b);
    return x - y || p.localeCompare(q);
  });
}

// What issueMatches searches, lowercased once per issue rather than once per
// keystroke: a listing is up to 500 issues with their bodies. Keyed on the
// object, which a new listing replaces, so an edited issue is read afresh.
const haystacks = new WeakMap();

/** Whether the Issues tab's search matches an issue: case-blind, over `#N`, the title, the labels and the body. */
export const issueMatches = (i, query) => {
  const q = (query ?? '').trim().toLowerCase();
  if (!q) return true;
  let hay = haystacks.get(i);
  if (hay == null) {
    hay = [`#${i.number}`, i.title ?? '', ...(i.labels ?? []), i.body ?? ''].join('\n').toLowerCase();
    haystacks.set(i, hay);
  }
  return hay.includes(q);
};

/**
 * How far `iso` is from now, in a word or two: `3 days ago`, or `in 2 months`
 * for one still to come. Under a minute is `just now`; nothing, or a date
 * that is not one, is ''. `now` is a parameter so a test can hold it still.
 */
// Largest first, so the first that fits is the unit.
const UNITS = [['year', 365 * 86400], ['month', 30 * 86400], ['day', 86400], ['hour', 3600], ['minute', 60]];
export function when(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '');
  if (Number.isNaN(t)) return '';
  const s = Math.round((t - now) / 1000);
  const found = UNITS.find(([, size]) => Math.abs(s) >= size);
  if (!found) return 'just now';
  return new Intl.RelativeTimeFormat('en', { numeric: 'always' }).format(Math.trunc(s / found[1]), found[0]);
}

/** when() for a time that has passed: a clock a little behind GitHub's says `just now`, not `in 2 minutes`. */
export const age = (iso, now = Date.now()) => when(iso, Math.max(now, Date.parse(iso ?? '') || now));

/**
 * The day a milestone is due, `2026-10-20`, out of GitHub's dueOn: a date sent
 * as midnight wherever it was set, with no word of where. Real ones read
 * 2026-11-02 (nodejs/node, rust-lang/rust, flutter/flutter) have `T00` from
 * UTC, `T04` to `T08` from the Americas, and `T13` and `T21` from east of
 * Greenwich, where it is already the next day. So the UTC date is a day early
 * for those, and this rounds: an hour from `T11` on is a zone ahead of UTC, and
 * so the next day. That reads UTC-10 to UTC+13 right, and is a day out only for
 * the zones past them, Samoa's and Kiribati's.
 */
const DUE_ROUND = 13 * 3600_000;
export const dueDay = (dueOn) => new Date(Date.parse(dueOn) + DUE_ROUND).toISOString().slice(0, 10);

/**
 * A milestone's due date as its line says it, `due 3 days ago`, with the date
 * in full on hover (`Tuesday, October 27, 2026`) and a class saying how near
 * it is, which is its colour: `overdue`, red; `soon`, within DUE_SOON of
 * today, orange; `coming`, within DUE_COMING, yellow; and `far`, green. Its
 * day (dueDay) is compared with today's on this clock, and all of it is
 * counted in whole days: due today is `due today` and soon, and overdue only
 * once the day is over. With a time in any of it, a milestone was overdue for
 * most of its own day, `due in 19 hours` of tomorrow's, and soon or not by
 * the hour of the day it was set in.
 */
export function dueLabel(dueOn, now = Date.now()) {
  const day = dueDay(dueOn);
  const d = new Date(now);
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  // The day as written, in UTC so no time zone moves it to the one before.
  const title = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' }).format(Date.parse(`${day}T00:00:00Z`));
  if (day === today) return { className: 'due soon', textContent: 'due today', title };
  const ahead = Date.parse(day) - Date.parse(today);
  const near = day < today ? 'overdue' : ahead < DUE_SOON ? 'soon' : ahead < DUE_COMING ? 'coming' : 'far';
  return { className: `due ${near}`, textContent: `due ${inDays(ahead / 86400_000)}`, title };
}

/**
 * A whole number of days from today as words: `tomorrow`, `in 3 days`, `2
 * months ago`; months from 30 days, years from 365. Only days say `tomorrow`
 * and `yesterday`: `auto` would make 40 days `next month`, which reads as the
 * calendar's.
 */
function inDays(days) {
  if (Math.abs(days) < 30) return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(days, 'day');
  const [n, unit] = Math.abs(days) >= 365 ? [Math.trunc(days / 365), 'year'] : [Math.trunc(days / 30), 'month'];
  return new Intl.RelativeTimeFormat('en', { numeric: 'always' }).format(n, unit);
}

// The size chip's bands, on lines changed (additions and deletions together):
// each name holds up to, not including, its count. Wider at the small end than
// GitHub's size labels (XS under 10, S under 30, M under 100), which put most
// pull requests worth a review at M or above (2026-10-20).
const SIZES = [['XS', 50], ['S', 100], ['M', 200], ['L', 500], ['XL', 1000]];

/** A pull request's size as a chip, `XS` to `XXL`, from its lines changed. */
export const sizeChip = (lines) => SIZES.find(([, under]) => (lines ?? 0) < under)?.[0] ?? 'XXL';

/** GitHub's reviewDecision as a row says it; null, the usual case, says nothing. */
export const REVIEW_WORD = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review needed' };

// A pull request opened within this long is `new`. One not updated for months
// is not dimmed: an old one with conflicts is often the quickest to finish,
// since the coding agent can fix them (2026-10-20).
export const NEW_FOR = 7 * 86400_000;
export const isNew = (p, now = Date.now()) => now - Date.parse(p.createdAt ?? '') < NEW_FOR;
// How near a milestone's due date is, which is what colours it wherever it is
// said -- the queue's milestone lines, the PR pane's, the milestone picker's
// rows: past it is overdue, red; within a week `soon`, orange; within two
// `coming`, yellow; further off `far`, green. So the list of milestones reads
// by colour from the one to reschedule to the ones with room (the owner's
// scale, 2026-11-15; it was yellow within a week and nothing beyond).
export const DUE_SOON = 7 * 86400_000;
export const DUE_COMING = 14 * 86400_000;
// A listing of the open pull requests younger than this is used as it is: a
// visit to the PRs tab does not read GitHub again (⟳ always does), and
// `prcoder choose` prints it without asking. One rule for both, since both
// read `.prcoder/pulls.json` and either may have written it.
export const PULLS_FRESH_FOR = 60_000;
// How long an open issue's or pull request's state on a queue tag is used
// before a tag on screen asks GitHub again, and how long a tag with no state
// waits between asks. A merged or closed one is not asked again while the
// page is open (dueKeys). The retry is half the page's 60 s poll, not the
// whole of it: the polls are a minute apart give or take, and at a minute
// every other one would find the last ask a few milliseconds too young.
export const REF_STATES_FRESH_FOR = 10 * 60_000;
export const REF_STATES_RETRY = 30_000;

/**
 * Which of `keys` (the refKeys of the tags on screen) to ask GitHub about at
 * `now`, given the `states` on hand (refKey to `{ state, at }`, or
 * `{ missing }`) and when each key's last read ended (`asked`, refKey to ms):
 * one with no state, or open and either read REF_STATES_FRESH_FOR ago or more
 * or made `stale` by a listing it was missing from (learnOpen in queue.js),
 * unless a read of it ended within REF_STATES_RETRY. Never one merged, closed
 * or missing: the tags are a convenience, and asking about what will not change
 * again is spending the GraphQL budget the PR pane needs for nothing. A reload
 * asks afresh.
 *
 * In the order they were last asked about, never asked first, since a read
 * reaches only the first REF_STATES_CALLS repositories of what it is given and
 * the page stops after one that learnt nothing. In the tags' own order, four
 * repositories that always refuse this account would be those first four at
 * every poll, and one that would answer never asked about.
 */
export function dueKeys(keys, states, asked, now) {
  return [...new Set(keys)].filter((key) => {
    if (now - (asked.get(key) ?? -Infinity) < REF_STATES_RETRY) return false;
    const s = states.get(key);
    if (!s) return true;
    return s.state === 'OPEN' && (!!s.stale || now - (s.at ?? 0) >= REF_STATES_FRESH_FOR);
  }).sort((a, b) => (asked.get(a) ?? 0) - (asked.get(b) ?? 0));
}
// How many references one read of those states asks about, and in how many
// gh calls (a repository each, fifty numbers to a call), which are all that
// run at once. The page asks only about the tags on screen, so fifty is
// most screenfuls, and a taller one takes a second read; the calls are the GraphQL budget the PR pane's
// polls share, and refStates hands back what did not fit for a read of its own.
export const REF_STATES_MOST = 50;
export const REF_STATES_CALLS = 4;

/**
 * The PRs tab's orders, each a comparator over pullRow's fields; the
 * ISO dates compare as they read. `smallest` is the default, since the next
 * one to take on is usually the one that is nearly done.
 */
export const PULL_SORTS = {
  smallest: { label: 'smallest first', by: (a, b) => a.lines - b.lines },
  largest: { label: 'largest first', by: (a, b) => b.lines - a.lines },
  newest: { label: 'newest first', by: (a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') },
  oldest: { label: 'oldest first', by: (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') },
  updated: { label: 'recently updated', by: (a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') },
  stale: { label: 'least recently updated', by: (a, b) => (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') },
};

/** The pull requests in the order `how` names, ties in the order they came (by number, as a second key); an order not named is `smallest`. */
export const sortPulls = (list, how) => [...list].sort((a, b) => (PULL_SORTS[how] ?? PULL_SORTS.smallest).by(a, b) || a.number - b.number);

/**
 * A stack walk (stackOrder in pr.js, `[{ pr, depth }]`) with its stacks put in
 * `sorted`'s order of their roots, each stack kept whole. stackOrder lists the
 * roots base by base, as the switcher wants them -- so a sort of `smallest
 * first` put a 30-line pull request on main before a 20-line one on another
 * base -- while the PRs tab's by-stack view is in the chosen order.
 */
export function rootsInOrder(walk, sorted) {
  const at = new Map(sorted.map((p, i) => [p.number, i]));
  const stacks = [];
  for (const row of walk) {
    if (row.depth && stacks.length) stacks.at(-1).push(row); else stacks.push([row]);
  }
  return stacks.sort((a, b) => (at.get(a[0].pr.number) ?? Infinity) - (at.get(b[0].pr.number) ?? Infinity)).flat();
}

/** A merge word as a class: `checks not passing` -> `checks-not-passing`, `checking…` -> `checking`. */
export const wordClass = (w) => w.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');

/**
 * The word a row shows for its state, and its class. GitHub's `ready` is
 * ready to merge into the base, which for a stacked pull request is the one
 * under it and not the default branch, so there it is `stacked (N)`, N the
 * steps that merge first -- pull requests, or now and then a bare branch, as
 * stackUnder in pr.js found them (`under`). The other words say more than that
 * one does, and stay. Here rather than in queue.js because `prcoder choose`
 * prints the same words in the terminal, coloured by `cls` (choose.js).
 */
export const pullWord = (p, under) => (p.merge === 'ready' && under.nodes.length
  ? { word: `stacked (${under.nodes.length})`, cls: 'stacked' }
  : { word: p.merge, cls: p.merge ? wordClass(p.merge) : '' });

/**
 * Whether the PRs tab's search matches a pull request: case-blind,
 * over `#N`, the title, the author, the head and base branches, the labels,
 * the body, the issues it closes by `#N` and title, and `word`, the state the
 * row shows -- so a base branch finds the stack on it, an issue finds the pull
 * requests for it whether or not the body names it, and `stacked` or
 * `conflicts` finds those. `word` is the merge word unless the caller knows
 * better: the row says `stacked (N)` for a `ready` built on others (pullWord
 * above), which needs the stack and so is the caller's to say.
 */
export const pullMatches = (p, query, word = p.merge) => {
  const q = (query ?? '').trim().toLowerCase();
  return !q || [`#${p.number}`, p.title ?? '', p.author ?? '', p.headRefName ?? '', p.baseRefName ?? '', ...(p.labels ?? []), p.body ?? '', word ?? '',
    ...(p.closes ?? []).flatMap((i) => [`#${i.number}`, i.title ?? ''])].join('\n').toLowerCase().includes(q);
};

// The History column: what was sent to the coding agent, by day and by session.
// Pure, so the grouping and the labels are checked without a DOM, and `now`
// is a parameter so a test can hold it still. Every date here is the local
// one: "Yesterday" is the calendar's, not twenty-four hours.

/** The local calendar day `ms` falls on, as a Date at its midnight. */
const localDay = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

/** The local day as `YYYY-MM-DD`, a key that sorts as it reads. */
export const dayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * A day's heading: `Today`, `Yesterday`, the weekday's name within the last
 * week, and `Sat, Oct 31` before that, with the year once it is not this one.
 * Rounded to whole days from midnight to midnight, so a clock change does
 * not make yesterday two days ago. A day still to come (a clock put back) is
 * written as a date.
 */
export function dayLabel(ms, now = Date.now()) {
  const day = localDay(ms);
  const today = localDay(now);
  const days = Math.round((today - day) / 86400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return new Intl.DateTimeFormat('en', { weekday: 'long' }).format(day);
  const year = day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' };
  return new Intl.DateTimeFormat('en', { weekday: 'short', day: 'numeric', month: 'short', ...year }).format(day);
}

/** The time of day, `21:14`, on a 24-hour clock whatever the locale. */
export const timeLabel = (ms) =>
  new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

/**
 * The prompts by day, newest day first, and within a day by session, each
 * session's prompts newest first, as `[{ key, label, sessions: [{ id, rows }] }]`.
 * A session's order within a day is its newest prompt's, and one that ran
 * past midnight is under both days. A prompt with no session (`id` null) is
 * grouped under none.
 */
export function byDay(prompts, now = Date.now()) {
  const days = new Map();
  for (const p of [...prompts].sort((a, b) => b.at - a.at)) {
    const key = dayKey(p.at);
    if (!days.has(key)) days.set(key, { key, label: dayLabel(p.at, now), sessions: new Map() });
    const sessions = days.get(key).sessions;
    const id = p.session ?? '';
    if (!sessions.has(id)) sessions.set(id, { id: p.session ?? null, rows: [] });
    sessions.get(id).rows.push(p);
  }
  return [...days.values()].map((d) => ({ ...d, sessions: [...d.sessions.values()] }));
}

/**
 * The slash command a prompt starts with, `/code-review`, or null: what the
 * tab marks, since "did I review this yet" is answered by seeing one. The
 * name has to end at a space or the end of the prompt, so a prompt that
 * starts with a path -- a file dragged into the terminal,
 * `/Users/me/shot.png what is this?` -- is not taken for the command
 * `/Users`, which would also make it the ↺'s stage (historyStage). A path
 * typed on its own, `/tmp`, is still marked, which costs nothing.
 */
export const commandOf = (text) => /^\/[A-Za-z][\w:-]*(?=\s|$)/.exec(String(text ?? '').trimStart())?.[0] ?? null;

/**
 * Whether a prompt held a paste: Claude Code's history keeps it as a
 * placeholder, `[Pasted text #1 +40 lines]` or, for a short one, `[Pasted
 * text #2]` (the two forms in one machine's file on 2026-11-15), and the text
 * itself only in `pastedContents`, which the server never reads (history.js
 * says why). So the prompt typed back in or copied out lacks what was pasted.
 */
export const hasPaste = (text) => /\[Pasted text #\d+(?: \+\d+ lines)?\]/.test(String(text ?? ''));

// Slash commands that change or show the session rather than ask for work:
// a model picked, a setting opened, a session left or picked back up. They
// are not a stage of anything, so historyStage passes over them, both as the
// stage and in the count of what followed it. `/clear` is not here: starting
// clean is a stage. A command belongs in this set when sending it leaves the
// work where it was.
const SETTINGS = new Set(['/model', '/fast', '/config', '/help', '/status', '/cost', '/context', '/exit', '/quit',
  '/resume', '/login', '/logout', '/mcp', '/permissions', '/memory']);

/**
 * Where the work has got to, for the History column's button: the newest
 * slash command sent from the working copy itself (`command`, the whole
 * prompt as `text`, sent `at`), how many prompts followed it (`since`), and
 * the newest prompt (`last`): the newest of those counted in `since` when
 * there are any, so the hover never quotes a `/exit` after "2 prompts
 * since", and otherwise the newest of all. A pull request's round is mostly
 * commands -- /clear, /code-review, /wrap -- so the last one says which part
 * of it this is, and the count says how much fixing has gone on since.
 * `command` is null when none has been sent, and the answer is null when
 * nothing has. A worktree's prompts under data/ are left out, as another pull
 * request's. `prompts` newest first, as the server sends them.
 */
export function historyStage(prompts) {
  const here = (prompts ?? []).filter((p) => p.where === '');
  if (!here.length) return null;
  const work = here.filter((p) => !SETTINGS.has(commandOf(p.text)));
  const n = work.findIndex((p) => commandOf(p.text));
  const stage = n < 0 ? null : work[n];
  return { command: stage ? commandOf(stage.text) : null, text: stage?.text ?? null, at: stage?.at ?? null, since: n < 0 ? work.length : n, last: n > 0 ? work[0] : here[0] };
}

/** How long ago, in as few letters as say it: `now`, `5m`, `2h`, `3d`. */
export function shortAge(ms, now = Date.now()) {
  const min = Math.floor(Math.max(0, now - ms) / 60_000);
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`;
  return `${Math.floor(min / (24 * 60))}d`;
}

/** Whether the History column's search matches a prompt: case-blind, over its text. */
export const historyMatches = (p, query) => {
  const q = (query ?? '').trim().toLowerCase();
  return !q || String(p.text ?? '').toLowerCase().includes(q);
};
