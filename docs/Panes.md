# The panes, in detail

This is how the window behaves today. Layout and ordering are still being tuned, so this file
changes more often than the [README](../README.md), which says only what each pane is for. Each
rule keeps its reason beside it, so a change can see what it is trading away.
[Design.md](Design.md) has the decisions that are not expected to move.

## Layout

Every line between the panes is a splitter, and so are the left edges of the diff's outline and
the queue's History column: drag it to
resize, double-click it to go back to the default. The two lines across the right-hand column --
under the diff and over the queue -- carry a small grip at their middle so they can be found, and
any splitter's line lights up under the pointer, while it is dragged, and when it has the keyboard's
focus (← → or ↑ ↓ then move it, Shift for bigger steps, Home for the default). Each pane has a
floor rather than a share: the queue can be dragged up until the coding agent is down to 120px, so
a long listing can have most of the column without folding the terminal. Sizes are remembered per repo and per browser, so
the next `prcoder` in that repo opens with the layout you settled on. They live in the browser's
`localStorage`, which is kept per origin, and the origin includes the port from
`.prcoder/port.json`. So each repo, each worktree, and each browser or profile has a layout of its
own. A repo whose port changes (`port.json` deleted, its port busy at startup, or a port named
with `--port` or `PRCODER_PORT`) opens with the default layout, and gets the old one back once it
is on the old port again.

The terminal folds to its header line with a click anywhere on that line; the ▼ before its title
says so, and is the keyboard's way in. Alt+G unfolds it but never folds it (below). The diff (or the queue, with no diff open) takes the room,
and another click unfolds it. Folding never touches the session, which keeps running folded. While
a turn runs, the folded header says `working` beside its title after a small red octagon, the
tab's busy icon in miniature and from the same signal. An octagon and not a dot, so that it cannot
be mistaken for the red of a failed check.

The diff folds the same way, to the terminal's gain, for getting a file out of the way without
closing it: closing says you are done with the file, and folding does not. Alt+= unfolds it but never
folds it (below). Its bar keeps the path
with its ⧉ and **@**, the *viewed* box and the links out. Each control there keeps its own click, and a
click on the rest of the bar -- the title, the path, the gaps, the ▼ -- folds or unfolds. *Wrap*
and *Outline* go with the body they act on, and Alt+W presses nothing until it is back; the **@**,
the *viewed* box and their keys (Alt+M, Alt+V, Alt+X) still work folded. Clicking a file in the list, the open one included, unfolds it; a
push that refreshes the open file does not, since a fold made to talk to the agent must survive
the agent's own push; closing the pane forgets the fold. A click never folds the two
together: folding one unfolds the other, since each hands its room to the other, and both folded
would hand it to the queue. Pressing a queue tab's key twice is how to ask for that (below).

Which panes fold is one list in `index.html`, `data-folds` on `<main>`: `diff term` today. A pane
left out keeps a plain bar and no ▼. The queue's fold is built and left off, because prcoder is
queue-first and hiding the queue should stay hard until there is a reason for it; adding `queue`
to the list turns it on. Switched on, it folds the same way, to the terminal's gain, with its
input still on the bar, and it folds beside either of the other two -- but never as the last pane
open. With no diff to take the room, folding the queue under a folded terminal unfolds the
terminal, and folding the terminal over a folded queue unfolds the queue: the pane you just folded
stays folded. A reload that would restore both folded, or closing the diff that sat between them,
brings the terminal back.

A fold that hides the keyboard focus -- on *Wrap*, an outline entry, the terminal -- moves it to
that pane's ▼, the key that unfolds it.

Whether the terminal is folded, whether the outline is shown, whether the diff wraps long lines,
and which way the queue adds are remembered the same way as the sizes, and so is the queue's fold
when it is on. The diff's fold is not:
nothing is open after a reload, and the next click on a file would unfold it anyway.

A few things have a key as well as a control. A shortcut never fires while you are typing -- in
the queue's input, or in an item being edited, though a checkbox you have just ticked, such as
*viewed*, does not count -- and each is named by the key's position on a US keyboard, so on a
Mac Alt is Option, and on another layout Alt+/ is whatever key sits where a US keyboard has /:

| Key   | Does                                                                             | While                                            |
|-------|----------------------------------------------------------------------------------|--------------------------------------------------|
| Alt+V | ticks or unticks *viewed* in the diff pane                                       | a file is open                                   |
| Alt+X | ticks the open file viewed and opens the next unviewed file, going round to the top past the end; with no file open, opens the first unviewed | a file is open or any file is unviewed |
| Alt+J | opens the next file in the Files tab's order, or the first with none open        | the pull request has files                       |
| Alt+K | opens the previous file, or the last with none open                              | the pull request has files                       |
| Alt+M | presses **@** in the diff pane                                                   | a file that has one is open                      |
| Alt+W | presses *Wrap* in the diff pane                                                  | a file is open and the pane is not folded        |
| Alt+R | types the pull request's URL into the coding agent's prompt, unsent; copies it   | the branch has a pull request                    |
| Alt+H | presses the queue's ↺: opens the History column, or minimises it                | there is a prompt history to read                |
| Alt+[ | switches the queue to its Local tab, unfolding the queue if it is folded         | always                                           |
| Alt+] | switches the queue to its PRs tab, likewise                                      | always                                           |
| Alt+\ | switches the queue to its Issues tab, likewise                                   | always                                           |
| Alt+. | opens the pull request switcher with the caret in its search field               | the switcher is there: no uncommitted work, or the branch has pull requests of its own to pick between |
| Alt+= | goes to the diff: unfolds its pane and puts the focus in it, so the arrow keys scroll it; pressed there, folds the coding agent, or brings it back | a file is open |
| Alt+G | goes to the coding agent: unfolds its pane and puts the focus in the terminal; pressed there, folds the diff, or brings it back | always |
| Alt+/ | shows these shortcuts, or hides them                                             | always                                           |

