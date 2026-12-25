// The queue pane's tabs. test/queue.test.js next door is the *server's*
// queue.js -- lines moved into a description; this is the vocabulary the pane
// and the status block share.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stackOrder } from '../public/pr.js';
import { TABS, counts, forClaude, refLabel, refKey, refState, dueKeys, REF_STATES_FRESH_FOR, REF_STATES_RETRY, stateWord, rankMilestones, issueMatches, sizeChip, sortPulls, rootsInOrder, pullMatches, age, dueLabel, dueDay, isNew, PULL_SORTS } from '../public/items.js';
import { stripFor, sourcesFor } from '../public/queue.js';

const item = (over = {}) => ({ text: 't', done: false, issue: null, deleted: false, ...over });

const LOCAL = item();
const LINKED = item({ issue: 42 });
const DONE = item({ done: true });
const GONE = item({ deleted: true });

const on = (name, list) => list.filter(TABS[name]);

// Filing an item as an issue takes it off the list, so the tabs are
// only ever your own list's states: still to do, done, thrown away. An item that
// links an issue is still yours to do.
test('every item is on exactly one tab', () => {
  const all = [LOCAL, LINKED, DONE, GONE];
  assert.deepEqual(on('local', all), [LOCAL, LINKED]);
  assert.deepEqual(on('done', all), [DONE]);
  assert.deepEqual(on('deleted', all), [GONE]);
  for (const i of all) {
    assert.equal(Object.values(TABS).filter((f) => f(i)).length, 1, JSON.stringify(i));
  }
});

// A tombstone shadows every other flag, or a deleted item would go on showing
// on Completed and the Deleted tab would not be a way out.
test('a deleted item shows only in Deleted, whatever else it was', () => {
  const buried = item({ deleted: true, done: true, issue: 7 });
  assert.deepEqual(on('local', [buried]), []);
  assert.deepEqual(on('done', [buried]), []);
  assert.deepEqual(on('deleted', [buried]), [buried]);
});

// counts() is what the terminal's status block reads, so the block and the tab
// strip cannot disagree about the queue -- and, the tabs being exclusive, they
// add up to it.
test('counts answers every tab, and adds up to the list', () => {
  assert.deepEqual(counts([LOCAL, LINKED, DONE, GONE]), { local: 2, done: 1, deleted: 1 });
  assert.deepEqual(counts([]), { local: 0, done: 0, deleted: 0 });
  assert.deepEqual(counts(), { local: 0, done: 0, deleted: 0 });
});

// A hand-edited store can carry anything; a predicate that returned a number or
// undefined would put junk in a tab count.
test('every predicate answers a boolean, whatever the item carries', () => {
  for (const [name, pred] of Object.entries(TABS)) {
    for (const i of [item(), item({ done: 1 }), item({ deleted: undefined })]) {
      assert.equal(typeof pred(i), 'boolean', `${name} on ${JSON.stringify(i)}`);
    }
  }
});

// The strip itself: which tabs are drawn at all. Deleted hides when it holds
// nothing, which is also the rule tools/browser.mjs seeds a fixture against -- a
// tab that is not drawn is not clickable, and the driver waits 30s on the
// missing locator rather than failing.
test('Deleted is drawn only when it holds something', () => {
  assert.deepEqual(stripFor([], 'local').strip, ['local', 'done']);
  assert.deepEqual(stripFor([LOCAL, DONE, GONE], 'local').strip, ['local', 'done', 'deleted']);
});

// The sources sit between Local and your list's other tabs, and only when they
// exist: no PR on screen, no PR #N tab. Standing on one that goes away -- a switch
// to a branch with no PR -- lands you back on Local like any emptied tab.
test('source tabs sit after Local, and only the available ones are drawn', () => {
  assert.deepEqual(stripFor([LOCAL, GONE], 'local', ['pr', 'issues']).strip,
    ['local', 'pr', 'issues', 'done', 'deleted']);
  assert.deepEqual(stripFor([], 'local', ['issues']).strip, ['local', 'issues', 'done']);
  assert.equal(stripFor([], 'pr', ['pr', 'issues']).tab, 'pr');
  assert.equal(stripFor([], 'pr', ['issues']).tab, 'local');
});

