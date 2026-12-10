// The prompt history: Claude Code's own `history.jsonl`, read and never
// written, held to the shape observed on 2026-11-07 (history.js says which)
// and filtered to the working copy prcoder runs in. The file's fields are not
// documented, so these pin the guards: what a line has to carry to count, and
// that nothing from `pastedContents` leaves the reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { whereIn, parseHistory, readHistory, configDir, historyFile, transcriptFile, projectSlug } from '../history.js';

const REPO = '/Users/someone/Developer/prcoder';
const SESSION = '6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b';
const OTHER = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

const line = (over = {}) => JSON.stringify({
  display: 'fix the thing', pastedContents: {}, timestamp: 1_700_000_000_000, project: REPO, sessionId: SESSION, ...over,
});

// The working copy itself, a worktree under its data/ (tools/driver.mjs makes
// one per driven pull request), and nothing else: another repository's prompts
// are another repository's business, and so are a sibling's.
test('whereIn places a project against the working copy and its data/ worktrees', () => {
  assert.equal(whereIn(REPO, [REPO]), '');
  assert.equal(whereIn(`${REPO}/`, [REPO]), '');
  assert.equal(whereIn(`${REPO}/data/wt-87`, [REPO]), 'data/wt-87');
  assert.equal(whereIn(`${REPO}/data/`, [REPO]), null, 'data/ itself is no worktree');
  assert.equal(whereIn(`${REPO}-other`, [REPO]), null, 'a sibling that shares the prefix');
  assert.equal(whereIn(`${REPO}/src`, [REPO]), null, 'a subdirectory outside data/');
  assert.equal(whereIn('/elsewhere', [REPO]), null);
  assert.equal(whereIn(undefined, [REPO]), null);
  assert.equal(whereIn(42, [REPO]), null);
  // Started through a symlink, the session records the path it was given;
  // the resolved path is a second root.
  assert.equal(whereIn('/real/prcoder', ['/link/prcoder', '/real/prcoder']), '');
});

test('parseHistory keeps the working copy\'s prompts, newest first, without the pastes', () => {
  const text = [
    line({ display: 'first', timestamp: 1 }),
    line({ display: 'elsewhere', project: '/other/repo', timestamp: 2 }),
    line({ display: 'second [Pasted text #1 +12 lines]', timestamp: 3, pastedContents: { 1: { content: 'SECRET' } } }),
    line({ display: 'in a worktree', timestamp: 4, project: `${REPO}/data/wt-87`, sessionId: OTHER }),
  ].join('\n');
  const { prompts, skipped } = parseHistory(text, [REPO]);
  assert.equal(skipped, 0);
  assert.deepEqual(prompts, [
    { at: 4, text: 'in a worktree', session: OTHER, where: 'data/wt-87', project: `${REPO}/data/wt-87` },
    { at: 3, text: 'second [Pasted text #1 +12 lines]', session: SESSION, where: '', project: REPO },
    { at: 1, text: 'first', session: SESSION, where: '', project: REPO },
  ]);
  assert.ok(!JSON.stringify(prompts).includes('SECRET'));
});

// Anyone can edit the file, and a Claude Code that changes its fields must
// leave a tab with nothing in it rather than one that throws.
test('a line that is not a prompt in the shape observed is skipped, not trusted', () => {
  const text = [
    'not json',
    JSON.stringify({ display: 'no time', project: REPO }),
    JSON.stringify({ display: 42, timestamp: 1, project: REPO }),
    JSON.stringify({ display: '   ', timestamp: 1, project: REPO }),
    JSON.stringify(null),
    JSON.stringify('a string'),
    '',
    line({ display: 'kept', timestamp: 9 }),
  ].join('\n');
  const { prompts, skipped } = parseHistory(text, [REPO]);
  assert.equal(skipped, 6);
  assert.deepEqual(prompts.map((p) => p.text), ['kept']);
});

// The session id names a file to open, so only a UUID is one; anything else
// is a prompt with no session rather than a path.
test('a session id that is not a UUID is no session, and never a file name', () => {
  const text = [
    line({ sessionId: '../../etc/passwd', timestamp: 1 }),
    line({ sessionId: 7, timestamp: 2 }),
    line({ timestamp: 3, sessionId: SESSION.toUpperCase() }),
  ].join('\n');
  const { prompts } = parseHistory(text, [REPO]);
  assert.deepEqual(prompts.map((p) => p.session), [SESSION, null, null]);
});

test('parseHistory stops at the limit, keeping the newest', () => {
  const text = Array.from({ length: 5 }, (_, i) => line({ display: `p${i}`, timestamp: i })).join('\n');
  assert.deepEqual(parseHistory(text, [REPO], { limit: 2 }).prompts.map((p) => p.text), ['p4', 'p3']);
});

