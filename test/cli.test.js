import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { openRepoArgs, OPEN_REPO_VARS, REPO_ENV, parseCli, usage, AGENTS, VERSION, portFor, portCandidates, PORT_BASE, PORT_SPAN, statusLines, ago, queueSummary, quitRisks, worktreeLosses, leaveQuestion, worktreeTarget, worktreeDir, agentWorktree, agentEnv, ownerColour, OWNER_COLOURS } from '../cli.js';
import { queueChanges } from '../queue.js';
import { plain } from '../term.js';

test('a leading positional is our PR target, everything after -- is the agent\'s', () => {
  const none = parseCli([]);
  assert.equal(none.target, undefined);
  assert.deepEqual(none.agentArgs, []);
  assert.equal(none.agent, 'claude');
  assert.equal(none.verbose, 0);
  assert.equal(parseCli(['123']).target, '123');
  const both = parseCli(['123', '--', '--model', 'opus']);
  assert.equal(both.target, '123');
  assert.deepEqual(both.agentArgs, ['--model', 'opus']);
  assert.deepEqual(parseCli(['42', '--']).agentArgs, []);
  assert.deepEqual(parseCli(['--', '-r']).agentArgs, ['-r']);
  // Only the first -- is ours; a second one is the agent's to interpret.
  assert.deepEqual(parseCli(['--', 'a', '--', 'b']).agentArgs, ['a', '--', 'b']);
});

// The one that matters: a flag's value must not be mistaken for a PR target.
// `choose` is the one positional that is not a pull request; the flags around
// it are parsed as ever, and a second positional is the usual refusal.
test('prcoder choose is a subcommand, not a pull request target', () => {
  assert.equal(parseCli(['42']).choose, false);
  const c = parseCli(['choose', '--port', '4000', '--', '--effort', 'high']);
  assert.equal(c.choose, true);
  assert.equal(c.target, undefined);
  assert.equal(c.port, 4000);
  assert.deepEqual(c.agentArgs, ['--effort', 'high']);
  assert.throws(() => parseCli(['choose', '42']), /unexpected argument 42/);
  assert.ok(usage().includes('choose'));
});

// `cleanup` is the other: not a pull request, not a start, and with
// --worktree or a second positional one target too many.
test('prcoder cleanup is a subcommand, not a pull request target', () => {
  assert.equal(parseCli(['42']).cleanup, false);
  const c = parseCli(['cleanup']);
  assert.deepEqual([c.cleanup, c.choose, c.target], [true, false, undefined]);
  assert.throws(() => parseCli(['cleanup', '42']), /unexpected argument 42/);
  assert.throws(() => parseCli(['-w', 'topic', 'cleanup']), /already says what to start on; cleanup is one too many/);
  assert.match(usage(), /^ {7}prcoder cleanup$/m);
});

// --worktree says what to start on, in place of the positional: a pull
// request by number or URL, or a branch by name, with or without one. Its
// value reaches git and gh, so nothing that could be a flag of theirs is one.
test('--worktree takes a branch or a pull request, and stands in for the positional', () => {
  assert.equal(parseCli([]).worktree, undefined);
  assert.deepEqual(parseCli(['--worktree', 'feature/x']).worktree, { branch: 'feature/x' });
  assert.deepEqual(parseCli(['-w', '12', '--', '--model', 'opus']).worktree, { pr: '12' });
  assert.deepEqual(parseCli(['--worktree=https://github.com/o/r/pull/3']).worktree, { pr: 'https://github.com/o/r/pull/3' });
  assert.deepEqual(worktreeTarget('12a'), { branch: '12a' });
  // As GitHub writes it; git would take it as a new branch's name.
  assert.deepEqual(parseCli(['-w', '#12']).worktree, { pr: '12' });
  assert.deepEqual(worktreeTarget('#12a'), { branch: '#12a' });
  assert.equal(parseCli(['-w', 'topic']).target, undefined);
  assert.throws(() => parseCli(['--worktree', 'topic', '7']), /--worktree topic already says what to start on; 7 is one too many/);
  assert.throws(() => parseCli(['choose', '--worktree', 'topic']), /already says what to start on; choose is one too many/);
  for (const bad of [['--worktree='], ['--worktree=--force'], ['--worktree', '--no-open'], ['-w', '-x'], ['-w', 'a b'], ['-w'], ['--worktree']]) {
    assert.throws(() => parseCli(bad), { message: "--worktree wants a branch, or a pull request's number or URL" }, bad.join(' '));
  }
  // After --, it is the agent's own flag, and not this one.
  assert.equal(parseCli(['--', '--worktree', 'abc']).worktree, undefined);
});

// --base says what a new branch is made from, so it goes with --worktree
// <branch> and nothing else; its value reaches git too.
test('--base goes with --worktree <branch>, and is refused anywhere it would be ignored', () => {
  assert.deepEqual(parseCli(['-w', 'child', '--base', 'parent']).worktree, { branch: 'child', base: 'parent' });
  assert.deepEqual(parseCli(['--base=v1.2', '--worktree', 'child']).worktree, { branch: 'child', base: 'v1.2' });
  for (const args of [['--base', 'main'], ['42', '--base', 'main'], ['choose', '--base', 'main'], ['cleanup', '--base', 'main']]) {
    assert.throws(() => parseCli(args), { message: '--base is for a new branch: prcoder --worktree <branch> --base <ref>' }, args.join(' '));
  }
  assert.throws(() => parseCli(['-w', '12', '--base', 'main']), { message: '--base is for a new branch, and pull request 12 has a base already' });
  for (const bad of [['--base'], ['--base', '-x'], ['--base=--force'], ['--base='], ['--base', 'a b']]) {
    assert.throws(() => parseCli(['-w', 'child', ...bad]), { message: '--base wants a branch, tag or commit' }, bad.join(' '));
  }
});

// The mistake --worktree exists because of: the flag after --, where it is
// the agent's and the pane cannot follow. Said at startup; still passed on.
test('--worktree among the agent\'s arguments is passed on, and said to be the agent\'s', () => {
  for (const args of [['--worktree', 'abc'], ['-w', 'abc'], ['--model', 'opus', '--worktree=abc']]) {
    assert.deepEqual(parseCli(['--', ...args]).agentArgs, args);
    assert.match(agentWorktree(args), /^--worktree after -- goes to the coding agent.*prcoder --worktree <branch\|pr>$/);
  }
  for (const args of [[], ['--model', 'opus'], ['--continue'], ['-p', 'what is a worktree']]) assert.equal(agentWorktree(args), null);
});

