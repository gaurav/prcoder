#!/usr/bin/env node
// The diff pane's views that PR #1 cannot show, driven against a pull request
// built to show them.
//
//   node tools/diff-views.mjs [label]      # PNGs to data/shots/<label>/, default `diff-views`
//
// Every file in PR #1 is one the pull request adds, so tools/browser.mjs only
// ever opens the NEW view of a file with no hunks. This drives PR #87 instead:
// a draft that is never merged, from `fixture/diff-views` into
// `fixture/diff-views-base`, an orphan base with none of prcoder's history, so
// it stays the same files whatever happens to main. Its description says what
// each file is for. `src/service.js` is modified in two places (the DIFF view,
// and an Outline list with two rows), `notes/old.txt` is deleted (DELETED),
// `src/Badge.tsx` is added (NEW, and the one .tsx file any real pull request
// here has -- #74), and two files are renamed, one untouched and one with a
// line changed.
//
// The server is this working tree's, run in a worktree on the fixture's branch
// (onPullRequest in driver.mjs), so nothing is checked out here. Nothing
// here writes to GitHub: it opens files and the outline's list, and the only
// preference it changes it puts back.

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { openShots, pruneShots } from './shots.mjs';
import { repo, free, serverEnv, killOnExit, openPage, launchBrowser, onPullRequest } from './driver.mjs';

const FIXTURE = 87;
const shotsRoot = path.join(repo, 'data', 'shots');
const label = process.argv[2] ?? 'diff-views';
const port = Number(process.env.PRCODER_PORT) || 17436;

// Checked before anything starts: a fixture that has been closed, or whose
// branches were deleted, loads no pull request, and every check below would
// then fail as a 30-second timeout that reads like a hung server.
const fixture = spawnSync('gh', ['pr', 'view', String(FIXTURE), '--json', 'state,headRefName,baseRefName'],
  { cwd: repo, encoding: 'utf8' });
const state = fixture.status === 0 ? JSON.parse(fixture.stdout) : null;
if (state?.state !== 'OPEN') {
  console.error(`fixture PR #${FIXTURE} is ${state ? state.state.toLowerCase() : 'not readable'}`
    + ` (${state ? `${state.headRefName} into ${state.baseRefName}` : fixture.stderr.trim()}).`
    + ' Reopen it -- the branches are fixture/diff-views and fixture/diff-views-base -- or point FIXTURE at its replacement.');
  process.exit(1);
}

await free(port);
const out = await openShots(shotsRoot, label);
const cwd = onPullRequest(FIXTURE);
const server = spawn('node', [path.join(repo, 'server.js')], { cwd, env: serverEnv(port), stdio: 'ignore' });
killOnExit(server);
console.log('pr:     ', `the fixture, #${FIXTURE}, in ${path.relative(repo, cwd) || 'this tree'}`);

const browser = await launchBrowser();
const page = await openPage(browser, port);
await page.waitForSelector('#pr-head .pr-title', { timeout: 30_000 });
await page.getByRole('button', { name: /^Files/ }).click();
await page.waitForSelector('.file');

/** Open one file, wait for its rows, and say what the pane shows. */
async function open(file) {
  await page.locator(`.file[data-path="${file}"] .path`).click();
  await page.waitForFunction((f) => document.querySelector('.file.sel')?.dataset.path === f
    && document.querySelectorAll('#diff-body .dl').length > 0, file);
  return page.evaluate(() => {
    const spans = [...document.querySelectorAll('#diff-body .dl span')];
    const shown = (id) => getComputedStyle(document.getElementById(id)).display !== 'none';
    return {
      title: document.querySelector('#diff h1').innerText,
      outline: shown('diff-outline-show') ? document.getElementById('diff-outline-show').textContent : null,
      at: shown('diff-mention'),
      spans: spans.length,
      classes: [...new Set(spans.flatMap((s) => [...s.classList]))].sort().join(' '),
    };
  });
}

// --- modified: the plain DIFF view and its outline ---

const mod = await open('src/service.js');
console.log('modified:', mod.title, `(want DIFF)`, '@', mod.at ? 'shown' : 'hidden', '(want shown)');
console.log('          ', mod.spans, 'token spans', '(want 0: only a file the PR adds is highlighted, #68)');
console.log('outline: ', JSON.stringify(mod.outline), '(want "Outline2▾": the word, the hunks raised beside it, the caret)');
await page.locator('#diff').screenshot({ path: path.join(out, 'modified.png') });

// Folded, the bar loses *Outline* with Wrap: the suite's fixture has no hunks,
// so this is the one place the button is there to hide.
await page.locator('#diff > header h1').click();
await page.waitForSelector('main.diff-off');
console.log('folded:  ', JSON.stringify({
  outline: await page.locator('#diff-outline-show').isVisible(), wrap: await page.locator('#diff-wrap').isVisible(),
}), '(want both false: nothing to list or wrap on a bar)');
await page.locator('#diff').screenshot({ path: path.join(out, 'folded.png') });
await page.locator('#diff > header h1').click();
await page.waitForSelector('main:not(.diff-off)');

