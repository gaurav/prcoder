// The routes, over real HTTP. Everything that listens in server.js is behind
// `import.meta.main`, so importing it starts nothing and this can listen on a
// free port in-process -- no spawn, no port to pin, no server left running.
// No `claude` either: a PTY is spawned only by a /pty websocket, and the
// one opened here is refused before the spawn.
//
// Only the routes that need no `gh`. `ready()` never runs without the main
// guard, so `pr` and `info` stay null and the handlers that shell out would be
// testing this machine's GitHub auth rather than prcoder. Those are the curls
// in .claude/skills/run-prcoder, run by hand against a real PR.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { server, sessionArgs, startedWith, missingVendor, keepPr, issueMove, pullMove, pickerMove, switchTarget, queuedRun, milestoneView, forgetMilestoneViews } from '../server.js';
import { ghCalls, unix } from './stub-gh.js';
import { grammars } from '../public/diff.js';
import { VERSION } from '../cli.js';

let base;
before(() => new Promise((res) => server.listen(0, '127.0.0.1', () => {
  base = `http://127.0.0.1:${server.address().port}`;
  res();
})));
// Without this `node --test` never exits.
after(() => new Promise((res) => server.close(res)));

// What a second prcoder asks the holder of its port. Answering from cache is
// the contract: a probe that waited on gh would time out and the busy-port note
// would name the wrong thing.
// History's two switches are cleared first: either one exported in
// the shell that runs the suite (CLAUDE_CODE_SKIP_PROMPT_HISTORY is Claude
// Code's documented privacy switch) would answer `history: false`.
test('/api/whoami answers from cache, before any poll has run', async () => {
  const env = { ...process.env };
  delete process.env.PRCODER_NO_HISTORY;
  delete process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY;
  try {
    const res = await fetch(`${base}/api/whoami`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.deepEqual(await res.json(), {
      prcoder: true, version: VERSION, repo: process.cwd(), top: process.cwd(), branch: null, pr: null, nameWithOwner: null,
      started: { model: '', effort: '' }, history: true, tabs: 0,
    });
    process.env.PRCODER_NO_HISTORY = '1';
    assert.equal((await (await fetch(`${base}/api/whoami`)).json()).history, false, 'PRCODER_NO_HISTORY turns the tab off');
  } finally {
    for (const k of ['PRCODER_NO_HISTORY', 'CLAUDE_CODE_SKIP_PROMPT_HISTORY']) {
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    }
  }
});

// The one route that reads outside the repo: Claude Code's own history file,
// under the directory it honours, filtered to this working copy. With the tab
// off it says so rather than answering nothing, and whoami says so with it.
test('/api/history reads Claude Code\'s file for this working copy, and says when the tab is off', async () => {
  const cfg = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-api-history-'));
  const line = (display, timestamp, project = process.cwd()) =>
    JSON.stringify({ display, pastedContents: {}, timestamp, project, sessionId: '6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b' });
  await fs.writeFile(path.join(cfg, 'history.jsonl'), [line('one', 1), line('elsewhere', 2, '/elsewhere'), line('two', 3)].join('\n') + '\n');
  const post = async (body) => (await fetch(`${base}/api/history`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  const env = { ...process.env };
  process.env.CLAUDE_CONFIG_DIR = cfg;
  delete process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY;
  delete process.env.PRCODER_NO_HISTORY;
  try {
    const h = await post({});
    assert.equal(h.enabled, true);
    assert.deepEqual(h.prompts.map((p) => p.text), ['two', 'one']);
    assert.deepEqual(h.prompts[0], { at: 3, text: 'two', session: '6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b', where: '' });
    assert.deepEqual(h.sessions, {});
    assert.deepEqual((await post({ limit: 1 })).prompts.map((p) => p.text), ['two']);
    // A limit that is not a count is the default, not an error.
    assert.equal((await post({ limit: 'all' })).prompts.length, 2);
    assert.equal((await post({ limit: -4 })).prompts.length, 2);
    // The version held is still the one: no prompts come back. One that is
    // not, or not a string, gets the whole listing.
    assert.deepEqual(Object.keys(await post({ have: h.version })).sort(), ['enabled', 'read', 'unchanged', 'version']);
    assert.equal((await post({ have: h.version })).unchanged, true);
    assert.equal((await post({ have: 'stale' })).prompts.length, 2);
    assert.equal((await post({ have: 7 })).prompts.length, 2);
    // Claude Code's own switch off: the child writes nothing, so the tab is hidden.
    process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY = '1';
    assert.deepEqual(await post({}), { enabled: false });
    assert.equal((await (await fetch(`${base}/api/whoami`)).json()).history, false);
  } finally {
    process.env.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
    if (env.CLAUDE_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    for (const k of ['PRCODER_NO_HISTORY', 'CLAUDE_CODE_SKIP_PROMPT_HISTORY']) {
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    }
  }
});

test('a handler that throws is a 500 with the message, not a dead process', async () => {
  const res = await fetch(`${base}/api/diff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'files.js' }),
  });
  assert.equal(res.status, 500);
  // The sentence every route says off a branch with no PR; the skill quotes it.
  assert.deepEqual(await res.json(), { error: 'no pull request for this branch' });
});

test('an unknown route is a 404, and the method is part of the key', async () => {
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  assert.equal(await (await fetch(`${base}/api/nope`)).text(), 'no such route');
  // GET /api/queue exists; DELETE is a different key entirely.
  assert.equal((await fetch(`${base}/api/queue`, { method: 'DELETE' })).status, 404);
});

test('static files come from public/, and a miss is a 404', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html');
  assert.match(await res.text(), /<main/);
  assert.equal((await fetch(`${base}/nothing.js`)).status, 404);
});

// The page holds the PTY socket, so it is the one worth a policy: a frame is
// the hole the origin check does not close (docs/Security.md), and script-src
// is what a future escape in the description renderer would run into.
test('the page is served with a CSP that forbids framing and foreign script', async () => {
  const csp = (await fetch(`${base}/`)).headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'/);
});

// The vendor map is hand-written paths into node_modules, so it breaks silently
// on an xterm upgrade -- and a 404 here is a blank page with a module error in
// a console prcoder never shows. The server derives *which* grammars from the
// page's own `grammars`, so the two cannot disagree about that; what is still
// worth fetching is whether the file each one names is really there, which a
// prismjs upgrade is what changes.
test('the vendored xterm and Prism files are where the map says', async () => {
  // A derived list that came back empty would pass the loop below without
  // fetching anything, so it is checked for being a list of grammars first.
  assert.ok(grammars.length > 5 && grammars.includes('tsx'), grammars.join(', '));
  for (const p of ['/vendor/xterm.mjs', '/vendor/xterm.css',
                   '/vendor/addon-fit.mjs', '/vendor/addon-web-links.mjs',
                   '/vendor/prism.js', ...grammars.map((l) => `/vendor/prism/${l}.js`)]) {
    assert.equal((await fetch(base + p)).status, 200, p);
  }
});

// A page on the web cannot read this server's answers, but every mutating route
// takes effect on the way out -- and the /pty socket is not covered by the
// same-origin policy at all. An origin that is not ours is refused; one that is
// absent is not a browser, which is what keeps curl and the drivers working.
test('a request from another origin is refused before it reaches a handler', async () => {
  const res = await fetch(`${base}/api/diff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.test' },
    body: JSON.stringify({ path: 'files.js' }),
  });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'cross-origin request refused' });
});

test('our own origin is not refused, and neither is a request without one', async () => {
  const post = (headers) => fetch(`${base}/api/diff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ path: 'files.js' }),
  });
  // 500 is the no-PR error every route gives here: past the guard, into the handler.
  assert.equal((await post({ origin: base })).status, 500);
  assert.equal((await post({})).status, 500);
});

// DNS rebinding: attacker.test resolves to 127.0.0.1 once its page has loaded,
// so Origin and Host agree -- and a same-origin GET sends no Origin at all. The
// Host name is what gives it away. fetch will not set Host, so this goes by hand.
test('a request naming a host that is not loopback is refused, origin or none', async () => {
  const { port } = server.address();
  const get = (headers) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/whoami', headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  const rebound = `attacker.test:${port}`;
  assert.equal(await get({ host: rebound }), 403);
  assert.equal(await get({ host: rebound, origin: `http://${rebound}` }), 403);
  for (const name of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(await get({ host: `${name}:${port}` }), 200, name);
  }
});

test('a malformed origin is refused rather than parsed into a pass', async () => {
  const res = await fetch(`${base}/api/diff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'not a url' },
    body: JSON.stringify({ path: 'files.js' }),
  });
  assert.equal(res.status, 403);
});

// The payload shape is part of this route's contract, and it has changed:
// a bare array, `{items, branch}`, `{items}`, and now `{items, base}`. A client that
// missed a change used to send something the route then indexed into, and the
// TypeError told nobody what to send. None of these reaches a store write, so
// the queue on disk is untouched either way.
test('a queue write of the wrong shape says so, rather than throwing from inside', async () => {
  const put = async (body) => {
    const res = await fetch(`${base}/api/queue`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return [res.status, (await res.json()).error];
  };
  const want = 'the queue must be sent as {items, base}, where base is the list as it was before the change; if this is a tab, reload it';
  // Every old wire format, any of which somebody may still have open. The last
  // one's list, taken as the whole queue, would delete what it had not heard of.
  assert.deepEqual(await put([]), [500, want]);
  assert.deepEqual(await put([{ text: 'a task' }]), [500, want]);
  assert.deepEqual(await put({ branch: 'work' }), [500, want]);
  assert.deepEqual(await put({ items: [] }), [500, want]);
  assert.deepEqual(await put({ items: 'not an array', branch: 'work' }), [500, want]);
});

// The branch goes into git, so it has to be one origin has (or the one checked
// out). Both refusals come before the gh lookup the walk itself needs.
test('what a branch is built on is asked only of a branch origin has', async () => {
  const ask = async (body) => {
    const res = await fetch(`${base}/api/below`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return [res.status, (await res.json()).error];
  };
  assert.deepEqual(await ask({}), [500, 'no branch']);
  assert.deepEqual(await ask({ branch: 42 }), [500, 'no branch']);
  assert.deepEqual(await ask({ branch: '--upload-pack=x' }), [500, 'origin has no branch --upload-pack=x']);
  assert.deepEqual(await ask({ branch: 'no-such-branch-anywhere' }), [500, 'origin has no branch no-such-branch-anywhere']);
});

// The exit panel's "Start coding agent" sends its settings as the /pty
// query, and they become part of a spawn's argv -- so only names and levels get
// through, and a model that is really a flag is refused rather than handed to
// claude.
test('session settings become claude flags, and nothing else does', () => {
  const args = (q) => sessionArgs(new URLSearchParams(q));
  assert.deepEqual(args(''), []);
  assert.deepEqual(args('model=&effort='), []);
  assert.deepEqual(args('model=opus&effort=high&continue=on'),
    ['--continue', '--model', 'opus', '--effort', 'high']);
  assert.deepEqual(args('model=claude-opus-5-5[1m]'), ['--model', 'claude-opus-5-5[1m]']);
  assert.deepEqual(args('model=claude-sonnet-4-5@20250929'), ['--model', 'claude-sonnet-4-5@20250929']);
  assert.deepEqual(args('model=arn:aws:bedrock:us-east-1:1:application-inference-profile/x'),
    ['--model', 'arn:aws:bedrock:us-east-1:1:application-inference-profile/x']);
  assert.equal(args('model=--dangerously-skip-permissions'), null);
  assert.equal(args('model=opus --verbose'), null);
  assert.equal(args('effort=extreme'), null);
});

// Pinned so that changing it is a decision (2026-10-01): a blank field sends
// nothing, so whatever -- gave stays in the argv. Blanking both fields is not
// a way back to the agent's own default when prcoder's command line named one.
test('blank settings keep the command line\'s model and effort, and chosen ones win', () => {
  const base = ['--model', 'opus', '--effort', 'high'];
  const args = (q) => sessionArgs(new URLSearchParams(q), base);
  assert.deepEqual(args('model=&effort='), base);
  assert.deepEqual(args('model=haiku'), [...base, '--model', 'haiku']);
  assert.equal(args('effort=extreme'), null);
});

// The exit bar is filled with the command line's settings, so an untouched
// restart sends them back -- and the command line takes names the allowlist
// refuses. Sending back what -- gave must start the agent, not close the socket.
test('settings the command line already gave are kept, not checked', () => {
  const base = ['--model', 'my model', '--effort', 'extreme'];
  const args = (q) => sessionArgs(new URLSearchParams(q), base);
  assert.deepEqual(args('model=my+model&effort=extreme'), base);
  assert.deepEqual(args('model=my+model&effort=low'), [...base, '--effort', 'low']);
  assert.equal(args('model=other+model'), null);
});

// What the exit bar is filled with: the last of each, as claude reads them.
test('startedWith reads the model and effort from the agent\'s arguments', () => {
  assert.deepEqual(startedWith([]), { model: '', effort: '' });
  assert.deepEqual(startedWith(['--continue', '--model', 'opus', '--effort=high']),
    { model: 'opus', effort: 'high' });
  assert.deepEqual(startedWith(['--model', 'opus', '--model=haiku']), { model: 'haiku', effort: '' });
  assert.deepEqual(startedWith(['--models', 'x', '--effort']), { model: '', effort: '' });
});

// Refused before the spawn, like a foreign origin: this opens a real /pty and
// would start a `claude` if the guard were after it.
test('a /pty socket with settings that are not allowed is closed unspawned', async () => {
  const { port } = server.address();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/pty?model=--help`);
  const [code] = await new Promise((res) => ws.on('close', (...a) => res(a)));
  assert.equal(code, 1008);
});

// A page's own socket is the tab whoami counts: a page at the exit bar has no
// agent socket, and is still someone's. It spawns nothing -- this file has no
// `claude` to spawn -- and is refused from another origin, as /pty is.
test('a /page socket counts as a tab while it is open, and spawns nothing', async () => {
  const { port } = server.address();
  const tabs = async () => (await (await fetch(`${base}/api/whoami`)).json()).tabs;
  assert.equal(await tabs(), 0);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/page`);
  await new Promise((res, rej) => ws.on('open', res).on('error', rej));
  assert.equal(await tabs(), 1);
  ws.close();
  await new Promise((res) => ws.on('close', res));
  for (let i = 0; i < 50 && await tabs(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(await tabs(), 0, 'gone once the page is');

  const foreign = new WebSocket(`ws://127.0.0.1:${port}/page`, { origin: 'https://evil.test' });
  const [code] = await new Promise((res) => foreign.on('close', (...a) => res(a)));
  assert.equal(code, 1008);
});

// One server answers both paths, so it is told which: anything else is
// refused before the handshake, as a path that was not `path` was.
test('a socket on any other path is refused', async () => {
  const { port } = server.address();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/elsewhere`);
  const res = await new Promise((r) => ws.on('unexpected-response', (_, response) => r(response)).on('error', () => {}));
  assert.equal(res.statusCode, 400);
});

// What startup warns about. Empty here, because this checkout has been
// installed; and a directory with no node_modules is missing every file,
// Prism's grammars included, so none of the map is skipped.
test('missingVendor names the vendor files that are not installed', () => {
  assert.deepEqual(missingVendor(), []);
  const all = missingVendor(import.meta.dirname);
  assert.ok(all.includes('@xterm/xterm/lib/xterm.mjs'));
  assert.ok(all.includes('prismjs/prism.js'));
  assert.equal(all.length, 5 + grammars.length);
});

// The half of #120's fix that matters: a check finishing leaves updatedAt where
// it was, so a poll that keeps the PR has to take the checks from the cheap call
// or the Checks tab says pending until something else touches the PR.
test('a poll that keeps the PR still takes its checks from the cheap call', () => {
  const url = 'https://github.com/gaurav/prcoder/pull/1';
  const pr = { number: 1, url, updatedAt: 'a', checks: { pending: 1 } };
  assert.equal(keepPr(pr, { number: 1, url, updatedAt: 'a', checks: { passed: 1 } }), true);
  assert.deepEqual(pr.checks, { passed: 1 });
  // A merged pull request's cheap answer carries no checks (branchPrs); the
  // ones loadPr read stay rather than going blank.
  assert.equal(keepPr(pr, { number: 1, url, updatedAt: 'a' }), true);
  assert.deepEqual(pr.checks, { passed: 1 });
  assert.equal(keepPr(pr, { number: 1, url, updatedAt: 'b' }), false);
  // The URL is the identity: a fork's #1 and its parent's #1 are two pull requests.
  assert.equal(keepPr(pr, { number: 1, url: 'https://github.com/upstream/prcoder/pull/1', updatedAt: 'a' }), false);
  assert.equal(keepPr(pr, null), false);
  // No PR then or now: nothing to reload.
  assert.equal(keepPr(null, null), true);
});

// Both take a URL the page got from the server, and neither reaches gh with
// anything else: a switch by number was resolved in gh's base repository, and
// a choice is only ever one of the branch's own.
test('a switch is refused before gh unless it names a pull request', async () => {
  const res = await fetch(`${base}/api/pr/switch`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: '140' }),
  });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'not a pull request URL: 140' });
  // A URL inside something else is not one: a flag in front of it, or
  // another host with GitHub's path behind it.
  for (const url of ['--repo=x/y https://github.com/a/b/pull/1', 'https://elsewhere.example/github.com/a/b/pull/1']) {
    const r = await fetch(`${base}/api/pr/switch`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }),
    });
    assert.deepEqual(await r.json(), { error: `not a pull request URL: ${url}` });
  }
});

// The switcher's search field sends a number for a pull request its list does
// not have, and gh reads a bare number in its base repository. Only a JSON
// number that is a positive integer gets that far: a string could be a flag,
// or a branch's name, by the time it is in gh's argv.
test('a switch by number is refused before gh unless it is a positive integer', async () => {
  for (const number of ['140', '--repo=x/y', 0, -1, 1.5, 2 ** 53, true, null, [7], { n: 7 }]) {
    const res = await fetch(`${base}/api/pr/switch`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ number }),
    });
    assert.equal(res.status, 500, JSON.stringify(number));
    assert.deepEqual(await res.json(), { error: `${JSON.stringify(number)} is not a pull request's number` });
  }
  const none = await fetch(`${base}/api/pr/switch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.deepEqual(await none.json(), { error: 'nothing is not a pull request\'s number' });
  assert.equal(switchTarget({ number: 140 }), '140');
  assert.equal(switchTarget({ url: 'https://github.com/a/b/pull/1' }), 'https://github.com/a/b/pull/1');
  // A URL beside a number is held as a URL, never passed over for the number.
  assert.throws(() => switchTarget({ url: '--web', number: 140 }), { message: 'not a pull request URL: --web' });
});

// The milestone goes to gh's -F, which reads `null`, `true` and a number as
// JSON rather than text, so anything but a positive integer or null is
// refused before the pull request is looked at.
test('a milestone is refused before gh unless it is a number or none', async () => {
  // The move, and the viewer's read of one, which reaches -F the same way.
  for (const route of ['/api/pr/milestone', '/api/milestone']) {
    for (const number of ['4', 0, -1, 1.5, 'null', true, undefined]) {
      const res = await fetch(`${base}${route}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'x', number }),
      });
      assert.equal(res.status, 500, route);
      assert.deepEqual(await res.json(), { error: `not a milestone number: ${JSON.stringify(number)}` });
    }
  }
});