// The agent draws to the page's xterm, not to a tmux or screen that prcoder
// was started in, so it is not told it is inside one; the rest goes through.
test('the agent\'s environment is prcoder\'s, with xterm\'s TERM and no tmux or screen', () => {
  const env = { PATH: '/bin', HOME: '/h', TERM: 'screen-256color', TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%0', STY: '1.pts-0' };
  assert.deepEqual(agentEnv(env), { PATH: '/bin', HOME: '/h', TERM: 'xterm-256color' });
  assert.equal(env.TMUX, '/tmp/tmux-1/default,1,0', 'and the one passed in is left alone');
});

// Where a worktree is made: outside the repository, in a directory of the
// repository's own, by a name that is one path segment whatever the branch.
test('a worktree\'s directory is the repository\'s, then the branch\'s name as one segment', () => {
  const at = (main, name) => worktreeDir('/home/me/.prcoder/worktrees', main, name);
  assert.match(at('/src/my repo', 'topic'), /^\/home\/me\/\.prcoder\/worktrees\/my-repo-[0-9a-f]{8}\/topic$/);
  assert.match(at('/src/r', 'feature/x y'), /\/r-[0-9a-f]{8}\/feature-x-y$/);
  // Two clones of one name do not share a directory.
  assert.notEqual(at('/a/r', 'topic'), at('/b/r', 'topic'));
  assert.equal(at('/a/r', 'topic'), at('/a/r', 'topic'));
  // Nothing in a name climbs out of it, hides it, or leaves it empty.
  for (const name of ['..', '../../etc', '.hidden', '-x', '/']) {
    const dir = at('/a/r', name);
    assert.equal(dir.split('/').length, at('/a/r', 'topic').split('/').length, name);
    assert.match(dir.split('/').at(-1), /^[\w][\w.-]*$/, name);
  }
});

test('flag values are never read as a PR target', () => {
  const agent = parseCli(['--', '--effort', 'high', '--model', 'opus']);
  assert.equal(agent.target, undefined);
  assert.deepEqual(agent.agentArgs, ['--effort', 'high', '--model', 'opus']);
  const ours = parseCli(['--port', '4000', '--agent', 'claude', '--', '--effort', 'high']);
  assert.equal(ours.target, undefined);
  assert.equal(ours.port, 4000);
  assert.deepEqual(ours.agentArgs, ['--effort', 'high']);
  // An agent flag before -- is refused rather than guessed at, and the
  // message says where it goes.
  assert.throws(() => parseCli(['--effort', 'high']), /after --/);
  assert.throws(() => parseCli(['42', '--effort', 'high']), /after --/);
  assert.throws(() => parseCli(['-r']), /after --/);
});

test('prcoder\'s own flags', () => {
  assert.equal(parseCli(['-v']).verbose, 1);
  assert.equal(parseCli(['-vv']).verbose, 2);
  assert.equal(parseCli(['--verbose', '--verbose']).verbose, 2);
  assert.equal(parseCli(['--no-open']).noOpen, true);
  assert.equal(parseCli(['--no-history']).noHistory, true);
  assert.equal(parseCli([]).noHistory, false);
  assert.equal(parseCli(['--queue', 'data/q.json']).queue, 'data/q.json');
  assert.equal(parseCli([]).queue, undefined);
  assert.equal(parseCli(['-h']).help, true);
  assert.equal(parseCli(['--version']).version, true);
  assert.equal(parseCli(['-V']).version, true);
});

test('bad input is an error that names the problem', () => {
  assert.throws(() => parseCli(['--port']), /argument missing/);
  assert.throws(() => parseCli(['--port', 'abc']), /--port/);
  assert.throws(() => parseCli(['--agent', 'gpt']), /supported: claude/);
  assert.throws(() => parseCli(['123', '456']), /456/);
  assert.throws(() => parseCli(['--queue', '']), /--queue wants a file path/);
});

// --help is meant to replace reading the README, so every flag and every
// environment variable has to be in it.
test('the help names every flag, env var and agent', () => {
  const text = usage();
  for (const s of ['--port', '--no-open', '--no-history', '--verbose', '--agent', '--help', '--version', '-- ',
    '--queue', 'PRCODER_QUEUE', '--worktree', '--base', 'PRCODER_WORKTREES', 'PRCODER_PORT', 'PRCODER_NO_OPEN', 'PRCODER_NO_HISTORY', 'PRCODER_VERBOSE', 'PRCODER_BROWSER', 'PRCODER_AGENT_BIN', ...AGENTS,
    ...Object.values(OPEN_REPO_VARS)]) {
    assert.ok(text.includes(s), `help mentions ${s}`);
  }
  assert.equal(VERSION, createRequire(import.meta.url)('../package.json').version);
});

// The URL has to be the same every run for a bookmark, a Dock app or an IDE
// pane to point at it; and two repos on one machine must not share it.
test('the port is a fixed function of the repo path', () => {
  const a = portFor('/Users/x/code/prcoder');
  assert.equal(a, portFor('/Users/x/code/prcoder'));
  assert.ok(a >= PORT_BASE && a < PORT_BASE + PORT_SPAN, `${a} out of range`);
  assert.notEqual(a, portFor('/Users/x/code/other'));
});

// The one that made this range move. Browsers refuse a list of well-known
// ports outright -- Firefox with "This address is restricted" and nothing that
// names prcoder -- and the old 1618-2617 range contained four of them. 10080 is
// the highest entry in the list, so the whole class is gone if nothing derives
// below it. A path is not a bookmark: this has to hold for any of them.
test('no derived port is one a browser refuses to load', () => {
  for (let i = 0; i < 5000; i++) {
    const p = portFor(`/Users/x/code/repo-${i}`);
    assert.ok(p > 10080, `${p} is in the browsers' blocked range`);
  }
});

// A first run walks these until one binds. Wrapping rather than climbing keeps
// every candidate inside the range checked above.
test('the candidates are the whole range, starting at the seed', () => {
  const seed = portFor('/Users/x/code/prcoder');
  const c = portCandidates('/Users/x/code/prcoder');
  assert.equal(c[0], seed);
  assert.equal(c.length, PORT_SPAN);
  assert.equal(new Set(c).size, PORT_SPAN, 'a candidate is offered twice');
  assert.ok(c.every((p) => p >= PORT_BASE && p < PORT_BASE + PORT_SPAN));

  // A pinned port is not a seed to walk from -- it is the whole answer, and
  // listenOnRepoPort never gets here with one set. Below the range it would also
  // start the walk at a negative offset.
  process.env.PRCODER_PORT = '4000';
  try { assert.deepEqual(portCandidates('/Users/x/code/prcoder'), c); }
  finally { delete process.env.PRCODER_PORT; }
});

// The block under the log. Pure, so the wording is checked without a terminal.
const STATUS = {
  nameWithOwner: 'gaurav/prcoder', remotes: { 'gaurav/prcoder': 'origin' }, defaultBranch: 'main', branch: 'initial-implementation',
  sync: 'ahead', ahead: 2, dirtyFiles: ['a.js', 'b.js'],
  pr: { number: 1, title: 'Drag the panes', url: 'https://github.com/gaurav/prcoder/pull/1', baseRefName: 'main' },
  queue: [{ text: 'a', issue: 4 }, { text: 'b', done: true }, { text: 'c', deleted: true },
    { text: 'd' }],
};
const block = (over = {}) =>
  statusLines({ ...STATUS, ...over }, { local: 'http://localhost:1618' }).map(plain).join('\n');

test('the block says where the branch, the PR and the queue stand', () => {
  const out = block();
  // The repository opens the block, and nothing comes before it -- the word
  // `prcoder` in that column was what the eye found first in every window.
  assert.match(out, /^gaurav\/prcoder {3}initial-implementation → main/);
  const [name] = statusLines(STATUS, { local: 'x' })[0];
  assert.deepEqual(name, { text: 'gaurav/prcoder', style: ['bold', ownerColour('gaurav/prcoder')] });
  assert.doesNotMatch(out, /^prcoder/m);
  // The colour goes by the owner, so related repos share one, and is the
  // same in every clone; the four are spread over owners, not all one.
  assert.ok(OWNER_COLOURS.includes(ownerColour('gaurav/prcoder')));
  assert.equal(ownerColour('gaurav/prcoder'), ownerColour('gaurav/ideas'));
  assert.equal(ownerColour('gaurav/prcoder'), 'green');
  assert.ok(new Set(['gaurav', 'NCATSTranslator', 'uc-cdis', 'anthropics', 'nodejs', 'octocat'].map(ownerColour)).size > 1);
  assert.ok(OWNER_COLOURS.includes(ownerColour(undefined)));
  assert.match(out, /initial-implementation → main/);
  // The same words as the pane's sync light, which is the point of duplicating them.
  assert.match(out, /2 unpushed/);
  assert.match(out, /2 uncommitted/);
  // The PR's URL, which the CLI never used to print at all.
  assert.match(out, /https:\/\/github\.com\/gaurav\/prcoder\/pull\/1/);
  // The pane's tabs, counted with the pane's own predicates: 'a' links an issue
  // and is still yours to do, 'c' is a tombstone and counts as nothing.
  assert.match(out, /2 local · 1 done/);
  // Every key the terminal answers to is in the legend, or it does not exist.
  assert.match(out, /^keys +q quit · r refresh · v verbose$/m);
  assert.match(out, /^open +o prcoder · g github · t terminal · f folder$/m);
  // ...and on rows that fit an 80-column window, which the serving row did not.
  assert.ok(out.split('\n').every((l) => !/^(keys|open) /.test(l) || l.length < 80));
});

// A pull request in the parent of a fork, or into another remote's branch, says
// so the way the pane's head does, since the block is read beside it.
test('the block names the repository of a pull request that is not in this one, and the base\'s remote', () => {
  const out = block({
    remotes: { 'gaurav/prcoder': 'origin', 'upstream/prcoder': 'upstream' },
    pr: { ...STATUS.pr, url: 'https://github.com/upstream/prcoder/pull/9', number: 9, headRefName: 'initial-implementation',
      headRepo: 'gaurav/prcoder', headOwner: 'gaurav', isCrossRepository: true },
  });
  assert.match(out, /initial-implementation → upstream:main/);
  assert.match(out, /^PR upstream\/prcoder#9 +Drag the panes/m);
  // And in its own repository, as before.
  assert.match(block(), /^PR #1 +Drag the panes/m);
});

// The table behind t and f. A null is the "not implemented here" message, so
// a platform must be null rather than a guess at a command it does not have.
test('t and f know the platform\'s commands, and say so when they have none', () => {
  assert.deepEqual(openRepoArgs('terminal', 'darwin', '/r'), ['open', '-a', 'Terminal', '/r']);
  assert.deepEqual(openRepoArgs('folder', 'darwin', '/r'), ['open', '/r']);
  assert.deepEqual(openRepoArgs('folder', 'win32', '/r'), ['explorer', '/r']);
  assert.deepEqual(openRepoArgs('folder', 'linux', '/r'), ['xdg-open', '/r']);
  assert.equal(openRepoArgs('folder', 'sunos', '/r'), null, 'not every unix is Linux');
  assert.equal(openRepoArgs('terminal', 'linux', '/r'), null);
  assert.equal(openRepoArgs('terminal', 'win32', '/r'), null);
});

// PRCODER_TERMINAL and PRCODER_FILE_MANAGER run through the shell, so the path
// reaches it as a variable, not as text: a space must not split it, a quote
// must not end it, and on Windows a %NAME% in it must not expand.
test('an override for t or f is run with the repo appended, as a variable the shell expands once', () => {
  assert.equal(openRepoArgs('terminal', 'linux', "/a b/it's", 'kitty --directory'), 'kitty --directory "$PRCODER_REPO"');
  assert.equal(openRepoArgs('terminal', 'win32', 'C:\\a %TEMP%', 'wt -d'), 'wt -d "%PRCODER_REPO%"');
  assert.equal(openRepoArgs('folder', 'sunos', '/r', 'nautilus'), 'nautilus "$PRCODER_REPO"', 'even where f has no built-in');
  assert.deepEqual(OPEN_REPO_VARS, { terminal: 'PRCODER_TERMINAL', folder: 'PRCODER_FILE_MANAGER' });
  assert.equal(REPO_ENV, 'PRCODER_REPO');
});

// What the string above relies on, against the real sh: a path that its own
// quoting would have to get right arrives whole.
test('sh hands an override the repo path whole, whatever is in it', () => {
  const dir = "/a b/it's $HOME `x` \\ %TEMP%";
  const cmd = openRepoArgs('folder', 'linux', dir, `${JSON.stringify(process.execPath)} -e 'process.stdout.write(process.argv[1])'`);
  assert.equal(execSync(cmd, { env: { ...process.env, [REPO_ENV]: dir } }).toString(), dir);
});

test('with no PR there is no PR line to print', () => {
  const out = block({ pr: null, queue: [] });
  assert.match(out, /none for this branch/);
  assert.doesNotMatch(out, /github\.com/);
});

// What the verbose log says happened. Every branch, because the whole value of
// the line is that it names the right change.
test('each way an item can change gets its own line', () => {
  const was = [{ id: 1, text: 'a' }, { id: 2, text: 'b', done: true }, { id: 3, text: 'c' }];
  const one = (now) => queueChanges(was, now);

  assert.deepEqual(one([...was, { id: 4, text: 'd' }]), ["queued 'd'"]);
  assert.deepEqual(one([{ id: 1, text: 'a', done: true }, was[1], was[2]]), ["ticked 'a'"]);
  assert.deepEqual(one([was[0], { id: 2, text: 'b' }, was[2]]), ["unticked 'b'"]);
  assert.deepEqual(one([{ id: 1, text: 'a', deleted: true }, was[1], was[2]]), ["deleted 'a'"]);
  assert.deepEqual(one([was[1], was[2]]), ["dropped 'a'"]);
  assert.deepEqual(one(was), []);
});

test('editing an item reads as an edit, and two with the same text are told apart', () => {
  assert.deepEqual(queueChanges([{ id: 1, text: 'old' }], [{ id: 1, text: 'new' }]), ["reworded 'old' as 'new'"]);
  assert.deepEqual(queueChanges([{ id: 1, text: 'a' }, { id: 2, text: 'a' }], [{ id: 1, text: 'a' }]), ["dropped 'a'"]);
});

// A reorder is not a change worth a line; it would fire on every drag.
test('reordering says nothing', () => {
  const items = [{ id: 1, text: 'a' }, { id: 2, text: 'b' }];
  assert.deepEqual(queueChanges(items, [items[1], items[0]]), []);
});

// The block is only as true as the last poll, and the browser stops polling the
// moment its tab is hidden — so an age that never appears is a block that lies.
test('the block says how old it is, once that is worth saying', () => {
  assert.equal(ago(0), null);
  assert.equal(ago(119_000), null, 'a 60s poll must not label itself stale');
  assert.equal(ago(180_000), 'checked 3m ago');
  assert.equal(ago(3_600_000), 'checked 1h ago');
  // undefined is what a caller with no timestamp yet passes; it is not "old".
  assert.equal(ago(undefined), null);

  assert.match(statusLines(STATUS, { local: 'x', tabs: 1, age: 600_000 }).map(plain).join('\n'),
    /1 tab   checked 10m ago/);
  assert.doesNotMatch(statusLines(STATUS, { local: 'x', tabs: 1, age: 0 }).map(plain).join('\n'), /checked/);
});

// The label column padded, not cut. Sliced to eight, `PR #10000` printed as
// `PR #1000` -- a wrong number that looks like a right one, in the block the
// terminal stares at all session.
test('a PR number too wide for the label column widens the row, it does not lose a digit', () => {
  assert.match(block({ pr: { ...STATUS.pr, number: 10000 } }), /PR #10000\b/);
  assert.doesNotMatch(block({ pr: { ...STATUS.pr, number: 10000 } }), /PR #1000\s/);
});

// The entry point itself, for the paths that exit before a server starts:
// help and version on stdout with exit 0, a parse error on stderr with exit 2
// and the synopsis under it. Cheap, because none of them get as far as
// term.init() or a port.
test('prcoder --help, --version and a bad flag exit before anything starts', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  // The timeout is for a run that does not exit: one that got past the checks
  // is a listening server, and would otherwise hang the suite rather than fail.
  const runIn = (env, ...args) => promisify(execFile)('node', ['server.js', ...args],
    { cwd: new URL('..', import.meta.url), env, timeout: 15_000 })
    .then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
  const run = (...args) => runIn(process.env, ...args);

  const help = await run('--help');
  assert.equal(help.code, 0);
  assert.equal(help.stdout.trim(), usage());

  const version = await run('-V');
  assert.equal(version.code, 0);
  assert.equal(version.stdout.trim(), VERSION);

  const bad = await run('42', '--effort', 'high');
  assert.equal(bad.code, 2);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^prcoder: unknown option --effort; flags for the agent go after --/);
  assert.match(bad.stderr, /\nusage: prcoder /);

  // The old name is refused, not ignored: ignored, it would start the real agent.
  // Refused before the server starts, so this exits rather than listening.
  const env = { ...process.env, CLAUDE_BIN: '/bin/cat' };
  delete env.PRCODER_AGENT_BIN;
  const stale = await runIn(env, '--no-open');
  assert.equal(stale.code, 2);
  assert.match(stale.stderr, /^prcoder: CLAUDE_BIN is now PRCODER_AGENT_BIN/);
});

// It used to start anyway: a server on a port, a pane with no pull request,
// and an agent in a directory with nothing to commit to.
test('prcoder refuses to start outside a git checkout', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-nogit-'));
  try {
    // /usr/bin/false and a timeout, as above: a run that got past the check
    // would be a listening server. Without git's own variables, which a hook
    // exports: a GIT_DIR would answer for the tmpdir (test/git.test.js says more).
    // LC_ALL=C because the line after prcoder's own is git's, in git's language.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
    // A path, not the URL's pathname, which keeps a space in the checkout's
    // path as %20 and so names a file that is not there.
    const { fileURLToPath } = await import('node:url');
    const out = await promisify(execFile)('node', [fileURLToPath(new URL('../server.js', import.meta.url)), '--no-open'],
      { cwd: dir, env: { ...env, LC_ALL: 'C', PRCODER_AGENT_BIN: '/usr/bin/false' }, timeout: 15_000 })
      .then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
    assert.equal(out.code, 2);
    assert.match(out.stderr, /^prcoder: .* is not inside a git checkout\n {2}fatal: not a git repository/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A real server, in a throwaway repo, for the tests below of what it tells
// the tabs as it goes: the browser suite fakes the socket, so these are the one
// place the server's half is checked. `run` gets the server and its `host:port`
// once it answers, and this returns what `run` returned and the exit code.
async function withServer(run, opts) {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-quit-'));
  execSync('git init -q', { cwd: dir, env: gitless() });
  let started;
  try {
    started = await serve(dir, opts);
    const result = await run(started.server, started.base, dir);
    return { result, code: (await started.exited)[0] };
  } finally {
    started?.server.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// Without git's own variables, as above: under a hook, `git init` would land
// in whatever GIT_DIR names (test/CLAUDE.md).
const gitless = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

/**
 * A server started in `cwd`, on a port that was free a moment ago, once it
 * answers: `{ server, base, exited }`. withServer's, and on its own for a test
 * that needs a second one, in another working copy of the same repository.
 */
async function serve(cwd, { agent = '/bin/cat', args = [], env = {}, stdio = 'ignore' } = {}) {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const net = await import('node:net');
  const { fileURLToPath } = await import('node:url');
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const server = spawn('node', [fileURLToPath(new URL('../server.js', import.meta.url)), '--no-open', ...args],
    { cwd, env: { ...gitless(), PRCODER_PORT: String(port), PRCODER_AGENT_BIN: agent, ...env }, stdio });
  const exited = once(server, 'exit');
  const base = `localhost:${port}`;
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    up = await fetch(`http://${base}/api/whoami`).then((r) => r.json()).then((w) => w?.prcoder === true, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  // A pinned port that is taken falls back to any free one (bind() in
  // server.js), and a slow start outlasts the loop. Either way this says so,
  // rather than leaving it to an opaque WebSocket error further on.
  if (!up) server.kill();
  assert.ok(up, `no prcoder answered on port ${port} within 5s: taken since the probe, or a slow start`);
  return { server, base, exited };
}

// The pane's worktree line, from the server's side: each working copy of a
// repository lists them all, says which one it is in, and finds the prcoder
// running in another by that one's own running record. Two real servers, one
// in the main working copy and one in a worktree of it.
test('each working copy lists the others, and where the prcoder in each is', async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { result } = await withServer(async (server, base, dir) => {
    const git = (args) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
      { cwd: dir, env: gitless(), encoding: 'utf8' }).trim();
    git('commit -q --allow-empty -m x');
    const main = git('symbolic-ref --short HEAD');
    git('worktree add -q -b topic wt');
    const list = (at) => fetch(`http://${at}/api/worktrees`).then((r) => r.json());
    const alone = await list(base);
    const other = await serve(path.join(dir, 'wt'));
    try {
      return { alone, fromMain: await list(base), fromWorktree: await list(other.base), main, here: base, other: other.base, top: await fs.realpath(dir) };
    } finally {
      other.server.kill();
      await other.exited;
      server.kill();
    }
  });
  const { top, main } = result;
  const row = { prunable: false, url: null };
  const rows = [
    { ...row, path: top, name: path.basename(top), branch: main, main: true, here: true },
    { ...row, path: path.join(top, 'wt'), name: 'wt', branch: 'topic', main: false, here: false },
  ];
  assert.deepEqual(result.alone, rows, 'no prcoder in the worktree yet');
  // With the tabs each has open, which a pick of it on the line says: none here.
  assert.deepEqual(result.fromMain, [rows[0], { ...rows[1], url: `http://${result.other}`, tabs: 0 }]);
  assert.deepEqual(result.fromWorktree, [{ ...rows[0], here: false, url: `http://${result.here}`, tabs: 0 }, { ...rows[1], here: true }]);
});

// One queue for the repository, from two real servers in two of its working
// copies: each had a queue of its own from before, and those come together as
// each starts; then a change made in one is in the other, neither undoes the
// other's, and `--queue` is still a list apart.
test('prcoders in two working copies of a repository share one queue', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-oneq-')));
  const main = path.join(dir, 'main');
  const wt = path.join(dir, 'wt');
  const git = (args) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`, { cwd: main, env: gitless(), encoding: 'utf8' });
  const old = async (where, ...texts) => {
    await fs.mkdir(path.join(where, '.prcoder'), { recursive: true });
    await fs.writeFile(path.join(where, '.prcoder', 'queue.json'), JSON.stringify({ version: 1, items: texts.map((text) => ({ text, done: false })) }));
  };
  const read = (s) => fetch(`http://${s.base}/api/queue`).then((r) => r.json());
  const put = (s, items, base) => fetch(`http://${s.base}/api/queue`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items, base }) }).then((r) => r.json());
  const texts = (items) => items.map((i) => i.text);
  const up = [];
  const start = async (cwd, o = {}) => { const s = await serve(cwd, { agent: '/usr/bin/false', ...o }); up.push(s); return s; };
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    git('worktree add -q -b topic ../wt');
    await old(main, 'main one', 'both');
    await old(wt, 'both', 'wt one');
    const a = await start(main);
    assert.deepEqual(texts(await read(a)), ['main one', 'both']);
    const b = await start(wt);
    const all = await read(b);
    assert.deepEqual(all.map((i) => [i.text, i.from]), [['main one', null], ['both', null], ['both', 'topic'], ['wt one', 'topic']]);
    assert.deepEqual(await read(a), all);
    for (const where of [main, wt]) assert.deepEqual((await fs.readdir(path.join(where, '.prcoder'))).filter((f) => f.startsWith('queue')), []);
    assert.deepEqual((await fs.readdir(path.join(main, '.git', 'prcoder'))).sort(), ['moved-main.json', 'moved-wt.json', 'queue.json']);
    // Each page changes the list as it last saw it, neither having heard of the other.
    await put(a, [{ ...all[0], done: true }, ...all.slice(1)], all);
    const after = await put(b, [...all.slice(1), all[0], { text: 'new' }], all);
    assert.deepEqual(after.map((i) => [i.text, i.done]), [['both', false], ['both', false], ['wt one', false], ['main one', true], ['new', false]]);
    assert.equal(after.at(-1).from, 'topic');
    assert.deepEqual(await read(a), after);
    // The branch is HEAD's as it is now, though no poll has worked here (there
    // is no gh to answer one), and none when HEAD is on none.
    git('checkout -q -b fix/slashed');
    const onNew = await put(a, [{ text: 'after a checkout' }], []);
    git('checkout -q --detach');
    const onNone = await put(a, [{ text: 'on no branch' }], []);
    assert.deepEqual([onNew.at(-1), onNone.at(-1)].map((i) => [i.text, i.from]), [['after a checkout', 'fix/slashed'], ['on no branch', null]]);
    const final = await put(a, after, onNone);
    assert.deepEqual(final, after);
    // Git has nothing to say about any of it.
    assert.equal(git('status --porcelain'), '');
    // A git directory that cannot be written stops the queue and nothing else.
    const shut = path.join(dir, 'shut');
    execSync('git init -q shut', { cwd: dir, env: gitless() });
    if (process.platform !== 'win32') {
      await fs.chmod(path.join(shut, '.git'), 0o555);
      const s = await start(shut);
      assert.match((await put(s, [{ text: 'a' }], [])).error, /is not there/);
      await fs.chmod(path.join(shut, '.git'), 0o755);
    }
    const apart = await start(main, { args: ['--queue', path.join(dir, 'apart.json')] });
    assert.deepEqual(await read(apart), []);
    await put(apart, [{ text: 'apart' }], []);
    assert.deepEqual(await read(a), after);
  } finally {
    for (const s of up) { s.server.kill(); await s.exited; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A quit in a worktree, against real servers and real git: the question
// carries what removing the worktree would delete, the forced request says
// remove or keep in one of two words, and a removal leaves the branch. The
// main working copy is asked nothing about worktrees and cannot be removed.
test('a quit in a worktree removes it or keeps it as told, and never the main working copy', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-leave-')));
  const main = path.join(dir, 'main');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  const exists = (p) => fs.access(p).then(() => true, () => false);
  const quit = (base, body) => fetch(`http://${base}/api/quit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json());
  try {
    await fs.mkdir(main);
    git('init -q');
    await fs.writeFile(path.join(main, '.gitignore'), 'node_modules\n');
    git('add .gitignore');
    git('commit -q -m x');
    for (const answer of ['keep', 'remove']) {
      const wt = path.join(dir, answer);
      git(`worktree add -q -b topic-${answer} ${answer === 'keep' ? '../keep' : '../remove'}`);
      // With a file in it: git lists no directory that is empty.
      await fs.mkdir(path.join(wt, 'node_modules'));
      await fs.writeFile(path.join(wt, 'node_modules', 'x.js'), '');
      await fs.writeFile(path.join(wt, 'notes.txt'), 'not committed\n');
      const s = await serve(wt, { agent: '/usr/bin/false' });
      try {
        assert.deepEqual(await quit(s.base, {}),
          { risk: [], worktree: { name: answer, path: wt, lose: ['1 untracked file', 'ignored node_modules/'], unpushed: 0 } });
        assert.deepEqual(await quit(s.base, { force: true, worktree: 'sideways' }), { error: 'worktree: remove or keep' });
        // One somebody locked is not offered, and not removed when asked.
        git(`worktree lock ../${answer}`);
        assert.deepEqual(await quit(s.base, { force: true, worktree: 'remove', lose: [] }), { error: 'this working copy is not a worktree prcoder can remove' });
        git(`worktree unlock ../${answer}`);
        // A remove says what it was shown would be lost, and is refused
        // without it. Shown less than is there now -- the agent wrote more
        // while the question was up -- it is asked again, not done.
        const lose = ['1 untracked file', 'ignored node_modules/'];
        assert.deepEqual(await quit(s.base, { force: true, worktree: 'remove' }), { error: 'lose: what the question said removing the worktree deletes' });
        assert.deepEqual(await quit(s.base, { force: true, worktree: 'remove', lose: ['ignored node_modules/'] }),
          { risk: [], worktree: { name: answer, path: wt, lose, unpushed: 0 } });
        assert.deepEqual(await quit(s.base, { force: true, worktree: answer, lose }), { quit: true, ...(answer === 'remove' && { removed: wt }) });
        assert.equal((await s.exited)[0], 0);
      } finally {
        s.server.kill();
      }
      assert.equal(await exists(wt), answer === 'keep', `${answer}: the worktree's directory`);
      assert.match(git('branch --list'), new RegExp(`topic-${answer}`), 'its branch stays either way');
    }
    assert.deepEqual(git('worktree list --porcelain').match(/^worktree .*$/gm), [`worktree ${main}`, `worktree ${path.join(dir, 'keep')}`]);
    // The main working copy: no worktree in the question, so with nothing at
    // risk there is no question, and a request to remove it is refused.
    const s = await serve(main, { agent: '/usr/bin/false' });
    try {
      assert.deepEqual(await quit(s.base, { force: true, worktree: 'remove', lose: [] }), { error: 'this working copy is not a worktree prcoder can remove' });
      assert.deepEqual(await quit(s.base, {}), { quit: true });
      await s.exited;
    } finally {
      s.server.kill();
    }
    assert.ok(await exists(path.join(main, '.gitignore')));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// `prcoder --worktree`, started for real in a throwaway repo's main working
// copy: the server that answers is in the worktree it made, the main working
// copy is where it was, and a quit there, with nothing in the worktree that
// git lacks, takes the worktree away without a question since prcoder made
// it. Then a pull request: the worktree is made first and gh's checkout runs
// in it. PRCODER_WORKTREES keeps all of it out of the real ~/.prcoder.
test('--worktree starts in a worktree it makes, on the branch or pull request, and a quit tidies it away', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-wtstart-')));
  const main = path.join(dir, 'main');
  const base = path.join(dir, 'worktrees');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  const exists = (p) => fs.access(p).then(() => true, () => false);
  const ask = (at, route, body) => fetch(`http://${at}${route}`, body === undefined ? {}
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const pr = { url: 'https://github.com/o/r/pull/7', number: 7, headRefName: 'other', isCrossRepository: false };
  // repoInfo's `repo view`, pullRequestFor's `pr view`, and the checkout,
  // which stands in for gh's by making the branch where it is run. The poll's
  // own calls fail, which leaves the pane empty and the start as it was.
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr view") echo '${JSON.stringify(pr)}';;
  "pr checkout") git checkout -q -b other;;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    await withGh(gh, async () => {
      const wt = worktreeDir(base, main, 'topic');
      const s = await serve(main, { agent: '/usr/bin/false', args: ['--worktree', 'topic'], env: { PRCODER_WORKTREES: base } });
      try {
        const who = await ask(s.base, '/api/whoami');
        assert.deepEqual([who.repo, who.top], [wt, wt]);
        assert.equal(git('symbolic-ref --short HEAD', wt), 'topic');
        assert.equal(git('symbolic-ref --short HEAD'), 'main', 'the working copy it was started in has not moved');
        assert.equal(typeof JSON.parse(await fs.readFile(path.join(wt, '.prcoder', 'worktree.json'), 'utf8')).made, 'string');
        assert.deepEqual((await ask(s.base, '/api/worktrees')).map((w) => [w.name, w.branch, w.here]), [['main', 'main', false], ['topic', 'topic', true]]);
        // What is added here goes into the repository's queue, so the quit
        // has nothing to ask about it, and it is there once the worktree has
        // gone. So is what an older prcoder, still running here, wrote to a
        // queue of the worktree's own after this one started.
        const put = await fetch(`http://${s.base}/api/queue`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ text: 'still to do' }], base: [] }) });
        assert.ok(put.ok, `queue write: ${put.status}`);
        await fs.writeFile(path.join(wt, '.prcoder', 'queue.json'), JSON.stringify({ version: 1, items: [{ text: 'from before' }] }));
        // prcoder's own, and nothing in it git lacks: gone with the quit, unasked.
        assert.deepEqual(await ask(s.base, '/api/quit', {}), { quit: true, removed: wt });
        assert.equal((await s.exited)[0], 0);
      } finally {
        s.server.kill();
      }
      assert.equal(await exists(wt), false);
      const shared = JSON.parse(await fs.readFile(path.join(main, '.git', 'prcoder', 'queue.json'), 'utf8'));
      assert.deepEqual(shared.items.map((i) => [i.text, i.from]), [['still to do', 'topic'], ['from before', 'topic']]);
      assert.match(git('branch --list'), /topic/);

      // The same, with a commit on its branch that no remote has: nothing
      // would be lost, and it is asked about all the same, saying so. Then
      // with a file git lacks as well.
      git('init -q --bare ../hub.git');
      git('remote add origin ../hub.git');
      git('push -q origin main');
      const again = await serve(main, { agent: '/usr/bin/false', args: ['-w', 'topic'], env: { PRCODER_WORKTREES: base } });
      try {
        assert.equal(git('symbolic-ref --short HEAD', wt), 'topic', 'the branch it left, in a worktree made again');
        git('commit -q --allow-empty -m "only here"', wt);
        assert.deepEqual(await ask(again.base, '/api/quit', {}), { risk: [], worktree: { name: 'topic', path: wt, lose: [], unpushed: 1 } });
        await fs.writeFile(path.join(wt, 'notes.txt'), 'x');
        assert.deepEqual(await ask(again.base, '/api/quit', {}), { risk: [], worktree: { name: 'topic', path: wt, lose: ['1 untracked file'], unpushed: 1 } });
        assert.deepEqual(await ask(again.base, '/api/quit', { force: true, worktree: 'keep' }), { quit: true });
        await again.exited;
      } finally {
        again.server.kill();
      }
      assert.ok(await exists(wt));

      // A pull request: its worktree is named for its branch, and gh checks it out there.
      const forPr = worktreeDir(base, main, 'other');
      const third = await serve(main, { agent: '/usr/bin/false', args: ['--worktree', '7'], env: { PRCODER_WORKTREES: base } });
      try {
        assert.equal((await ask(third.base, '/api/whoami')).top, forPr);
        assert.equal(git('symbolic-ref --short HEAD', forPr), 'other');
        assert.equal(git('symbolic-ref --short HEAD'), 'main');
      } finally {
        third.server.kill();
        await third.exited;
      }
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A fork's pull request, as gh checks one out: fetched from
// refs/pull/<n>/head straight into a local branch, tracking that ref, with no
// remote-tracking ref for its commits. Quit with nothing changed and before
// any poll has read the pull request, the worktree is one prcoder made with
// nothing git lacks and nothing on this machine alone, so it goes unasked.
// Counted against --remotes, the pull request's two commits were "on no
// remote", and the quit asked about it every time.
test('a quit removes a fork pull request\'s clean worktree unasked', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-forkquit-')));
  const main = path.join(dir, 'main');
  const base = path.join(dir, 'worktrees');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  const exists = (p) => fs.access(p).then(() => true, () => false);
  const pr = { url: 'https://github.com/o/r/pull/9', number: 9, headRefName: 'main', isCrossRepository: true };
  // The checkout makes the branch the way gh does for a fork: two commits
  // only it has, and the pair of settings that say which pull request it is.
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr view") echo '${JSON.stringify(pr)}';;
  "pr checkout") git checkout -q -b someone-main && \\
    git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false commit -q --allow-empty -m one && \\
    git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false commit -q --allow-empty -m two && \\
    git config branch.someone-main.remote origin && git config branch.someone-main.merge refs/pull/9/head;;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    git('init -q --bare ../hub.git');
    git('remote add origin ../hub.git');
    git('push -q origin main');
    await withGh(gh, async () => {
      const wt = worktreeDir(base, main, 'pr-9');
      const s = await serve(main, { agent: '/usr/bin/false', args: ['--worktree', '9'], env: { PRCODER_WORKTREES: base } });
      try {
        assert.equal(git('symbolic-ref --short HEAD', wt), 'someone-main');
        const quit = await fetch(`http://${s.base}/api/quit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        assert.deepEqual(await quit.json(), { quit: true, removed: wt });
        assert.equal((await s.exited)[0], 0);
      } finally {
        s.server.kill();
      }
      assert.equal(await exists(wt), false);
      assert.match(git('branch --list someone-main'), /someone-main/, 'the branch stays, with its commits');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// `--worktree <branch>` with gh failing at everything, as offline: a branch
// needs nothing from GitHub, so the start goes ahead where a plain `prcoder`
// would. Before, the failed `gh repo view` ended the run with exit 2.
test('--worktree starts on a branch when gh cannot be asked anything', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-wtoffline-')));
  const main = path.join(dir, 'main');
  const base = path.join(dir, 'worktrees');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    git('checkout -q -b topic');
    git('commit -q --allow-empty -m "on topic"');
    git('checkout -q main');
    await withGh(() => 'echo "error connecting to api.github.com" >&2; exit 1', async () => {
      // And --base reaches worktreeFor: the stacked branch is made from topic.
      for (const [branch, ...more] of [['topic'], ['brand-new'], ['stacked', '--base', 'topic']]) {
        const wt = worktreeDir(base, main, branch);
        const s = await serve(main, { agent: '/usr/bin/false', args: ['--worktree', branch, ...more], env: { PRCODER_WORKTREES: base } });
        try {
          assert.equal((await fetch(`http://${s.base}/api/whoami`).then((r) => r.json())).top, wt);
          assert.equal(git('symbolic-ref --short HEAD', wt), branch);
          assert.equal(git('rev-parse HEAD', wt), git(`rev-parse ${branch === 'brand-new' ? 'main' : 'topic'}`));
        } finally {
          s.server.kill();
          await s.exited;
        }
      }
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// Create PR on a branch stacked on another compares against that branch,
// as the Stack tab finds it, not the default branch: a pull request from
// `--worktree impl --base idea` would otherwise carry idea's commits too. A
// bare repo at .../o/r.git is origin, so its owner is the base repository's;
// one at .../fork/r.git is a fork's, whose branches the base repository's
// compare page cannot name. What GitHub says of a branch's pull requests --
// open, merged -- is a file per head in the stub's directory, none being none:
// a branch the walk finds is the base only while it is open and origin has it,
// and a backup of this branch is passed over for the branch under both.
test('Create PR compares a stacked branch against the branch it is built on', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-cmpbase-')));
  const main = path.join(dir, 'main');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  const create = (at) => fetch(`http://${at}/api/pr/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json());
  const gh = (stub) => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr list") h=; for a; do case "$a" in --head=*) h="\${a#--head=}";; esac; done
    [ -n "$h" ] || { echo "gh $* was not expected" >&2; exit 9; }
    cat "${stub}/head-$h" 2>/dev/null || echo '[]';;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  const states = (stub, branch, ...list) => fs.writeFile(path.join(stub, `head-${branch}`),
    JSON.stringify(list.map((state) => ({ state, isCrossRepository: false }))));
  try {
    await fs.mkdir(path.join(dir, 'o'));
    git(`init -q --bare -b main ${path.join(dir, 'o', 'r.git')}`, dir);
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m one');
    git(`remote add origin ${path.join(dir, 'o', 'r.git')}`);
    git('push -q origin main');
    git('checkout -q -b idea');
    git('commit -q --allow-empty -m idea');
    git('push -q origin idea');
    git('checkout -q -b impl');
    git('commit -q --allow-empty -m "impl, not pushed"');
    await withGh(gh, async (stub) => {
      const s = await serve(main, { agent: '/usr/bin/false' });
      try {
        // impl's reflog says only HEAD, so idea's open pull request is what vouches for it.
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/main...o:impl?expand=1', pushed: true, base: 'main' });
        await states(stub, 'idea', 'OPEN');
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/idea...o:impl?expand=1', pushed: false, base: 'idea' });
        // A backup of impl from before its newest commit is the walk's first
        // guess, and has neither a pull request nor the reflog.
        git('push -q origin impl:impl-backup');
        git('commit -q --allow-empty -m "impl, after the backup"');
        git('push -q origin impl');
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/idea...o:impl?expand=1', pushed: false, base: 'idea' });
        // idea merged, or deleted on GitHub while this clone still remembers it.
        await states(stub, 'idea', 'MERGED');
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/main...o:impl?expand=1', pushed: false, base: 'main' });
        await states(stub, 'idea', 'OPEN');
        git('branch -q -D idea', path.join(dir, 'o', 'r.git'));
        assert.ok(git('rev-parse --verify --quiet refs/remotes/origin/idea'));
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/main...o:impl?expand=1', pushed: false, base: 'main' });
        // One cut from the default branch compares against it, as before.
        git('checkout -q -b solo main');
        git('commit -q --allow-empty -m solo');
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/main...o:solo?expand=1', pushed: true, base: 'main' });
        // In a clone of a fork, the default branch, whatever git can tell.
        git(`clone -q --bare ${path.join(dir, 'o', 'r.git')} ${path.join(dir, 'fork', 'r.git')}`, dir);
        git(`remote set-url origin ${path.join(dir, 'fork', 'r.git')}`);
        git('checkout -q impl');
        assert.deepEqual(await create(s.base), { url: 'https://github.com/o/r/compare/main...fork:impl?expand=1', pushed: false, base: 'main' });
      } finally {
        s.server.kill();
        await s.exited;
      }
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A quit that removes a worktree waits for the agent to be gone first. This
// agent, told to stop, writes a scratch directory, takes a second, and
// cleans it up, as a real one tidying its own files does. It waits with
// `wait`, which a trapped signal interrupts at once; a foreground `sleep`
// held the trap back until the removal was done, and the test passed without
// the fix. Removed while it
// was still at it, the unforced removal of a clean worktree was refused over
// the scratch file, and the worktree that should have gone stayed.
test('a quit removes its worktree only once the agent has exited', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-wtwait-')));
  const main = path.join(dir, 'main');
  const base = path.join(dir, 'worktrees');
  const agent = path.join(dir, 'agent.sh');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  const exists = (p) => fs.access(p).then(() => true, () => false);
  const gh = (stub) => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr list") h=; for a; do case "$a" in --head=*) h="\${a#--head=}";; esac; done
    [ -n "$h" ] || { echo "gh $* was not expected" >&2; exit 9; }
    cat "${stub}/head-$h" 2>/dev/null || echo '[]';;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  const states = (stub, branch, ...list) => fs.writeFile(path.join(stub, `head-${branch}`),
    JSON.stringify(list.map((state) => ({ state, isCrossRepository: false }))));
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    await fs.writeFile(agent, '#!/bin/sh\ntrap \'kill $! 2>/dev/null; mkdir -p scratch; touch scratch/x; sleep 1; rm -rf scratch; exit 0\' HUP TERM\necho ready\nwhile :; do sleep 100 & wait $!; done\n', { mode: 0o755 });
    await withGh(gh, async () => {
      const wt = worktreeDir(base, main, 'topic');
      const s = await serve(main, { agent, args: ['--worktree', 'topic'], env: { PRCODER_WORKTREES: base } });
      try {
        // A tab, so that there is an agent, and its first output, so that its trap is set.
        await new Promise((resolve, reject) => {
          const ws = new WebSocket(`ws://${s.base}/pty`);
          ws.onmessage = (e) => String(e.data).includes('ready') && resolve();
          ws.onerror = reject;
        });
        // And the page's own socket, as the page opens beside the agent's:
        // whoami counts that, which is what `prcoder cleanup` lists.
        await new Promise((resolve, reject) => {
          const page = new WebSocket(`ws://${s.base}/page`);
          page.onopen = resolve;
          page.onerror = reject;
        });
        assert.equal((await fetch(`http://${s.base}/api/whoami`).then((r) => r.json())).tabs, 1);
        // Asked, since the tab is a risk; the answer is remove, and the
        // removal is the unforced one, as the worktree was clean when asked.
        const r = await fetch(`http://${s.base}/api/quit`, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ force: true, worktree: 'remove', lose: [] }) });
        assert.deepEqual(await r.json(), { quit: true, removed: wt });
        assert.equal((await s.exited)[0], 0);
      } finally {
        s.server.kill();
      }
      assert.equal(await exists(wt), false, 'removed, once the agent had cleaned up and gone');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// A start that checks out is refused while another prcoder runs in the same
// working copy -- found by the top level, not the directory, since one in a
// subdirectory moves the same files under the other's agent. Before, `prcoder
// 7` in `sub/` read sub/.prcoder's records, found none, and checked out.
test('a start in a subdirectory is refused while a prcoder runs at the top of the working copy', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { withGh } = await import('./stub-gh.js');
  const pr = { url: 'https://github.com/o/r/pull/7', number: 7, headRefName: 'other', isCrossRepository: false };
  // repoInfo's `repo view` and pullRequestFor's `pr view`; anything else --
  // the checkout this refuses -- fails the test with gh's exit 9.
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr view") echo '${JSON.stringify(pr)}';;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  // withServer waits for the server to exit, so the run ends by stopping it.
  const { result } = await withGh(gh, () => withServer(async (server, base, dir) => {
    const sub = path.join(dir, 'sub');
    await fs.mkdir(sub);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
    const out = await promisify(execFile)('node', [fileURLToPath(new URL('../server.js', import.meta.url)), '7', '--no-open'],
      { cwd: sub, env: { ...env, PRCODER_AGENT_BIN: '/usr/bin/false' }, timeout: 15_000 })
      .then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
    server.kill();
    return out;
  }));
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /^prcoder: another prcoder is already running in this working copy \(in .*\), at http:\/\/localhost:\d+.*; use that one, or quit it first\.$/m);
  assert.match(result.stderr, /^To start #7 in a worktree instead, run: prcoder --worktree 7$/m);
});

/**
 * `prcoder 7 --no-open` in a fresh repository, with gh stubbed to find #7 on
 * another branch, after `before(dir)` has set the scene; `{ code, stderr }`.
 * For a start refused before it checks out: anything past repoInfo and
 * pullRequestFor fails with gh's exit 9.
 */
async function refusedStart(before) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { withGh } = await import('./stub-gh.js');
  const pr = { url: 'https://github.com/o/r/pull/7', number: 7, headRefName: 'other', isCrossRepository: false };
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr view") echo '${JSON.stringify(pr)}';;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-refused-'));
  try {
    execSync('git init -q', { cwd: dir, env: gitless() });
    await before(await fs.realpath(dir));
    return await withGh(gh, () => promisify(execFile)('node', [fileURLToPath(new URL('../server.js', import.meta.url)), '7', '--no-open'],
      { cwd: dir, env: { ...gitless(), PRCODER_AGENT_BIN: '/usr/bin/false' }, timeout: 15_000 })
      .then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr })));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// One still starting has no URL yet, so the refusal does not say "use that
