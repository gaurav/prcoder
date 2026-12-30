---
name: run-prcoder
description: Launch the prcoder server and verify it (or a change to it) against this repo's real PR. Use when asked to run, start, smoke-test, or demo prcoder, or to confirm a change works in the running app.
---

# Running prcoder

prcoder serves the repo it is started in, and will not start outside a git
working tree (a scratch directory needs `git init` first): it reads the current branch's PR via
`gh` and spawns a real `claude` PTY per websocket connection. Run it from a
branch with an open PR -- most routes answer `no pull request for this branch`
otherwise. **Never hand it a pull request here** -- `node server.js 87`,
`prcoder 87`, a URL or a branch name: prcoder checks out the pull request it
is started on, and this directory is the owner's working copy. To see
another pull request, use `onPullRequest` in `tools/driver.mjs`, which
answers a worktree under `data/` on its branch; start `server.js` from this
tree with that as `cwd`, and no argument. `node server.js --worktree <n>` moves nothing here, but it is not
the drivers' way: it leaves a worktree under `~/.prcoder/worktrees` (set `PRCODER_WORKTREES` to a
directory under `data/` if you do try it), and a branch, behind it. The same goes for
`node server.js cleanup`: unset, it lists and offers to remove the owner's real worktrees in
every repository, so run it only with `PRCODER_WORKTREES` under `data/`. Test against this repo's own PRs; another repo only when its owner
has said so (CLAUDE.md).

## Launch

First see whether one is already up: `.prcoder/port.json` records this repo's
port, and `curl -s localhost:<port>/api/whoami` says if it is live. A running
server is the cheapest thing to verify against, and it serves `public/` from
disk, so a reload shows a client change. A second server started in the same
directory moves aside to another port rather than taking the recorded one.
Each running server also records its pid and port in `.prcoder/running/` at
the working copy's top level (from any subdirectory), which a `prcoder <pr>`
reads to refuse a checkout under it. A record with `"port": null` is one still
starting, and refuses a checkout too.

Otherwise:

```bash
PRCODER_NO_OPEN=1 PRCODER_PORT=17433 PRCODER_QUEUE=data/run-queue.json node server.js > data/prcoder.log 2>&1 &
sleep 2
curl -s localhost:17433/api/status | head -c 200   # pr, files, queue
lsof -ti :17433 | xargs kill                       # `kill %1` does not survive a Bash call
```

`/api/status` is the check worth making by hand: it is the one that needs a
live `gh` and a real PR. The rest -- the 404 and 500 shapes, static serving,
`/api/whoami`, the vendored xterm paths -- is `test/api.test.js`, so `npm test`
already covers it.

`PRCODER_NO_OPEN=1` stops it opening the user's browser. Without `PRCODER_PORT`
it takes the recorded port, writing one on the first run, and prints the URL on
stdout. For a look with the user's own eyes, leave it running and hand them that.

API shape: the `routes` table in `server.js`, keyed `"METHOD /path"`, JSON
in/out, errors as 500 `{error}`. Every handler but the few in `UNLOCKED` --
whoami, the `GET` status poll, the queue's reference lookup and the states on its tags, the Issues and
PRs tabs' listings, the PR pane's list of milestones, the milestone viewer's read of one, and the list of the repository's working copies -- is serialised, so one slow call delays the rest. `POST /api/status`
is the page's ⟳: a poll that also searches for the branch's pull requests,
where `GET` reads the ones `.prcoder/prs.json` remembers by URL. A page load
also reads, with no tab clicked, `/api/history`, the last `/api/pulls`
listing and `/api/worktrees` at once, and `/api/issues` about three seconds
after the first status, for the tabs' counts, and then `/api/history` again
every five seconds while the History column is open, which it is by default; a
`PRCODER_VERBOSE=2` log shows all four. With an item about an issue or a pull
request on Local whose state no listing gave, it also reads `/api/queue/states`
for the tags on screen: real `gh`, read-only, about whatever the queue file
refers to -- start with `--queue` (or `PRCODER_QUEUE`) naming a file under
`data/` to drive it without the owner's own queue, which is what `node
tools/queue-states.mjs` does.

## Verifying a change

```bash
npm test                   # node --test --test-concurrency=4 "test/**/*.test.js"; docs/Verifying.md says why.
                           # Includes test/browser/, one suite run in Chromium and in Firefox, in two halves each;
                           # each run skips with a note when its browser is missing
                           # (npx playwright install chromium firefox)