// *Outline* drops a list of the hunks over the diff, named by the function git
// puts after each @@. The list is on <body>, so the shot is the page's.
const pop = '.picker-pop[data-picker="outline"]';
await page.locator('#diff-outline-show').click();
await page.waitForSelector(`${pop}:popover-open`);
const listed = await page.locator(`${pop} [role=option]`).evaluateAll((rs) => rs.map((r) => `${r.querySelector('.picker-text').textContent} [${r.querySelector('.picker-detail')?.textContent ?? ''}]`));
const box = await page.locator(pop).boundingBox();
const view = page.viewportSize();
console.log('list:    ', listed.length, 'rows:', listed.join(' | '), '\n           (want 2 rows, named by the function git puts after each @@, each with its line and counts)');
console.log('          ', box.x >= 0 && box.x + box.width <= view.width ? 'inside the window' : `runs off the window: ${JSON.stringify(box)}`,
  '(want inside: the button is at the pane\'s right edge)');
await page.screenshot({ path: path.join(out, 'outline-list.png') });
// A pick scrolls the body to its hunk and shuts the list: the second hunk's
// first line should be at the top of the body afterwards.
await page.locator(`${pop} [role=option]`).nth(1).click();
await page.waitForTimeout(200);
console.log('pick:    ', JSON.stringify({
  scrolled: await page.evaluate(() => document.getElementById('diff-body').scrollTop) > 0,
  open: await page.locator(`${pop}:popover-open`).count() === 1,
}), '(want scrolled true -- or false if the diff fits the pane -- and open false)');
// The hunk scrolled to has its @@ line pinned at the top of the body.
await page.locator('#diff').screenshot({ path: path.join(out, 'pinned.png') });

// The fixture's long line fits a pane with nothing beside it, so the window
// is narrowed until it does not.
await page.setViewportSize({ width: 1000, height: 900 });
// Wrap folds service.js's one long line inside the pane; pressed again it is
// off, which is the stored default, so the run leaves the preference as found.
const wrapRows = () => page.evaluate(() => {
  // Not the hunk headers, which are taller than a line by the gap above them.
  const rows = [...document.querySelectorAll('#diff-body .dl:not(.head)')].map((r) => r.getBoundingClientRect().height);
  const body = document.getElementById('diff-body');
  return { pressed: document.getElementById('diff-wrap').getAttribute('aria-pressed'),
    tallest: Math.max(...rows), typical: Math.min(...rows), sideways: body.scrollWidth > body.clientWidth };
});
console.log('unwrapped:', JSON.stringify(await wrapRows()), '(want pressed false, tallest = typical, sideways true)');
await page.locator('#diff-wrap').click();
console.log('wrap:    ', JSON.stringify(await wrapRows()), '(want pressed true, tallest > typical, sideways false)');
await page.locator('#diff').screenshot({ path: path.join(out, 'wrapped.png') });
await page.locator('#diff-wrap').click();
console.log('unwrap:  ', await page.getAttribute('#diff-wrap', 'aria-pressed'), '(want false, the default put back)');

await page.setViewportSize(view);

// --- deleted ---

const del = await open('notes/old.txt');
console.log('deleted: ', del.title, `(want DELETED)`, del.outline ? 'with Outline' : 'no Outline', '(want no Outline: a whole file has no hunks)');
console.log('          ', '@', del.at ? 'shown' : 'hidden', '(want hidden: nothing left to attach)');
await page.locator('#diff').screenshot({ path: path.join(out, 'deleted.png') });

// --- added .tsx: NEW, highlighted by the grammar built on jsx and typescript ---

const tsx = await open('src/Badge.tsx');
const tags = await page.$$eval('#diff-body .tok-tag', (els) => [...new Set(els.map((e) => e.textContent.trim()).filter(Boolean))]);
console.log('tsx:     ', tsx.title, `(want NEW), ${tsx.spans} spans`);
console.log('          ', 'tags:', tags.join(' ') || '(none)', '(want span and strong among them)');
console.log('          ', tsx.classes, '\n           (want tok-tag and tok-attr-name: without jsx under it, markup is operators)');
await page.locator('#diff').screenshot({ path: path.join(out, 'tsx.png') });

// --- renamed: where it came from, alone or above a hunk ---

const rows = () => page.$$eval('#diff-body .dl', (els) => els.map((e) => e.textContent));
const moved = await open('lib/formatting.js');
const movedRows = await rows();
console.log('renamed: ', moved.title, JSON.stringify(movedRows),
  '(want only ["renamed from lib/format.js"]: nothing else changed)');
console.log('          ', '@ title:', await page.getAttribute('#diff-mention', 'title'), '(want the new name, lib/formatting.js)');
await page.locator('#diff').screenshot({ path: path.join(out, 'renamed.png') });
await open('lib/text.js');
const edited = await rows();
console.log('          ', JSON.stringify(edited[0]), `then ${edited.length - 1} rows`,
  '(want "renamed from lib/strings.js", then the hunk)');
await page.locator('#diff').screenshot({ path: path.join(out, 'renamed-edited.png') });

await browser.close();
console.log('shots:  ', out);
await pruneShots(shotsRoot);
process.exit(0);