// one" as it does for one that is running: it said so for both, and pointed
// at nothing. The record is this test's own pid with no port, which is what
// a starting prcoder leaves (writeRunning(top, null)).
test('a start refused for a prcoder still starting here says to wait for it', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { writeRunning } = await import('../store.js');
  const result = await refusedStart((top) => writeRunning(top, null));
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, new RegExp(`^prcoder: another prcoder is starting in this working copy \\(pid ${process.pid}\\); ` +
    'wait for it and use that one, or quit it first\\.$', 'm'));
  assert.match(result.stderr, /^To start #7 in a worktree instead, run: prcoder --worktree 7$/m);
});

// The other prcoder's `pr` is whatever answered on its port, and the refusal
// goes to the terminal, so only a number is put in it: here a string carrying
// an escape sequence (one that would retitle the terminal) is left out. The
// answer is a stand-in on this test's own record.
test('a start refused for another prcoder here names its pull request only by number', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const http = await import('node:http');
  const { once } = await import('node:events');
  const { writeRunning } = await import('../store.js');
  let top;
  const fake = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ prcoder: true, repo: top, top, branch: 'main', pr: '\u001b]0;x\u0007' }));
  });
  fake.listen(0);
  await once(fake, 'listening');
  try {
    const result = await refusedStart(async (dir) => {
      top = dir;
      await writeRunning(dir, fake.address().port);
    });
    assert.equal(result.code, 2, result.stderr);
    assert.ok(!result.stderr.includes('\u001b'), JSON.stringify(result.stderr));
    assert.match(result.stderr, /^prcoder: another prcoder is already running in this directory, at http:\/\/localhost:\d+ on main; use that one/);
  } finally {
    fake.close();
  }
});