test('the files are where Claude Code keeps them, under the directory it honours', () => {
  assert.equal(configDir({ CLAUDE_CONFIG_DIR: '/cfg' }), '/cfg');
  assert.equal(configDir({ CLAUDE_CONFIG_DIR: '' }), path.join(os.homedir(), '.claude'));
  assert.equal(configDir({}), path.join(os.homedir(), '.claude'));
  assert.equal(historyFile('/cfg'), '/cfg/history.jsonl');
  // Verified against this repo's own directory on 2026-11-07.
  assert.equal(projectSlug('/Users/gaurav/Developer/prcoder'), '-Users-gaurav-Developer-prcoder');
  assert.equal(projectSlug('/a/b.c_d e'), '-a-b-c-d-e');
  assert.equal(transcriptFile('/cfg', '/Users/x/repo', SESSION), `/cfg/projects/-Users-x-repo/${SESSION}.jsonl`);
});

const scratch = () => fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-history-'));

test('readHistory reads the file for this working copy and titles the sessions that have one', async () => {
  const cfg = await scratch();
  const repo = await scratch();
  const env = { CLAUDE_CONFIG_DIR: cfg };
  await fs.writeFile(historyFile(cfg), [
    line({ display: 'untitled session', timestamp: 1, project: repo, sessionId: OTHER }),
    line({ display: 'titled session', timestamp: 2, project: repo }),
    line({ display: 'elsewhere', timestamp: 3, project: '/other' }),
  ].join('\n') + '\n');
  const transcript = transcriptFile(cfg, repo, SESSION);
  await fs.mkdir(path.dirname(transcript), { recursive: true });
  await fs.writeFile(transcript, [
    JSON.stringify({ type: 'user', message: { content: 'titled session' } }),
    JSON.stringify({ type: 'ai-title', aiTitle: 'a first title, since replaced', sessionId: SESSION }),
    JSON.stringify({ type: 'ai-title', aiTitle: '  Title the agent gave  ', sessionId: SESSION }),
    JSON.stringify({ type: 'ai-title', aiTitle: '   ' }),
  ].join('\n') + '\n');
  // OTHER's transcript has no title line at all.
  await fs.writeFile(transcriptFile(cfg, repo, OTHER), JSON.stringify({ type: 'user' }) + '\n');

  const h = await readHistory(repo, { env, now: 99 });
  assert.deepEqual(h.prompts, [
    { at: 2, text: 'titled session', session: SESSION, where: '' },
    { at: 1, text: 'untitled session', session: OTHER, where: '' },
  ]);
  assert.deepEqual(h.sessions, { [SESSION]: { title: 'Title the agent gave' } });
  assert.deepEqual([h.skipped, h.read, h.file], [0, 99, historyFile(cfg)]);

  // A title given since is seen on the next read, which reads on from where
  // the last stopped.
  await fs.appendFile(transcriptFile(cfg, repo, OTHER), JSON.stringify({ type: 'ai-title', aiTitle: 'Named now' }) + '\n');
  assert.equal((await readHistory(repo, { env })).sessions[OTHER].title, 'Named now');
});

// Claude Code writes the title line again and again over a session, and
// changes it partway (history.js says what was seen), so the last one counts.
// A line caught half written is read again whole; a transcript that shrank was
// replaced, and is read from the start.
test('a session\'s title is its last title line, read on from where the last read stopped', async () => {
  const cfg = await scratch();
  const repo = await scratch();
  const env = { CLAUDE_CONFIG_DIR: cfg };
  await fs.writeFile(historyFile(cfg), line({ project: repo }) + '\n');
  const file = transcriptFile(cfg, repo, SESSION);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const title = (aiTitle) => JSON.stringify({ type: 'ai-title', aiTitle, sessionId: SESSION });
  const titleNow = async () => (await readHistory(repo, { env })).sessions[SESSION]?.title;
  // Past a read's 1 MB chunk, so a line runs across two of them.
  const filler = JSON.stringify({ type: 'assistant', text: 'x'.repeat(1.5 * 2 ** 20) });
  await fs.writeFile(file, [title('First'), filler, title('Second')].join('\n') + '\n');
  assert.equal(await titleNow(), 'Second');
  const half = title('Third');
  await fs.appendFile(file, half.slice(0, 20));
  assert.equal(await titleNow(), 'Second', 'a line not yet ended is not read');
  await fs.appendFile(file, half.slice(20) + '\n' + filler + '\n');
  assert.equal(await titleNow(), 'Third', 'and is read whole once it has');
  await fs.writeFile(file, title('Replaced') + '\n');
  assert.equal(await titleNow(), 'Replaced');
});

