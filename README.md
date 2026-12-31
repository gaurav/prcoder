# prcoder

A PR-focused shell around Claude Code. Run it in a repo, get four panes in your
browser: the pull request you're working on, the diff of whichever file you
clicked, a live Claude Code session, and a task queue that stays out of your
files.

```sh
npm install
npm link                   # once, to run it from any repo; edits here go live

prcoder                    # the PR for the current branch
prcoder 123                # check out PR 123 and start on it
prcoder <pr-url>           # ...by its URL
prcoder some-branch        # ...or its branch
prcoder choose             # pick one of the repo's open PRs to check out and start on
prcoder --worktree 123     # PR 123 in a git worktree of its own; this checkout stays put
prcoder -w some-branch     # ...or a branch, made from the default branch if it is new
prcoder -w child --base parent  # ...or from another branch, to stack on it
prcoder -- --model opus    # ...with flags for the Claude session, after --
prcoder cleanup            # list the worktrees prcoder made and left, and remove the ones you say
prcoder --help             # prcoder's own flags
```

It prints the URL to open, and opens it for you unless `--no-open` (or `PRCODER_NO_OPEN`) is set.
Each repo keeps the same port, and so the same URL, across runs. It runs anywhere in a git
checkout's working tree; anywhere else -- outside a repo, in a bare one, inside `.git` -- it says
why and exits with status 2.