// The two tabs' moves are held to what the tab listed; the picker's are held
// to what it was offered, so a closed milestone, or a number a stale tab or a
// script sends, never reaches GitHub. The pull request's own is allowed, as
// a pick of where it already is, and so is none.
test('a picker pick is refused unless it is none, the pull request\'s own, or one the picker listed', () => {
  const listed = [{ number: 4, title: 'Needed soon', dueOn: null }, { number: 1, title: 'v1.0', dueOn: null }];
  const pr = { milestone: { number: 9, title: 'v0.1', dueOn: null } };
  assert.equal(pickerMove(listed, pr, 4), 4);
  assert.equal(pickerMove(listed, pr, null), null);
  assert.equal(pickerMove(listed, pr, 9), 9, 'where it is, closed or past the list');
  assert.throws(() => pickerMove(listed, pr, 7), { message: '#7 is not an open milestone the picker listed' });
  assert.throws(() => pickerMove(listed, { milestone: null }, 9), { message: '#9 is not an open milestone the picker listed' });
  assert.throws(() => pickerMove(null, { milestone: null }, 4), { message: '#4 is not an open milestone the picker listed' });
});

// The viewer's read of a milestone is kept, so looking from one to the next
// and back is not a call to GitHub each time; a fresh read is one, and a move
// forgets what was read of that repository's milestones, and of no other's.
// The route itself needs a pull request behind a stub gh, which is #54.
test('a milestone read for the viewer is kept until a fresh one is asked for or a move forgets it', { skip: unix }, async () => {
  const n = (totalCount) => ({ totalCount });
  const answer = { data: { repository: { milestone: { number: 4, title: 'Needed soon', dueOn: null, description: '', state: 'OPEN',
    openPulls: n(0), mergedPulls: n(1), closedPulls: n(0), openIssues: n(0), closedIssues: n(0),
    issues: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    pullRequests: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } };
  const { out, calls } = await ghCalls(`cat <<'JSON'\n${JSON.stringify(answer)}\nJSON`, async () => {
    const first = await milestoneView('o', 'kept', 4, false);
    const again = await milestoneView('o', 'kept', 4, false);
    const other = await milestoneView('o', 'elsewhere', 4, false);
    const fresh = await milestoneView('o', 'kept', 4, true);
    forgetMilestoneViews('o', 'kept');
    const after = await milestoneView('o', 'kept', 4, false);
    const stays = await milestoneView('o', 'elsewhere', 4, false);
    return { first, again, other, fresh, after, stays };
  });
  assert.equal(out.again, out.first, 'the second look is the first read');
  assert.notEqual(out.fresh, out.first, 'a fresh one is another');
  assert.notEqual(out.after, out.fresh, 'and so is the read after a move');
  assert.equal(out.stays, out.other, 'another repository\'s is not forgotten');
  assert.equal(calls.length, 4, 'four reads: one per repository, the fresh one, and the one after the move');
  assert.deepEqual([out.first.repo, out.first.number, out.first.milestone.title, typeof out.first.read], ['o/kept', 4, 'Needed soon', 'number']);
});

// A read under way when a move forgets the repository's milestones may have
// been read before the move: it answers the ask it was for, but is not kept,
// or every look for the next few minutes would be from before the move.
test('a milestone read that a move overtakes is answered but not kept', { skip: unix }, async () => {
  const n = (totalCount) => ({ totalCount });
  const answer = { data: { repository: { milestone: { number: 4, title: 'Needed soon', dueOn: null, description: '', state: 'OPEN',
    openPulls: n(0), mergedPulls: n(0), closedPulls: n(0), openIssues: n(0), closedIssues: n(0),
    issues: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    pullRequests: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } };
  const { out, calls } = await ghCalls(`cat <<'JSON'\n${JSON.stringify(answer)}\nJSON`, async () => {
    const reading = milestoneView('o', 'overtaken', 4, true);
    forgetMilestoneViews('o', 'overtaken');
    const before = await reading;
    const after = await milestoneView('o', 'overtaken', 4, false);
    const kept = await milestoneView('o', 'overtaken', 4, false);
    return { before, after, kept };
  });
  assert.equal(out.before.milestone.title, 'Needed soon', 'the read still answers');
  assert.notEqual(out.after, out.before, 'the look after the move is a read of its own');
  assert.equal(out.kept, out.after, 'which is kept, as it began after the move');
  assert.equal(calls.length, 2);
});

test('a choice is refused unless the last poll listed it for the branch', async () => {
  const res = await fetch(`${base}/api/pr/choose`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://github.com/gaurav/prcoder/pull/140' }),
  });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'https://github.com/gaurav/prcoder/pull/140 is not a pull request for this branch' });
});

// The one write about an issue is held to what the Issues tab was last shown:
// the number and the milestone's title both come out of that listing, so the
// page's strings pick and never reach gh. With no listing yet, nothing does.
test('/api/issue/milestone refuses an issue or a milestone the tab was not shown', async () => {
  const res = await fetch(`${base}/api/issue/milestone`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ number: 58, milestone: 'Needed soon' }),
  });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: '#58 is not an open issue the Issues tab listed' });

  const listing = { issues: [{ number: 58 }, { number: 66 }], milestones: [{ number: 4, title: 'Needed soon' }, { number: 1, title: 'v1.0' }] };
  assert.deepEqual(issueMove(listing, { number: 58, milestone: 'Needed soon' }), { number: 58, milestone: 4, title: 'Needed soon' });
  assert.deepEqual(issueMove(listing, { number: 66, milestone: null }), { number: 66, milestone: null, title: null });
  // A closed milestone is listed for the issues still on it, not to be moved onto.
  const closed = { issues: [{ number: 58 }], milestones: [{ number: 7, title: 'v0.0', closed: true }] };
  assert.throws(() => issueMove(closed, { number: 58, milestone: 'v0.0' }), { message: '"v0.0" is not an open milestone the Issues tab listed' });
  // Only an explicit null takes a milestone off: nothing said is refused.
  assert.throws(() => issueMove(listing, { number: 58 }), { message: '"undefined" is not an open milestone the Issues tab listed' });
  assert.throws(() => issueMove(listing, { number: 59, milestone: 'Needed soon' }), { message: '#59 is not an open issue the Issues tab listed' });
  assert.throws(() => issueMove(listing, { number: '58', milestone: 'Needed soon' }), { message: '#58 is not an open issue the Issues tab listed' });
  assert.throws(() => issueMove(listing, { number: 58, milestone: 'needed soon' }), { message: '"needed soon" is not an open milestone the Issues tab listed' });
  assert.throws(() => issueMove(listing, { number: 58, milestone: '--remove-milestone' }), { message: '"--remove-milestone" is not an open milestone the Issues tab listed' });
  assert.throws(() => issueMove(null, {}), { message: '#? is not an open issue the Issues tab listed' });
});