// The page reads every five seconds while its column is open, and the listing
// can name dozens of sessions, so a transcript that has not grown is only
// stat'd: made unreadable at the same size, it still answers with the title
// held. One that has grown is opened again.
test('a transcript the same size as at the last read is not opened again', async () => {
  const cfg = await scratch();
  const repo = await scratch();
  const env = { CLAUDE_CONFIG_DIR: cfg };
  await fs.writeFile(historyFile(cfg), line({ project: repo }) + '\n');
  const file = transcriptFile(cfg, repo, SESSION);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const title = (aiTitle) => JSON.stringify({ type: 'ai-title', aiTitle, sessionId: SESSION }) + '\n';
  const titleNow = async () => (await readHistory(repo, { env })).sessions[SESSION]?.title;
  await fs.writeFile(file, title('Held'));
  assert.equal(await titleNow(), 'Held');
  await fs.chmod(file, 0o000);
  try {
    assert.equal(await titleNow(), 'Held', 'unchanged in size: stat\'d, not opened');
  } finally {
    await fs.chmod(file, 0o644);
  }
  await fs.appendFile(file, title('Grown'));
  assert.equal(await titleNow(), 'Grown', 'grown: read on from where it stopped');
});

// A fresh install, or CLAUDE_CODE_SKIP_PROMPT_HISTORY in the shell claude
// runs from, has no file; that is an empty tab, not a broken one. A
// transcript that is missing -- pruned by cleanupPeriodDays -- is a session
// with no title.
test('no history file is an empty history, and no transcript is no title', async () => {
  const cfg = await scratch();
  const repo = await scratch();
  const env = { CLAUDE_CONFIG_DIR: cfg };
  assert.deepEqual((await readHistory(repo, { env, now: 5 })).prompts, []);
  await fs.writeFile(historyFile(cfg), line({ project: repo }) + '\n');
  const h = await readHistory(repo, { env });
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(h.sessions, {});
});

// A session started through a symlink to the working copy records the link's
// path, and one started in the resolved directory the real one; both are this
// working copy's.
test('readHistory counts the working copy under its resolved path as well', async () => {
  const cfg = await scratch();
  const real = await fs.realpath(await scratch());
  const link = path.join(await scratch(), 'link');
  await fs.symlink(real, link);
  await fs.writeFile(historyFile(cfg), [
    line({ display: 'via link', timestamp: 1, project: link }),
    line({ display: 'via real', timestamp: 2, project: real }),
  ].join('\n') + '\n');
  const h = await readHistory(link, { env: { CLAUDE_CONFIG_DIR: cfg } });
  assert.deepEqual(h.prompts.map((p) => p.text), ['via real', 'via link']);
});

// The file is parsed again only when it has changed, so a prompt appended
// since is in the next read and an unchanged file is not read at all.
test('readHistory reads the file again only once it has changed', async () => {
  const cfg = await scratch();
  const repo = await scratch();
  const env = { CLAUDE_CONFIG_DIR: cfg };
  const file = historyFile(cfg);
  await fs.writeFile(file, line({ display: 'one', timestamp: 1, project: repo }) + '\n');
  assert.deepEqual((await readHistory(repo, { env })).prompts.map((p) => p.text), ['one']);
  // Unreadable but unchanged in size and mtime: the parse held is answered.
  const { mtime } = await fs.stat(file);
  await fs.chmod(file, 0o000);
  try {
    assert.deepEqual((await readHistory(repo, { env })).prompts.map((p) => p.text), ['one']);
  } finally {
    await fs.chmod(file, 0o644);
  }
  await fs.appendFile(file, line({ display: 'two', timestamp: 2, project: repo }) + '\n');
  await fs.utimes(file, mtime, new Date(mtime.getTime() + 1000));
  assert.deepEqual((await readHistory(repo, { env })).prompts.map((p) => p.text), ['two', 'one']);
});

// What the page hands back to be told "unchanged": the same for as long as
// neither the prompts nor a title has moved, and different once either has.
test('a listing\'s version moves with a new prompt and with a new title, and not otherwise', async () => {
  const cfg = await scratch();
  const repo = await scratch();
  const env = { CLAUDE_CONFIG_DIR: cfg };
  const file = historyFile(cfg);
  assert.match((await readHistory(repo, { env })).version, /^[0-9a-f]{16}$/, 'no file has one too');
  await fs.writeFile(file, line({ display: 'one', timestamp: 1, project: repo }) + '\n');
  const first = (await readHistory(repo, { env })).version;
  assert.match(first, /^[0-9a-f]{16}$/);
  assert.equal((await readHistory(repo, { env, now: 99 })).version, first, 'a later read of the same file');
  const transcript = transcriptFile(cfg, repo, SESSION);
  await fs.mkdir(path.dirname(transcript), { recursive: true });
  await fs.writeFile(transcript, JSON.stringify({ type: 'ai-title', aiTitle: 'Named' }) + '\n');
  const titled = (await readHistory(repo, { env })).version;
  assert.notEqual(titled, first, 'a title landed');
  const { mtime } = await fs.stat(file);
  await fs.appendFile(file, line({ display: 'two', timestamp: 2, project: repo }) + '\n');
  await fs.utimes(file, mtime, new Date(mtime.getTime() + 1000));
  assert.notEqual((await readHistory(repo, { env })).version, titled, 'a prompt landed');
});
