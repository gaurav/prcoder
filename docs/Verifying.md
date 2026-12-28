# How this repo checks itself

`npm test` is `node --test --test-concurrency=4 "test/**/*.test.js"`, and every part of that is
load-bearing:

- **Not `node --test test/`.** On Node 26 a directory argument is resolved as a module and dies
  with `Cannot find module`.
- **Not bare `node --test`,** which walks the *whole* working directory, so a scratch checkout under
  `data/` became a second copy of the suite: 386 tests, and one failure on the vendored-xterm path
  check because the clone had no `node_modules` (2026-09-18). Node 26 has no
  `--test-exclude-glob` to exclude it; the flag is gone, and `node --help` lists no replacement.
- **Quoted,** because the glob has to reach node unexpanded. `sh` has no `**`, so unquoted it
  collapses to whatever one directory it matches; that run reported 1 test and passed.
- **Double quotes,** for the same reason the `postinstall` script is Node: single quotes are not
  quotes to cmd.exe.
- **`--test-concurrency=4`,** because the browser suite runs as four files, a half per engine, and
  Node's default of one fewer than the CPUs is three on CI's four-vCPU runner: one half waited
  for another, and the step took 124s where its slowest half took 85s
  ([#213](https://github.com/gaurav/prcoder/issues/213)). It replaces the default everywhere, and
  locally that costs nothing: on twelve cores the whole suite took 54s at 4 and 55-56s at the
  default of 11, two runs each (2026-11-22), since the slowest browser half sets the pace either
  way. **Before the glob, not after:** a flag after it is silently ignored (`npm test --
  --test-concurrency=4` changes nothing), and `NODE_OPTIONS` refuses this one outright.

[test/CLAUDE.md](../test/CLAUDE.md) has what discovery picks up and why that keeps the drivers in
`tools/`.

The suite covers everything that can be checked without a browser or a tty, and one thing that
needs a browser: `test/browser/suite.js` opens the real page from a server started in-process, with
the API routes and the `/pty` and `/page` sockets answered by Playwright from a fixture, so it needs no `gh`, no
`claude` and no PTY. It runs once per engine and in two halves, from `chromium-1.test.js`,
`chromium-2.test.js`, `firefox-1.test.js` and `firefox-2.test.js`, so that the halves run side by
side ([#213](https://github.com/gaurav/prcoder/issues/213)): `secondHalf()` in the suite is the
split, and a test on the shared `page` has to sit above it. It skips with a note when Playwright
or that engine is missing; CI installs both. A `--test-name-pattern` run finds a test only in
the file for its half. Its blind spot is the
fixture, which is shaped by hand from what `/api/status` answers today, so a field the server
renames and the client follows still passes. A stub `gh` ([#54](https://github.com/gaurav/prcoder/issues/54))
is what closes that.

One browser test is `node --test --test-name-pattern="<part of its name>" test/browser/chromium-1.test.js`
-- `-2` for a test below `secondHalf()`, and add the `firefox-` file of the same half for both
engines. **A pattern that matches no test in a file passes it with nothing run**, and naming the
other half's file is the easy way to get one, so count the tests the run reports before taking it
as a pass.

It exits, rather than sitting with a live browser and no output
([#230](https://github.com/gaurav/prcoder/issues/230)), because `after()` in `suite.js` waits for
`before()`. When no test in a file matches, `node:test` runs the `after()` hooks without waiting for
an async `before()`, so a teardown that did not wait would close nothing, and the server and browser
the setup went on to start would hold the process open. `test/browser/halves.test.js` runs a fully
filtered half and fails if it does not exit. A run that prints nothing for a minute is some other
hang: [A run that prints nothing](#a-run-that-prints-nothing) says what to capture before stopping it.

To show a new browser test catches the bug it is for, stash the fix and run the test several
times in both engines, not once. A race passes on the old code some of the time: the test for the
queue's clamped scroll offset failed on the old code in Firefox one run in three, and was
rewritten to fail every time (2026-11-23).

Read why it failed, too, not only that it did. Old code run from a clone under `data/` needs a
`node_modules` of its own, a link to this one's included: Node finds the packages in the parent
directory, but the server serves the page's vendor files from its own root, so without one the page
never starts and every browser test there fails on a 30 s timeout, whatever the code does.

## A run that prints nothing

A test run that has printed nothing for a minute is hung, not slow: a whole `npm test` takes a
minute or two, and one browser half filtered by `--test-name-pattern` takes seconds. Don't wait it
out. Open hangs are tracked in [#230](https://github.com/gaurav/prcoder/issues/230).

First, if the run was filtered, check that the pattern matches a test in each file it was given. A
file where nothing matches should pass with nothing run, as described above; if one hangs,
`after()`'s wait has been lost, and `test/browser/halves.test.js` should be failing.

Otherwise, before stopping it:

1. Keep the exact command, and list what is still alive with
   `ps -ax -o pid,ppid,etime,command | grep -E "[.]test[.]js|[c]hrome-headless-shell|[p]laywright_firefox"`.
   Each half is a `node` process whose command line ends in its file name, so this says which
   halves are stuck and whether their browsers are up.
2. Stop it by PID, not by a `pkill` pattern: another session may be running the suite in this
   clone at the same time. Kill the `node --test` runner and then each half it names: a half
   outlives its runner, and goes on holding its server and browser.
3. Run the same command again once, and note whether it passes.
4. Add the command, the date, the OS, `node --version`, the process list and the rerun's result to
   #230.

To see what holds a half open, run it from a file in `data/` that sets `PRCODER_TEST_BROWSER` and
`PRCODER_TEST_HALF` as the half's file does, imports `../../test/browser/suite.js`, and prints
`process.getActiveResourcesInfo()` from an `unref()`'d timer before calling `process.exit()`. That
is how the filtered-half hang was found: a server socket and a browser process still open after
every `after()` had run.

## Reading the CSS is not verification

Three UI changes shipped in this repo "verified" by reading the stylesheet, and none of them worked.
Every screenshot taken since has found something reading the CSS had not, from HTML comments
rendering as literal text to `_for_` showing its underscores.

So anything whose correctness is a fact about what a browser or a terminal actually does gets
driven, not reasoned about. The [run-prcoder skill](../.claude/skills/run-prcoder/SKILL.md) is the
short form of this file for an agent about to run the drivers, and a change to how a driver is
launched or what it stubs belongs there too.

## The drivers

Each driver's header says what it does and why; this is what each one reaches, and what it
cannot. They share `tools/driver.mjs`, which refuses a port that is already held and stubs
`PRCODER_AGENT_BIN` ([tools/CLAUDE.md](../tools/CLAUDE.md)). **The UI's controls hit the live PR**, so a
stray click edits a description on GitHub: undo what you write, or stay read-only.

**`node tools/browser.mjs [label]`** drives the UI in a real browser and writes PNGs to
`data/shots/<label>/` (`tools/shots.mjs` says how labels are kept and pruned). It prints what it
measures, with a comment at each check saying which regression the check catches.

- **Firefox by default**, because a Firefox-only caret bug survived every Chromium screenshot
  ([public/CLAUDE.md](../public/CLAUDE.md)). `PRCODER_PLAYWRIGHT=chromium` forces the other, and
  running both is worth the second minute. On macOS 27, Firefox starts only with the app-data
  workaround every launch takes from `firefoxEnv()` (#80);
  [tools/firefox-runner](../tools/firefox-runner/README.md) has the cause and the re-check, and
  [#61](https://github.com/gaurav/prcoder/issues/61) records the Firefox pass owed while it did
  not start.
- **Written against this repo's PR #1**: its sections, file groups and issue chips. The server
  follows the branch, so a run from a feature branch fails on the section count; `PRCODER_PR=1`
  runs it in a worktree under `data/` on PR #1's branch instead (`onPullRequest` in
  `tools/driver.mjs`), since prcoder checks out what it is started on and this tree must not move.
- **What it cannot reach.** Every file in PR #1 is one the pull request adds, so the diff pane's
  DIFF and DELETED views, the hunk outline and a `.tsx` file are `tools/diff-views.mjs`'s, below.
  The queue pane is driven against a queue of its own, `data/browser-queue.json` through
  `--queue`, seeded with an item in every tab, so a run never writes the queue of the repository
  it runs in.
- **It reports only a `pageerror`.** A Content-Security-Policy that blocks something is a console
  message, so it shows only as whichever later check needed what did not load
  ([#62](https://github.com/gaurav/prcoder/issues/62)). Add a `page.on('console')` for a run that
  changes the header.

**`node tools/diff-views.mjs`** drives the diff pane against
[#87](https://github.com/gaurav/prcoder/pull/87), a draft fixture that is never merged: a file
modified in two places (the DIFF view, the outline's rows, its gutter, its ✕ and *Outline*, and
*Wrap* on its one long line), a deleted one, an added `.tsx` file highlighted by the grammar built
on jsx and typescript, and two renames, one untouched and one with a line changed. Its base is an
orphan branch, so the fixture stays those files whatever happens to `main`, and the driver refuses
to start if the fixture has been closed. Run it for any change to what the diff pane draws.

**`node tools/no-pr.mjs`** drives the pane with **no** pull request, which `browser.mjs` cannot
reach from a branch that has one. It clones the remote into `data/main-clone` and runs this
tree's `server.js` there, so a row's checkout lands in the clone rather than your working copy. It
prints every row and the stack nested under each root, and drives the first row only: its `#N`
link, a dirty tree disabling its Switch but not the link, and its Switch checking the PR out. A
fault in a later row shows only in the printed list.

**`node tools/queue-states.mjs [label]`** drives the states on the queue's tags against the real
server and real GitHub, read-only, with a queue file of its own under `data/` (`PRCODER_QUEUE`), so
it runs from any branch and leaves the repository's queue alone. It checks the tags of references
whose state cannot change -- a merged pull request, one closed as a draft, issues closed both ways,
a number GitHub has none of -- and prints the ones that can. Thirty more items run the list past
the pane, to check that the first read leaves out the tags below the fold and a scroll asks about
them. It then waits out a poll on the Issues tab to see that no states are read there, and goes
back to Local, where nothing is asked, so a run is a minute and a half. It prints what each read
asked about. Run it for a change to
`refStates`, `POST /api/queue/states` or how the pane asks: the browser suite mocks that route, and
passed while this repository's own tags stayed plain on a first load.

**`node tools/shared-queue.mjs`** drives the queue two prcoders share: real servers in a throwaway
repository's main working copy and in a worktree of it, each with a page open, `gh` stubbed. It
checks an edit saved from a list older than what the other did, the worktree's items after a quit
removes it, a tab that outlived its prcoder, and an old queue moving in. Under half a minute, and it
exits 1 on a wrong answer. Run it for a change to `mergeQueue`, `save()` in `public/queue.js`, or
where the queue is kept: the browser suite mocks the server, and the unit tests have no page.

**`node tools/cli.mjs`** drives the terminal half in a real PTY, because the status block, the keys
and the quit prompt all switch off when stdout is not a tty, which is what every other driver's
server gets. It presses `t` and `f` with `PRCODER_TERMINAL` and `PRCODER_FILE_MANAGER` set to a
command that only records the path it is handed, which checks the keys and that the repo's path reaches the overrides whole,
without opening a window. So the platform's own terminal and file manager are not driven: a scratch
driver that presses either key without those set opens a real window on the machine running it.

**`node tools/choose.mjs`** drives `prcoder choose` in a PTY: the list this repo's open pull requests
make, a number that is not listed, then `q`. Never a number that is listed, since that is a `gh pr
checkout` of your working copy; a pick is seen through by hand, in a clone under `data/` when it
is not the branch you are on.

**`node tools/firefox-runner/probe.mjs`** is not a driver and boots no server. It asks only whether
anything on this machine can start Firefox, with and without the workaround, and is worth running
after a macOS, Firefox or Playwright update; [its README](../tools/firefox-runner/README.md) says
how to read it.

**`node tools/clipboard-probe.mjs`** is not a driver and boots no prcoder either. It holds the mouse
down on a blank page for 300ms and then 6s in Chromium and Firefox, and says whether each lets the
page write the clipboard when the button comes up and just after, which is why a copy from the
coding agent pane that a browser refuses offers a Copy button (`copyOrOffer` in `public/app.js`).
The suite stubs the clipboard, so it cannot see that. Worth running after a browser or Playwright
update.

**`node tools/tui-probe.mjs`** is not a driver either, and is the one check here that runs the real
agent: `claude`, logged in as you, in this repository. It types a line into the prompt box without
sending it, drags over it the way the page passes a drag on, and checks what the coding agent pane
assumes of Claude Code: that its fullscreen view reports the mouse, which is why the page sets
`macOptionClickForcesSelection`, and that the drag comes back as one OSC 52 with the line in it, which
is what the page's OSC 52 handler puts on the browser's clipboard and what parking a prompt by
pasting it rests on; and that a plain click sends none and a double-click does, since the page
takes an OSC 52 only after a drag or a double-click. On a Mac the line also lands on your clipboard through `pbcopy`. Run it after
a Claude Code update; `--screen` prints what the agent drew. The suite cannot see either, since its
agent is a stub that draws what the test tells it to.

## Figures worth re-measuring

Each figure here names the commit and date it was measured on; when you re-measure one, write the
new value, commit and date in its place, so the oldest figures are the ones that show their age.
Nobody is waiting on them, so re-measure one when other work makes it cheap: the server is
already up with `PRCODER_VERBOSE=2`, or a `browser.mjs` run is already printing the width.

- **A poll that reloads nothing costs eight subprocess calls with an open pull request**, nine
  with only a merged one (on a branch whose remote was deleted with the merge), ten on a branch
  without one that origin has, and eight on one never pushed; one more for a branch ahead of its
  remote, and the same clean tree or dirty (re-measured on `66b414b`, 2026-10-15, in a clone
  whose only repository is origin's; nodenorm-es's fork-headed branch was seven on `4d5c842`,
  before the open pull request's poll began asking where the branch pushes, and eight before
  #147). A poll that reloads the pull request adds
  `loadPr`'s GraphQL calls on top, and a poll that searches adds the search's. `PRCODER_VERBOSE=2`
  prints the count on every poll, so a change that adds a call shows up.
  The states on the queue's tags are not in that count: they are their own route, asked by the
  page beside the poll while Local or Completed is showing, and cost one `gh api graphql` for
  each repository the tab's items refer to, and one more for each fifty references past the
  first fifty in a repository. With another tab up, or no referenced item, it is none.
  A branch's open pull requests, once found, are read by URL, one `gh pr view` each, from
  `.prcoder/prs.json` (`lookupPrs` in `github.js`), and held to the branch's push target (one
  `for-each-ref`), so the eight holds however many repositories the clone has. The one chosen for
  the branch (the switcher, `prcoder <pr>`) is remembered with them, so a fork's checked out to
  `owner/name`, or a merged one beside an open one, is its one read like the rest, not a second
  `gh pr view` on top of every poll. The search by name
  (`branchPrs`) runs on a branch with none open -- which is every poll there, and what the nine,
  ten and eight are -- and on a branch with one only after a change of branch, ⟳, `r`, `g`, ten
  minutes, a change of state, or a read of one that fails anew. It is one `gh pr list` per repository the
  branch could have one in (`repos` from `repoInfo`), so a clone with a parent or a second GitHub
  remote pays one more, and with no open pull request a second pass per repository. Heads in a
  repository no remote names cost one local `cat-file` per page of them, which `snapshot` then
  reuses (`commitMemo` in `git.js`), and where the branch pushes is one `for-each-ref`
  (`pushRepo`); `snapshot` reads HEAD itself, beside the tree's status, after the poll's own read.
  A repository whose first five rows are all strangers -- a fork's clone on `main`, asking a big
  parent -- is asked once more, a page deep and without the checks, and any of the branch's found
  only there costs a `gh pr view` for its checks (`branchPrs`): on every poll while the branch
  has none open, and on each search once it has.
- **The checks are most of what the poll's cheap call fetches.** It asks for them on every poll
  (#120): the `gh pr view <url>` that reads an open pull request prs.json remembers, and the
  search's `gh pr list` when it runs. On cli/cli#14571's 39 checks they took the `gh pr list`
  answer from 110 bytes to 11.6KB and the call from about 0.41s to 0.64s, medians of seven runs
  each (gh 2.102.0, re-measured on `3b1995a`, 2026-10-14, before the poll read by URL; the
  `gh pr view` has not been timed); prcoder's one check is 293 bytes. The
  call count above cannot show this growing, so time
  `gh pr view <url> --json number,headRefOid,updatedAt,statusCheckRollup` on a PR with many
  checks, and
  `gh pr list --head <branch> --state open --json number,headRefOid,updatedAt,statusCheckRollup`
  with `--limit 5` on a branch name many forks share, since that
  first page carries up to five strangers' rollups before prcoder drops them.
  The same call asks whether the pull request merges, for the Checks tab's *Mergeable* row, and
  that costs little: `gh pr view <url> --json number,url,headRefOid,updatedAt,statusCheckRollup`
  took 0.55s and 0.54s on this repository's #209, and 0.58s and 0.57s with `,state,mergeable`
  added, 39 bytes more; on cli/cli#14571 it was 0.77s and 0.68s without and 0.73s and 0.71s
  with, so nothing that shows beside the checks (medians of seven runs, each pair run twice,
  gh 2.106.0, 2026-12-04).
- **The PRs tab's listing takes seconds on a repository with many open.** On
  NCATSTranslator/Babel's 60 open pull requests, `repoPulls`'s one GraphQL call took 5.5–6.0s and
  answered 315KB; the same call without `additions deletions changedFiles` took 3.0–3.6s, without
  `mergeStateStatus` 1.6–4.2s, and with neither 0.5–1.3s, the bodies and the hundred files per pull
  request costing nothing to speak of (measured by hand with `gh api graphql`, two runs each, on
  2026-10-19 before the tab was built; this repository's six take under a second). Through the
  route in a shallow clone of Babel, `POST /api/pulls` took 5441ms cold and 4758ms with `fresh`,
  and 1ms from the file (on `297714f`, 2026-10-19). That is why the switcher keeps `gh pr list`
  and the tab opens from `.prcoder/pulls.json`, which the page reads as it opens, for the tab's
  count: the 1ms call on every load, and the cold one only in a clone with no `pulls.json` yet.
  Time it with `PRCODER_VERBOSE=2`, which prints the route's milliseconds, on a page load and on
  a visit to the tab with ⟳.
- **The description's prose is 568px wide in Firefox and 567px in Chromium**, in an 864px pane
  (re-measured on `a96dc21`, 2026-10-14). `browser.mjs` prints it every run; a line-length cap is not something the
  stylesheet can be read for.

## What else is checked, and where

Each unit test file says at its top what it pins. Two run the server itself:
`test/api.test.js` over real HTTP in-process, including the `Origin` and `Host` refusals
([Security.md](Security.md)), and `test/queue-local.test.js` in a scratch directory with `gh` and
`git` stubbed to fail, asserting that the routes which only read or rewrite the queue never reach
either. Filing an item with ◎ reaches GitHub on purpose, and is not driven. So does the read of
the states on the queue's tags, `POST /api/queue/states`, which the same file holds to one kind of
`gh` call, no `git`, nothing at all for a queue with no reference in it, and an unchanged list.
`test/api.test.js` also opens a real `/pty`, with settings `sessionArgs` refuses, so the claim is
that it closes with 1008 before the spawn. The exit bar's "Start coding agent" and Quit are
`test/browser/suite.js`'s, against a mock socket that closes the way an exiting agent does, or
with `QUIT_CODE` the way a quitting prcoder does. That a quit, and a SIGHUP, really send
`QUIT_CODE` to every tab is `test/cli.test.js`'s, against a real server in a throwaway repo, with
real sockets -- and that the code still arrives at a tab megabytes behind on the agent's output,
which a server that exits as soon as it has sent the close loses. The worktree line's list is
checked there too, with two real servers: one in a throwaway repo's main working copy and one in
a worktree of it, each asked for the list, so that one finds the other by its running record.
A quit that removes its worktree is there as well, against real git: the question's account of
what would go, the directory gone and the branch kept after `remove`, both left after `keep`, and
the main working copy refusing to be removed. `--worktree` is started for real there too, in a
throwaway repo with `PRCODER_WORKTREES` inside the test's own directory: for a branch, where the
server that answers is in the worktree and a quit tidies it away unasked, and for a pull request,
with a stub gh whose checkout makes the branch. What the worktree is made from in each case --
this clone's branch, origin's, or a new one from origin's default branch as origin has it now --
is `test/git.test.js`'s, against a bare repository standing in for origin. That git deletes a worktree's ignored files without
a word is pinned in `test/git.test.js`, dated, since the question exists because of it. Which key
does what at the terminal's three-way question is `test/term.test.js`'s (`press`). That the
question appears in a real terminal, and that `k` then leaves the worktree and `r` removes it and
keeps its branch, is `tools/cli.mjs`'s last step, in a throwaway repository under `data/`.

Some things were checked against the real thing rather than a stub, and the evidence sits next to
the code:

- GitHub's diff-anchor scheme: pinned, with the date, in `test/files.test.js`.
- The shape of Claude Code's `history.jsonl` and the `ai-title` lines of a transcript, neither
  documented: observed on 2026-11-07, and that the title changes partway through a session, so
  the last line counts, on 2026-11-15 (the header of `history.js` says what); pinned as the
  reader's guards in `test/history.test.js`. The drivers and `test/browser/suite.js` never read the
  real file: `claudeConfig` in `tools/driver.mjs` writes a fixture under
  `data/claude-config/<port>/`, one per server, and points `CLAUDE_CONFIG_DIR` at it, and the suite
  answers `/api/history` itself.
- `gh pr view --json files` stops at 100 files, so the file list is paged by hand: the dated check
  against a real 110-file pull request is in the comment on `prFiles` in `github.js`. The test
  in `test/github.test.js` replays it with a stub, and does not ask GitHub again.
- `git ls-remote`'s branch argument is a pattern, not a ref name: `remoteBranchHead` in `git.js`.
- git's exit codes, which differ per command: `answer` in `git.js`.
- The exit bar's settings reaching the agent's argv: `sessionArgs` in `server.js`.
- A patch rebuilt from local git when GitHub sends none: `localPatch` in `git.js`, and the
  comparison against GitHub's own patches in commit 7d3df58.
- Which CSS keeps a dotfile's leading dot in place: `fileRow` in `public/filelist.js`.
- Which CSS keeps a repository's name when its owner will not fit: the `.pr-repo` chip in
  `public/style.css`, and its test in `test/browser/suite.js`.