// The pane's Switch is startOnPr, as a start is: held to this clone's
// repositories case-blind (a URL spelled `O/R` where gh says `o/r` used to be
// "not one of this clone's repositories"), and refused over uncommitted work
// before gh is asked to check anything out. In a spawned server, since the
// in-process one in api.test.js would check out this working tree.
test('the pane\'s Switch is a start\'s checkout, held to the repositories case-blind', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const pr = { url: 'https://github.com/o/r/pull/7', number: 7, headRefName: 'other', isCrossRepository: false };
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  "pr view") echo '${JSON.stringify(pr)}';;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  const { result } = await withGh(gh, () => withServer(async (server, base, dir) => {
    await fs.writeFile(path.join(dir, 'a.txt'), 'staged\n');
    execSync('git add a.txt', { cwd: dir, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) });
    const res = await fetch(`http://${base}/api/pr/switch`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://github.com/O/R/pull/7' }),
    });
    server.kill();
    return res.json();
  }));
  assert.match(result.error, /^#7 is on other, and 1 uncommitted file on \S+ is in the way; commit or stash it first$/);
});

// A quit tells every tab before it kills anything, with a close code of its
// own, and that code is all a page has to tell prcoder quitting from its agent
// exiting (ws.onclose in public/app.js). So does an exit that skips quit():
// closing the terminal prcoder runs in (SIGHUP). Two tabs' sockets each time.
test('a quit, or a signal, closes every tab\'s socket with QUIT_CODE', async () => {
  const { QUIT_CODE } = await import('../public/ui.js');
  // In an object: resolved with the promise itself, tab() would wait for the
  // close rather than the open, and nothing here closes it.
  const tab = (base) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}/pty`);
    const closed = new Promise((r) => { ws.onclose = (e) => r([e.code, e.reason]); });
    ws.onopen = () => resolve({ closed });
    ws.onerror = reject;
  });
  // The two tabs' close codes, after `end` is done to a server with both open.
  const tabsAfter = (end) => async (server, base) => {
    const tabs = [(await tab(base)).closed, (await tab(base)).closed];
    await end(server, base);
    return Promise.all(tabs);
  };
  const told = [[QUIT_CODE, 'prcoder quit'], [QUIT_CODE, 'prcoder quit']];

  assert.deepEqual(await withServer(tabsAfter(async (_, base) => {
    const r = await fetch(`http://${base}/api/quit`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"force":true}',
    });
    assert.deepEqual(await r.json(), { quit: true });
  })), { result: told, code: 0 });
  assert.deepEqual(await withServer(tabsAfter((server) => server.kill('SIGHUP'))), { result: told, code: 130 });
});