node --check public/*.js   # the client files the tests do not import
```

For the diff pane: under Files, a `.js` or `.md` file opens under **NEW** with
coloured tokens, and a `.txt` (any extension `language` in `public/diff.js`
does not list) opens plain. Prism loads on that first click, so a 404 in the
vendor map shows as a plain file and a `highlight` line in the console, not as
an error anywhere prcoder shows. The exception is a package missing from
`node_modules` -- a pull that added a dependency with no `npm install` after it,
which is what plain files were on 2026-09-23 -- and startup says so:
`not in node_modules, so npm install first: prismjs`.

Then look at it. `docs/Verifying.md` is the standing account of the four
drivers -- what each reaches, which engine, the stub, the Firefox situation --
and is where a check that outlives the session gets written down. The short
form:

```bash
node tools/browser.mjs highlighting               # the UI, PNGs to data/shots/highlighting/;
                                                  # the label says what you were looking at. Firefox, falling
                                                  # back to Chromium if it will not start
PRCODER_PLAYWRIGHT=chromium node tools/browser.mjs   # compare engines
node tools/cli.mjs                                # the terminal half, in a real PTY
node tools/choose.mjs                             # `prcoder choose` in a PTY; answers q, never a pick
node tools/no-pr.mjs                              # the pane with no pull request, in a clone
node tools/diff-views.mjs                         # the diff pane's DIFF, DELETED, renames, outline and .tsx, on fixture PR #87
```

Each boots its own server on a port of its own (the `port` line near the top)
and refuses to start if that port is held, because `server.js` would quietly
move to a free one and the driver would drive whatever is already there. The env they spawn with is
in each driver's `spawn` block -- copy from there, not from here. A Playwright
`Executable doesn't exist` means the browser build this repo's Playwright wants
is not the one installed: `npx playwright install chromium` (or `firefox`).

Read the PNGs back: a screenshot is the only thing that answers "does this look
right", and three changes shipped on CSS-reading alone before the driver
existed. The drivers assert nothing, they print `want …` lines for a human, so
edit them for whatever you are looking at and keep the edits worth having.

A run is also the cheap moment to re-measure one of `docs/Verifying.md`'s
*Figures worth re-measuring*: write the new value, commit and date there.

Two rules for them, and for any script after them:

- **Stub `claude`.** Every page load opens a websocket and spawns `PRCODER_AGENT_BIN`
  in a PTY, one per tab; without a stub each run starts a real session and
  leaves it running. Use `tools/claude-stub.mjs`, which echoes and sends the
  cursor probe a real session sends. `/bin/cat` is enough for the terminal half
  only -- anything that reads the PTY's timing passes against it for the wrong
  reason (tools/CLAUDE.md).
- **Point `CLAUDE_CONFIG_DIR` at a fixture.** The queue's History column reads
  Claude Code's own `history.jsonl`, the owner's real prompts, and a screenshot
  would carry them. `serverEnv` in `tools/driver.mjs` sets the variable to a made-up history `claudeConfig`
  writes under `data/claude-config/<port>/` and removes on exit; a server
  started by hand for the owner's own look should read the real one, and
  `--no-history` turns the column off.

  `tools/tui-probe.mjs` breaks both on purpose: what it checks is the real
  agent's mouse reporting and copy, which needs your login. It starts no
  server, kills its one session, never presses Enter, and prints the screen
  only with `--screen`. Its drag and double-click put its own line, then a word of it, on the
  clipboard. Keep it
  that way rather than stubbing it.
- **Name a queue file, always.** By default the queue is the repository's own,
  in the git directory every worktree shares, so a prcoder started in a
  worktree of this repo opens the owner's real list, and just starting one
  moves that working copy's older queue into it. `serverEnv` in
  `tools/driver.mjs` names a file under `data/` for a driver; starting one by
  hand, pass `--queue data/<something>.json`. It makes no `.gitignore`, so a
  path outside `data/` would show up in `git status`.
- **No writes you do not undo.** With a queue file named, the queue is safe. The PR is not — ticking a
  description checkbox — in the PR pane or the queue's PR #N tab — edits the
  description on GitHub, and the milestone viewer's **Move it here**, **Add it
  here** or **Take it off** moves the pull request (move it back to undo; the
  pull request's timeline keeps both events). The head's milestone line opens
  the viewer, and its picker only chooses what to look at, so both are safe to
  drive. To check `/api/pr/milestone`
  without a write, send a number the picker never listed: it is refused
  before gh. Filing a queue item with ◎
  writes to GitHub too, and one-way: putting the queue back does not close the
  issue. Dropping an Issues or PRs row on a milestone line, Move in
  an opened issue row, or a pick in the list a PRs row's milestone chip opens
  (opening the list writes nothing), sets that milestone on GitHub, so route `/api/issue/milestone`
  and `/api/pull/milestone` in a driver unless a real move is the point, and put
  a real one back. Snapshot the body with `gh pr view <n> --json body -q
  .body` before, and diff after. Opening and closing a description's sections
  is not a write — the fold is browser state and never reaches GitHub — so the
  driver clicks them freely. A pull request named at startup is a checkout:
  `server.js <n>`, `prcoder <url>` or `prcoder <branch>` runs `gh pr checkout`
  in the working copy it starts in, as a `prcoder choose` pick does. So never
  name one here; `prcoder choose` writes nothing until a pick, so answer `q`
  here (`tools/choose.mjs` does), and see a pick or a named start through in a
  clone under `data/`. Clone the remote's URL for that, as `tools/no-pr.mjs`
  does, or point the clone's `origin` at it: a `git clone .` has this
  directory as its origin, and gh then finds no repository to ask.

If every PTY spawn dies with a bare `posix_spawnp failed`, the `postinstall`
script was skipped: `npm install` again, and see `tools/postinstall.mjs` for why.
