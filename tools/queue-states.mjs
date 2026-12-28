#!/usr/bin/env node
// A driver for the states on the queue's tags (docs/Panes.md, Queue), against
// the real server and real GitHub -- the half test/browser/suite.js mocks.
//
// Why it exists: the mocked suite passed while this repository's own tags
// stayed plain on a first load, because its fixture names the repository in
// the first status and the real server, on a branch with no pull request,
// draws the list before it does. Only a run against the real thing showed it.
//
// Read-only on GitHub: the one route it exercises asks about issues and pull
// requests and writes nothing. The queue is a file under data/ named with
// PRCODER_QUEUE, so the working copy's own `.prcoder/queue.json` is neither
// read nor written. Run from any branch; nothing is checked out.
//
// What it refers to is this repository's own history, chosen for states that
// do not change: a merged pull request, one closed while a draft, issues
// closed as completed and as not planned, and a number GitHub has none of.
// Those are checked. An open issue, an open pull request and another
// repository's are printed, not checked, since any of them may move on.
// Thirty more items, about this repository's first thirty numbers, run the
// list past the pane, to see that the first read leaves out the tags below
// the fold and a scroll asks about them. It then sits on the Issues tab for
// 70 s, to see a status poll go by with no read of the states, and goes back
// to Local, where everything is settled or fresh and nothing is asked: a run
// takes a minute and a half.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { openShots, pruneShots } from './shots.mjs';
import { repo, free, serverEnv, killOnExit, openPage, launchBrowser } from './driver.mjs';

const shotsRoot = path.join(repo, 'data', 'shots');
const label = process.argv[2] ?? 'queue-states';
const port = Number(process.env.PRCODER_PORT) || 17497;
await free(port);
const shots = await openShots(shotsRoot, label);

const HOME = 'gaurav/prcoder';
const link = (n, kind, where = HOME) => `https://github.com/${where}/${kind === 'pull' ? 'pull' : 'issues'}/${n}`;
const item = (text, issue, o = {}) => ({ text, done: false, deleted: false, issue, ...o });
// [text, link, what its tag must read, class and tooltip] -- null where the
// state is GitHub's to change, and only printed.
const LOCAL = [
  ['a merged pull request', link(60, 'pull'), ['PR #60 · merged', 'done', 'merged']],
  ['closed while a draft', link(82, 'pull'), ['PR #82 · closed', 'closed', 'closed without merging']],
  ['an issue closed as completed', link(188, 'issue'), ['#188 · closed', 'done', 'closed as completed']],
  ['an issue closed as not planned', link(71, 'issue'), ['#71 · closed', 'closed', 'closed as not planned']],
  ['no such number', link(999999, 'issue'), ['#999999', '', 'not found on GitHub']],
  ['an open issue, when this was written', link(16, 'issue'), null],
  ['a draft pull request, when this was written', link(231, 'pull'), null],
  ['another repository', link(1, 'issue', 'cli/cli'), null],
  ['no reference at all', null, null],
];
const queueFile = path.join(repo, 'data', 'queue-states-queue.json');
const FILLER = Array.from({ length: 30 }, (_, i) => item(`below the fold, #${i + 1}`, link(i + 1, 'issue')));
await fs.writeFile(queueFile, JSON.stringify({ version: 1, items: [
  ...LOCAL.map(([text, url]) => item(text, url)),
  ...FILLER,
  item('ticked, about a closed issue', link(91, 'issue'), { done: true, doneAt: Date.now() }),
] }, null, 2));

const logPath = path.join(repo, 'data', 'queue-states-server.log');
const log = await fs.open(logPath, 'w');
const server = spawn('node', [path.join(repo, 'server.js')], {
  cwd: repo,
  env: serverEnv(port, { PRCODER_VERBOSE: '2', PRCODER_QUEUE: queueFile }),
  stdio: ['ignore', log.fd, log.fd],
});
killOnExit(server);