// The queue is every worktree's, and this prcoder hears of a change made in
// another at its next poll, which with its tab hidden never comes. So a quit
// reads the file, and lists what it last knew only when that cannot be read --
// still knew, that is, after polls that could not read it either, and that
// told the page so.
// The staged file is something to ask about, so that the first two quits
// only list and ask.
test('a quit lists the queue as it is in the file, not as this prcoder last heard', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { withGh } = await import('./stub-gh.js');
  const { writeQueue, readQueue } = await import('../queue.js');
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  *) echo '[]';; esac`;
  const { result, code } = await withGh(gh, () => withServer(async (server, base, dir) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; });
    const post = (body) => fetch(`http://${base}/api/quit`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).then((r) => r.json());
    // What a quit prints, once `text` is in it.
    const listing = async (body, text) => {
      const from = out.length;
      const answer = await post(body);
      for (let i = 0; i < 100 && !out.slice(from).includes(text); i++) await new Promise((r) => setTimeout(r, 20));
      return { answer, said: out.slice(from) };
    };
    const file = path.join(dir, '.git', 'prcoder', 'queue.json');
    execSync('git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false commit -q --allow-empty -m x', { cwd: dir, env: gitless() });
    await fs.writeFile(path.join(dir, 'staged'), '');
    execSync('git add staged', { cwd: dir, env: gitless() });
    await writeQueue(file, { items: [{ text: 'since ticked' }], base: [] });
    const poll = () => fetch(`http://${base}/api/status`).then((r) => r.json());
    const polled = await poll();
    assert.deepEqual(polled.queue?.map((i) => i.text), ['since ticked'], polled.error);
    const read = await readQueue(file);
    await writeQueue(file, { items: [{ ...read[0], done: true }, { text: 'since added' }], base: read });
    const now = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, now.replace('{', ''));
    const unread = [await poll(), await poll()].map((s) => s.queue);
    const broken = await listing({}, 'since ticked');
    await fs.writeFile(file, now);
    const mended = await listing({}, 'since added');
    await post({ force: true });
    return { unread, broken, mended };
  }, { stdio: ['ignore', 'pipe', 'ignore'] }));
  assert.equal(code, 0);
  assert.deepEqual(result.unread, [null, null], 'the page is told the file cannot be read');
  assert.match(result.broken.said, /1 item on Local.*\n +since ticked/);
  assert.equal(result.broken.answer.risk.length, 1, 'and it still asks');
  assert.match(result.mended.said, /1 item on Local, in \S+queue\.json \(and 1 completed\):\n +since added/);
  assert.doesNotMatch(result.mended.said, /since ticked/);
});

