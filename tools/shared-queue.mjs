#!/usr/bin/env node
// A driver for the one queue the prcoders of a repository share (docs/Worktrees.md,
// "One queue"): two real servers, one in a repository's main working copy and
// one in a worktree `--worktree` made, each with a real page open. The unit
// tests have every case of the merge and the browser suite mocks the server, so
// this is what checks the two ends agree, over a list neither page has whole.
//
//   node tools/shared-queue.mjs
//
// Every check is printed as ok or WRONG, and any WRONG exits 1. The repository
// is a throwaway under data/, its worktrees too, and `gh` is a stub that knows
// of no pull request, so it reaches neither GitHub nor a real queue. It takes
// under half a minute.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { repo, free, serverEnv, killOnExit, openPage, launchBrowser } from './driver.mjs';
import { openShots } from './shots.mjs';

const PORTS = [17501, 17502];
for (const p of PORTS) await free(p);
const shots = await openShots(path.join(repo, 'data', 'shots'), process.argv[2] ?? 'shared-queue');
const dir = path.join(repo, 'data', 'shared-queue');
fs.rmSync(dir, { recursive: true, force: true });
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const main = path.join(dir, 'main');
const bin = path.join(dir, 'bin');
for (const d of [path.join(main, '.prcoder'), bin]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"o/r","defaultBranchRef":{"name":"main"},"parent":null}';;
  *) echo '[]';;
esac
`, { mode: 0o755 });

// A git hook's GIT_DIR would aim all of this at the clone it runs in.
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@prcoder.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: main, env: clean }).toString();
git('init', '-q', '-b', 'main');
git('commit', '-q', '--allow-empty', '-m', 'x');

let wrong = 0;
const same = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) wrong++;
  console.log(`${ok ? 'ok   ' : 'WRONG'}  ${what}${ok ? '' : `\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`}`);
};

async function start(port, ...args) {
  // PRCODER_QUEUE unset: the repository's own queue is what this is about.
  const { PRCODER_QUEUE: _, ...env } = serverEnv(port, {
    PATH: `${bin}${path.delimiter}${clean.PATH}`, PRCODER_WORKTREES: path.join(dir, 'worktrees'), PRCODER_NO_HISTORY: '1',
  }, main);
  const p = spawn(process.execPath, [path.join(repo, 'server.js'), ...args], {
    cwd: main, env: Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_'))), stdio: ['ignore', 'pipe', 'pipe'] });
  killOnExit(p);
  p.out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { p.out += d; });
  p.exited = once(p, 'exit');
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://localhost:${port}/api/whoami`).then((r) => r.ok, () => false)) return p;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no prcoder on port ${port}:\n${p.out}`);
}
const queueFile = path.join(main, '.git', 'prcoder', 'queue.json');
const onDisk = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).items.map((i) => [i.text, i.done, i.from]);
const rows = (page) => page.$$eval('#queue-body .item', (ls) => ls.map((l) => {
  const from = l.querySelector('.tag.from')?.textContent;
  return l.querySelector('.text').textContent + (from ? ` [${from}]` : '');
}));
const row = (page, text) => page.locator('#queue-body .item', { hasText: text });
const saved = (page) => page.waitForResponse((r) => r.url().endsWith('/api/queue') && r.request().method() === 'PUT');
const add = async (page, text) => {
  await page.locator('#queue-input').fill(text);
  await Promise.all([saved(page), page.locator('#queue-input').press('Enter')]);
};
const refresh = (page) => Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/status')), page.locator('#pr-refresh').click()])
  .then(() => page.waitForTimeout(300));
const open = async (port) => {
  const page = await openPage(browser, port);
  await page.locator('#queue-body .item').first().waitFor();
  await refresh(page);
  return page;
};

// A queue from before it was shared, in the working copy's own place.
fs.writeFileSync(path.join(main, '.prcoder', 'queue.json'), JSON.stringify({ version: 1, items: [{ text: 'first' }, { text: 'second' }] }));
const browser = await launchBrowser();
try {
  let home = await start(PORTS[0]);
  const a = await open(PORTS[0]);
  same('the working copy\'s old queue is on the page', await rows(a), ['first', 'second']);
  same('and the terminal says where it went', /this working copy's 2 items are now in the repository's queue/.test(home.out), true);

  const topic = await start(PORTS[1], '--worktree', 'topic');
  const b = await open(PORTS[1]);
  same('a prcoder in a worktree has the same list', await rows(b), ['first', 'second']);

  // `a` is part way through an edit, and polls nothing in: it saves a list
  // from before everything `b` does here.
  await row(a, 'second').locator('.text').click();
  await a.keyboard.press('End');
  await a.keyboard.type(', reworded');
  await add(b, 'from topic');
  await Promise.all([saved(b), row(b, 'first').locator('input[type=checkbox]').click()]);
  await Promise.all([saved(a), a.locator('#queue-input').focus()]);
  await a.waitForTimeout(300);
  same('an edit saved from an older list keeps what the worktree did', await rows(a), ['second, reworded', 'from topic [topic]']);
  same('and so does the file', onDisk(), [['first', true, null], ['second, reworded', false, null], ['from topic', false, 'topic']]);
  await refresh(b);
  same('which the worktree\'s page then shows', await rows(b), ['second, reworded', 'from topic']);
  await a.locator('#queue').screenshot({ path: path.join(shots, 'main.png') });

  await b.locator('#menu summary').click();
  await b.locator('#menu-quit').click();
  await b.waitForSelector('#leave:modal');
  same('the quit says nothing of the queue', /queue item/.test(await b.locator('#leave').textContent()), false);
  await b.locator('#leave button', { hasText: 'Quit and remove' }).click();
  await b.waitForSelector('#dead:modal');
  await topic.exited;
  same('the worktree is gone', git('worktree', 'list').trim().split('\n').length, 1);
  await refresh(a);
  same('and its item is not', await rows(a), ['second, reworded', 'from topic [topic]']);

  // A tab left open while its prcoder is replaced, and the list is changed.
  // SIGKILL, as a crash: any other way out tells the tab, which then locks.
  home.kill('SIGKILL');
  await home.exited;
  const file = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  file.items.push({ text: 'by hand' });
  fs.writeFileSync(queueFile, JSON.stringify(file));
  home = await start(PORTS[0]);
  await add(a, 'from the old tab');
  same('a tab that outlived its prcoder adds to the list as it is now',
    onDisk().map(([t]) => t), ['first', 'second, reworded', 'from topic', 'by hand', 'from the old tab']);
  // A slip in an edit by hand: the pages keep their list, and nothing is saved
  // over the file until it is mended.
  const mended = fs.readFileSync(queueFile, 'utf8');
  fs.writeFileSync(queueFile, mended.replace('{', ''));
  const before = await rows(a);
  await refresh(a);
  same('a queue file broken by hand leaves the list on the page', await rows(a), before);
  await add(a, 'not saved');
  await a.waitForSelector('#toast.bad');
  same('refuses a save, saying which file', (await a.locator('#toast').textContent()).includes(queueFile), true);
  same('and is left alone', fs.readFileSync(queueFile, 'utf8'), mended.replace('{', ''));
  fs.writeFileSync(queueFile, mended);
  await refresh(a);
  same('mended, it is the list again', await rows(a), before);
} finally {
  await browser.close();
}
console.log(wrong ? `${wrong} WRONG` : 'all ok', ` screenshots in ${path.relative(repo, shots)}`);
process.exit(wrong ? 1 : 0);
