# Worktrees: several prcoders on one repository

One prcoder is one working copy: its coding agent runs in that directory, the pull request pane
shows the branch checked out there, and its port and running record are kept in that
directory's `.prcoder/`. To work on two branches of a repository at once, give each a working copy
of its own and run a prcoder in each. A git worktree is the cheap way to get one: a second
directory of files on another branch, sharing the repository's commits, branches and remotes with
the first.

```
prcoder --worktree topic      # a branch
prcoder --worktree 123        # a pull request, by number (or #123) or URL
prcoder --worktree child --base parent   # a new branch, stacked on another
```

Either starts a prcoder in a worktree on what was named, and leaves the working copy you ran it in
exactly as it was: its branch, its uncommitted work, and any prcoder already running there. The
new one has its own port and browser tab, and a pane on its own branch's pull
request; the queue is the repository's, the same list in both ([below](#one-queue)). git refuses to check one branch out in two working copies, so two prcoders cannot be on
the same branch by accident.

A worktree made by hand is the same thing to prcoder, wherever it is:

```
git worktree add ../myrepo-topic topic
cd ../myrepo-topic && prcoder
```

`prcoder -- --worktree <name>` is not. That passes `--worktree` to the coding agent, which moves
itself into a worktree of its own making after prcoder has started; prcoder stays in the directory
it was started in, and the pane goes on showing that directory's branch. The flag is still passed
on, since what follows `--` is the agent's, and prcoder says at startup which of the two it was.

## What `--worktree` does

**If the branch is already checked out somewhere**, it starts there: in the worktree that has it,
or in the main working copy. For a pull request that means a working copy on its branch -- found
by the branch's name for one of this repository's, and by the branch's config for a fork's, which
is how `gh pr checkout` marks one.

**Otherwise it makes a worktree**, under `~/.prcoder/worktrees/<repository>-<hash>/<name>`, or
under `PRCODER_WORKTREES` in place of `~/.prcoder/worktrees`. The repository's part is its main
working copy's directory name and a hash of its path, so two clones of one name stay apart. The
name is the branch's with anything but letters, digits, dots, dashes and underscores turned into
dashes (`feature/x` is `feature-x`), or `pr-<n>` for a fork's pull request. Outside the repository
on purpose: inside it, an agent started in the worktree would read the instruction files of every
directory above it, the main working copy's among them, and anything walking the main working
copy without reading `.gitignore` would find a second copy of the code. A directory already at
that path which is not the worktree wanted is left alone, and prcoder stops and says so. So does
a worktree git still lists at that path after its directory was deleted -- a fork's, left on no
branch by a failed checkout, is the usual one: `git worktree prune` forgets it.

**A branch** is checked out as this clone has it. One only origin has is fetched and tracked, and
so is one only the repository pull requests go to has (below), as a teammate's is in a clone of a
fork. One nobody has is made from the default branch of the repository pull requests go to, fetched first
from the remote that names it, tracking nothing. That is gh's default repository, so in a clone of
a fork with the original as `upstream`, it is upstream's, not the fork's. When that remote cannot
be reached, the branch comes from what this clone last saw of it, and the line prcoder prints says
which. None of this needs gh: offline, the default branch is the one git remembers for origin
(`origin/HEAD`), and with none remembered, the commit you are standing on.
It is not made from the commit you are standing on: a second session is usually for other work,
and a branch quietly built on whatever happened to be checked out is found out at the pull
request.

**`--base <ref>`** names what a new branch is made from instead, for a branch stacked on another:
a branch this clone has, first, since a stack usually sits on your own work and it may not be
pushed; then one origin (or the repository pull requests go to) has, fetched first; then anything
git takes for a commit, such as a tag or `origin/topic`. Nothing of that name is refused. Only a
name a branch could have is looked for on a remote, so `feat*` is not read as a pattern that
fetches every `feat-` branch. The new branch tracks nothing, as one from the default branch does.
A branch that is already there is used only when the base is in its history, so the same command
run twice starts in the same worktree; one built on something else is refused rather than started
with `--base` ignored. `--base` goes with a branch only: a pull request has its base already. A
pull request opened from the worktree with **Create PR** or `g` is compared against the branch
below while origin has it and its pull request has not merged ([Panes.md](Panes.md)), so it does
not carry the base's commits. The branch's reflog is what says it was made from the base: one
whose reflog has expired is compared against the base only while that has an open pull request.

