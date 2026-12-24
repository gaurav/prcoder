// What prcoder takes and shows at the command line: its own flags, the port a
// repo gets, and the status block pinned under the log.
//
// Everything after the first `--` is the agent's, untouched; everything before
// it is ours and parsed strictly, so a flag's value is never read as a PR
// target and an agent flag in the wrong place is an error that says where it
// goes, not a session started with the wrong PR.
//
// All of it pure, so test/cli.test.js checks it without starting a server;
// server.js does the listening and term.js does the drawing.

import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { syncPhrase, sides, prRepo } from './public/pr.js';
import { counts, TABS } from './public/items.js';

export const VERSION = createRequire(import.meta.url)('./package.json').version;

// ponytail: one entry. The name is what #21 (a channel for the agent to drive
// prcoder) and #30 (other agents) key per-agent behaviour off;
// PRCODER_AGENT_BIN still picks the executable.
export const AGENTS = ['claude'];

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
  agent: { type: 'string', default: 'claude' },
  port: { type: 'string' },
  'no-open': { type: 'boolean' },
  'no-history': { type: 'boolean' },
  queue: { type: 'string' },
  worktree: { type: 'string', short: 'w' },
  base: { type: 'string' },
  verbose: { type: 'boolean', short: 'v', multiple: true },
};

export function usage() {
  return `usage: prcoder [<pr> | choose | --worktree <branch|pr> [--base <ref>]] [--port <n>] [--no-open] [--no-history] [--queue <file>] [-v] [--agent <name>] [-- <agent args>]
       prcoder cleanup

  <pr>             check out this pull request (number, URL or branch) and start on it
  choose           list the open pull requests, and pick the one to check out
  cleanup          list the worktrees prcoder made that no prcoder is in, from any
                   directory, and remove the ones you say
  -w, --worktree <branch|pr>
                   start in a git worktree on this branch, or this pull request (number
                   or URL), made if there is none; this working copy stays as it is.
                   Made under ~/.prcoder/worktrees                env PRCODER_WORKTREES
    --base <ref>   make a new branch from this branch, tag or commit, not the default
                   branch: a branch stacked on another
  --port <n>       listen on this port for this run          env PRCODER_PORT
  --no-open        print the URL, don't open a browser        env PRCODER_NO_OPEN=1
  --no-history     don't read the agent's prompt history     env PRCODER_NO_HISTORY=1
  --queue <file>   keep the queue here, not .prcoder/        env PRCODER_QUEUE
  -v, --verbose    narrate; -vv for debug                     env PRCODER_VERBOSE=1|2
  --agent <name>   the coding agent: ${AGENTS.join(', ')}              env PRCODER_AGENT_BIN names the executable
  -h, --help       -V, --version

Everything after -- goes to the agent untouched:
  prcoder 42 --port 4000 -- --effort high --model fable

PRCODER_BROWSER=<cmd> opens the URL with a command of your own instead of the platform's,
PRCODER_TERMINAL=<cmd> is the terminal t opens, and PRCODER_FILE_MANAGER=<cmd> what f
opens the repo with.`;
}

const BASE_WANTS = '--base wants a branch, tag or commit';