Holding Alt (Option) on its own for two seconds shows each key on the control it presses: [ on the
Local tab, G on the coding agent pane's ▼, and so on. Pressing another key first, as typing with
Option or a shortcut you know does, keeps them hidden; letting go of Alt hides them again. Once
shown, they stay through Alt+[ and the other keys while Alt is still held, and letting go then does
not hand the browser its menu bar, as a bare Alt does in Firefox on Windows and Linux. A key with no control of its own (J, K, X, R) is only on the shortcut sheet.

The terminal belongs to the coding agent, and every key pressed in it is the agent's -- except
these, while the *While* column holds. The loop these keys are for ends in the terminal, asking
about the file just read, and the next step is the next file; so each fires from there as well,
and the agent does not receive it (Option+letter's character on a Mac, or the ESC letter it sends
on Linux and Windows). When the column does not hold -- Alt+V with no file open, Alt+M on a
deleted one, Alt+J with no pull request -- the key goes to the agent as if it were not bound.
The column is the whole test, not whether this press would change anything: Alt+J on the last
file and Alt+K on the first do nothing, and the agent does not get them either, since a step that
runs off the end of the list is still a step, and typing ∆ or ESC j into the prompt is worse.
Alt+[, Alt+] and Alt+\ are the queue's first three tabs, in the strip's order, left to right, and
leave the focus where it was, so a tab can be switched without leaving the prompt. On a Mac whose
layout types [ or ] with Option, as an Italian or Spanish one does, the prompt gets the bracket
and the key switches the tab only from outside the terminal. No letter was
free for them; [Keys.md](Keys.md) has every Alt key and what holds it.
The same key pressed twice within half a second also folds the diff, if a file is open, and the
coding agent pane, so the queue has the whole column. The second press does not reload the tab.
Alt+G, or the coding agent pane's ▼, which has the focus if the terminal had it, brings the
terminal back.

Alt+G is for reaching the coding agent, so it never hides it. From anywhere else it puts the focus
in the terminal and folds nothing. Pressed in the terminal it folds the diff, so the agent has
the room, and the next press brings the diff back; with no file open it does nothing there. Pressed
twice within half a second it ends with the diff folded, wherever the focus was and whether or not the
diff was folded already, as a queue tab's key pressed twice ends with the queue enlarged.
Alt+= is the same for the diff, with the coding agent as the pane that folds: it puts the focus in
the diff, where ↑ ↓, Page Up and Page Down scroll it. If the diff closes with the focus in it -- its ✕, or a
push that takes the file out of the pull request -- the focus goes to the terminal, which unfolds
if it was folded.

Alt+J, Alt+K and Alt+X open a file the way a click does: the diff unfolds, and the row scrolls
into view if the Files tab is showing. They also open the group and directory the row is in, if
you had closed them, so the Files tab shows the open file wherever it is. They do not switch to
it -- the diff pane's bar names the file -- and Alt+J and Alt+K stop at the ends of the list rather than going round. Alt+X ticks
first and moves only once the tick has landed: one GitHub refused is said in a toast and not
moved on from, and once every file is viewed it says so and stays. The *While* column is each
key's `terminal` guard in the `bindKeys` table in `app.js`, where the letters are argued.

A shortcut held down fires once; its key's repeats do nothing. Alt+/ shows this table on the page,
from the terminal too, and Escape puts the focus back where it was. While it is up, the other keys
do nothing: the page behind it cannot be reached until it closes.

Each tab names itself `owner/repo#N · pull request title` (the branch and `(no PR)` when there
isn't one), and renames itself as the branch moves, so a row of prcoder tabs stays readable at
tab width.

## Pull request

### The corner

The top-left corner of the window is prcoder's rather than the pane's: the tile the tab shows,
busy or idle as the tab is, and the name, as a menu. The pane needs no label there, since its head
says which pull request it is. The menu holds the keyboard shortcuts (the sheet Alt+/ opens, built
from the same table the keys are bound from, so it can only list keys the page has), the
documentation, an issue to report and the repository on GitHub, **Quit prcoder…**, which asks what
the exit bar's Quit asks ([Claude Code](#claude-code)), and
the version on its last line. It closes on a pick, a click anywhere else, or Escape -- outside a
text field, so not in the terminal, where Escape is the agent's, nor in the queue's input or a
picker's search field, where it shuts the list. Nothing done in the shortcut sheet closes it, so with the sheet opened over
the menu, closing the sheet gives the focus back to the item it was opened from. Escape from one of
its items, and closing the sheet its first item opened, leave the focus on the menu, since the item
it was on is hidden.

### The head

Which pull request you are in stays at the top, in the order it is used: the title; then the way
out of the window, with this pull request on GitHub drawn as a button beside plain links to the
repository's issues, pulls and milestones, and the repository they are all in at the end of that
row; then where it stands on a milestone; then, when the repository has more than one
working copy, which of them this is; then the state and the branch it targets, with the pull request that branch belongs to
beside it as `#N` when it is another open one's head, since that is the one you want next.

Each side of `head → base` is labelled the way GitHub labels a branch in another repository: a
branch in the repository `origin` points at is bare, so a pull request between origin's own
branches reads as it always has; one in a repository another remote names carries that name,
`upstream:main`; one in a repository no remote names carries its owner,
`TranslatorSRI:run-tests-in-github-actions`, which is where a pull request opened from a fork you
pushed to by URL has its head. The terminal's status block labels the base the same way, and
names the pull request's repository on its line when it is not the one on the block's first.

The repository comes last in its row because it is the only thing there whose length has no
bound. A short one fits beside the four links; a long one drops whole onto the next line, so the
four stay where they are either way. On a line of its own it truncates rather than wraps: a long
owner is clipped and the repository's own name kept, since that is the half that says which
checkout you are in. It is drawn as a chip rather than a fifth link: the links are places to go,
and the chip is the one thing in the head that answers which checkout this is, so it is filled
and its name is bold: with several windows open it is what you look for first.

The milestone has a line of its own, which says where the pull request stands in one line and is
the button that opens [the milestone viewer](#the-milestone-viewer) in the pane's body. On a
milestone it is a pie of how much of that milestone is done -- its pull requests and its issues
together, as the queue's milestone lines count them, the figures on hover -- then the milestone's
title, clipped when it is long, and for a dated one when it is due, as the queue's milestone lines
say it: *due in 3 days*, coloured by how near it is, a red badge once past, with the date on hover. On no
milestone it is a yellow dot and *No milestone*: a nudge, in the dim of the rest of the head, and
not the warning-coloured line it was. A pull request on no milestone in a repository with no open
milestones has no line at all, since there is nothing to put it on. Pressing the line shows the
viewer where the tabs' content is, with no tab lit and the line drawn as the one that is; pressing
it again, or any tab, goes back. It is a line of the head and not a fifth tab because four tabs
fill their row at the pane's default width, and a fifth would wrap them. The pie is drawn from the
counts of the repository's open milestones, which are read when the pull request's repository
changes -- from the server's last read of it, while that is a few minutes old -- and from GitHub
again as the pointer or the focus reaches the line, so a milestone the list lacks, a closed one,
has its title and no pie. The line was a picker that moved the pull request the moment a row was
picked, and before that a chip after the repository's, which said nothing on a pull request with
no milestone.

The worktree line is under the milestone's, and only in a repository with more than one working
copy: the main one and each that `git worktree add` made. It is a picker too, showing the
directory this prcoder is in. Its list is every working copy by its directory's name, the main one
marked, each followed by the branch it is on and one of *here*, *prcoder running* (with how many
tabs it has open, when that prcoder says), *no prcoder running* or *directory gone*; typing narrows them by name, branch or path. A pick moves nothing:
it puts up a notice saying where that working copy's prcoder is, as a link, or the command that
starts one there. The word *worktree* in front links to [Worktrees.md](Worktrees.md), which says
why a prcoder stays in the working copy it was started in. The branch-only pane has the line as
well, as the last of its head. The list is read when the page loads, when the tab is come back to
and as the pointer or the focus reaches the picker or its list opens, never on the poll.

### Pickers

The switcher in the pane's header, the milestone viewer's picker, the worktree line and the milestone chip on each row of the queue's PRs tab are the same control: a button that shows
the current value and opens a list under it, with a search field over the rows and the caret in
it. A click on the button opens the list, and so do ↓ and ↑ with the focus on it; no other key
does anything to the closed button, and the wheel over it does nothing. In the open list ↑ and ↓
move a highlight, stopping at the ends and stepping over a row that cannot be picked, Home and End
go to the ends while nothing is typed, and typing narrows the rows. A pick is Enter on the
highlighted row or a click on a row, and nothing else is. Escape, Tab, a click anywhere else or on
the button shuts the list with nothing picked, and Enter on the row the value is already on shuts
it the same way. After a pick or Escape the focus goes back to where it was when the list opened.

They were native selects, which act on `change`, and a closed select changes on a bare arrow on
Linux and Windows and on a letter everywhere. For the switcher that was a checkout of another pull
request under the coding agent from a key on its way to the terminal; for the milestone line, as
it then was, it was a write to GitHub, held off by putting back any change that came within 300ms
of a key (#188). The milestone picker writes nothing now -- it chooses the milestone the viewer
shows -- and is still this control for its search and its due dates.

The button is its value as text, and can lead with one drawn thing about that value, as the
switcher leads with its stack mark; what the drawing says is in the button's name in words. It can
end with a detail too, as a row of the list does: a PRs row's chip says when its milestone is due
after the title.

The list opens on the row the value is on, which is in bold. It is not part of the pane that
draws its button, so a poll redraws the pane without shutting it, and a list that lands while it
is open changes its rows in place, with what was typed and the highlight kept.

### Moving between pull requests

The switcher in the head lists open pull requests, each followed by the ones stacked on its branch
and indented under it, and checks one out to move to it. Alt+. opens it from anywhere, the terminal
included. Typing a number, with or without its `#`, finds by number: the pull request with exactly
that number first, then the ones whose number starts with it, then any other the digits are in.
Other text finds by every word typed, in the number, the title, the branch or the repository.
What is found is listed flat, without the stacks' indents.

The button leads with a stack mark for the pull request on screen: a small column of bars, read
from the bottom. The wide line at the foot is the default branch, each bar over it is a pull
request under this one, the wider bar in the accent colour is this one, and each fainter bar over
that is a level of pull requests built on it. So a pull request straight into the default branch
with nothing on it is one bar on the line, and the top, the middle and the bottom of a stack each
look different without the list being opened. A branch under it that has no open pull request is
a dotted bar, and the line at the foot is left out until it is known that the chain reaches the
default branch; the header asks git about such a branch, as the Stack tab does. The bars over it
are levels and not pull requests, since a column cannot draw two stacks side by side: the counts
are in the mark's tooltip and the button's name, written as the Stack tab writes them (`↓2 under,
↑1 built on, from main`). Past five bars they are drawn thinner, and past eight the ones furthest
from this one are left out, so the mark is never taller than the title beside it. There is no mark
with no pull request on screen, before the list of pull requests has been read, or on a pull
request in another repository. The select the switcher used to be showed the chosen row's indent
on its closed face; the mark is what replaced that. The list is the open pull requests, so
a whole number none of them has adds a last row, *Check out #N (not in the open list)*: it looks
the number up in this checkout's repository and checks it out, which is the way to a merged or
closed pull request, or to one opened since the list was read. Uncommitted work hides the switcher
behind a Commit button, because the checkout would fail anyway.

The pull request shown for the branch is looked for in every repository it could be in -- the one
`gh` takes as this checkout's, its parent when that is a fork, and the repository behind each
remote -- by the branch's name, so one opened from a fork no remote names is found too, as long
as this clone has its head commit ([README](../README.md)). Once found, a branch's pull requests
are remembered in `.prcoder/prs.json` and each poll asks about them directly, so a search by name
runs only now and then: on a branch with none open -- none at all, or only merged or closed ones
-- every poll, since that is where one is about to be opened; otherwise on a change of branch, on
⟳ in the pane or `r` or `g` in the terminal, when one of them is seen merged, closed or reopened,
and every ten minutes. So a second pull request opened on a branch that already has an open one
-- into the parent, say -- takes up to ten minutes to show on its own, and ⟳ shows it now. A
branch whose `git push` goes to a
branch of its own name counts only that repository's head as its own, so a fork's `main` is not
handed the parent's `main`'s pull requests. A branch with more than one, into its
fork's `main` and into the parent, say, shows one of them: an open one over a merged one, the one
at this clone's HEAD, then the one `gh` calls this checkout's repository's. The switcher then
leads with all of them under **On this branch**, the ones in another repository named
`owner/repo#N` as the tab's title names them, each with what is stacked on it under it, and the
rest of the list follows without them. Picking one there changes what the pane shows and checks
nothing out, since the branch is already this one, and it stays shown until the branch changes;
every other row is the checkout it always was, and shows the pull request picked even when the
branch it lands on has others. Either kind of pick replaces a pull request named on prcoder's
command line. Because a pick there needs no checkout, a dirty
tree does not hide a switcher that has the group: it stays beside the Commit button with every
row but the group's own disabled, the row for an unlisted number included. The list the rest comes from is the one
repository's, `gh`'s own, so a pull request in another repository has no Stack and no `#N` beside
its base, as before.

On a branch with no pull request the pane keeps the pull request head's shape, with the branch as
its title and a line under it saying why there is no pull request -- naming the repositories it
looked in, when there was more than one. The way out of the window is in
the same row: the issues, pulls and milestones, and the repository at the end of it. The head
does not scroll, so those are on screen however long the list below it runs. Where the pull
request's button would be, **Create PR** opens GitHub's compare page, pushing the branch first if
GitHub has not seen it; on the default branch or a detached HEAD there is nothing to create, and
the button is left out. The page compares against the branch this one is built on, as the Stack
tab finds it, so a branch stacked on another (`--worktree <b> --base <ref>`) does not open a pull
request carrying the commits below it; the toast says so when that is not the default branch.
Since that decides where a real pull request merges, the branch below has to pass more than the
Stack tab's guess: it is the head of an open pull request, or this branch's reflog says it was made
from it (as `--worktree --base` and `checkout -b <b> <base>` record); it has no merged pull request;
and origin still has it, asked afresh rather than read from a fetch that may not have pruned it.
One that fails is passed over for the branch under it, so a pushed backup of this branch does not
become its base. Cut from the default branch, when nothing below passes, or in a clone of a fork
(whose branches the base repository's compare page cannot name), it is the default branch; `-v`
says why a branch was passed over. The editing controls are disabled.

It also lists the open pull requests that merge *into* the branch you are on, which on `main` is
the question that branch is interesting for, with each one's stack nested under it. A row's `#N`
opens that pull request on GitHub, so you can compare a few in other tabs; its **Switch** checks it
out, the same way the switcher does. Uncommitted work disables Switch for the same reason it hides
the switcher, and leaves the links alone. A local branch that has diverged from the pull request's
head is still switched to, just not fast-forwarded, and the sync light says `diverged`. A switch is
the same checkout `prcoder <n>` makes: a merged pull request whose branch GitHub deleted is checked
out from its head on GitHub, and a switch is refused while another prcoder runs in the same working
copy, whose agent it would move, or when the pull request's branch is checked out in another
working copy, since git checks a branch out once; the refusal names that working copy
([Worktrees.md](Worktrees.md#a-branch-is-in-one-working-copy-at-a-time)).

On any other branch it also shows what the branch is built on, since that is where its pull
request will go. A branch with no pull request has no base on GitHub, so prcoder asks git: the
nearest commit on the branch's first-parent line that another branch on origin also has names the
branch it was cut from, which still works after that one has taken more commits. It carries on down
until it reaches the default branch or a branch with an open pull request, whose own base takes it
from there. The list then has the whole stack, from the bottom up: the branch is marked where it
sits, and the pull requests into it hang under it as before. Git can't always tell a parent from a
child cut before the parent's newest commit, because the histories are the same shape either way.
The open pull requests settle that, since a pull request says which branch it is built on; a child
that has no pull request yet can be taken for the parent. Git is asked again whenever the list of
pull requests is fetched again.

### The sync light

Next to the switcher is a light for the one thing prcoder cannot fix for you: whether the branch
and the remote agree. It reads `unpushed`, `N unpushed`, `pull needed` or `diverged`, and needs no
`git fetch`: GitHub's view of the branch head comes back with the pull request metadata. On a
branch with no pull request it uses git's own record of origin's head from the last push or fetch,
the one `git status` reads, so a push from another machine shows only after a fetch. Either way it
is only as fresh as the last poll.

### Detail, Files, Checks and Stack

Below the head are the tabs. Reading the argument, working the files and watching CI are three
different things and each wants the whole pane; the last, *Stack*, is the pull requests built on
this one's branch, laid out like the list above. On a pull request that is itself stacked, one
whose base is not the default branch, it is the whole stack instead: the pull requests under this
one, down to the one into the default branch, each with the others built on it, and this one marked
where it sits, with no Switch because you are there. A base with no open pull request, because it
merged or never had one, is a row of its own, and git is asked what is under it the way the
branch-only pane asks, but only once the tab is open. The line above says where the stack starts,
or that nothing more could be found. Each tab carries the count the others cannot show
you -- how many description boxes are still unticked, how many files are still unviewed, how many
checks have gone green, and for Stack the pull requests under this one and built on it,
`Stack (↓1 ↑2)`, leaving out a direction that has none -- so none hides from you
while you are in another. A count that has run out keeps its numbers, `Files (11/11)`, so it
still says how many.

Each tab that counts work left -- Detail, Files and Checks, not Stack -- is led by one mark, the
same one the check rows and the folds below use: a pie that fills green as the work is done, and a
green circle with a ✓ in it once none is left. The
Files tab's pie fills by changed lines viewed rather than files viewed, so it says how much
reviewing is left where the count says how many files: fourteen of seventeen viewed with the last
three the biggest is a pie still mostly empty. Hover the tab for both figures. Both count against
the whole pull request, so where GitHub lists fewer files than it changes, the ones left out are
unviewed and the tab is never done; a group's and a folder's count their own listed files. The Checks tab's pie
has a yellow ring while something is still running, and turns into a red circle with a ✕ as soon as
anything fails or the branch conflicts with its base, which is the part a fraction alone can't tell
you. Each is a shape as well as a colour so that it survives colour blindness, and the tab's name,
read by a screen reader and shown on hover, says the same in words: `Checks (1/3): 1 failed, 1
pending`, or `Checks (1/2): Mergeable conflicts` where it is the branch and not a run.

The list of open pull requests is fetched when the page loads, when the pointer or the keyboard
reaches the switcher or its list opens, after a checkout, and when a poll finds the pull request on screen merged,
closed, reopened or replaced by another, not on every poll, so the Stack count can be a few minutes
old. A list that lands while the switcher's list is open changes its rows where they are. So after
a merge on github.com the switcher is right if the poll as you come back to the tab -- put off to
ten seconds after the last one, if that was sooner -- and the `gh pr list` it starts finish before
you open it, and otherwise the rows change under you a moment after you do. Opening the tab fetches the list again, so a pull request stacked from the terminal shows up there, and one that
merged drops out. A fetch that fails keeps the list it had, and until the first one lands the tab,
and the list of pull requests into a branch, say there is no list yet rather than that it is empty.

*Detail* is the description. It opens as the lead paragraph and then one folded line per section,
so a long description is an outline you scan rather than a wall you scroll; a section that contains
checklist items says how many are still open, and its pie fills as they are ticked. The prose is
set in serif at a reading size and capped to a comfortable line length, because it is the one thing
in the window that is read rather than operated. Checklists in it are real checkboxes and write
straight back to the description; only the box ticks, so a line's text selects and copies like
the prose around it, and a selection outlasts the repaint a poll or a tick brings, unless the words
it covered have moved. It ends with the issues the description points at, one line
each with its title: the ones this pull request closes, then the ones it only mentions, a pull
request among them numbered `PR #N` as the queue's tags are, and an issue it closes in another
repository named `owner/repo#N`, wrapped when it is long so the titles keep their room. A bare
`#41` in the prose is a link that shows its title only on hover, tinted like those tags when it is
a pull request, so the list is still where the titles can be read. A number GitHub did not answer
for is a plain link, titled and tinted as nothing. What the renderer does and does not draw is in
[Design.md](Design.md).

*Files* is every changed file grouped as *Config & docs* / *Tests* / *Code*, in that order. Inside
each group the files read like a tree: the files at the top of the repository come first, and
below them the rest are folded by the directory they are in, a directory ahead of what is inside
it and sibling directories alphabetical. The files in each list are ordered by lines changed,
additions plus deletions, the largest first. A row inside a fold shows only the part of its path the directory
above it does not, so a path is read once per directory rather than once per file. Both levels
fold and remember what you closed. Each fold's pie fills green by changed lines viewed, as the
tab's does, so a directory with one big file left still looks mostly empty (hover it for both
figures). The checkbox on each file is GitHub's own "viewed" checkbox: tick it here and
it's ticked on github.com. Clicking a file opens its diff in the **Diff** pane; cmd/ctrl-clicking
opens GitHub's diff viewer at that file instead. A pull request with more changed files than
GitHub will list -- the list is read to its end, so that is GitHub's limit -- says above the
groups how many it listed and links to the rest on github.com.

*Checks* is CI, one row per check, led by the same mark and ending in `pending` or `failed` for a
check that has not passed. Each links to its run -- or is plain text, when GitHub gave no
link or one that is not `http(s)` ([Security.md](Security.md#the-pull-request-description)).

Above them, on an open pull request, is one row that is prcoder's own: *Mergeable*, which is
whether GitHub can merge the branch into its base. It ends in `conflicts` when it cannot, and in
`checking` while GitHub has not worked it out, which it does when asked after a push to either
branch, so the next poll usually has the answer. It counts with the rest, so a conflict turns the
tab's mark into the red ✕, but the tab's name says it as the row does, `Mergeable conflicts`, and
not as `1 failed`, which would send you looking for a run that failed. It is a check and not a
badge beside the state in the head because conflicts are usually a coding agent's quick fix: one
more thing between this pull request and done, and not the loudest thing about it. It has no link,
since there is no run to read. A merged or closed pull request has no such row, as GitHub no longer
says.

So every open pull request has the tab; one that is merged or closed has it only when it has
checks, and a poll that empties the list moves you back to *Detail* rather than leaving you on a
tab that is no longer drawn. The checks, and whether the branch merges, are read on every poll and
every ⟳, so a check that finishes or a base that moves shows within a minute even though nothing
else on the pull request changed.

### The milestone viewer

The head's milestone line opens it where the tabs' content is: one milestone's open work, in the
order to do it in, for choosing what to work on next. It is a viewer of any milestone, not only the
pull request's own, and says how the pull request on screen stands to the one it is showing.

At its top is a picker ([Pickers](#pickers)) of the milestone to look at: *No milestone*, for what
is open on none, then the repository's open milestones in the order the queue's Issues tab groups
them, each dated one with when it is due after it, at the row's end, in the colour of how near that
is -- red once past, orange within a week, yellow within two, green further off -- and the pull
request's own even when that one is closed. Choosing one moves nothing. The viewer opens on the pull request's own milestone; on a pull
request with none it opens on the open milestone last looked at in this page, or on *No milestone* --
most pull requests in some repositories never get a milestone, and they are still somewhere to look
for the next thing from. What was picked is kept while that pull request is on screen, and a
pull request left and come back to opens on its own milestone again. The word
*milestone* in front links to the milestone on GitHub.

Under it, a dot and a line say where the pull request is: green, *#198 is on this milestone*; red,
*#198 is on v1.2, due in 3 days*, with **Move it here**; yellow, *#198 is on no milestone*, with
**Add it here**; and, looking at *No milestone* from a pull request that is on one, **Take it off
v1.2**. That button is the one thing in the viewer that writes: it puts the pull request on the
milestone being looked at, on GitHub, there and then, and says *Moving…*, disabled, through any
redraw until GitHub answers; a refusal is a toast and the pull request stays where it was. The
milestone has to be one the picker listed, as the queue's moves are held to their listings.

Then what the milestone holds, as the queue's milestone lines have it: the pie, which opens the
same breakdown, *5 of 15 done*, how many pull requests have merged into it, when it is due, and
its description, clipped to two lines with the whole of it on hover.

**PRs** and **Issues** are two buttons, each pressed or not, with how many of each the milestone
has open: pull requests alone to begin with, since a pull request is work already under way and
the thing to switch to. Pressing the last one off presses the other on. Which are pressed is
remembered the way the pane sizes are, so a repository where the issues are what gets worked
through can leave them on. Beside them is when the list was read, and ⟳ reads it again: it is read
from GitHub as the viewer opens, from the server's last read of that milestone, while that is a
few minutes old, as the picker changes, and again after a move, from its button or the queue's
Issues or PRs tab.

The rows are in groups, headed by priority and then effort -- *High · M* -- as the `Priority:` and
`Effort:` labels on each issue and pull request say
([LABELS.md](https://github.com/gaurav/milestones/blob/main/LABELS.md)): by priority from Urgent
to Low, then by effort from XL to XS, with what nobody has judged after what somebody has, and the
most recently updated first within a group. Each part of a heading is in the colour of its place
in its scale -- red, orange, amber, green, and teal for the fifth, which only effort has, each
LABELS.md's colour lightened for a dark ground -- and a part nobody has set is blue. The older ways
of writing them are read too: `Priority: Critical` is Urgent, `Size: M` is M. A milestone where
nothing is labelled is one list with no heading.

A row is a card of two lines. A pull request's is `PR #N` in the tinted chip, the one link to it
on GitHub, its title, and **Switch**, the checkout the Stack tab's rows have, disabled by
uncommitted work for the same reason; the pull request on screen is marked *here* instead. Under
that: whether it can merge in a word, as the PRs tab says it -- `stacked (N)` for GitHub's `ready`
on one built on N others, from the list the Stack tab reads and what git has already said about
any bare branch under it -- the review decision when there is
one, `~M` for an effort guessed from its size when none is recorded -- shown, never used to order
the rows -- and its other labels. An issue's is `#N`, its title, and ▶, which
types the issue with its link into the coding agent, not sent, as the Issues tab's ▶ does; under
it its other labels and the open pull requests that close it as chips. When a row last moved is
under its button, beside the title, so an issue with nothing else to say is two lines and not
three. A
priority or an effort read from an older label is on the row in italics, since the heading has the
value and not where it came from. The priority and effort labels themselves are left off a row:
its heading says them.

A milestone with more open than the five pages of a hundred of each kind that are read says how
many came. A read that fails says so where the list would be, keeps any list already shown, and ⟳
tries again. A move to another pull request closes the viewer onto that pull request's *Detail*:
that is where a **Switch** from it lands.

It is in the pull request pane, where a table of the repository's pull requests was once too
narrow to scan ([Design.md](Design.md#one-milestone-in-the-order-to-work-it) has why this is
different), and the queue's **PRs** and **Issues** tabs are still the place for the whole
repository, searched and sorted.

## Diff

The selected file's patch, drawn above the terminal, so select → read → tick viewed → ask Claude
never leaves the window. It shows the same hunks GitHub does (fetched once per push and cached),
or, for a file GitHub sent no patch for, the same change as local git sees it: GitHub stops
sending patches partway through a large pull request, and git in this clone can usually still
make them. It refreshes itself when the branch head moves. It folds to its bar the way the
terminal does ([Layout](#layout)), so the file stays named above the terminal while you talk to
the agent.

A file the pull request adds or deletes is shown as its own text under a green **NEW** or red
**DELETED** title rather than as a wall of `+` or `-`, since a patch that is all one sign has
nothing to contrast. A **NEW** file is syntax-highlighted when its extension names a language
prcoder ships a grammar for; it is the one view where a tokenizer sees a whole file rather than a
hunk that starts in the middle of one. A renamed file says where it came from on its first line,
and a rename with no other change says only that.

The ⧉ right after the filename copies its path from the repository root, as the bar shows it,
and turns to ✓ for a moment to say it went; a browser that refuses the clipboard gets a toast
instead. It is a button because the bar is `user-select: none`, and the path cannot be selected
off it (`app.js` says why selecting the path alone was not the answer). It is only that way
out, for the occasional paste somewhere else, so unlike the **@** it has no key.

The **@** after it types ` @path ` into the coding agent's prompt, for "@path
should be fixed…" or "an example of this is @path": the path from the agent's working directory,
which is wherever in the repo prcoder was started (so `../docs/Panes.md` from `public/`), in a
form the agent's `@` reads (quoted, if the path has a space). It does not press Enter, and leaves the focus in the terminal to finish the
sentence. The spaces either side are deliberate: `@` is a mention only at the start of a word, and
the trailing space closes the menu typing `@` opens, so Enter sends the prompt instead of picking a
suggestion. A deleted file has no **@**, since there is nothing left to attach, and neither does
a file until its diff has loaded and said it was not deleted. Nor does a path with a `"` or a
control character in it, which the `@` form has no way to write yet (#124). With no agent connected it types
nothing, says so, and leaves the focus where it was.

A diff with more than one hunk has an outline, one row per hunk, named by the
context git puts after the `@@` (the enclosing function, a heading), followed by the line it starts
at and the lines it adds and removes, which tell two hunks in one function apart; a click scrolls to it.
A screen reader hears a row in words, `first (line 1, +1, −1)`, and not the run-together
`first1+1−1` its text would give. It is
closed until *Outline* in the header is pressed, so the pane's width goes to the diff, and the small
number beside *Outline* is how many hunks it holds, heard as `Outline (2 hunks)`; pressed, it
runs down the pane's right edge for every file until its ✕ hides it again. It opens
371px wide for every file, whatever its labels say, or half the pane when that is narrower, and
cuts a label too long for that short with an ellipsis; drag its left edge to change that.

In such a diff each hunk's `@@` line stays at the top of the pane while its hunk scrolls under it,
so the function being read is still named a screen into it. It stays put when the diff is scrolled
sideways too, and is always one line, *Wrap* or not: one too long for the pane is cut short with an
ellipsis, and its tooltip has the whole of it. It is a band tinted blue, with no line above or below
it, so that a grey line across the column is always the edge of a pane.

A line longer than the pane runs off its right edge and scrolls sideways, until *Wrap* in the header
is pressed (it fills in while pressed): then every line but those pinned `@@` ones folds at the pane's edge, and the folded part is indented two characters
so the left column still reads as the start of each line. It is off for every file until pressed,
Markdown and plain text included -- prcoder could guess from the extension, but a setting that
turned itself on and off by file would read as the pane changing its mind, and it is one press.
Pressed once, it stays pressed for every file, as the outline stays open, until pressed again.

Four links go out to GitHub, for anything the plain rendering can't do -- comments, binary and
oversized files, highlighting of a changed file. *Diff* comes first because it is what the pane
itself shows: this file's patch in GitHub's viewer. The other three are the whole file as this
pull request leaves it: *File* for what it became (the parts a hunk doesn't show, and Markdown
rendered rather than as source), *Blame* for who last touched the lines around a hunk, and
*History* for what else has landed in it. Those three are pinned to the head commit, so they keep
showing what you were looking at after the next push.

## Claude Code

The real `claude` binary in a PTY, so Escape still interrupts, slash commands still work,
permission prompts still appear, and typing while Claude is mid-turn queues the message the way it
always has. Links Claude prints are clickable. A bare URL opens on a click, and so does a link
drawn as other text (an OSC 8 hyperlink, which is how Claude Code prints a pull request's `#N`)
when it goes to a pull request, issue or commit on github.com; any other such link asks first,
naming where it goes and what the terminal shows it as. A link that wraps onto a second line can
ask even when its text is its own URL, since each line of it is checked on its own; why the rest
of github.com asks is in [Security.md](Security.md#links-in-the-coding-agents-pane).
The tab's favicon is a red octagon while Claude is
working and a green square when it is idle, read from the timing of the PTY's output (Design.md says why only the
timing). A tab the browser unloaded comes back with a new session, since the old one died with the
socket; the tab says so in a notice that links to Ports.md, where keeping tab unloaders off prcoder
is covered. Only Chrome says for certain that it unloaded a tab. Elsewhere, going Back to the tab or
duplicating it looks the same, so the notice says it was you or the browser rather than blaming
the browser. A
deliberate reload gets a shorter toast without the link.

A toast and a notice are two things. A toast reports something that has happened: it sits over the
foot of the window and goes after four seconds, eight for an error, or on a click. A notice is
something that stays true until you have dealt with it -- the session is new, the branch was
switched under the agent, a popup was blocked, the clipboard refused a copy, GitHub refused a
row's move to a milestone -- and it is a line in
a list across the top of the right-hand panes, which is not there while it is empty. Each line has
a box on its left and a ✕ on its right, and either takes it away, so it can be closed from whichever
end is nearer; one that waits on something you can do from there has a button for it before the ✕,
which does it and takes the line away too. The newest line is at the top, and the list, which shows
about four lines before it scrolls, scrolls back there when one arrives.
From the keyboard, the focus moves to the same control on the
next line (the line before, for the last), and to the terminal once the list is empty (to its ▼,
while it is folded). Any number can be up at once, and a second notice about the same thing replaces
the first, taking over its focus if it had it. The list pushes the panes down rather than covering
them, and it never takes the coding agent below its 120px: a queue dragged to its limit gives up the
room instead, and so does a diff at its cap, which is half the column less the list.

When Claude exits, a bar under its last output offers to start it again, optionally with a
different model or effort, or to quit prcoder. Left to right: **Quit prcoder**, outlined in red
and standing alone, so it is found without reading the bar; the Model and Effort fields; **Start
coding agent**, the filled button, which holds focus, so Enter starts again; and at the right
edge the Continue checkbox and a note that the agent exited (or that a start was refused). The two
buttons are never side by side on one line; a pane too narrow for one line wraps the bar in that
order, which can put Start under Quit. The model and effort start out as the ones given after `--`
on prcoder's command line, and after a start from the bar they are whatever that start chose. A
change wins over the command line, but a field left blank keeps the command line's value --
blanking both is not a way back to the agent's own default when `--` named one. The checkbox
continues the repo's most recent conversation (`--continue`) -- with two tabs open, that can be
the other tab's (#77). It is unticked by default and last in the bar: starting again is more often
a deliberate switch of model than a slip. A setting the server will not take is refused before
anything starts, and the terminal says so -- except the command line's own, which is kept as it
was given even when the bar would refuse it typed in. Quit asks what the terminal's quit asks
([Terminal.md](Terminal.md)), in the browser's own confirm box; in a git worktree, where the
question has three answers, it is a box of the page's: **Quit and remove the worktree**, **Quit
and keep it**, and **Don't quit**, which Escape is too, over what the quit costs and what removing
the worktree would delete ([Worktrees.md](Worktrees.md#quitting-in-a-worktree)).

Once prcoder itself has gone, nothing on the page works -- the pull request pane, the queue and
the terminal all talk to it -- so the whole window says so: a box over the panes, which are dimmed
behind it and take no click or key, and a tab titled `prcoder (not running)`. It comes up after a
Quit from the page, and also however else prcoder stopped -- quit from its own terminal or another
tab, its terminal closed: on the way out it closes every tab's connections with a code of its own,
and waits for each tab to have it. A tab whose agent had already exited is told on the page's own
connection, which it holds for as long as it is open, apart from the agent's. A prcoder that
crashes may not get the code out, and one killed outright (`kill -9`) sends none, so its tabs
show the exit bar as if only the agent had gone. Both find out from
the page's next poll of prcoder, which gets no answer: at once on a Start that cannot connect,
otherwise within the minute or on coming back to the tab. The terminal's last line says `[prcoder quit]` rather than
`[coding agent exited]`.
The box's ✕, or Escape, closes it so the terminal's last screen can be selected and copied; the
panes stay dimmed and the title stays. The way on is to close the tab, or start prcoder again, where
`/resume` or `-- --continue` picks the coding agent's session back up.

## Queue

Your own TODO list for this repository, stored in its git directory (or the file `--queue` names)
and the same in every worktree's prcoder ([Worktrees.md](Worktrees.md#one-queue)). Add an item, drag it by
its grip (or focus the grip and use ↑ ↓) to reorder, tick it off. ▶ types an item into the session
and ticks it off in the same click; ◎ files it as a new GitHub issue and takes it off the queue, so
the issue is where it lives from then on.

The tabs sit in a strip of their own above the list, which scrolls under it, so a tab is always a
click away however long the listing below it runs; a strip that does not fit the pane's width wraps
whole tabs onto a second row rather than running off the edge. From the left: Local, then the
tabs that read from elsewhere -- PRs, Issues, and PR #N while a pull request is on screen -- then Completed and Deleted (`sourcesFor` and `stripFor` in
`public/queue.js`). History is not a tab: it is the column to their right, below. Each tab keeps its own scroll
offset while the page is open: back from Issues, Local is where you left it, as the pull request
pane's tabs are. A tab's own row of controls -- the search box, and the selects and ⟳ where it has
them -- stays in sight at the top of the list as the groups scroll under it.

Every row on every tab is laid out the same way: its handle and state first (a grip, a checkbox, a
▸), then its tag, its text and any chips -- on a queue item, the branch it was added on, when that
is not the one checked out here -- then at its end, on hover, its ways out in one order --
▶ types into the coding agent, ↓ copies into Local, ⧉ copies to the clipboard -- and after those
whatever is the row's own, ◎ and ✕ on a queue item. A button means one thing wherever it sits; a
row leaves out what it lacks.

New items go to the bottom, so typing them in builds a list in the order you mean to work through
it. The arrow next to the input flips that to the top, for the other way of using a queue -- the
thing you must not forget to do next -- and stays flipped. From the input itself, Alt+Shift+↑ sets
it to the top and Alt+Shift+↓ to the bottom, so the end can be chosen for the item being typed
without reaching for the arrow; the two are the input's own and are not on the shortcut sheet,
whose keys are the ones that work everywhere but there. They always go on Local, whichever tab
is showing -- the input's placeholder says so -- and adding one from another tab leaves you there
and flashes the Local tab instead.

A half-written prompt that has to wait while something else happens first -- another prompt, a
`/model` -- is parked by dragging over it in the coding agent pane and pasting it into the input,
since whatever is dragged over there ends up on the clipboard. In Claude Code's fullscreen view the
agent takes the mouse and copies the drag itself; the page passes that copy on to the browser's
clipboard too (OSC 52), so it arrives even where the agent's machine has no clipboard tool. The
page takes that copy only just after a drag, or a double- or triple-click, which select a word and
a line there (Security.md says why), so a copy the agent makes otherwise, such as `/copy`, reaches
only the clipboard of the agent's machine. A copy that comes more than two seconds after the drag,
from an agent that is busy or far away, is not taken but offered, in a notice with its first words
and a Copy button; the notice keeps those words if the browser refuses that one too.
Outside fullscreen, or with Option held on a Mac or Shift elsewhere, the drag is a selection of
the terminal's own, and the page copies it when the button comes up. No copy key is needed, which
matters off a Mac, where Ctrl+C goes to the agent.
Either way, a copy the browser refuses is a notice that waits, since a paste would then park
whatever was copied before; its Copy button puts the text there from a click of its own. (The
agent's copy may be on the clipboard even so, when the agent's machine is this one and copied it
itself.) Firefox
and Chromium refuse any copy after a drag that took more than five seconds, since they let a page
write the clipboard only that long after the press, and the click is what gives them a new press.
A copy that goes takes the notice down.

An item can be about an issue or a pull request, in this repo or any other `gh` can read. Type
`#91`, `prcoder#91`, `owner/repo#91` or a github.com link on its own and the item is added under
that issue's title; the same thing inside longer text, `Fix #93`, keeps your text. The `name#91`
form is only ever this repo's name, so `Learn C#7` stays plain text; another repo needs its owner. Either way the row gets a tag -- `#91` here, `cli/cli#123` elsewhere, and `PR #91` in a tinted
chip when it is a pull request -- that links to it,
and ▶ adds the link to what it types unless the text already names that issue. A reference GitHub
does not know is refused with GitHub's reason and left in the input to fix, and one already on
Local is not added twice. When GitHub cannot be asked at all -- offline, `gh` logged out -- the text
is added as it is, untagged, and a toast says why. ◎ always files in this repo, so an item about one of this repo's issues
has none, and one about another repo's files a new issue here with the link to it as the body.
An item on Local about one of this repo's pull requests has the PRs tab's **Switch** at the end
of its line, in sight rather than on hover: the same checkout, disabled by uncommitted work for
the same reason, and `here` in its place when it is the pull request on screen. One about another
repo's pull request has none, since no checkout here reaches it, and nor does a Completed item.

On Local and Completed the tag also says what state its issue or pull request is in on GitHub, so a
list of pull requests being worked through shows which are finished without opening each. The
colours are the PR pane's badge's: green for open, the badge's plain grey for a draft, purple for
merged, red for closed without merging. An issue closed as completed is the purple too, since the
work happened, and one closed as not planned or as a duplicate is red. Every state but open says
its word in the tag as well, `PR #91 · merged`, and the tooltip has the longer form (`closed as
not planned`). One GitHub no longer has says `not found on GitHub` in its tooltip and keeps the
plain tag, as does one whose state has not been read. Nothing is ticked for you: a merged pull
request can still leave something to do, so the tick stays yours.

Most states cost nothing to get: the page already reads this repository's open pull requests (the
PRs tab's listing, and the switcher's list the Stack tab draws from) and open issues (the Issues
tab's), the mentions in the description, and the pull request on the PR pane and the branch's own,
merged ones included, and a tag about any of those takes its state from there. An item just added
is drawn in the state its lookup read. A tag still without one is asked about only while it is on
screen, on Local or Completed, with the page visible: when a scroll or a visit to the tab brings it
into view, and with the page's poll. A merged, closed or missing one is not asked about again until
a reload, an open one or a draft every ten minutes (`REF_STATES_FRESH_FOR`), and a tag GitHub did
not answer about no sooner than 30 seconds after that read gave up. One read reaches at most four
repositories, those asked about longest ago first, so a few that never answer this account do not
keep the others plain. A tag held open that a newer listing leaves out is asked about again the
next time it is on screen. When GitHub does not answer, the tags keep what they last showed, any
still to be asked about wait for the page's next poll at the latest, and nothing is said. The
states are kept in the page and not in the queue file, so a reload starts with plain tags until the
first reads land. The PR #N tab's mention tags take the same colours from the listing they already
read (below), and the Deleted tab's tags say none.

**Local** is the working list, and it drains as you move and finish things, so a session you
finished tidily ends with it empty. Only Local is yours to reorder. **Completed** is what you ticked
off and what you sent, most recently finished first, with a delete-all for clearing it out;
unticking one puts it back on Local, which is the way back if Claude did not do it or the tick was
a slip. **Deleted** holds tombstones, the latest on top, until you empty it, and hides when it holds
nothing. Every item is on exactly one of those.

Three more tabs read GitHub rather than your queue -- PR #N, Issues and PRs -- and ↓ on any of
them copies an item into Local and leaves it where it was. **PR #N**, named by the pull request on screen and there only with one,
is everything its description points at, in three folds. *Checklist* is the description's own
boxes, ticked through to GitHub like the boxes in the PR pane, with a pie of how many are done;
▶ on a line types it into the coding agent and ticks nothing, since the box is GitHub's. *Mentions*
is the issues and pull requests the description mentions without closing, the most recently
updated on GitHub first, each drawn as the Issues tab draws a row -- a pull request's tag says `PR`,
one in another repository is tagged with that repository's name, and one no longer open is dimmed
and followed by its state, `· closed` or `· merged`; one that is one of this repository's open
issues is the listing's own row, body, labels and all. A mention's tag is in its state's colour,
as Local's are, with the state as its tooltip; the word stays after the title, where it was. *Closes* is the issues the pull request
closes, dimmed, since they are what it answers. A fold with nothing in it is left out, and one you
close stays closed until the page is reloaded. The tab's count is what the pull request still
points at that is open: its unticked boxes and the mentions not known to be closed -- every mention
until GitHub has been asked, so the count never reads `…`. The mentions' titles and states come
with the Issues listing, which the tab asks for only when it has none, or has one asked about
another pull request; until they land a mention reads `…`. A poll that brings another pull request,
or a description that mentions something new, while the tab is open has the listing read again.

**Issues** is always there, since a repository has issues whatever is checked out: its open
issues, read once a few seconds after the page's first status, so the count is on the tab before a
visit, and again on every visit, in groups you fold -- the
repository's issues alone, since what the pull request on screen mentions is the PR #N tab's.
First the issues on no milestone, ahead of every milestone: they are the untriaged, and one could belong at
any level, `Critical` included, so they are the ones to sort first. While it holds any, its
line has a yellow *to triage* badge. Each group's name is bold and a size up from the rest of its
line, which is small and dim, so the groups stand out among the rows. Then one group per open milestone, in the order the owner's
milestones are read ([MILESTONES.md](https://github.com/gaurav/milestones/blob/main/MILESTONES.md)):
`Critical`, then releases and deadlines soonest first and the undated after them, then `Needed
soon`, `Needed later`, `Not urgent` and `Upstream`, matched by name whatever their case. A closed milestone that an open issue is still on gets a group too,
ranked the same way and marked *closed*, so that no listed issue goes undrawn; nothing can be moved
onto it, by a drop or in a row's select, where it shows only on a row already on it. A milestone's line
is its title, linking to it on GitHub; how many issues it holds, in a grey badge right after the
title, not at the line's end where it was too far off to read as the milestone's; how many of the
other kind are open on it, `2 PRs` here and `9 issues` on the PRs tab, so the line says
what the milestone holds beyond the rows listed; a pie of how
much of the whole milestone is done on GitHub, its pull requests and its issues together, so it is
the same on either tab: merged pull requests and closed issues of all of them, with a pull request
closed without merging left out of both figures, since it is neither done nor still to do --
`5 of 15 done: 2 pull requests merged, 3 issues closed` on hover (left out for one that has never
held anything), which a press or Enter turns into a breakdown under it, every count as a table --
pull requests open, merged and closed without merging, issues open and closed -- and the pie's
figure, saying what it leaves out, closed again by Escape, a click elsewhere or a second press,
without folding or unfolding the group; how many pull requests have merged into it, `2 merged` in
green, since that, and not the issues that will slide on to the next milestone, is what says
whether a release is ready, and a pie mostly of issues would hide it (it and the other kind's
count are left out at 0);
and when it is due, in calendar days, as `due 5 days ago`, `due yesterday`, `due today`, `due tomorrow` or `due in 2
months` (months from 30 days), with the date in full on hover, `Tuesday, October 27, 2026` -- a round red badge once
the day is past, orange within a week, yellow within two and green further off, so a milestone to
reschedule stands out and the list reads by colour from the nearest; an empty one is
still drawn, folded. Only the first
group with an issue starts open, which is the one to focus on -- **No milestone** whenever it has any -- and a milestone that appears
later, made on GitHub since, starts folded; a group you open or close stays so until the page is
reloaded, through every poll.

The box above the groups searches the number, title, labels and body of every issue listed; a
group with a match opens and one without is left out, and the tab's count becomes how many matched.
Cleared, the groups go back to how you left them. The count is otherwise the repository's open
issues, and `…` until the first listing lands; if that one cannot be read, the count is `?` and
the tab says why, with a way to try again. ⟳ beside the search reads the listing again, and the
line under the groups says when it was read and `updating…` while a read is out, as the PRs tab
and the History column say it. The listing stops at 500, the most recently
updated, and says so on the same line when a repository has more.

Each row is the issue's number, as a link, its title, and its labels as plain chips -- names only,
with none of GitHub's colours, which would fight the pane. ▸ at the row's start opens the issue's
body under it, drawn by the same renderer as a description and under the same rules
([Design.md](Design.md)), with a checklist box drawn but not tickable, since it is GitHub's, and
**Open on GitHub** under it, filled, for the comments and everything else the body is not. ▶ types
the title with the issue's link into the coding agent's prompt, unsent, and ticks nothing, since
there is no item to tick; the row stays where it is. ↓ copies the title into Local, tagged with
the issue, as the PR #N tab's ↓ copies a checklist line.

A row can be dragged by its grip (⠿) onto a milestone's line, or onto **No milestone**, and that sets the issue's
milestone on GitHub -- the one thing the tab writes, and the only kind of change it makes to an
issue. The line lights up while a row is over it. The opened row has the same move for the
keyboard: a select of every open milestone and none, with the current one chosen, and **Move**
beside it. Choosing writes nothing until Move, since an arrow key on a closed select fires its
change event in some browsers. After it the list stays where it is, for going on down the group: a
folded group the row goes to stays folded, and the focus is on the next row's ▸ at once (the one
above, from the last row; the group's line, from the only one), so the next issue can be opened
while the move is still out. When the moved row goes and its body with it, the list is scrolled
only if that would take the one with the focus out of view, and then to keep it where it was. A closed milestone
has a group only for the issues still on it, so it can be moved off but not onto: its line takes no
drop, and it is in the select only of an issue already on it, marked closed. Either way the row
moves group once GitHub has the move and not before -- **Move** says *Moving…* until then -- and a
toast says where it went. The tab then reads the listing again behind it, which takes seconds on a
large repository and holds nothing up; a listing asked for before the move and landing after it
does not put the row back. A listing
that lands during a drag or a press, or with focus in the select or Move, is drawn when that ends. A refusal
is a notice naming the issue, one for each, since the next move's toast would replace a toast; it
goes when the issue does move. The tab reads the listing again then too, with the row left where
GitHub has it. Only the grip drags, so a row's title can still be selected and its #N link
dragged as a link. Milestones themselves are not made, renamed or closed from prcoder.

**PRs** is always there too: the repository's open pull requests, for picking the next
one to work on (`prcoder choose` is the same pick at the command line, before a browser opens:
[Terminal.md](Terminal.md#choosing-a-pull-request)), in the same groups as the issues -- **No milestone** first, then one per open milestone in the
owner's order, each line drawn as the Issues tab's, its badge counting pull requests -- or, with the second select over them set to *one list*, as one list, or
to *by stack*, as one list with each pull request a step in under the one it is built on, each
stack placed in the chosen order by its bottom pull request -- not the switcher's order, which goes base by base. A stack can run across milestones, which is why that is a grouping of its own and
not a way of nesting the milestone groups.
Within a group they are smallest first, since the next one to take on is usually the one that is
nearly done; the first select over them changes that to largest first, newest, oldest, most or
least recently updated, and both selects are remembered the way the pane sizes are. The search
box covers the number, title, author, head and base branches, labels, body, the issues it
closes, by number and title, and the word it shows for its state -- so a branch finds the stack on
it, an issue the pull requests for it, and `stacked` or `conflicts` those -- and narrows the rows and the count as the issue search does. Each row is `PR #N` in a tinted chip, the one link to the pull request on GitHub, the title,
what it is built on, `here` or **Switch**, then its milestone as a chip. What it is built on is `on main`, or the pull
requests under it nearest first and then the branch the bottom one merges into, `on #13 › #12 ›
main`: the first word says whether it can merge straight away or only after a stack, and each
`#N` links to that pull request on GitHub, its title on hover. `on main` is dim; a stacked line is
brighter, and each `#N` in it is a tinted chip like the row's own `PR #N`, so a stack stands out. A base with no open pull request
is a bare branch, and what is under that is git's to say: the row asks as the Stack tab does, shows
the line as far as it goes meanwhile, and is drawn again when the answer lands. By stack the line
is left off every row but the roots, since the indent says it. Under the title, on a line of their own, its facts in three runs: its
state, what makes it worth taking, and whose it is and when. The state is whether it can merge in
a word (`ready`, `stacked (N)`, `conflicts`, `behind base`, `blocked`, `checks not passing` -- failed, or still
running -- `draft`, or `checking…` while GitHub works it out). `stacked (N)` is GitHub's `ready` on a
pull request built on N others: ready to merge into the one under it, not into the default branch,
and in the accent rather than green and the review decision when there
is one. Then its size in the bands of GitHub's size labels, set wider at the small end (`XS` under
fifty lines changed, `S` under a hundred, `M` under two hundred, `L` under five hundred, `XL` under a thousand, `XXL` past that; hover
for the lines added and removed and the file count), coloured from green for `XS` through yellow
for `M` to red for `XXL`, since the small one is usually the next to take; the Files tab's pie (it
fills by changed lines viewed, so an empty one is probably still being written and a full one is
reviewed and waiting on something else); its labels; and `new` for a week after it was opened.
Last, who opened it and how long since it was opened and since it last moved. A dot sits between
neighbouring words and none beside a chip. `ready` is green and `conflicts` red, as plain words:
conflicts are usually a coding agent's quick fix, so such a pull request is a good one for a short
session rather than an alarm. `checks not passing` is a round red badge, as the left pane's status
is; none is dimmed, however old.
Under the facts is the first paragraph of its
description, clipped to two lines, with its bold, code and links drawn rather than left as
markdown, and under that the issues it closes, each a link, with an issue's milestone after it
when it is not the pull request's own, since a pull request usually belongs where its issue is.
The pull request on screen is marked *here* after its title and
offered no Switch; every other row's **Switch** sits there instead, in sight rather than on
hover, since switching is what the tab is for. It checks the pull request out, as the PR pane's
does, and is disabled by uncommitted work for the same reason. A row does not open: nobody reads
a description here, the lead is enough to pick by, and the rest is read on GitHub through the
`PR #N` chip. Rows sit further apart than an issue's,
since each is three lines or four; ▶ and ↓, on hover at the row's end as on every row, do what they do on an issue's row,
and the copied item is tagged `PR #N`.

The list is read from GitHub only for this tab, never for the switcher: the one call that carries
the size, the merge state and the viewed files takes seconds on a repository with many open
([Verifying.md](Verifying.md#figures-worth-re-measuring) has the figure), so the page reads the
last listing as it opens -- the server's, or `.prcoder/pulls.json`, which keeps it between runs; a
clone with neither reads GitHub once and keeps that -- and the tab's count is on the strip before a
visit. A visit opens the tab from that listing and reads GitHub behind it, unless the listing is
under a minute old. The line under the groups says
when the listing was read and `updating…` while the read is out; ⟳ beside the search reads
whatever the age. A read that fails leaves the list as it was and says so in a toast. With no
listing at all, the count is `?` and the tab says why, with a way to try again, as the Issues
tab does; the read as the page opens is behind another tab, so its failure is that `?` alone,
and the toast waits for a visit's own read.
The chip after Switch is the row's milestone and the way to change it. Grouped by milestone, where
the group's line has already named it, the chip of a dated milestone says only when it is due,
`due in 3 days`, in the colour the line's date has and with the title and the date on hover; an
undated one's chip is its title, and a row on none says `No milestone`. In one list and by stack,
where nothing else on the row says it, the chip is the title and then the date, and `No milestone`
is yellow. The chip opens a [picker](#pickers) of none and every open milestone in the groups'
order, each with when it is due and the row's own marked; a closed milestone is listed only on a
row that is on it, and cannot be picked. When the pull request closes an issue that is on another
milestone, that milestone is the first row, under `where #5 is`, since a pull request usually
belongs where its issue is. A pick sets the milestone on GitHub at once, with no second step: the
closed chip only opens, and arrows and letters only move through the open list, so nothing is
picked but by Enter or a click on a row. Until GitHub has the move, the chip
says `moving to v1.2…`; then the row is in its new group, which stays folded if it was. The list
stays where it is and the focus goes to the next row's chip as soon as the pick is made, as after
an issue's Move, so ↓ opens the next one's list; in one list and by stack, where the row goes
nowhere, the focus comes back to its own chip. A toast says where it went, and the listing is read again behind it, as
on the Issues tab. A refusal is a notice, as there, puts the chip back and reads the listing again.
The list is one picker for every row, on whichever row's chip was pressed last, and a listing
landing while it is open is drawn under it without shutting it. A chip with the focus keeps it
when the tab is drawn again, so ↓ still opens it after a listing lands, and so does every other
control on a row of this tab or the Issues tab.

A row dragged by its grip (⠿) onto a milestone's line does the same, through the same call as an
issue's and with the same hold: the number and the title both come from the listing the tab was
shown. A listing landing during a drag waits for its end, as on the Issues tab. Only by milestone
is there a grip, since one list and by stack have no line to drop a row on; the chip is the way
that works in all three, and the practical one where a drag would cross many groups.

**History** is what you have sent the coding agent from this working copy, with when, for coming
back after a break: what was I doing, are the tests written, did I run `/code-review` yet. It is
read from Claude Code's own record of typed prompts (`~/.claude/history.jsonl`, the file its
up-arrow and Ctrl+R read; [Security.md](Security.md#what-prcoder-reads-outside-the-repository) says
what is and is not read), never written, and the column and its ↺ are there only while there is one to read:
`--no-history` or `PRCODER_NO_HISTORY` hides it, and so does `CLAUDE_CODE_SKIP_PROMPT_HISTORY`,
Claude Code's own switch, under which the file would stop at the day it was set. One fold per day
-- *Today*, *Yesterday*, the weekday within the week, then the date -- newest first, with the day's
count in a badge; the first two days start open and the rest folded, and a fold you change stays
so until the page is reloaded. Under a day, one block per session, headed by the title Claude
Code gave the session (the latest, since it retitles a session as it goes), or by the time its first prompt of the day was sent when it has none (a
transcript pruned by `cleanupPeriodDays` has none; the history file is not pruned), and by the
worktree it ran in when that was one under `data/` rather than the working copy itself. A session
that ran past midnight is under both days. Each row is the time, on a 24-hour clock, with the date
in full on hover, then the prompt as typed, its lines kept, clamped to three until clicked (a
click that selected text is a selection), with a paste shown as the `[Pasted text #1 +12 lines]`
placeholder Claude Code records and nothing of its contents; a prompt that starts with a slash
command has the command in the accent colour; and at the end, on hover as on every row, ▶ types
the prompt into the coding agent again, unsent, to edit and send -- the way back into the task a
session died on -- ↓ copies it into Local, untagged, and ⧉ copies it to the clipboard, turning to
✓ for a moment. ▶ or ↓ on a prompt that held a paste then says, in a notice, that only the
placeholder came with it and the text has to be pasted again before sending. The box above searches the
prompts' text, leaving out a day without a match, and each day's badge then counts its matches.

It is a column and not a tab because it is read beside Local: what was sent next to what is
queued, with neither a click away from the other. The ↺ at the end of the queue's header opens it
and minimises it (Alt+H presses it), lit while it is open; the choice is remembered as the pane
sizes are, and it starts open. Either way the button says the last stage of the work: the newest
slash command sent from the working copy itself, how long ago, and how many prompts have followed
it -- `↺ /code-review 2h +3` is a review run two hours ago and three prompts of fixing since. A
command that only changes or shows the session (`/model`, `/fast`, `/exit` and the like; `SETTINGS`
in `public/items.js`) is neither a stage nor counted, `/clear` is a stage, and a worktree's prompts
under `data/` are left out, as another pull request's. With no command sent it is
only how long ago the last prompt was, `↺ 12m`. Hovering gives the command as typed, its time, and
the last prompt's time and first words; the age is redrawn every half minute from what is already
held, with nothing read. The column's
left edge is a splitter like the diff outline's, and it scrolls on its own.

Open is also how the page knows the history is wanted. The file is read when the page opens, so
the stage is on the ↺ at once, and a second after a prompt is sent from this page. While the
column is open and the page is in view it is read again every five seconds, so a prompt typed
anywhere -- another terminal, a worktree's session -- shows without a click, and opening the
column or coming back to the page reads at once. Minimised, nothing asks on a timer. A read that
finds nothing new changes only the line under the days, which says when the file was last read as
the PRs tab's does; one that brings a prompt draws its row tinted for a few seconds, and with the
column minimised flashes the ↺ instead, as the Local tab flashes -- for a prompt from the working
copy itself only, since a worktree's would leave the label just as it was. ⟳ reads it again by hand. A read that
fails says so, with a way to try again, and leaves the list as it was. A read that redraws the
rows keeps the focus that was in them: on the same button of the same prompt, or, if that prompt
has gone, on its day's fold, else on ⟳. Putting it back doesn't scroll the column, since a click
leaves the focus on its button and the column may have been scrolled away from it since.