// The close frame queues behind whatever the socket has not yet written, so a
// server that exits as soon as it has sent it loses it under a burst of the
// agent's output, and the page sees a bare 1006 and offers a Start that
// reaches nothing. Here the agent floods the terminal while the tab reads
// nothing, so megabytes are queued when the quit comes; the tab reads on a
// moment later, and the last frame must still be QUIT_CODE. Until 2026-11-10 quit()
// exited once stdout had drained, and this tab got no close frame at all.
// A raw socket, not a WebSocket: that reads as fast as it can, and the backlog
// is the point.
test('a quit\'s close frame reaches a tab that is behind on the agent\'s output', async () => {
  const fs = await import('node:fs/promises');
  const net = await import('node:net');
  const os = await import('node:os');
  const path = await import('node:path');
  const { randomBytes } = await import('node:crypto');
  const { QUIT_CODE } = await import('../public/ui.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stubDir = await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-flood-'));
  const flood = path.join(stubDir, 'agent');
  await fs.writeFile(flood, '#!/bin/sh\nhead -c 16000000 /dev/zero | tr \'\\000\' x\nexec sleep 600\n', { mode: 0o755 });
  try {
    const { result } = await withServer(async (_, base) => {
      const [host, port] = base.split(':');
      const sock = net.connect(Number(port), host);
      // One listener for the whole run: a 'data' event with nobody listening
      // is lost.
      const chunks = [];
      sock.on('data', (b) => chunks.push(b));
      const ended = new Promise((r) => sock.on('close', r));
      sock.write(`GET /pty HTTP/1.1\r\nHost: ${base}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      for (let i = 0; i < 100 && !Buffer.concat(chunks).includes('\r\n\r\n'); i++) await sleep(20);
      sock.pause();
      await sleep(1500);   // the flood, queueing in the server
      const r = await fetch(`http://${base}/api/quit`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"force":true}',
      });
      assert.deepEqual(await r.json(), { quit: true });
      // A tab can be slow to read -- busy, or in the background -- and the
      // server has to wait for it. Half a second is well past the moment the
      // old quit() was gone, and well inside the 2s it now waits at most.
      await sleep(500);
      sock.resume();
      await ended;
      // The server's frames, unmasked, after the handshake's reply.
      const all = Buffer.concat(chunks);
      let at = all.indexOf('\r\n\r\n') + 4;
      let read = 0;
      let close = null;
      while (at + 2 <= all.length) {
        const op = all[at] & 0x0f;
        let len = all[at + 1] & 0x7f;
        let head = 2;
        if (len === 126) { len = all.readUInt16BE(at + 2); head = 4; }
        else if (len === 127) { len = Number(all.readBigUInt64BE(at + 2)); head = 10; }
        if (at + head + len > all.length) break;   // cut off mid-frame
        if (op === 8) close = all.readUInt16BE(at + head);
        else read += len;
        at += head + len;
      }
      return { close, behind: read > 4_000_000 };
    }, { agent: flood });
    assert.deepEqual(result, { close: QUIT_CODE, behind: true });
  } finally {
    await fs.rm(stubDir, { recursive: true, force: true });
  }
});