**A pull request** is checked out in its worktree the way `prcoder <pr>` checks one out, with the
same refusals: gh's checkout, and for one whose branch is gone from GitHub, the pull request's
head ([README](../README.md#arguments-and-settings)). A worktree made for a checkout that then
fails is left where it is, and the next run finds it and tries again.

A new worktree has only what git has. Nothing ignored comes with it -- no `node_modules`, no
`.env`, no build output -- so a project that needs installing needs it again there.

## One queue

Every prcoder in a repository shows the same queue, whichever working copy it is in. It is one
file in the git directory they share (`git rev-parse --git-common-dir`, so
`.git/prcoder/queue.json` in an ordinary clone), and a worktree that is removed takes none of it
along. A change made in one prcoder is in the others within a minute, at their next poll, or at
once when they next save.

An item remembers the branch that was checked out where it was added, and its row says so in every
working copy that is on another one. That is all the branch does: nothing is hidden by it. ▶ hands
an item to the coding agent of the prcoder you press it in, so look at that tag before pressing it
on an item from elsewhere. The tags come with the pull request pane's first answer, since the page
learns its own branch from that: while GitHub cannot be reached after a reload, no row has one.

Two prcoders can change the list at the same moment, or from lists a minute apart. Each change is
merged into the list as it then is, item by item, so neither undoes the other's
([Design.md](Design.md#the-queue-is-yours) says how, and what happens when both change one thing).

A prcoder from before this kept a queue in each working copy, in `.prcoder/queue.json`. The first
start in a working copy puts that queue on the end of the shared one and says so, and keeps the old
file beside the shared one as `moved-<directory>.json`; `prcoder cleanup` and a quit do the same before they remove a
worktree. An item from a worktree's old queue is marked with that worktree's branch. A worktree you
remove with `git worktree remove` before any newer prcoder has run in it loses its old queue, as it
always did. An older prcoder still running reads only the old place, so restart it. What it writes
there meanwhile is taken in the same way, and an item you have since ticked or deleted in the
shared queue comes back as a second one if the old list still has it open.

A list kept apart is what `--queue <file>` is for.

## The worktree line

When the repository has more than one working copy, the pull request pane's head has a worktree
line under the milestone's ([Panes.md](Panes.md#the-head)): which working copy this prcoder is in,
and a list of them all, each with its branch and whether a prcoder is running there.

Picking another does not move this prcoder. It cannot: the coding agent was started in this
directory and stays there, and the port and the layout stored against it are this
working copy's. A prcoder that changed directory would have to end its agent's session and
become, in every way that shows, a different prcoder. So a pick says where the other one is:

- one with a prcoder running gets a notice with its address. It is a link and not opened for you,
  because each browser tab on a prcoder is a coding agent session of its own, and a tab on that
  one is very likely open already. A page cannot bring another tab forward, so finding it is
  yours; the tab's title names the pull request. The list and the notice say how many tabs it has
  open: with none, the link is the way back in rather than a second session.
- one with none gets the command that starts it, with a Copy button. If the browser refuses the
  copy, the notice that says so has the command in it, to select by hand.
- one whose directory was deleted without `git worktree remove` is still listed, since git still
  holds its branch as checked out; `git worktree prune` forgets it.

The list is read when the page loads, when the tab is come back to, and as the line is reached,
not on every poll: the server asks each other working copy's prcoder who it is, from the running
record in that working copy's `.prcoder/running/`.

## A branch is in one working copy at a time

The pull request switcher, `prcoder <pr>` and `prcoder choose` check a pull request out in the
working copy they are in, and git will not check out a branch that another working copy has. So
each of them stops before asking gh for anything, saying which working copy has the branch and
that `prcoder --worktree <n>` starts there. A working copy whose directory was deleted still
holds its branch until `git worktree prune`, and the refusal says that instead.

## Quitting in a worktree

A worktree is easy to make and easy to forget, and git will not check its branch out anywhere
else while it exists. So a quit in one -- `q` in the terminal, or Quit in the page -- offers to
remove it, with three answers: remove it and quit, keep it and quit, or do not quit.

Removing is `git worktree remove`, and the question says first what that would delete that git
does not have:

- **uncommitted changes and untracked files.** git refuses to remove a worktree over these, so
  choosing to remove passes `--force`, and they are deleted.
- **ignored files.** git deletes these without a word, forced or not: `node_modules`, an `.env`,
  build output. Up to three are named.

The queue is not among them, since it is not in the worktree ([above](#one-queue)).

Commits on a branch are never among them. A worktree's branch stays when the worktree goes, with
every commit on it, pushed or not, and can be checked out again anywhere. Two things about commits
are said all the same. Commits on the branch that no remote has are not lost, but they are on this
machine alone and the worktree was what showed them as unfinished, so the question counts them
after the rest, as staying. A pull request's commits are GitHub's, even from a fork, whose branch gh
checks out with no remote to name it: they count from the pull request's head, and a branch
checked out that way before prcoder has read the pull request counts none. And a worktree on no branch -- a detached HEAD -- can hold commits
that nothing else names; those do go with it, and are listed first.

One case is not asked about. A worktree that `--worktree` made, with nothing in it that git lacks,
no commit on its branch that is on this machine alone, and nothing else at stake in the quit, is
removed as prcoder goes, and the terminal and the page
say so: the directory is one this command made and can make again in a second. prcoder knows its
own by `.prcoder/worktree.json`, written as it makes one. A worktree made by hand is always asked
about, however clean.

The agent goes on working while the question waits, so the answer to remove is held to the
question: the worktree is looked at again when it is given, and if removing it would now delete
anything the question did not name -- a file written since, a change made since -- nothing is
removed, and the question is asked again with the new list. Otherwise nothing is removed without that answer. A quit by a signal -- the terminal closed, a `kill` -- asks
nothing and removes nothing, and neither does a second Ctrl-C, at the question or before it is up;
`prcoder cleanup` finds what those leave ([below](#cleaning-up)). The offer is not
made in the repository's main working copy, in a worktree another prcoder is also running in, or
in one that has been locked with `git worktree lock`. If git refuses the removal after all, its
words are printed with the command that would do it, and the worktree is left as it was.

## Cleaning up

A quit is the only time a worktree is offered for removal, so one is left behind whenever prcoder
ends some other way -- the terminal closed, a `kill`, a crash, a second Ctrl-C -- or is told to
keep it. git still shows it (`git worktree list`, and `git branch` marks its branch with `+`), but
nothing says it was forgotten, and a clean one is too small ever to be noticed for its size.

So two things find them. A prcoder that starts says in one line how many worktrees of its
repository `--worktree` made that no prcoder is in. And `prcoder cleanup`, run from any
directory, lists every worktree prcoder made under `~/.prcoder/worktrees` (or `PRCODER_WORKTREES`),
in every repository:

- **in use**: a prcoder running or starting there, with its address and how many tabs it has open
  -- a tab at the exit bar, its coding agent gone, counts, since its Start and Continue are still
  someone's way back in. Not touched. One with no tab open is likely forgotten too, so cleanup offers to quit it, after
  the rest. The quit is that prcoder's own (its `POST /api/quit`): it asks the question its own
  page would, about its own risks and worktree, here, and removes the worktree only as that
  question allows, or unasked when it is one its own quit would remove unasked. A tab opened on it
  since it was listed stops the quit: cleanup's every request says no tab may be open, and that
  prcoder checks as it quits, so one opened while the question waited counts too.
- **clean**: nothing git lacks and no commit on this machine alone. Removed together on one `y`.
- **holds**: something removing it would delete, or commits on no remote, named as the quit names
  them. Each is asked about on its own: `y`, or anything else for no.
- **orphan**: its repository is gone, so git has none of it. Never removed for you; the line has
  the `rm -rf` that would.

A directory there that prcoder did not make is counted and left alone. That includes a worktree
of the same repository made there by hand, as a coding agent asked for one may do with `git worktree
add`: it has no `.prcoder/worktree.json`, so cleanup cannot tell it was finished with, and
`git worktree remove` is what removes it. Every removal reads the
worktree again first, and one that has gained something since it was listed is asked about again
rather than removed, as at a quit; one a prcoder has started in since is left. The branch stays.
A `<repository>-<hash>` directory left empty, which a quit's removal leaves too, goes as well. With
no one to answer -- the input at its end -- nothing is removed.