export function parseCli(argv) {
  const cut = argv.indexOf('--');
  const mine = cut < 0 ? argv : argv.slice(0, cut);
  const agentArgs = cut < 0 ? [] : argv.slice(cut + 1);
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ args: mine, options: OPTIONS, allowPositionals: true }));
  } catch (e) {
    // Node's own hint is about positionals ("place it after '--'"); ours is
    // about the agent, which is what a stray --effort almost always is.
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      const flag = /^Unknown option '([^']+)'/.exec(e.message)?.[1] ?? '?';
      throw new Error(`unknown option ${flag}; flags for the agent go after --, as in: prcoder [pr] -- ${flag} …`);
    }
    // Node's own advice for a value it took for a flag is `--worktree=-XYZ`,
    // which is the one spelling refused below. Its words name the flag as
    // written for that (`'-w' argument is ambiguous`), and by both names for
    // a value missing at the end (`'-w, --worktree <value>' argument
    // missing`), which the pattern once missed.
    if (e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && /'(-w, )?--worktree[ ']|'-w'/.test(e.message)) {
      throw new Error('--worktree wants a branch, or a pull request\'s number or URL');
    }
    if (e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && /'--base[ ']/.test(e.message)) throw new Error(BASE_WANTS);
    if (e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') throw new Error(e.message);
    throw e;
  }
  if (positionals.length > 1) {
    throw new Error(`unexpected argument ${positionals[1]}; one pull request at most, and flags for the agent go after --`);
  }
  // The two words that are subcommands and not pull requests. A branch called
  // `choose` or `cleanup` is still reachable by its pull request's number or URL.
  const choose = positionals[0] === 'choose';
  const cleanup = positionals[0] === 'cleanup';
  if (!AGENTS.includes(values.agent)) throw new Error(`unknown agent ${values.agent}; supported: ${AGENTS.join(', ')}`);
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    throw new Error(`--port wants a port number, not ${values.port}`);
  }
  if (values.queue === '') throw new Error('--queue wants a file path');
  // A value git or gh would read as a flag of its own is refused here, not
  // left to them: `--worktree=--force` gets past parseArgs, which only stops
  // one written as a separate word.
  if (values.worktree !== undefined && !/^[^-\s]\S*$/.test(values.worktree)) {
    throw new Error('--worktree wants a branch, or a pull request\'s number or URL');
  }
  // One way to say what to start on. With both, which pull request the
  // worktree was for would be a guess.
  if (values.worktree !== undefined && positionals.length) {
    throw new Error(`--worktree ${values.worktree} already says what to start on; ${positionals[0]} is one too many`);
  }
  // --base says what a new branch is made from, so it means nothing without
  // one to make; taken and ignored, it would start on the wrong commit.
  if (values.base !== undefined && !/^[^-\s]\S*$/.test(values.base)) throw new Error(BASE_WANTS);
  const worktree = values.worktree === undefined ? undefined : worktreeTarget(values.worktree);
  if (values.base !== undefined && !worktree) throw new Error('--base is for a new branch: prcoder --worktree <branch> --base <ref>');
  if (values.base !== undefined && worktree.pr) throw new Error(`--base is for a new branch, and pull request ${values.worktree} has a base already`);
  return {
    target: choose || cleanup ? undefined : positionals[0],
    choose,
    cleanup,
    agent: values.agent,
    agentArgs,
    port,
    noOpen: !!values['no-open'],
    noHistory: !!values['no-history'],
    queue: values.queue,
    worktree: worktree && values.base !== undefined ? { ...worktree, base: values.base } : worktree,
    verbose: values.verbose?.length ?? 0,
    help: !!values.help,
    version: !!values.version,
  };
}

/**
 * What `--worktree`'s value names: `{ pr }` for a pull request -- all digits,
 * or a URL -- and `{ branch }` for anything else. Told apart here and not by
 * asking gh, as the positional is: a branch with no pull request is a thing to
 * start a worktree on, and "gh found none" and "gh could not be asked" must
 * not both end as a new branch of that name. A branch named in digits is the
 * one this cannot reach; its pull request's URL does.
 *
 * `#12` is pull request 12, as GitHub writes it. git allows it as a branch's
 * name, so it used to become a new branch called `#12` off the default branch.
 */