It needs Node 22.18 or later in the 22 line, or 24.2 or later -- on older versions it exits at once
without a word, because it starts only under `import.meta.main` -- and the
[`gh` CLI](https://cli.github.com/), authenticated. All GitHub access goes through `gh`, so there
is no token to configure.

## What you get

- **Pull request** -- the pull request for the checked-out branch: its description, with checkboxes
  that write back to GitHub, its changed files, with GitHub's own "viewed" checkbox, its CI checks,
  and the pull requests stacked on it. A switcher finds another pull request by number or title and checks it out, and a light says whether the
  branch needs a push or a pull.
- **Diff** -- the file you clicked, as GitHub shows it, with links out to GitHub for comments,
  blame and history.
- **Claude Code** -- the real `claude` in a PTY: Escape, slash commands and permission prompts all
  work as they do in a terminal. When it exits, the pane offers to start it again or quit prcoder.
- **Queue** -- your own TODO list for this repository, kept in its git directory rather than in any
  file you own. An item can be about an issue or pull request -- type `#91` or paste its link --
  and can be typed into Claude or moved into a GitHub issue; its tag shows whether that one is
  open, a draft, merged or closed, so a list of pull requests shows which are finished. An Issues tab reads the repository's
  open issues by milestone, searchable, each one readable in place, typed into Claude with its
  link, and movable to another milestone; a PRs tab reads its open pull requests the same way, with each one's size,
  merge state, age, reviewer's pie and what it is stacked on in the row, to pick the next one to work on and switch to
  it; with a pull request on screen a PR #N tab holds what its description points at -- its
  checklist, the issues and pull requests it mentions, and the issues it closes.

prcoder follows the branch. It works out the pull request for whatever is checked out, and does
it again every 60 seconds, so a `git checkout` in another terminal -- or by Claude in the middle
pane -- is picked up on its own. It looks in every repository the branch could have one in: the
one `gh` calls this checkout's, its parent if that is a fork, and the repository behind each
remote; a pull request opened from a fork no remote names is found all the same, by the branch's
name and its commit. Once found, a branch's pull requests are remembered in `.prcoder/prs.json`
and asked about by URL, with the search by name run again every ten minutes, or on every poll
while none of them is open; every other fact comes back from `git` and `gh` on each poll.

The tile in the top-left corner is the menu: the keyboard shortcuts (Alt+/), the docs, an issue to
report, and quitting. [docs/Panes.md](docs/Panes.md) has each pane in detail: layout, ordering,
grouping, and what every control does.

## Arguments and settings

The first argument, if it isn't a flag, is prcoder's: the PR to check out and start on, by its
number, its URL or its branch, or `choose`, which lists the repository's open pull requests by stack
and asks which to check out and start on
([docs/Terminal.md](docs/Terminal.md#choosing-a-pull-request)). `prcoder cleanup` starts nothing: from
any directory, it lists the worktrees `--worktree` made that no prcoder is in, in every repository,
and removes the ones you say ([docs/Worktrees.md](docs/Worktrees.md#cleaning-up)). Everything after `--` is handed to
`claude` untouched, so `prcoder 123 -- --effort high --model opus` opens PR 123 with that session.
prcoder only ever shows the checked-out branch's PR, so it stops with the reason, rather than start,
when the argument names no pull request (a typo, a branch with none, an issue's URL), when the PR is
in a repository this clone does not track, or when uncommitted changes or another prcoder running
in the same working copy are in the way of the checkout. A merged pull request whose branch GitHub has
since deleted is still checked out, from the pull request's head on GitHub: onto the local branch of
that name when it has the head or is behind it, onto a new branch of that name when there is none,
and onto `pr-<n>` when the local one is other work under the same name. `pr-<n>` tracks
`refs/pull/<n>/head`, as gh's checkout of a fork's pull request does, so a later prcoder on it
knows which pull request it is. Before `--` a flag is prcoder's, and one it does not know is an error that says where it
goes, rather than a guess at which of the two it was for. `prcoder --help` lists the flags.

`--worktree` (`-w`) takes the place of that argument when the working copy you are in should stay
as it is: because another prcoder is running in it, or because you are in the middle of something.
It starts prcoder in a git worktree on the branch or pull request named, making the worktree if
there is none, and this one is not touched. [docs/Worktrees.md](docs/Worktrees.md) has where the
worktree goes, what a new branch is made from, and what happens to it when that prcoder quits.

Most settings are a flag with an environment variable of the same meaning; the flag wins when both
are given.

| Flag | Variable | What it does |
| --- | --- | --- |
| `--port <n>` | `PRCODER_PORT` | Use this port for one run, instead of the repo's own ([docs/Ports.md](docs/Ports.md)). |
| `--no-open` | `PRCODER_NO_OPEN` | Don't open a browser; just print the URL. |
| `--no-history` | `PRCODER_NO_HISTORY` | Don't read the coding agent's prompt history: no History column. |
| `--queue <file>` | `PRCODER_QUEUE` | Use a queue of its own, in this file, instead of the repository's; said at startup. |
| `-w`, `--worktree <branch\|pr>` | | Start in a git worktree on this branch, or this pull request by number or URL, made if there is none ([docs/Worktrees.md](docs/Worktrees.md)). No variable: one left set would start every run in a worktree. |
| `--base <ref>` | | With `--worktree <branch>`, make a new branch from this branch, tag or commit instead of the default branch ([docs/Worktrees.md](docs/Worktrees.md#what---worktree-does)). |
| | `PRCODER_WORKTREES` | The directory `--worktree` makes worktrees under, instead of `~/.prcoder/worktrees`. |
| `-v`, `-vv` | `PRCODER_VERBOSE` | Start the log at verbose (`1`) or debug (`2`) rather than quiet. |
| `--agent <name>` | | The coding agent; only `claude` today. |
| | `PRCODER_BROWSER` | The browser to open the URL in, as a command, instead of the platform's opener; the URL is appended. |
| | `PRCODER_TERMINAL` | Open `t`'s terminal with this command instead of Terminal.app; the repo's path is appended. |
| | `PRCODER_FILE_MANAGER` | Open the repo with this command when `f` is pressed, instead of the platform's opener (`open`, `explorer`, `xdg-open`); the repo's path is appended. |
| | `PRCODER_AGENT_BIN` | Run this instead of `claude`. |

## What it writes

**prcoder does not write anything you own unless you click or drag something that says it will.** It
keeps its own state in these files, none of which shows up in `git status`:

| File | When it is there | What it is for |
| --- | --- | --- |
| `.prcoder/.gitignore` | From the first run | One line, `*`, so that git ignores the whole directory. |
| `.prcoder/port.json` | From the first run without `--port` | This working copy's port ([docs/Ports.md](docs/Ports.md)). Without it, the next run picks one again. |
| `.prcoder/prs.json` | Once a branch has a pull request | Which pull requests each branch has. A cache: deleting it costs a search. |
| `.prcoder/pulls.json` | Once the page has been opened, or `prcoder choose` run | The last listing of the open pull requests. A cache: deleting it costs a slower read. |
| `.prcoder/running/<pid>.json` | While prcoder is running | The port it is on, so that another prcoder can find it. |
| `.prcoder/running/start.lock` | While a start is checking out a pull request | Stops two starts checking out at once. |
| `.prcoder/worktree.json` | In a worktree that `--worktree` made | Marks the worktree as prcoder's, for `prcoder cleanup` and for a quit, which removes a clean one without asking. |
| `.git/prcoder/queue.json` | From the first change to the queue | The queue, shared by all the repository's worktrees. **Not a cache: this is the only copy.** |
| `.git/prcoder/queue.json.lock` | While the queue is being saved | Stops two prcoders writing it at once. |
| `.git/prcoder/moved-<directory>.json` | If an older prcoder left a queue in `.prcoder/` | That queue's file, kept after its items were added to the shared one. |
| `~/.prcoder/worktrees/` | Once `--worktree` has made a worktree | The worktrees, a directory for each repository ([docs/Worktrees.md](docs/Worktrees.md)). |

`.prcoder/` is in the directory you start prcoder in, so starting it in a subdirectory makes another
one there; only `running/` is always at the top of the working copy. `.git/` is the git directory
that all of a repository's worktrees share. `--queue` puts the queue and its lock where you say
instead, and `PRCODER_WORKTREES` does the same for the worktrees. Pane sizes and other choices
about the layout are not in a file: the browser keeps them ([docs/Panes.md](docs/Panes.md#layout)).

Beyond those, a start changes only what it was asked to. `prcoder <pr>` and `prcoder choose` check
out the pull request's branch, as the pane's switcher does, making the branch if you don't have it.
`prcoder --worktree` leaves this checkout alone and makes a git worktree, and a branch when the one
named is new. A quit in a worktree can remove the worktree, after saying what would go with it; it
never deletes a branch ([docs/Worktrees.md](docs/Worktrees.md#quitting-in-a-worktree)).

On GitHub, it writes only when you act on something that says it will: ticking a description
checkbox flips that one line of the description, ticking a file marks it viewed, the milestone
viewer's **Move it here** moves the pull request onto the milestone it is showing, ◎ moves a queue item into a new issue, dragging an
issue onto a milestone or clicking Move in its opened row sets its milestone, and creating a pull
request pushes the branch and opens GitHub's compare page.

The queue is one list per repository, whatever branch is checked out and whichever git worktree
prcoder is in, and it stays on this machine. An item added on another branch says which.
`queue.json` is safe for something else to edit, but while prcoder is running the server
is the better way in: `GET /api/queue`, then `PUT /api/queue` with `{items, base}`, where `base` is
the list you read and `items` is what you want it to be. Read it from the server, not from the file:
an item added to the file by hand has no `id` there, and a `base` with one missing is refused.
Quitting prints what is still on Local, since nothing but this machine has it.
[docs/Design.md](docs/Design.md#the-queue-is-yours) has the reasons for all of this.

## What it reads

One thing outside the repository, and only to show it: Claude Code's own record of the prompts you
have typed, `~/.claude/history.jsonl` (or under `$CLAUDE_CONFIG_DIR`), which is what its up-arrow
and Ctrl+R read. The queue pane's **History** column shows the ones sent from this working copy, by
day and session with the time of each, beside what is queued, and the Claude Code pane says the last one when it connects,
so that coming back after a break starts with what you were doing. It is read, never written, and
never sent anywhere; the text a paste put in a prompt is not read at all. `--no-history` (or
`PRCODER_NO_HISTORY`) turns it off, and `CLAUDE_CODE_SKIP_PROMPT_HISTORY`, Claude Code's own switch,
turns it off too. [docs/Security.md](docs/Security.md#what-prcoder-reads-outside-the-repository)
has the checks.

## The terminal you started it from

The window prcoder was launched in keeps a status block pinned under a scrolling log: the branch
and its sync state, the pull request, the queue's counts, and the URL.

```
gaurav/prcoder   initial-implementation → main   2 unpushed · 8 uncommitted
PR #1    A browser workspace around a live Claude Code session
         https://github.com/gaurav/prcoder/pull/1
queue    4 local · 1 done
serving  http://localhost:17455   1 tab
keys     q quit · r refresh · v verbose
open     o prcoder · g github · t terminal · f folder
```

`r` refreshes it, `v` cycles how much the log says, `o` reopens prcoder in the browser,
`g` opens the pull request on GitHub (or the branch's compare page), `t` opens a terminal
window in the repo (Terminal.app, or the one `PRCODER_TERMINAL` names), `f` opens the repo in the
file manager (or `PRCODER_FILE_MANAGER`), and `q` or Ctrl-C quits, asking first if that would lose
anything. [docs/Terminal.md](docs/Terminal.md) has how fresh the block is, what each verbosity
level adds, and what a busy port looks like.

## More

- [docs/Panes.md](docs/Panes.md) -- each pane in detail, and why it is laid out the way it is.
- [docs/Keys.md](docs/Keys.md) -- every Alt key a shortcut could use, and what already holds it.
- [docs/Terminal.md](docs/Terminal.md) -- the status block, its keys, and quitting.
- [docs/Ports.md](docs/Ports.md) -- how a repo's port is chosen, and finding a prcoder again: tabs,
  a window or a Dock icon per repo, an IDE pane, and keeping tab unloaders off it.
- [docs/Worktrees.md](docs/Worktrees.md) -- several prcoders on one repository, each in a git
  worktree on its own branch.
- [docs/Design.md](docs/Design.md) -- why prcoder exists, and what it deliberately does not do.
- [docs/Security.md](docs/Security.md) -- what a localhost server is exposed to, and the checks
  that close it.
- [docs/Verifying.md](docs/Verifying.md) -- for working on prcoder: the tests, the browser and
  terminal drivers, and the Playwright browsers they need.

## License

Copyright (C) 2026 Gaurav Vaidya (Renaissance Computing Institute, UNC Chapel Hill)

prcoder is free software: you can redistribute it and/or modify it under the terms of the GNU
General Public License as published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version. It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
FOR A PARTICULAR PURPOSE. [LICENSE](LICENSE) has the full text of the license.
