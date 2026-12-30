# Why prcoder looks like this

What the panes do is in [Panes.md](Panes.md). This file is the *why*: the argument for
building it at all, what shapes the queue, and what it deliberately does not do. What the server is
exposed to, and the checks that close it, is in [Security.md](Security.md). Where a
decision is a property of one function, the docstring at that function argues it in full and this
file only says which one to read.

## Why it exists

The working loop has moved out of the IDE and into agent → PR-review → agent, and nothing existing
fits that loop. Claude Code Desktop, Conductor and Nimbalyst are session managers: N agents in N
worktrees. PR-Agent and CodeRabbit review *for* you, which is the opposite end of the problem.
Agent HQ is a cloud fleet dashboard. None of them treats the pull request as the workspace.

## The queue is yours

The queue is your own TODO list for this repository, kept in one file and nowhere else:
`prcoder/queue.json` in its git directory, unless `--queue` names another. It started as something bigger — one list that *was* every place work lives, two-way mirrored
into a block in the PR description, with guards to stop that sync burying items — and in use it
worked best as the smaller thing. That redesign, decided 2026-09-14, is [#27](https://github.com/gaurav/prcoder/pull/27). The mirror
is parked in [#82](https://github.com/gaurav/prcoder/pull/82), a draft kept for reference, and a
description that still carries its block holds an ordinary checklist now.

**prcoder does not edit a pull request's title or description**, and keeps no list anywhere but
that file. The one exception is a checkbox you tick, in the PR pane or on the queue's PR #N tab: that
flips its one line (`toggleTask` in [`public/tasks.js`](../public/tasks.js)), re-reading the body first and
refusing if the line has changed under it, and never falling back to a cached copy (`editBody`) — a
read that did not happen says nothing about what the description holds now. An earlier version of
this branch also had ◇, which appended an item to the description as a checkbox; it came out under
the same rule, and is small enough to rebuild from `203dd93` if it is ever wanted.

**Moving an item out is one-way, and only into an issue.** ◎ files it as an issue: written there
first and taken off the list after (`moveOut` in [`server.js`](../server.js)). That order is the
one whose failure is recoverable: a filing that did not land leaves the item where it was, and a
store write that fails after one that did leaves it in both places and says so, rather than in
neither. Nothing reads a description back into the queue, so there is no merge to get wrong.

**Something else may edit the queue file.** Every write is a temp file and a rename, so a
reader never sees half a file, and every poll re-reads it, so an outside edit shows up within a
minute. An editor that saves over a change prcoder made since it opened the file takes that change
back. For an agent the
safer route is the server — `GET /api/queue`, then `PUT /api/queue` with `{items, base}`, `base`
being the list it read — because that is merged as the page's writes are (below), and
goes through the same coercion; whether Claude should get a channel of its own
into prcoder is [#21](https://github.com/gaurav/prcoder/issues/21)'s question.

**One list for the repository, and nothing on it hidden.** The queue has been divided twice, and
both times items went out of reach with the thing they were filed under. Per branch, a merged
branch's unfinished items were never shown again
([#48](https://github.com/gaurav/prcoder/issues/48)). Per working copy, a removed worktree's were
deleted with it ([#194](https://github.com/gaurav/prcoder/issues/194)). Handing them over at that moment
was built first ([#259](https://github.com/gaurav/prcoder/pull/259)), and a review found eleven problems
with it, most of them ways to lose or repeat items: two prcoders had to agree at the one moment the only
copy was about to go. With one list there is no such moment. The branch an item was added on is a
tag on its row, which is as much as the division was ever good for; a filter you choose could be
added on top of it, a default that hides could not.

The file is in the git directory because that is the one place every working copy agrees on, in a
bare repository and a submodule too, and because it moves with the repository. Under
`~/.prcoder/` it would have to be filed by the repository's path, and be lost sight of when the
directory was renamed.

**A save is a change, not a list.** The page sends the list it wants and the list it changed to get
there, and the server does the difference to the list in the file (`mergeQueue` in
[`queue.js`](../queue.js)). Sending the list alone and letting the last write win was enough for one
tab, and lost whatever another had done since the last poll; with a prcoder in each worktree that
is most of the time. Items have an id for this, since text is no identity: an edit changes it, and
two items can share it. Changes to different items, or to different parts of one, all stand. When
two change the same part of one item, the later wins. When one removes an item the other changed,
it stays, since a line too many can be deleted and one that has gone cannot be got back. A
`PUT` with no `base` is refused, because it cannot be told from an order to delete everything it
leaves out. A file that cannot be read stops every
save, and says so, rather than reading as empty: to a merge, an empty list is one from which
everything was removed. So does the directory going, which is the repository being renamed under a
running prcoder. Filing an item as an issue is the one act a merge cannot take back, so ◎ is
refused on an item that has been moved, removed or changed elsewhere since the page last heard, and
marks it in the file before asking GitHub, so that no other prcoder files it meanwhile
(`claimItem`). A lock file beside the queue keeps two prcoders from merging at once (`locked` in
[`store.js`](../store.js)).

**The state on a tag is read, not kept.** A Local or Completed item about an issue or a pull
request shows that one's state on its tag (`queueStates` in [`server.js`](../server.js)), which
means the server reads the queue and then asks GitHub. It is the one thing that does both, and a
convenience, so it is kept cheap: the GraphQL budget it spends is the one the PR pane's polls need.
Most states come from reads the page makes anyway (the PRs and Issues listings, the switcher's
list, the PR on the PR pane and the branch's own); the server is asked only about tags on screen, never again about one merged or closed, and
about an open one every ten minutes, at most four gh calls a read (`dueKeys` in
[`public/items.js`](../public/items.js), `refStates` in [`github.js`](../github.js)). If that ever
costs too much, the read goes and the tags keep only what those listings say;
[#261](https://github.com/gaurav/prcoder/issues/261) has how to tell, and what to try first. The
feature is held to the rest of this section too: the answer
lives in the page and is never written to the queue file, no item is ticked, moved or reordered by
it, and a queue with no reference in it asks nothing. Ticking a merged pull request's item for you
was the alternative, and was turned down: a merge is not always the end of the work, and an item
that vanished on its own is one nobody decided was done. The colour says it and leaves the tick
where it was. Whether prcoder should offer the move, or make one you can undo, is
[#262](https://github.com/gaurav/prcoder/issues/262)'s question.

**What else reaches GitHub, and only on a click or a drag:** ◎ files an item as a new issue, a file's checkbox
marks it viewed, creating a pull request pushes the branch and opens GitHub's compare page, the
milestone viewer's button moves the pull request on screen to the milestone being looked at, and
dropping an issue on a milestone group in the Issues tab -- or choosing one in its opened row and
clicking Move -- sets that issue's milestone, and a drop in the PRs tab, or a pick in the list a
row's milestone chip opens, does the same for a pull request, which is triage and not an edit: nothing in prcoder changes what an issue
or a pull request says, and no milestone is ever made, renamed or closed from here. None
of them writes a description.

**Each permanent source is a tab, read straight from it.** PR #N is what the description of
the pull request on screen points at -- its checklist, what it mentions, what it closes -- Issues
is the repository's open issues, and PRs its open pull requests; pulling from any
of them copies the item
into Local and leaves the source alone, since a checkbox is the PR's record and an issue is the
project's. Issues began as only the issues the description mentions, and grew on 2026-10-15
([#58](https://github.com/gaurav/prcoder/issues/58)) into the whole repository's, grouped by
milestone in the order the owner's milestones mean, searchable, with each issue's body readable
in place -- so that the next thing to do is picked with the issue read, and handed to the agent
with its link, rather than built from memory. On 2026-11-08 the mentions moved to the PR #N tab,
so that each tab is about one thing: the repository, or the pull request on screen. What it still is not is a tracker: nothing here
changes what an issue says, and the groups are GitHub's milestones, not a list of prcoder's own.
Nothing on these tabs asks which milestone to look at, because the ranking already says which group to open first; looking at one milestone is the pull request pane's [milestone viewer](#one-milestone-in-the-order-to-work-it). The PRs tab
(2026-10-19, called Pull requests until 2026-11-08) is the same shape for the other thing a repository holds, built for the repository
with sixty open where the switcher's titles were not enough to pick from: grouped by the pull
request's own milestone, sorted smallest first, with the facts the choice turns on in one line
each, and its slow listing cached in `.prcoder/pulls.json` so the tab opens at once. It replaced
a table of the same facts in the PR pane's 375px column ([#151](https://github.com/gaurav/prcoder/pull/151),
kept as a draft), which was too narrow to scan and had put its slow call on the switcher's path.
Quitting does not offer to file
what is left on Local as issues: it prints the list, which is on disk anyway, and filing is ◎'s
job, where you can see each item. FUTURE.md is not a source and
will not be one (retired 2026-09-26): its items were all either done or already issues, and a
tracked file of TODOs is a third place for work to live where the queue and issues cover it.

The queue was scoped per branch once, with a guard refusing a write from a branch the tab had left.
That is gone too, and [#48](https://github.com/gaurav/prcoder/issues/48) holds why: scoping the list
to the checkout hid items rather than organising them. Moving to an unrelated branch mid-task took
the list away, and merging a branch put its unfinished items out of reach for good.

## A choice that acts is made in an open list

The pull request switcher and the milestone line were made pickers of prcoder's own (`public/picker.js`,
[Panes.md](Panes.md#pickers)), not native selects, because each acted the moment a value was chosen:
one checks out another branch under the coding agent, the other wrote to GitHub. (The milestone
picker has since moved into the milestone viewer, where it chooses what to look at and a button
beside it does the writing; it is still a picker, for its search and its due dates.) A closed
`<select>` changes its value on a bare arrow on Linux and Windows and on a letter everywhere, and
the page is this one's terminal with two panes of controls beside it, so a key meant for the agent
lands on whatever was clicked last. The milestone line's first answer (#168) was to keep the select
and put back a change that came within 300ms of a key, or after one once the focus had left. That
guessed at intent from timing, said nothing about the wheel, and could not be driven by a test,
since a headless browser opens no native dropdown; the switcher had no guard at all (#188).

A text field with a `<datalist>` was the other way to type a number, and was not taken: what a
datalist shows, how it matches and whether it opens at all are the browser's, it cannot disable a
row or group them, and picking from it is still only text in a field that something has to decide
to act on. A field for the number alone, beside the select, would have left the select as it was.

So there is one control, and its rule is that only Enter or a click in the open list picks. That
is also what makes search safe: typing narrows the list and never chooses from it. The search is
what the switcher was missing for a repository with dozens open, where the PRs tab is
for choosing by what a pull request is, and the switcher for going to one already in mind.

The list is a popover on `<body>`, not a child of the pane that draws its button. Both panes are
redrawn by the poll, and a list inside one was shut by it; the selects needed the page to guess
that a dropdown was open from the focus, and to hold the options (the switcher) or redraw the head
around the one focused node (`replaceKeeping`, gone with them).

A `<select>` stays where a change only redraws, as the PRs tab's order and grouping, or
where a button beside it does the writing, as an opened issue row's milestone and **Move**.

A PRs row's milestone is a picker on its title line, and a pick there writes with no step after
it. The row used to open to a select and Move, with a second Switch and an Open on GitHub beside
them; the last two repeated the row's own Switch and its `PR #N` chip, so the opened row was one
control behind a click, and the only place a row said which milestone it was on outside the
by-milestone grouping. A step to confirm the pick (`Move to v1.2? Yes`) was considered, to
guard against a stray arrow key, and left out: that is the guard the picker already is, since its
closed button only opens and nothing in the open list is chosen but by Enter or a click. The
chip says only `due in 3 days` under a group's line and the milestone's title elsewhere, because
the title is the long part and the group has said it; an undated milestone's chip is its title
in both, since a bare `move` did not say what the chip was. An issue's row keeps its select: it
opens anyway, to the body, and has room for both.

A move leaves the list where it is, on the next row, and does not go to the row in its new group.
It went there once, to show the move had worked, but a move is mostly one of a run -- working down
the pull requests on no milestone, or what will not make a release -- and each one ended in another
group, to be found again from. A toast says where the row went instead. What that costs is that a
wrong pick is out of sight, usually in a folded group, which is what an undo would be for
([#241](https://github.com/gaurav/prcoder/issues/241)). The row goes when GitHub has the write:
not on the pick, since a refusal would have to bring it back, and not when the listing has been
read again, which is seconds later and tells the page nothing about the move it does not know.

## One milestone, in the order to work it

The pull request pane's milestone viewer ([Panes.md](Panes.md#the-milestone-viewer)) is one
milestone's open issues and pull requests, ordered by their `Priority:` and `Effort:` labels, for
choosing what to work on next from beside the work in hand. It is the single-milestone column of
the [milestones](https://github.com/gaurav/milestones) board, which is where that choice was being
made, brought to where the checkout is.

**It reads a standard, and takes no code.** How priority and effort are written, and what order
they put a milestone in, is
[LABELS.md](https://github.com/gaurav/milestones/blob/main/LABELS.md); which milestones there are
and what they mean is MILESTONES.md beside it. Both are written to be read by a person or an agent
in any repository, and `public/milestone.js` is prcoder's reading of the first, as `rankMilestones`
in `public/items.js` is of the second. The board is not a dependency: it is a Python server and a
bundled front end, and what prcoder needs of it is two tables and a sort.

**It looks at any milestone, and the choosing writes nothing.** The head's milestone line was a
picker that moved the pull request the moment a row was picked, shown in the warning colour on
every pull request without a milestone -- and most pull requests in a repository that uses
milestones for some things never get one. Now the picker chooses what the viewer shows, the line
under it says how the pull request stands to that, and one button moves it there. That is the
[rule for a choice that acts](#a-choice-that-acts-is-made-in-an-open-list) turned the way a queue
row's milestone already was: the control only redraws, and a button beside it does the writing,
after what the milestone holds has been seen. A pull request with no milestone can look at any of
them, which is what makes the viewer worth opening from one.

**It is in the pull request pane, opened from the head's line.** The other places were weighed
(2026-11-15). The queue is wide, but it is for the task in hand and the repository's own lists,
and its PRs and Issues tabs already group by milestone. A fifth tab in the pull request pane does
not fit: four fill their row at the pane's 375px, so a fifth wraps them, and making the row scroll
hides part of a control. A sidebar on the right, closed most of the time, either narrows the
terminal -- a resize of the PTY and a redraw by the agent each time it opens and shuts, for
something opened briefly and often -- or covers it, and needs a third column, a gutter, a
remembered size, a fold and a shortcut that the pane's body needs none of. So the line that
already said which milestone the pull request is on opens the viewer where the tabs' content is,
and any tab closes it. The viewer draws into whatever it is given (`milestoneView`), so moving it
to a sidebar, if the pane proves too narrow, is a change of layout and not of the viewer.

**Why this is not the table that was moved out.** The PRs tab replaced a table of the
repository's pull requests in this same column ([#151](https://github.com/gaurav/prcoder/pull/151)),
which was too narrow to scan and had put its slow call on the switcher's path. The viewer's rows
are cards of two lines, which is what the board draws in a column about this wide, not a table's
one line of facts; it lists one milestone, not the repository; and its read is its own, made as it
opens (`POST /api/milestone`), unlocked, and kept a few minutes.

**What it does not do yet:** change a row's milestone, priority or effort
([#204](https://github.com/gaurav/prcoder/issues/204)). Every row links to GitHub, where that is
done. Setting a label would be a new kind of write for prcoder, which so far changes only where an
issue or a pull request is filed, never what is on it. Nor is it on a branch with no pull request,
which has no milestone line to open it from
([#205](https://github.com/gaurav/prcoder/issues/205)).

## What it deliberately does not do

Review comment threads (counts and a link only), syntax highlighting of a modified file's diff (a
file the PR adds is highlighted, because a whole file is what a tokenizer can read from its first
line and a hunk is not; [#68](https://github.com/gaurav/prcoder/issues/68) has the safe way for the
rest), sessions kept alive out of view, and a queue API made for an agent (#21 decides that). No auto-pull, and nothing
parses the terminal. The tab icon does read whether Claude is working, but from the *timing* of the
PTY's output rather than its content — red while frames are arriving, green five seconds after they
stop — and that is the whole of prcoder's idea of what the session is doing.

One sequence is taken out of that stream before the timing is read, and it is the exception that
shows where the line is. Claude asks the terminal where the cursor is (`ESC [ ? 6 n`) five times a
second for as long as the session is up, and xterm answers every one, so the PTY is never quiet and
the icon sat busy from the first paint until the tab closed. A frame that is nothing but that probe
is skipped. It is still not reading the TUI: it is a question addressed to the terminal, which the
terminal answers by itself, and nothing Claude drew is looked at. Anything that *is* drawn stays
off limits — which is why the third state, "stopped to ask you something", is issue #51 and not a
match against the prompt box.

Nothing in the pane is read back to be acted on either. Two things read xterm's buffer, and neither
interprets it: a link's confirm prompt quotes the row the link is drawn on (`linkHandler` in
`app.js`), and a selection the user drew goes to the clipboard when the mouse button comes up, as
a terminal's copy-on-select would. A half-written prompt to park before doing something else in the
session is the one need for more, which the history below cannot meet, since Claude Code writes a
prompt there when it is sent, not while it is typed. But a drag in the pane puts it on the clipboard
-- Claude Code copies its own drag, and the page copies xterm's -- so a paste into the queue's
input parks it at the cost of one key, and a button that took the selection into the queue would
cost a guess at the TUI's shapes -- its prompt marker, the gutter a wrapped line sits in -- to save
that key.

**One prcoder is one working copy, and several working copies are several prcoders.** "Multi-session
and worktree management" stood in the list above until 2026-11-14, and half of it still does: one
process does not hold several sessions, switch between repositories, or keep an agent running
that no tab is showing. What changed is that two branches at once is an ordinary thing to want,
and the answer the docs already gave -- start prcoder in a git worktree -- was a recipe with no
support behind it. So `--worktree` makes or finds the worktree and starts there, the pane lists
the repository's working copies and where each one's prcoder is, and a quit in a worktree offers
to remove it ([Worktrees.md](Worktrees.md)). Everything else stays as it was, because a prcoder
started in a worktree was already a whole one: its directory decides its agent, its pane, its
queue and its port. prcoder does not move a running session to another working copy, start one
from the page, or remove a worktree unasked: the one it is quitting in goes on an answer to its
question, and the ones it made and left behind on an answer to `prcoder cleanup`'s. `prcoder -- --worktree x` is
not this: it hands the flag to the agent, which moves itself after prcoder has started, and the
pane cannot follow it.

**The description renderer is an allowlist and stays one.** It handles headings, fences, inline
code, emphasis, strikethrough, links — including the two kinds that mean nothing without a
repository behind them, a relative path and a bare `#N` — checklists, lists and quoted sections;
everything it does not know — tables, nested lists, images, reference-style links, horizontal
rules — stays escaped and shows as its own source. Strikethrough was added on request (2026-10-19)
because a checklist strikes out an item dropped rather than done, and it only wraps text in a fixed
tag, like emphasis. It is stricter than GitHub about a single tilde, which prose has by accident
(`strikes()` in [`public/pr.js`](../public/pr.js) lists what that leaves unstruck). Quotes were the one block construct added rather than
deferred, and the reason is the test for the next one: `>` was the last block-level marker that
arrived as its own punctuation down the left margin, which reads as the renderer being broken
rather than as a construct it does not do. What was added is one block, not a grammar — a quote's content is one prose paragraph, so a
bullet, a heading or a nested `> >` inside one shows as its own text, and GitHub's `> [!NOTE]`
alerts are not alerts here. Everything past that is
[#41](https://github.com/gaurav/prcoder/issues/41)'s decision to take; one more paper cut is an
argument for settling it rather than for continuing. It is a security boundary as well as a scope
one — [Security.md](Security.md) says why.

**The queue is machine-local**, which is the trade for not writing your files. Filing an item as an
issue is how you carry it to another machine.

**prcoder's flags end at `--`.** Everything before it is prcoder's and parsed strictly (`parseCli`
in [`cli.js`](../cli.js)); everything after it goes to the agent verbatim. So there is no list of
Claude's flags to keep in step, and an agent flag written before `--` is an error that says where it
goes, not a session started with the wrong pull request. The one positional is the pull request
to check out and start on (its number, URL or branch, which gh tells apart; one that names none is
refused), and `choose` and `cleanup` are the two subcommands. [#99](https://github.com/gaurav/prcoder/pull/99) tried `prcoder open`,
`new` and `gh`, and they were dropped. The running prcoder's keys (`o`, `g`) do the same job in
fewer keystrokes, and a command word in front of the target clashes with a branch of that name, so
the PR had to move behind a verb, which broke the CLI. `choose` settles the clash by taking the word
from the branch: a branch called `choose` is still reachable by its pull request's number or URL,
and `cleanup` takes its word the same way.
`prcoder queue` (#95) or `status` (#96) would have to do the same. `--worktree <branch|pr>` is a
flag for that reason, where `prcoder worktree <branch>` was the first thought: its value is the
target, so it takes the positional's place and is refused beside one. It tells a pull request
from a branch by its shape -- digits or a URL -- and does not ask gh, as the positional does,
because a branch with no pull request is a fine thing to start a worktree on, and "gh found none"
must not read the same as "gh could not be asked". `--base <ref>` qualifies `--worktree <branch>`
and is refused without it, `cleanup` included: it says what a new branch is made from, and means
nothing where no branch is made. A flag is named for what it means, so `--base` is only ever a
base; a subcommand that acts on a branch or ref takes it as its positional (`prcoder cleanup
[ref]`, were it to grow one), not as a `--branch` flag. `--port`, `--no-open`, `--no-history`, `--queue` and `-v`
each have an environment variable of the same meaning, which the flag overrides; `--agent` has none
yet, `--worktree` has none on purpose, since one left set in a shell would start every prcoder
in a worktree, and `PRCODER_BROWSER`, `PRCODER_TERMINAL`, `PRCODER_FILE_MANAGER`,
`PRCODER_AGENT_BIN` and `PRCODER_WORKTREES` have no flag.
The three opener variables each name the kind of program a key launches, and there is no generic
`PRCODER_OPEN`: the platform's own opener (`open`, `start`, `xdg-open`) already is one, and the
only reason to override it is to want a particular browser for URLs, or a particular file manager
for folders, which no one command gives. A key that opens a file would hand it to an editor, a
third kind, with a variable of its own. `PRCODER_NO_OPEN` is about the browser.
`PRCODER_AGENT_BIN` is a path to run, not a name, which is why it is not `PRCODER_AGENT`: that
would read as `--agent`'s variable, and is the name `--agent` needs if it ever gets one. It was
`CLAUDE_BIN`, and prcoder refuses to start while only the old name is set, since ignoring it would
spawn the real `claude` in place of whatever stub it named. `PRCODER_BROWSER` was `PRCODER_OPEN`,
and a leftover one is warned about rather than refused: ignoring it opens the default browser,
which is wrong but harmless.

The other side of that line, prcoder adding nothing of its own to `claude`'s arguments, is what
keeps one gap open.
[#21](https://github.com/gaurav/prcoder/issues/21): prcoder can put nothing into the Claude session
that is not a typed user turn, so it cannot give the session standing instructions about the
workspace it sits in, cannot tell it the branch moved underneath it, and cannot receive the
statusLine JSON contract that would answer
[#13](https://github.com/gaurav/prcoder/issues/13) (Claude's context-window usage in the status
block). Every mechanism that would close it — a `--settings` JSON carrying a hook, an MCP server,
`--append-system-prompt` — means prcoder passing flags of its own to `claude`. So it is a decision
to take rather than a patch to write.

**What prcoder reads of Claude Code's own files, and why it reads rather than records.** The queue
pane's History column -- what you sent the agent, with when -- is for coming back after a break and
not knowing whether the tests are written or `/code-review` has been run, and Claude Code has no
scrollbar to find out with. The first design was for prcoder to capture it: a `UserPromptSubmit`
hook through `--settings`, or the keystrokes into the PTY reassembled into lines. Neither was
needed. Claude Code already writes every typed prompt, with its time, directory and session, to
`history.jsonl` in its config directory, for its own up-arrow and Ctrl+R, so prcoder reads that
([`history.js`](../history.js)) and records nothing. That keeps the line above intact -- no flag of
prcoder's on `claude`'s command line -- and sees every prompt rather than the ones sent after a
hook went in; what it gives up is a documented contract, since the file's fields are observed and
not published, so the reader checks each and skips what it does not recognise. It is on by
default because it makes no new record: the file is already on the machine, written by the agent
the user chose to run, and prcoder shows it to the same user on the same machine, less the pasted
text. `--no-history` and `PRCODER_NO_HISTORY` are for anyone who would rather it did not, and
Claude Code's own `CLAUDE_CODE_SKIP_PROMPT_HISTORY` hides the column too, since under it the file
stops. The agent's name is the other switch: the file is Claude Code's, so another agent (#30) has
no column until it has a record of its own to read.

**Why History is a column beside the queue's tabs, and why only an open one is polled.** In use it
turned out to be less a thing to visit after a break than the running account of a pull request's
round -- write, `/clear`, review, fix, wrap -- since it is the session seen as only what was typed,
which the terminal's own scrollback buries. That is read together with Local, what is next, so it
sits beside the tabs rather than among them, where showing one hid the other; on the right, where a
list of short rows leaves the pane empty, as the diff's outline sits beside the diff. A column
across the whole page, opposite the pull request pane, would have taken width from the terminal
for a list this narrow. The header's ↺ minimises it, and that one control is also the answer to
"is this wanted now?": open, in a page in view, the file is read every five seconds; minimised,
only after a prompt sent from the page. So there is no setting for the rate and no timer behind a
column nobody is looking at. The read can be that frequent because one that finds nothing new is a
`stat` of the history file and of each transcript it names, with no file opened, and a few bytes
back: the page says which listing it holds (`have`) and is
told `unchanged`. The button itself says the last slash command, its age and the prompts since,
rather than a count of the day's prompts: the stages of a round are mostly commands, so the last
one is most of the answer to "where was I?", and it is there with the column minimised. So nothing
else says the last prompt when the agent connects: a notice with it would repeat the column's top
row, or the ↺'s hover, and have to be dismissed.

**The pane shows what is checked out.** The pull request pane only ever shows a pull request of
the branch the working copy is on, and changes when the branch does: the switcher, `prcoder
choose`, or `git` and `gh` run in the Claude session. So `prcoder <pr>` checks the pull request
out before it starts (`startOnPr` in [`git.js`](../git.js)), and refuses to start when it cannot:
over uncommitted work, for a pull request in a repository this clone does not track, or while
another prcoder runs, or is starting, in the same working copy (any directory of it), whose agent
the checkout would move. Everything
else on screen acts on the working copy -- the agent edits it, the sync light and the quit prompt
count its commits -- so a pane on another branch's pull request invites work on the wrong branch.
`prcoder <pr>` used to do exactly that: it pinned the pull request without a checkout, under a
"Not checked out" note, even one in another repository. That was removed on purpose. To read a pull
request without moving the working copy, open it on GitHub or in the PRs tab, or start
prcoder in a worktree on it: `prcoder --worktree <pr>` ([Worktrees.md](Worktrees.md)).