// Quitting prints Local rather than asking about it: the queue is on disk, so
// nothing is lost, and the list is what you would want to copy from.
test('quitting lists what is on Local, with links, and nothing when it is empty', () => {
  assert.deepEqual(queueSummary([]), []);
  assert.deepEqual(queueSummary([{ text: 'done', done: true }]), []);
  const lines = queueSummary([
    { text: 'Fix the flaky test', issue: 91, issueUrl: 'https://github.com/o/r/issues/91' },
    { text: 'ticked', done: true }, { text: 'gone', deleted: true }, { text: 'plain' },
  ], '/r/.git/prcoder/queue.json');
  assert.equal(lines[0], 'queue    2 items on Local, in /r/.git/prcoder/queue.json (and 1 completed, 1 deleted):');
  assert.deepEqual(lines.slice(1).map((l) => l.trim()),
    ['Fix the flaky test  https://github.com/o/r/issues/91', 'plain']);
  assert.equal(queueSummary([{ text: 'one' }], '/work/q.json')[0], 'queue    1 item on Local, in /work/q.json:');
});

// Shift-Enter puts newlines in an item, and an unindented second line would
// read as an item of its own.
test('a multi-line item on Local is indented as one item', () => {
  const [, item] = queueSummary([{ text: 'fix login\nalso check logout', issueUrl: 'https://x/1' }]);
  assert.equal(item, '           fix login\n           also check logout  https://x/1');
});