// The PRs tab's fresh read is queued: at most one runs, a call
// while one waits shares it, and one mid-run gets a run of its own after.
test('a queued run is shared while it waits, and run again for a call that arrives mid-run', async () => {
  const runs = [];
  const queued = queuedRun(() => new Promise((resolve, reject) => runs.push({ resolve, reject })));
  const tick = () => new Promise((r) => setImmediate(r));
  const first = queued();
  await tick();
  assert.equal(runs.length, 1);
  const second = queued();
  const third = queued();
  assert.equal(second, third, 'two arriving mid-run share the next');
  await tick();
  assert.equal(runs.length, 1, 'and it waits for the one running');
  runs[0].reject(new Error('gh failed'));
  await assert.rejects(first, { message: 'gh failed' });
  await tick();
  assert.equal(runs.length, 2, 'a failure does not stop the next');
  // pending() is any read out, for a caller that does not need a new one.
  const shared = queued.pending();
  await tick();
  assert.equal(runs.length, 2, 'it starts nothing');
  runs[1].resolve('listing');
  assert.equal(await shared, 'listing', 'it is the run under way');
  assert.equal(await second, 'listing');
  await tick();
  assert.equal(queued.pending(), null, 'nothing out');
  const waitingOne = queued();
  assert.equal(queued.pending(), waitingOne, 'or the one waiting to start');
  await tick();
  runs[2].resolve('again');
  assert.equal(await waitingOne, 'again');
});