export const worktreeTarget = (value) => (/^#\d+$/.test(value) ? { pr: value.slice(1) }
  : /^\d+$/.test(value) || /^https?:\/\//.test(value) ? { pr: value } : { branch: value });

/**
 * The environment the agent is started with: prcoder's own, with TERM set to
 * what the page's xterm is, and without the variables that say "you are in
 * tmux" or "in screen". prcoder may have been started inside one of those, but
 * the agent draws to the browser's xterm, not to it, and those variables make
 * it talk to a terminal that is not there. Claude Code, seeing $TMUX, copies a
 * drag with `tmux load-buffer` and sends its OSC 52 wrapped in tmux's DCS
 * passthrough, which xterm drops. 2.1.341 also sends a bare OSC 52 beside the
 * wrapped one, which the page does take (read on 2026-12-10 from the agent's
 * raw output during tools/tui-probe.mjs's drag, with `TMUX` left set), so the
 * copy works either way today; this keeps it working if the bare one goes.
 * The probe starts the agent with this too, so run inside tmux it still sees
 * what the page will.
 */
export const agentEnv = (env) => {
  const { TMUX, TMUX_PANE, STY, ...rest } = env;
  return { ...rest, TERM: 'xterm-256color' };
};

/**
 * What to say at startup when `--worktree` (or `-w`) is among the agent's
 * arguments, or null. After `--` it is Claude Code's flag: the agent makes a
 * worktree of its own and moves into it once it has started, and prcoder,
 * which is told nothing, goes on showing the branch of the directory it was
 * started in -- the pane on one branch and the agent editing another, with
 * nothing on screen to say so. Passed on untouched all the same: the line
 * after `--` is the agent's, and someone may want exactly that.
 */
export const agentWorktree = (agentArgs) => (agentArgs.some((a) => a === '--worktree' || a === '-w' || a.startsWith('--worktree='))
  ? '--worktree after -- goes to the coding agent, which will move into a worktree of its own: the pull request pane' +
    ' stays on this directory\'s branch, not the agent\'s. To start prcoder itself in a worktree, put it before --: prcoder --worktree <branch|pr>'
  : null);

/**
 * The directory `--worktree` makes a worktree in: under `base`
 * (`~/.prcoder/worktrees`, or PRCODER_WORKTREES), in a directory for the
 * repository -- its main working copy's name, and eight hex of a hash of that
 * path, so two clones called the same do not share one -- and then a name for
 * the worktree: the branch's, or `pr-<n>` for a fork's pull request. Whatever
 * is not a letter, digit, dot, dash or underscore becomes a dash, so
 * `feature/x` is one directory, `feature-x`. Two branches can come to the same
 * name; the second is refused, since the directory is there (worktreeFor).
 *
 * Outside the repository on purpose. Inside it, a coding agent started in
 * the worktree reads the instruction files of every directory above -- the
 * main working copy's, on another branch -- and whatever walks the main
 * working copy without reading .gitignore finds a second copy of the code.
 */
export function worktreeDir(base, main, name) {
  const repo = `${path.basename(main)}-${createHash('sha1').update(main).digest('hex').slice(0, 8)}`;
  return path.join(base, repo.replace(/[^\w.-]+/g, '-'), name.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'worktree');
}

/**
 * Where a repo's port starts from: a hash of its path, so the first run in a
 * clone picks a port of its own without asking anyone. What the repo then
 * *uses* is `.prcoder/port.json` -- see listenOnRepoPort() in server.js. This
 * stays pure so the seed can be checked without a disk.
 *
 * The range is above 10080 on purpose. Browsers refuse a fixed list of
 * well-known ports outright, and Firefox says only "This address is
 * restricted" -- nothing on screen connects that to prcoder, and the old
 * 1618-2617 range held four of them (1719, 1720, 1723, 2049). The list is the
 * WHATWG fetch standard's, shared by Firefox, Chrome and Safari, and 10080 is
 * its highest entry. macOS hands out ephemeral ports from 49152, so 10240-14335
 * is clear at both ends.
 */
export const PORT_BASE = 10240;
export const PORT_SPAN = 4096;

export function portFor(repo) {
  return PORT_BASE + createHash('sha1').update(repo).digest().readUInt16BE(0) % PORT_SPAN;
}

/**
 * Every port in the range, starting at this repo's seed and wrapping. Only a
 * first run walks past the first entry, and only until something binds.
 */
export function portCandidates(repo) {
  const first = portFor(repo) - PORT_BASE;
  return Array.from({ length: PORT_SPAN }, (_, n) => PORT_BASE + (first + n) % PORT_SPAN);
}

/**
 * How long ago the block was last true. Nothing under two minutes, because a
 * poll runs every sixty seconds and an age that is always on screen is an age
 * nobody reads.
 */
export const ago = (ms) => {
  if (!(ms >= 120_000)) return null;
  const mins = Math.round(ms / 60_000);
  return mins < 60 ? `checked ${mins}m ago` : `checked ${Math.round(mins / 60)}h ago`;
};

/**
 * The colour a repository's name is drawn in, by its owner, so every repo of
 * one organization shares one and the window for a related repo is the same
 * colour as this one's. Four, each legible on a light and on a dark
 * background -- yellow is lost on white and plain blue on black -- so two
 * organizations can share one; the name beside it still tells them apart.
 * sha1, as portFor hashes, so the colour is the same in every clone.
 */
export const OWNER_COLOURS = ['cyan', 'green', 'magenta', 'blueBright'];
export const ownerColour = (nameWithOwner) => {
  const owner = String(nameWithOwner ?? '').split('/')[0];
  return OWNER_COLOURS[createHash('sha1').update(owner).digest()[0] % OWNER_COLOURS.length];
};

/**
 * The block pinned under the log: everything status() worked out anyway, for
 * the terminal that is otherwise sat idle for the whole session. Pure, so the
 * wording is testable without a tty. Lines as term.js takes them: strings,
 * or segments where something is styled (plain() there reads the text).
 */
export function statusLines(s, u = {}) {
  // padEnd, not a slice: a label longer than the column has to push the row out
  // rather than lose its tail, or `PR #10000` prints as a real-looking `PR #1000`.
  const row = (label, ...rest) => `${label.padEnd(8)} ${rest.filter(Boolean).join('   ')}`;
  // The same predicates the pane's tabs use, so the block and the tab strip
  // cannot report the queue differently.
  const q = counts(s.queue ?? []);

  // The base as the pane's head labels it (sides): bare in origin's repository,
  // `upstream:main` or `owner:main` elsewhere. The pull request's own line
  // names its repository when it is not the one on the first row.
  const base = s.pr ? sides(s.pr, s.remotes).base : s.defaultBranch;
  const where = s.pr && prRepo(s.pr) !== s.nameWithOwner ? prRepo(s.pr) : '';
  return [
    // The repository first, bold and in its owner's colour (ownerColour), and
    // `prcoder` nowhere on the row: with several of these windows open, the
    // eye landed on `prcoder` in the label column of every one, and the name
    // after it had to be read to find the window for a repo. The window's
    // title says the repo too (term.title). `prcoder` with no repository is
    // the poll that has not answered yet.
    [{ text: s.nameWithOwner ?? 'prcoder', style: ['bold', ownerColour(s.nameWithOwner)] }, '   ' + [
      s.branch ? `${s.branch} → ${base}` : 'detached HEAD',
      [syncPhrase(s), s.dirtyFiles?.length && `${s.dirtyFiles.length} uncommitted`]
        .filter(Boolean).join(' · ')].filter(Boolean).join('   ')],
    s.pr ? row(`PR ${where}#${s.pr.number}`, s.pr.title) : row('PR', 'none for this branch'),
    s.pr && row('', s.pr.url),
    row('queue', `${q.local} local · ${q.done} done`),
    // The age belongs next to the tab count because the tab is the cause: the
    // browser polls only while its tab is visible, so backgrounding it stops
    // the clock on every number above while the socket stays open and the count
    // keeps cheerfully saying `1 tab`.
    row('serving', u.local, u.tabs ? `${u.tabs} tab${u.tabs > 1 ? 's' : ''}` : 'no tab open', ago(u.age)),
    // Rows of their own: on the serving row the legend ran past 80 columns and
    // clip() cut it off at exactly the keys someone had not found yet. The ` · `
    // is what makes a one-letter key findable -- two spaces apart, they blurred
    // into the words -- and with `g` one row of them ran to 83. So the legend is
    // split by kind: what prcoder does, then everything that opens something.
    row('keys', 'q quit · r refresh · v verbose'),
    row('open', 'o prcoder · g github · t terminal · f folder'),
    u.moved && row('', u.moved),
  ].filter(Boolean);
}

/** The variable that overrides each of `t` and `f` with a command of your own. */
export const OPEN_REPO_VARS = { terminal: 'PRCODER_TERMINAL', folder: 'PRCODER_FILE_MANAGER' };

/** Where an override from OPEN_REPO_VARS finds the repo's path: see openRepoArgs. */
export const REPO_ENV = 'PRCODER_REPO';

/**
 * The argv that opens the repo in the platform's file manager (`folder`) or in
 * a terminal there (`terminal`), or null where prcoder has no command for it
 * yet. Pure, so the table is testable off the platform it names.
 *
 * `custom` is that one's variable from OPEN_REPO_VARS: a command line of your
 * own, on any platform, run through the shell like PRCODER_BROWSER with the repo's
 * path appended -- so it comes back as one string, not an argv. The path goes in
 * as a reference to REPO_ENV, which the caller sets, rather than as text: a
 * shell expands a variable's value once and never again, so no character in the
 * path can do anything. Quoting the text would do for sh, but there is no
 * quoting in cmd.exe that stops %NAME% expanding, and % is legal in a Windows
 * directory name.
 *
 * ponytail: Terminal.app is the only built-in terminal. iTerm, a Linux terminal
 * (there is no one command for one) or Windows Terminal are PRCODER_TERMINAL
 * until someone wants one without setting it.
 */
export function openRepoArgs(what, platform, dir, custom) {
  if (custom) return `${custom} ${platform === 'win32' ? `"%${REPO_ENV}%"` : `"$${REPO_ENV}"`}`;
  return {
    // xdg-open where it is the desktop's standard, and nowhere else: on AIX,
    // SunOS or Android it would be a guess, not a command.
    folder: {
      darwin: ['open', dir], win32: ['explorer', dir],
      linux: ['xdg-open', dir], freebsd: ['xdg-open', dir], openbsd: ['xdg-open', dir],
    }[platform] ?? null,
    terminal: { darwin: ['open', '-a', 'Terminal', dir] }[platform] ?? null,
  }[what];
}

/**
 * What quitting prints first: every item still on Local, one to a line with its
 * issue's link where it has one, so they are in the scrollback after prcoder
 * has gone -- to copy into an issue, or to see what to restart it for.
 * Quitting loses none of them, since the queue is on disk, so this is shown
 * rather than asked about (quitRisks). An empty Local prints nothing. `file`
 * is the queue's file when --queue moved it, since that is where to look next.
 * An item's later lines (Shift-Enter makes them) are indented with its first,
 * or each would read as an item of its own.
 */
export function queueSummary(items = [], file = '.prcoder/queue.json') {
  const q = counts(items);
  if (!q.local) return [];
  const rest = [q.done && `${q.done} completed`, q.deleted && `${q.deleted} deleted`].filter(Boolean);
  const head = `${'queue'.padEnd(8)} ${q.local} item${q.local > 1 ? 's' : ''} on Local, in ${file}` +
    `${rest.length ? ` (and ${rest.join(', ')})` : ''}:`;
  const indent = ' '.repeat(11);
  return [head, ...items.filter(TABS.local).map((i) =>
    `${indent}${i.text.replace(/\r?\n/g, `\n${indent}`)}${i.issueUrl ? `  ${i.issueUrl}` : ''}`)];
}

/**
 * What removing a worktree would delete that git does not have, as the
 * clauses of the question a quit in one asks: worktreeLoss's counts (git.js)
 * and `queue`, the queue's items when its file is in the worktree, of which
 * the ones on Local are counted, and `orphaned`, the commits of a detached
 * HEAD that no branch has. Empty when there is nothing: every other commit
 * is still on its branch, which stays. Three ignored paths are named and the rest counted,
 * since the ones worth a second thought (`.env`) sort first and the line is
 * one line.
 */
export function worktreeLosses({ changed = 0, untracked = 0, ignored = [], queue = [], orphaned = 0 } = {}) {
  const n = (count, what) => `${count} ${what}${count > 1 ? 's' : ''}`;
  const queued = counts(queue).local;
  return [
    // First: a commit is the one thing here nobody expects to lose. Only a
    // detached HEAD has any (commitsOnlyHere in git.js).
    orphaned && `${n(orphaned, 'commit')} on no branch`,
    changed && n(changed, 'uncommitted change'),
    untracked && n(untracked, 'untracked file'),
    ignored.length && `ignored ${ignored.slice(0, 3).join(', ')}${ignored.length > 3 ? ` and ${ignored.length - 3} more` : ''}`,
    queued && n(queued, 'queue item'),
  ].filter(Boolean);
}

/**
 * What removing a worktree costs, as `{ lose, moves }`, from worktreeLosses's
 * counts and the worktree's own queue. With a main working copy (`main`, its
 * path) to go to, the items on Local are moved to its queue on the way out
 * (moveQueue in worktrees.js), so they are not lost: `moves` is how many and
 * where to, `{ items, to }`, or null for none. A bare repository has no
 * main working copy, and there they are among what is lost. The one place
 * that is decided, for the quit and for `prcoder cleanup`.
 */
export function removalCost({ queue = [], main = null, ...loss }) {
  const items = counts(queue).local;
  return {
    lose: worktreeLosses({ ...loss, queue: main ? [] : queue }),
    moves: main && items ? { items, to: main } : null,
  };
}

/** `1 queue item`, `2 queue items`. */
export const queueItems = (n) => `${n} queue item${n > 1 ? 's' : ''}`;

/**
 * The terminal's question for a quit in worktree `wt` (`{ name, lose,
 * unpushed }`, `lose` being worktreeLosses): the three answers, then the usual risks and
 * what goes with the worktree. Any other key is no. The answers come first
 * because the block clips a line to the terminal's width, and a question cut
 * short of its keys is one answered blind; what is cut this way round is the
 * end of a list.
 */
export function leaveQuestion(risk, wt) {
  return `quit, and [r]emove worktree ${wt.name} or [k]eep it? [N]  ${[...risk, ...removalClauses(wt)].join('; ')} `;
}

/**
 * What removing worktree `wt` (`{ lose, moves, unpushed }`) deletes, what goes
 * to the main working copy's queue and what it leaves, as clauses: the quit's question says them after its risks, and
 * `prcoder cleanup` (worktrees.js) after each worktree it lists and asks about.
 */
export const removalClauses = (wt) => [
  wt.lose.length ? `removing it deletes ${wt.lose.join(', ')}` : 'it has nothing git lacks', ...stays(wt)];

/** The clauses for what a removal does not delete: the items it moves, and onlyHere's. */
export const stays = (wt) => [
  ...(wt.moves ? [`its ${queueItems(wt.moves.items)} move${wt.moves.items > 1 ? '' : 's'} to the queue in ${wt.moves.to}`] : []),
  ...onlyHere(wt)];

/**
 * The clause for a worktree's `unpushed` commits (commitsOnlyHere in git.js),
 * or none: they are not lost with it, so they are not in `lose`, but they are
 * why a worktree that is otherwise spotless is still asked about.
 */
export const onlyHere = (wt) => (wt.unpushed
  ? [`its branch stays, with ${wt.unpushed} commit${wt.unpushed > 1 ? 's' : ''} that ${wt.unpushed > 1 ? 'are' : 'is'} on no remote`] : []);

/**
 * What quitting would cost, as the clauses of the y/N: the Claude sessions the
 * open tabs hold, which end with it, and work only this working copy has. Not
 * the queue, which quitting does not touch (queueSummary).
 */
export function quitRisks({ tabs = 0, ahead = 0, dirty = 0 } = {}) {
  return [
    tabs && (tabs > 1 ? `${tabs} browser tabs — their Claude sessions end` : '1 browser tab — its Claude session ends'),
    ahead && `${ahead} unpushed commit${ahead > 1 ? 's' : ''}`,
    dirty && `${dirty} uncommitted file${dirty > 1 ? 's' : ''}`,
  ].filter(Boolean);
}