// The y/N is for what quitting costs, and says what `y` does to a session.
test('the quit question names only what quitting costs', () => {
  assert.deepEqual(quitRisks({}), []);
  assert.deepEqual(quitRisks({ tabs: 1, ahead: 2 }), ['1 browser tab — its Claude session ends', '2 unpushed commits']);
  assert.deepEqual(quitRisks({ tabs: 2, dirty: 1 }), ['2 browser tabs — their Claude sessions end', '1 uncommitted file']);
});

// A quit in a worktree can remove it, and git removes ignored files without a
// word, so the question names each kind of thing that would go. The queue is
// not one: it is the repository's.
test('the quit question in a worktree says what removing it would delete', () => {
  assert.deepEqual(worktreeLosses({}), []);
  assert.deepEqual(worktreeLosses({ changed: 1, untracked: 2, ignored: ['.env', 'node_modules/'] }),
    ['1 uncommitted change', '2 untracked files', 'ignored .env, node_modules/']);
  assert.deepEqual(worktreeLosses({ ignored: ['.env', 'a/', 'b/', 'c/', 'd/'] }), ['ignored .env, a/, b/ and 2 more']);
  // A detached HEAD's commits that no branch has do go with it, and come first.
  assert.deepEqual(worktreeLosses({ orphaned: 2, untracked: 1 }), ['2 commits on no branch', '1 untracked file']);
  // Commits on its branch and no remote stay, and are said after, as staying.
  assert.equal(leaveQuestion([], { name: 'topic', lose: [], unpushed: 1 }),
    'quit, and [r]emove worktree topic or [k]eep it? [N]  it has nothing git lacks; its branch stays, with 1 commit that is on no remote ');
  assert.match(leaveQuestion([], { name: 'topic', lose: ['1 untracked file'], unpushed: 3 }),
    /removing it deletes 1 untracked file; its branch stays, with 3 commits that are on no remote $/);
  assert.equal(leaveQuestion(['1 unpushed commit'], { name: 'topic', lose: ['1 untracked file', 'ignored .env'] }),
    'quit, and [r]emove worktree topic or [k]eep it? [N]  1 unpushed commit; removing it deletes 1 untracked file, ignored .env ');
  // The keys are inside the first of an 80-column line, whatever follows.
  assert.equal(leaveQuestion([], { name: 'topic', lose: [] }), 'quit, and [r]emove worktree topic or [k]eep it? [N]  it has nothing git lacks ');
});

// `prcoder cleanup` for real, from a directory that is no checkout at all
// (it is about every repository's worktrees, so it runs before that refusal),
// with nobody to answer; and a start in a repository with a worktree prcoder
// made and nobody is in, which says so in a line once it is up.
test('cleanup runs from anywhere, and a start counts its repository\'s idle worktrees', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { markMade } = await import('../store.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-idle-')));
  const main = path.join(dir, 'main');
  const root = path.join(dir, 'worktrees');
  const git = (args) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd: main, env: gitless(), encoding: 'utf8' }).trim();
  const server = new URL('../server.js', import.meta.url).pathname;
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    const wt = worktreeDir(root, main, 'left');
    git(`worktree add -q -b left ${wt}`);
    await markMade(wt);

    const nowhere = path.join(dir, 'nowhere');
    await fs.mkdir(nowhere);
    const c = spawn('node', [server, 'cleanup'], { cwd: nowhere, env: { ...gitless(), PRCODER_WORKTREES: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    c.stdout.on('data', (b) => { said += b; });
    const [code] = await once(c, 'exit');
    assert.equal(code, 0);
    assert.match(said, new RegExp(`clean +${wt} \\(left\\): nothing git lacks`));
    assert.ok(await fs.access(wt).then(() => true, () => false), 'no answer, so not removed');

    const s = spawn('node', [server, '--no-open'], { cwd: main, env: { ...gitless(), PRCODER_PORT: '0', PRCODER_AGENT_BIN: '/bin/cat', PRCODER_WORKTREES: root },
      stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    s.stdout.on('data', (b) => { out += b; });
    try {
      for (let i = 0; i < 100 && !out.includes('is idle'); i++) await new Promise((r) => setTimeout(r, 100));
      assert.match(out, /^1 worktree prcoder made for this repository is idle; `prcoder cleanup` lists them and removes what you say$/m);
    } finally {
      s.kill();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// `prcoder cleanup` on a worktree a prcoder is still running in, with no tab
// open: it offers to quit that prcoder, through its own POST /api/quit, so
// its own question about its worktree is the one answered. Clean, that
// prcoder removes it unasked as it goes; with a file git lacks, the question
// comes back here, and k keeps it. A tab opened while that question waits
// stops the quit: that prcoder refuses it, since the answer sent says none is
// open, and cleanup's own look came before the question went up.
test('cleanup quits a prcoder with no tab open, and its own quit decides the worktree', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { PassThrough, Writable } = await import('node:stream');
  const { withGh } = await import('./stub-gh.js');
  const { cleanup } = await import('../worktrees.js');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'prcoder-cleanquit-')));
  const main = path.join(dir, 'main');
  const base = path.join(dir, 'worktrees');
  const git = (args, cwd = main) => execSync(`git -c user.name=t -c user.email=t@prcoder.invalid -c commit.gpgsign=false ${args}`,
    { cwd, env: gitless(), encoding: 'utf8' }).trim();
  const exists = (p) => fs.access(p).then(() => true, () => false);
  const gh = () => `case "$1 $2" in
  "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"o/r","parent":null}';;
  *) echo "gh $* was not expected" >&2; exit 9;; esac`;
  // cleanup's side of the conversation: what it has said, and a line typed
  // back once it has said `phrase`.
  const talk = () => {
    const input = new PassThrough();
    const t = { input, text: '' };
    t.output = new Writable({ write(chunk, _, done) { t.text += chunk; done(); } });
    t.until = async (phrase) => {
      for (let i = 0; i < 200 && !t.text.includes(phrase); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(t.text.includes(phrase), `never said ${phrase}:\n${t.text}`);
    };
    t.when = async (phrase, line) => {
      await t.until(phrase);
      input.write(`${line}\n`);
    };
    return t;
  };
  try {
    await fs.mkdir(main);
    git('init -q -b main');
    git('commit -q --allow-empty -m x');
    await withGh(gh, async () => {
      for (const branch of ['tidy', 'holding', 'opened']) {
        const wt = worktreeDir(base, main, branch);
        const s = await serve(main, { agent: '/usr/bin/false', args: ['--worktree', branch], env: { PRCODER_WORKTREES: base } });
        let tab;
        try {
          if (branch !== 'tidy') await fs.writeFile(path.join(wt, 'notes.txt'), 'x');
          const t = talk();
          const done = cleanup({ root: base, input: t.input, output: t.output });
          await t.when(`quit the prcoder at http://${s.base}, in ${wt}? It has no tab open. [y/N] `, 'y');
          const question = `quit it, and [r]emove ${wt} or [k]eep it? [N]  removing it deletes 1 untracked file `;
          if (branch === 'opened') {
            // The page's own socket, with no agent behind it: a tab at the exit bar.
            await t.until(question);
            tab = new WebSocket(`ws://${s.base}/page`);
            await new Promise((res, rej) => { tab.onopen = res; tab.onerror = rej; });
            t.input.write('k\n');
          } else if (branch === 'holding') await t.when(question, 'k');
          await done;
          assert.match(t.text, new RegExp(`in use +${wt} \\(${branch}\\): prcoder at http://${s.base}, no tab open, so left alone`));
          if (branch === 'opened') {
            assert.match(t.text, /not quit: 1 tab is open on this prcoder now/);
            assert.equal((await (await fetch(`http://${s.base}/api/whoami`)).json()).tabs, 1, 'that prcoder is still up');
          } else {
            assert.equal((await s.exited)[0], 0, 'that prcoder quit');
          }
          if (branch === 'tidy') assert.match(t.text, new RegExp(`quit the prcoder at http://${s.base}, which removes ${wt} as it goes`));
          if (branch === 'holding') assert.match(t.text, new RegExp(`quit the prcoder at http://${s.base}$`, 'm'));
        } finally {
          tab?.close();
          s.server.kill();
        }
        assert.equal(await exists(wt), branch !== 'tidy', `${branch}: removed only when clean`);
        // So the next case's cleanup is not first asked about this one.
        if (branch !== 'tidy') git(`worktree remove --force ${wt}`);
      }
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