// The PRs tab's one write is held the same way, to the listing that
// tab was last shown -- from the cache or from GitHub -- and says which tab.
test('/api/pull/milestone refuses a pull request or a milestone the tab was not shown', async () => {
  const res = await fetch(`${base}/api/pull/milestone`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ number: 151, milestone: 'Needed soon' }),
  });
  assert.equal(res.status, 500);
  // Held to a listing read from GitHub, never pulls.json's, and here there is none.
  assert.deepEqual(await res.json(), { error: 'The PRs tab has not read GitHub yet: press ⟳, then move it again' });

  const listing = { pulls: [{ number: 151 }, { number: 153 }], milestones: [{ number: 4, title: 'Needed soon' }] };
  assert.deepEqual(pullMove(listing, { number: 151, milestone: 'Needed soon' }), { number: 151, milestone: 4, title: 'Needed soon' });
  assert.deepEqual(pullMove(listing, { number: 153, milestone: null }), { number: 153, milestone: null, title: null });
  assert.throws(() => pullMove(listing, { number: 152, milestone: 'Needed soon' }), { message: '#152 is not an open pull request the PRs tab listed' });
  assert.throws(() => pullMove(listing, { number: '151', milestone: 'Needed soon' }), { message: '#151 is not an open pull request the PRs tab listed' });
  assert.throws(() => pullMove(listing, { number: 151, milestone: 'needed soon' }), { message: '"needed soon" is not an open milestone the PRs tab listed' });
  assert.throws(() => pullMove(listing, { number: 151, milestone: '--remove-milestone' }), { message: '"--remove-milestone" is not an open milestone the PRs tab listed' });
  assert.throws(() => pullMove(null, {}), { message: '#? is not an open pull request the PRs tab listed' });
  // A closed milestone is on the listing for the rows still on it, and is not somewhere to move one.
  const withClosed = { ...listing, milestones: [...listing.milestones, { number: 9, title: 'v0.9', closed: true }] };
  assert.throws(() => pullMove(withClosed, { number: 151, milestone: 'v0.9' }), { message: '"v0.9" is not an open milestone the PRs tab listed' });
  assert.throws(() => issueMove({ issues: [{ number: 151 }], milestones: withClosed.milestones }, { number: 151, milestone: 'v0.9' }), { message: '"v0.9" is not an open milestone the Issues tab listed' });
  // An issue listing is not a pull request listing: the rows are read from `pulls` alone.
  assert.throws(() => pullMove({ issues: [{ number: 151 }], milestones: [] }, { number: 151, milestone: null }), { message: '#151 is not an open pull request the PRs tab listed' });
});