const browser = await launchBrowser();
const page = await openPage(browser, port);
const lines = async (what) => (await fs.readFile(logPath, 'utf8')).split('\n').filter((l) => l.includes(what)).length;
// What each read of the states asked about, as the page sent it.
const asked = [];
page.on('request', (r) => { if (r.url().endsWith('/api/queue/states')) asked.push(r.postDataJSON()); });
const asks = () => asked.length;
const askedAbout = (key) => asked.some((a) => a.keys.includes(key));
const tags = () => page.$$eval('#queue-body .item', (rows) => rows.map((r) => {
  const a = r.querySelector('.tag');
  return [a?.textContent ?? null, ['open', 'draft', 'done', 'closed'].filter((c) => a?.classList.contains(c)).join(' '), a?.title ?? ''];
}));
const show = (rows) => rows.map(([text, cls, title]) => `  ${String(text).padEnd(26)} ${cls.padEnd(8)} ${title}`).join('\n');
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

await page.waitForSelector('#queue-body .item .tag.done', { timeout: 30_000 });
await page.waitForTimeout(1000);
const last = `${HOME}#30`;
check(asks() > 0 && !askedAbout(last), `the first reads leave out the tags below the fold (${asked.flatMap((a) => a.keys).length} asked of ${LOCAL.length - 1 + FILLER.length})`);
await page.locator('#queue-list').evaluate((l) => { l.scrollTop = l.scrollHeight; });
await page.waitForFunction(() => document.querySelector('#queue-body .item:last-child .tag[title]'), null, { timeout: 30_000 });
check(askedAbout(last), 'and a scroll to them asks');
// The jump to the bottom passed over the rows between, which are asked about
// only once they are on screen: bring them up, then go back to the top.
await page.locator('#queue-body .item').nth(LOCAL.length - 1).scrollIntoViewIfNeeded();
await page.waitForTimeout(1500);
await page.locator('#queue-list').evaluate((l) => { l.scrollTop = 0; });
await page.waitForTimeout(500);
const local = (await tags()).slice(0, LOCAL.length);
console.log(`Local:\n${show(local)}`);
LOCAL.forEach(([text, , want], n) => {
  if (want) check(JSON.stringify(local[n]) === JSON.stringify(want), `${text}: ${want[0]}`);
});
await page.locator('#queue').screenshot({ path: path.join(shots, 'local.png') });

const beforeDone = asks();
await page.locator('#queue-body .tab', { hasText: 'Completed' }).click();
await page.waitForSelector('#queue-body .item .tag[title]', { timeout: 30_000 });
const done = await tags();
console.log(`Completed:\n${show(done)}`);
check(JSON.stringify(done[0]) === JSON.stringify(['#91 · closed', 'done', 'closed as completed']), 'a ticked item\'s tag says its state too');
await page.locator('#queue').screenshot({ path: path.join(shots, 'completed.png') });
check(asks() === beforeDone + 1 && asked.at(-1).tab === 'done', 'one more read, for Completed');

await page.locator('#queue-body .tab', { hasText: 'Issues' }).click();
const [polls, before] = [await lines('GET /api/status'), asks()];
await page.waitForTimeout(70_000);
check(await lines('GET /api/status') > polls, 'a status poll went by on the Issues tab');
check(asks() === before, 'and no read of the states with it');

await page.locator('#queue-body .tab', { hasText: 'Local' }).click();
await page.waitForFunction(() => document.querySelector('#queue-body .item .tag.done'));
await page.waitForTimeout(3000);
check(asks() === before, 'back on Local, nothing is asked: what is merged or closed stays so, and what is open is fresh for ten minutes');

// What each read asked about: the visible-only rule, for a reader to see.
// An open issue of this repository is usually not among them, because the
// Issues listing the page reads a few seconds in has already said so.
console.log('asked:', asked.map((a) => `${a.tab}: ${a.keys.join(' ')}`).join('\n       '));
await browser.close();
console.log('shots:  ', shots);
await pruneShots(shotsRoot);
process.exit(failed ? 1 : 0);