// PRs first, since picking the next pull request is what the queue is most
// often opened for; PR #N only with one on screen. History is never one of
// them: it is the column beside the strip.
test('the source tabs come as PRs, Issues, PR #N, each when it exists', () => {
  assert.deepEqual(sourcesFor({ number: 12 }), ['pulls', 'issues', 'pr']);
  assert.deepEqual(sourcesFor(null), ['pulls', 'issues']);
  assert.equal(stripFor([], 'history', sourcesFor(null)).tab, 'local', 'a tab that no longer exists is Local');
  assert.deepEqual(stripFor([], 'local', sourcesFor(null)).strip, ['local', 'pulls', 'issues', 'done']);
});

// Restoring the last tombstone empties Deleted while you are standing on it.
// Without the fallback the pane keeps a `tab` no button matches: nothing is
// highlighted and the list below is empty with no way back.
test('emptying the tab you are on falls back to Local', () => {
  assert.equal(stripFor([GONE], 'deleted').tab, 'deleted');
  assert.equal(stripFor([LOCAL], 'deleted').tab, 'local');
  assert.equal(stripFor([], 'done').tab, 'done');
  assert.equal(stripFor([], 'local').tab, 'local');
});

// ▶ hands Claude an item about an issue with the link to it, unless the text
// already says which one: a title says nothing about where it came from.
test('▶ adds the link to an item\'s issue only where the text does not name it', () => {
  const home = 'gaurav/prcoder';
  const here = (text, over = {}) => item({ text, issue: 91, issueUrl: 'https://github.com/gaurav/prcoder/pull/91', ...over });
  assert.equal(forClaude(here('Make the queue better'), home), 'Make the queue better (https://github.com/gaurav/prcoder/pull/91)');
  for (const text of ['Fix #91', 'see prcoder#91', 'see GAURAV/prcoder#91', 'https://github.com/gaurav/prcoder/issues/91']) {
    assert.equal(forClaude(here(text), home), text);
  }
  // Another number, or the same number in another repo, is not this one.
  assert.match(forClaude(here('like #90'), home), /\(https:/);
  assert.match(forClaude(here('like cli/cli#91'), home), /\(https:/);
  const there = here('Upstream bug', { repo: 'cli/cli', issueUrl: 'https://github.com/cli/cli/issues/91' });
  assert.equal(forClaude(there, home), 'Upstream bug (https://github.com/cli/cli/issues/91)');
  assert.equal(forClaude({ ...there, text: 'Upstream cli/cli#91' }, home), 'Upstream cli/cli#91');
  // Here, #91 is this repo's, not cli/cli's.
  assert.match(forClaude({ ...there, text: 'Upstream #91' }, home), /\(https:/);
  // No repo known yet, and only a reference that names its repo can count.
  assert.equal(forClaude({ ...there, text: 'Upstream cli/cli#91' }, undefined), 'Upstream cli/cli#91');
  // An item with no issue, or no link yet, is typed as it is.
  assert.equal(forClaude(item({ text: 'plain' }), home), 'plain');
  assert.equal(forClaude(here('no link', { issueUrl: null }), home), 'no link');
});

test('the tag names the repo only when it is not this one', () => {
  assert.equal(refLabel(item({ issue: 91 })), '#91');
  assert.equal(refLabel(item({ issue: 123, repo: 'cli/cli' })), 'cli/cli#123');
});

test('the tag says PR for a pull request, and nothing for an issue or an unknown kind', () => {
  assert.equal(refLabel(item({ issue: 91, kind: 'pull' })), 'PR #91');
  assert.equal(refLabel(item({ issue: 123, repo: 'cli/cli', kind: 'pull' })), 'PR cli/cli#123');
  assert.equal(refLabel(item({ issue: 91, kind: 'issue' })), '#91');
  assert.equal(refLabel(item({ issue: 91, kind: null })), '#91');
});

// The server files a state under the repo an item stores and the pane looks
// it up under the same, so the two must agree whatever the spelling.
test('a reference is keyed by its repo and number, case-blind, and by home when it names none', () => {
  assert.equal(refKey(item({ issue: 91 }), 'Gaurav/PRCoder'), 'gaurav/prcoder#91');
  assert.equal(refKey(item({ issue: 123, repo: 'CLI/cli' }), 'gaurav/prcoder'), 'cli/cli#123');
  // No home yet (the first status has not landed) and no repo of its own.
  assert.equal(refKey(item({ issue: 91 }), undefined), null);
  assert.equal(refKey(item({ text: 'plain' }), 'gaurav/prcoder'), null);
});

// What a tag on screen costs: the review of #232 found the first version
// asked about every reference on the tab every 30 s, merged or not.
test('a tag on screen is asked about when it has no state or an open one gone stale, and never once it is settled', () => {
  const now = 100 * 60_000;
  const at = (ago) => now - ago;
  const states = new Map([
    ['o/r#1', { state: 'OPEN', at: at(REF_STATES_FRESH_FOR) }],
    ['o/r#2', { state: 'OPEN', at: at(REF_STATES_FRESH_FOR - 1) }],
    ['o/r#3', { state: 'MERGED', at: at(10 * REF_STATES_FRESH_FOR) }],
    ['o/r#4', { state: 'CLOSED', at: 0 }],
    ['o/r#5', { missing: true }],
    // Made stale by a listing it was missing from (learnOpen).
    ['o/r#6', { state: 'OPEN', at: at(1000), stale: at(500) }],
  ]);
  const asked = new Map([['o/r#7', at(REF_STATES_RETRY - 1)], ['o/r#8', at(REF_STATES_RETRY)], ['o/r#9', at(1000)]]);
  states.set('o/r#9', { state: 'OPEN', at: 0 });
  const keys = ['o/r#1', 'o/r#2', 'o/r#3', 'o/r#4', 'o/r#5', 'o/r#6', 'o/r#7', 'o/r#8', 'o/r#9', 'o/r#10', 'o/r#1'];
  // #7 has no state but was just asked, #9 is stale but was just asked: an
  // unanswered read waits its retry, not every render. #1 is asked once, and
  // #8, the one asked about before, comes last.
  assert.deepEqual(dueKeys(keys, states, asked, now), ['o/r#1', 'o/r#6', 'o/r#10', 'o/r#8']);
  assert.deepEqual(dueKeys([], states, asked, now), []);
});

// One read makes only a few gh calls, for the first repositories it is given,
// and the page stops after one that learnt nothing. In the tags' own order,
// four repositories that always refuse (SAML enforcement) were the first four
// at every poll, and a fifth was never asked about (the review of #232).
test('the tags due are in the order they were last asked about, never asked first', () => {
  const now = 100 * 60_000;
  const asked = new Map([['a/r#1', now - 60_000], ['b/r#1', now - 90_000], ['c/r#1', now - 60_000]]);
  assert.deepEqual(dueKeys(['a/r#1', 'b/r#1', 'c/r#1', 'd/r#1', 'e/r#1'], new Map(), asked, now),
    ['d/r#1', 'e/r#1', 'b/r#1', 'a/r#1', 'c/r#1']);
});

test('a state is a colour and a word: open has no word, and a state not read is nothing', () => {
  const pull = (o) => refState({ kind: 'pull', ...o });
  const issue = (o) => refState({ kind: 'issue', ...o });
  assert.deepEqual(pull({ state: 'OPEN' }), { cls: 'open', word: '', title: 'open' });
  assert.deepEqual(pull({ state: 'OPEN', isDraft: true }), { cls: 'draft', word: 'draft', title: 'draft' });
  assert.deepEqual(pull({ state: 'MERGED' }), { cls: 'done', word: 'merged', title: 'merged' });
  assert.deepEqual(pull({ state: 'CLOSED' }), { cls: 'closed', word: 'closed', title: 'closed without merging' });
  // isDraft stays true on a pull request closed as a draft: it is closed.
  assert.equal(pull({ state: 'CLOSED', isDraft: true }).cls, 'closed');
  assert.deepEqual(issue({ state: 'OPEN', stateReason: 'REOPENED' }), { cls: 'open', word: '', title: 'open' });
  // An issue that was done is the done colour; one turned down is the closed one.
  assert.deepEqual(issue({ state: 'CLOSED', stateReason: 'COMPLETED' }), { cls: 'done', word: 'closed', title: 'closed as completed' });
  assert.deepEqual(issue({ state: 'CLOSED', stateReason: null }), { cls: 'done', word: 'closed', title: 'closed as completed' });
  assert.deepEqual(issue({ state: 'CLOSED', stateReason: 'NOT_PLANNED' }), { cls: 'closed', word: 'closed', title: 'closed as not planned' });
  assert.deepEqual(issue({ state: 'CLOSED', stateReason: 'DUPLICATE' }), { cls: 'closed', word: 'closed', title: 'closed as a duplicate' });
  assert.deepEqual(refState({ missing: true }), { cls: '', word: '', title: 'not found on GitHub' });
  for (const none of [undefined, null, {}, { state: null }, { state: 'WHATEVER' }]) assert.equal(refState(none), null);
});

// The PR pane's badge read isDraft first, so a pull request closed as a draft
// said `draft` in its head for good.
test('a pull request\'s state is one word, and merged or closed outranks draft', () => {
  assert.equal(stateWord({ state: 'OPEN', isDraft: false }), 'open');
  assert.equal(stateWord({ state: 'OPEN', isDraft: true }), 'draft');
  assert.equal(stateWord({ state: 'CLOSED', isDraft: true }), 'closed');
  assert.equal(stateWord({ state: 'MERGED', isDraft: true }), 'merged');
  for (const none of [undefined, null, {}, { state: 'WHATEVER' }]) assert.equal(stateWord(none), null);
});

// The Issues tab's groups, in the owner's order (MILESTONES.md in
// gaurav/milestones): Critical, releases by date, the buckets in decreasing
// urgency. Case-blind, since another repository may spell a bucket its own way.
test('milestones rank Critical, then releases by due date, then the buckets in order', () => {
  const ms = [
    { number: 3, title: 'Not urgent', dueOn: null }, { number: 5, title: 'NEEDED LATER', dueOn: null },
    { number: 1, title: 'PRCoder v1.0', dueOn: '2026-10-14T00:00:00Z' }, { number: 9, title: 'Upstream', dueOn: null },
    { number: 2, title: 'PRCoder v0.1', dueOn: '2026-10-02T00:00:00Z' }, { number: 7, title: 'v2', dueOn: null },
    { number: 4, title: 'needed soon ', dueOn: null }, { number: 8, title: 'Critical', dueOn: '2026-11-01T00:00:00Z' },
    { number: 6, title: 'a-deadline', dueOn: null },
  ];
  assert.deepEqual(rankMilestones(ms).map((m) => m.number), [8, 2, 1, 6, 7, 4, 5, 3, 9]);
  assert.deepEqual(rankMilestones([]), []);
  assert.deepEqual(ms.map((m) => m.number)[0], 3, 'the list is not sorted in place');
});

test('the issue search is case-blind over the number, title, labels and body', () => {
  const i = { number: 58, title: 'Decide what the Issues tab shows', labels: ['enhancement'], body: 'Focus on an upcoming milestone.' };
  assert.ok(issueMatches(i, ''));
  assert.ok(issueMatches(i, '  '));
  assert.ok(issueMatches(i, '#58'));
  assert.ok(issueMatches(i, 'issues TAB'));
  assert.ok(issueMatches(i, 'Enhance'));
  assert.ok(issueMatches(i, 'upcoming milestone'));
  assert.ok(!issueMatches(i, '#59'));
  assert.ok(!issueMatches(i, 'nothing like this'));
  assert.ok(issueMatches({ number: 1 }, '#1'), 'an issue with nothing but a number');
});

// The PRs tab's vocabulary: a size in its band,
// the orders the tab offers, its search, and the ages a row says.
test('a pull request\'s size chip is a size label, on lines changed', () => {
  assert.deepEqual([0, 49, 50, 99, 100, 199, 200, 499, 500, 999, 1000, 5000].map(sizeChip),
    ['XS', 'XS', 'S', 'S', 'M', 'M', 'L', 'L', 'XL', 'XL', 'XXL', 'XXL']);
  assert.equal(sizeChip(undefined), 'XS');
});

const pulls = [
  { number: 1, lines: 50, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z', title: 'Alpha', author: 'gaurav', headRefName: 'alpha', labels: ['bug'], body: 'fixes the thing' },
  { number: 2, lines: 5, createdAt: '2026-10-05T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z', title: 'Beta', author: 'copilot', headRefName: 'copilot/beta', baseRefName: 'alpha', labels: [], body: '',
    closes: [{ number: 9, title: 'The beta thing', url: null, milestone: null }] },
  { number: 3, lines: 5, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z', title: 'Gamma', author: 'gaurav', headRefName: 'gamma', labels: [], body: 'Closes #1' },
];

test('the orders sort as named, ties by number, and the list is left alone', () => {
  const by = (how) => sortPulls(pulls, how).map((p) => p.number);
  assert.deepEqual(by('smallest'), [2, 3, 1]);
  assert.deepEqual(by('largest'), [1, 2, 3]);
  assert.deepEqual(by('newest'), [2, 1, 3]);
  assert.deepEqual(by('oldest'), [3, 1, 2]);
  assert.deepEqual(by('updated'), [3, 1, 2]);
  assert.deepEqual(by('stale'), [2, 1, 3]);
  assert.deepEqual(by('nonsense'), [2, 3, 1], 'an order not named is smallest first');
  assert.deepEqual(pulls.map((p) => p.number), [1, 2, 3]);
  assert.deepEqual(Object.keys(PULL_SORTS), ['smallest', 'largest', 'newest', 'oldest', 'updated', 'stale']);
  assert.ok(Object.values(PULL_SORTS).every((s) => typeof s.label === 'string' && typeof s.by === 'function'));
});

test('the search matches the number, title, author, branches, labels, body and closed issues, case-blind', () => {
  const found = (q) => pulls.filter((p) => pullMatches(p, q)).map((p) => p.number);
  assert.deepEqual(found(''), [1, 2, 3]);
  assert.deepEqual(found('  '), [1, 2, 3]);
  assert.deepEqual(found('#1'), [1, 3], 'the body counts: #3 closes #1');
  assert.deepEqual(found('#2'), [2]);
  assert.deepEqual(found('ALPHA'), [1, 2], 'the base branch counts: #2 is built on alpha');
  assert.deepEqual(found('#9'), [2], 'an issue it closes counts by number');
  assert.deepEqual(found('beta thing'), [2], 'and by title');
  assert.deepEqual(found('copilot'), [2]);
  assert.deepEqual(found('gamma'), [3]);
  assert.deepEqual(found('bug'), [1]);
  assert.deepEqual(found('closes'), [3]);
  assert.deepEqual(found('zzz'), []);
  // The state word the row shows: the merge word, or the caller's.
  const ready = { number: 4, title: 'four', merge: 'ready' };
  assert.equal(pullMatches(ready, 'READY'), true, 'the merge word counts');
  assert.equal(pullMatches(ready, 'stacked', 'stacked (1)'), true, 'and a word the caller gives');
  assert.equal(pullMatches(ready, 'ready', 'stacked (1)'), false, 'in place of the merge word');
});

test('an age is a word or two, and new is a week', () => {
  const now = Date.parse('2026-10-19T12:00:00Z');
  assert.equal(age('2026-10-19T11:59:30Z', now), 'just now');
  assert.equal(age('2026-10-19T11:00:00Z', now), '1 hour ago');
  assert.equal(age('2026-10-16T12:00:00Z', now), '3 days ago');
  assert.equal(age('2026-08-19T12:00:00Z', now), '2 months ago');
  assert.equal(age('2024-10-19T12:00:00Z', now), '2 years ago');
  assert.equal(age('2027-01-01T00:00:00Z', now), 'just now', 'a date ahead of the clock is now');
  assert.equal(age(null, now), '');
  assert.equal(age('not a date', now), '');
  assert.equal(isNew({ createdAt: '2026-10-13T00:00:00Z' }, now), true);
  assert.equal(isNew({ createdAt: '2026-10-11T00:00:00Z' }, now), false);
  assert.equal(isNew({}, now), false);
});

test('a milestone is due some time ago or in some time, with its date in full on hover', () => {
  // Noon on the 19th on this clock, since today is this clock's: noon UTC is
  // already the 20th in Auckland.
  const now = new Date(2026, 9, 19, 12).getTime();
  assert.deepEqual(dueLabel('2026-10-14T00:00:00Z', now), { className: 'due overdue', textContent: 'due 5 days ago', title: 'Wednesday, October 14, 2026' });
  assert.deepEqual(dueLabel('2026-11-03T00:00:00Z', now), { className: 'due far', textContent: 'due in 15 days', title: 'Tuesday, November 3, 2026' });
  assert.equal(dueLabel('2026-10-22T00:00:00Z', now).className, 'due soon');
  // Soon is by the day, like the rest: six days off is, seven is not, and a
  // day is soon or not whatever hour of it the zone it was set in sends.
  for (const due of ['2026-10-25T00:00:00Z', '2026-10-25T07:00:00Z', '2026-10-24T22:00:00Z']) assert.equal(dueLabel(due, now).className, 'due soon', due);
  for (const due of ['2026-10-26T00:00:00Z', '2026-10-26T07:00:00Z', '2026-10-25T22:00:00Z']) assert.equal(dueLabel(due, now).className, 'due coming', due);
  // The owner's scale: orange within a week, yellow within two, green past that,
  // and red once the day is over -- two days off, nine, fifteen, and three ago.
  assert.deepEqual(['2026-10-21', '2026-10-28', '2026-11-01', '2026-11-02', '2026-11-03', '2026-10-16'].map((d) => dueLabel(`${d}T00:00:00Z`, now).className),
    ['due soon', 'due coming', 'due coming', 'due far', 'due far', 'due overdue']);
  assert.equal(dueLabel('2026-11-17T00:00:00Z', now).textContent, 'due in 29 days');
  assert.equal(dueLabel('2026-11-18T00:00:00Z', now).textContent, 'due in 1 month', 'months from 30 days, and never `next month`');
  assert.equal(dueLabel('2027-01-01T00:00:00Z', now).textContent, 'due in 2 months');
  assert.equal(dueLabel('2025-09-01T00:00:00Z', now).textContent, 'due 1 year ago');
  // The start of the 27th where it was set, east of UTC as west: never the 26th.
  for (const due of ['2026-10-26T22:00:00Z', '2026-10-26T11:00:00Z', '2026-10-27T00:00:00Z', '2026-10-27T07:00:00Z', '2026-10-27T10:00:00Z']) {
    assert.equal(dueLabel(due, now).title, 'Tuesday, October 27, 2026', due);
  }
  // GitHub sends a date as the start of that day: due today is not overdue
  // until the day is over, however many hours past its dueOn. Today is this
  // clock's, so the checks are at local times, true in any time zone.
  const noon = new Date(2026, 9, 19, 12).getTime();
  assert.deepEqual(dueLabel('2026-10-19T07:00:00Z', noon), { className: 'due soon', textContent: 'due today', title: 'Monday, October 19, 2026' });
  assert.equal(dueLabel('2026-10-18T07:00:00Z', noon).className, 'due overdue', 'yesterday\'s is');
  // Counted in days, not hours: late in the evening tomorrow is hours off,
  // and just after midnight yesterday was too.
  assert.equal(dueLabel('2026-10-20T07:00:00Z', new Date(2026, 9, 19, 23).getTime()).textContent, 'due tomorrow');
  assert.equal(dueLabel('2026-10-18T07:00:00Z', new Date(2026, 9, 19, 1).getTime()).textContent, 'due yesterday');
  assert.equal(dueLabel('2026-10-21T07:00:00Z', noon).textContent, 'due in 2 days');
});

// The review's case: A (10 lines) and C (30) on main, B (20) on a bare branch,
// and D built on A. stackOrder walks main's tree, then feat's: A, D, C, B.
test('the by-stack view puts its stacks in the chosen order of their roots', () => {
  const pr = (number, lines, headRefName, baseRefName) => ({ number, lines, headRefName, baseRefName });
  const rows = sortPulls([pr(3, 30, 'c', 'main'), pr(2, 20, 'b', 'feat'), pr(1, 10, 'a', 'main'), pr(4, 40, 'd', 'a')], 'smallest');
  const walk = stackOrder(rows);
  assert.deepEqual(walk.map(({ pr: p, depth }) => `${'-'.repeat(depth)}${p.number}`), ['1', '-4', '3', '2'], 'the walk, base by base');
  assert.deepEqual(rootsInOrder(walk, rows).map(({ pr: p, depth }) => `${'-'.repeat(depth)}${p.number}`), ['1', '-4', '2', '3']);
});

// Every hour here is one read off a real repository's milestones on 2026-11-02
// (nodejs/node, rust-lang/rust, flutter/flutter): midnight wherever the date
// was set, so the UTC date is a day early for anyone east of Greenwich.
test('a due date is the day it was set for, west or east of Greenwich', () => {
  for (const hour of ['00', '04', '05', '07', '08']) assert.equal(dueDay(`2026-10-20T${hour}:00:00Z`), '2026-10-20', hour);
  // Sydney's and Moscow's midnight, on the 20th there.
  for (const hour of ['13', '21']) assert.equal(dueDay(`2026-10-19T${hour}:00:00Z`), '2026-10-20', hour);
});

// The viewer's time zone is the other half: "today" is theirs. Each of these
// gave a wrong answer when the due day was the UTC date and nearness a time.
// noon() is called after TZ is set, so it is noon on the 19th in that zone.
const noon = () => new Date(2026, 9, 19, 12).getTime();
test('a due date reads the same way in the viewer\'s time zone', () => {
  const tz = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Tokyo';
    assert.deepEqual(dueLabel('2026-10-19T15:00:00Z', noon()),
      { className: 'due soon', textContent: 'due tomorrow', title: 'Tuesday, October 20, 2026' }, 'set in Tokyo for the 20th, seen there on the 19th');
    assert.equal(dueLabel('2026-10-19T15:00:00Z', new Date(2026, 9, 20, 12).getTime()).textContent, 'due today', 'and on its own day');
    assert.equal(dueLabel('2026-10-19T15:00:00Z', new Date(2026, 9, 20, 12).getTime()).className, 'due soon', 'not overdue');
    process.env.TZ = 'America/Los_Angeles';
    const evening = new Date(2026, 9, 19, 20).getTime();
    assert.deepEqual(dueLabel('2026-10-20T00:00:00Z', evening), { className: 'due soon', textContent: 'due tomorrow', title: 'Tuesday, October 20, 2026' }, 'not "3 hours ago"');
    assert.equal(dueLabel('2026-10-20T03:00:30Z', new Date('2026-10-20T03:00:00Z').getTime()).textContent, 'due tomorrow', 'not "just now"');
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});
