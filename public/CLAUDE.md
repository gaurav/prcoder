# public/ -- the page

## Nine files here are the server's as well

The server imports six files from here, and with them everything they import.
`cli.js` imports `pr.js` for the status block (`syncPhrase` and the PR's
labels) and `items.js` for the queue's counts; `choose.js` imports both for
`prcoder choose`'s listing -- the stack order, the sort, each row's words, and
how long a listing stays fresh. `server.js` imports `grammars`
from `diff.js` to build the Prism half of the vendor map, so the list of
grammars is written once, in the page that loads them. `tasks.js` is the
description's grammar -- what a description shows (`withoutHtml`), its
checklist lines, its `#N` mentions, the URL helpers, `toggleTask`, which flips
one box in a body, and `blocks` and `sectionize`, which cut one into the
paragraphs, lists, tasks and sections the PR pane draws and the queue's PR #N tab
counts. `server.js`, `github.js`, `git.js` and `files.js` at the root all
import it, so the server and the pane read a description by the same rules and
cannot drift apart. `server.js` imports `QUIT_CODE` from `ui.js`, the close
code that tells every tab prcoder is quitting. `github.js` imports
`filesProgress` from `filelist.js`, so a row on the PRs tab counts
viewed files by the same rule as the Files tab. Through those six come
`folds.js`, `picker.js` and `milestone.js`, which `pr.js` builds its switcher,
its worktree line and its milestone viewer with.

So all nine have to load in Node, and none of them may touch the DOM at
module scope. A `document.querySelector` beside the imports is ordinary in a
browser file, but here it stops the *server* from starting, with a stack
trace naming a file under `public/` and nothing about why the server was
reading it. Put DOM work inside a function, the way `el()` in `diff.js` does.
A syntax error in any of them breaks the server the same way; `node --check
public/*.js` catches it, and `test/api.test.js` loads every one of them by
importing the server. A new import in any of the nine adds to the list.

## The building blocks are in `ui.js`

`h`, `btn`, `ext`, `api`, `toast`, `notice`, `debug`, `pref`, the mark and the fold:
every pane builds from these, so they live in `ui.js` and a pane imports them
from there. `pr.js` used to hold them, and the other panes imported the PR
pane to get a button.

## A choice that acts at once is a `picker`, not a `<select>`

`picker()` in `picker.js` is the PR pane's switcher, its worktree line, the
milestone viewer's choice of milestone, the PRs tab's milestone chips and the
diff's *Outline*: a button that opens a searchable list, where only Enter or a click in the open
list picks. A native `<select>` acts on `change`, and a closed one changes on
a bare arrow (Linux and Windows) or a letter (everywhere), so one whose change
is a checkout or a write to GitHub does that for a key on its way to the
terminal (#188). A `<select>` is still right where a change only redraws (the
PRs tab's sort and grouping) or where a button beside it does the writing
(an opened issue row's milestone and **Move**). Call `picker()` on every redraw: it
keeps its list by id, on `<body>`, so the redraw does not shut it. That list
is never removed, so rows that each need one share a picker: the row pressed
last calls `picker()`, and the others draw `pickerFace()`, the same button
with nothing behind it (`pullMilestone` in `queue.js`).

## A redraw can take the focus, and a click

A pane redraws by replacing what it drew, on a poll or as a read lands, seconds
after whatever the user did last. The control with the focus goes with it, and
the keyboard is on `<body>`. And a button replaced between the press and the
release gets no click, so it looks dead the first time. In the queue's groups,
`keepingFocus` in `queue.js` hands the focus to what is drawn in the control's
place, and `groupsInUse` holds the redraw through a press, a drag, or a select
in use; the press half is `presses` in `ui.js`, which the History column uses
too. The hold covers everything in the groups, but a new kind of button on a
row has to be named in `sameControl`, which is how the focus finds it again.

## Keyboard shortcuts go through `keys.js`

`bindKeys` in `app.js` is the one table of shortcuts, and `keys.js` holds the
rules every binding gets for free: nothing fires while a key is being typed
into the queue's input or an editable item, a binding names a physical key
(`Alt+KeyW`), not the character it produces, a held key fires once, and
nothing fires behind a modal dialog such as the shortcut sheet. The
terminal is typing too, except that a binding's `terminal()` says when the
key would do something there -- a file open, files to step through -- and
then it fires from the terminal and the agent does not get the key; when it
says no, the agent does. On a Mac the agent also gets a key that types an
ASCII symbol with Option on the reader's layout (an Italian Mac's [), whatever
`terminal()` says; a Latin letter is still the shortcut's, and so, in Chromium,
is a symbol the key types without Option too (a Greek Mac's /). Every binding in the table has one, and a new one
should: the loop the keys serve ends in the terminal. A keydown listener
beside the thing it drives would have to repeat all of this. Each binding
carries a `label`, which is its row on the shortcut sheet (Alt+/), and, where it
presses a control on screen, `at`, that control's selector, which shows the key
on it while Alt is held. The sheet
is built from the table, so a key is never listed that the page lacks, and
the browser suite reads the table in `docs/Panes.md` and fails unless the
sheet lists the same keys in the same order. Add a row there with the
binding, and argue the letter in the comment above the table (what each one steers round: browser tab switching, Firefox's menu
letters, a Mac's dead keys, Claude Code's own Alt bindings). `docs/Keys.md` is the map of
every Alt key and what holds it: read it before choosing a key, and fill in the
key's row, which `test/keys.test.js` checks against the table.

The one exception is a key that only means something while typing, which
`bindKeys` would never fire: Alt+Shift+↑ / ↓ in the queue's input, which
chooses the end the item goes to. It is a keydown listener on the input in
`app.js`, it is not on the sheet (`docs/Panes.md` says so beside it), and it
checks `isComposing` itself. A second key of that kind is the point at which
`bindKeys` should learn a binding that fires only in a named input.

## The Claude pane is not prcoder's to draw on

`term.write()` in `app.js` puts bytes into xterm's buffer without them ever
reaching the PTY, which makes it look like the way to tell the user something
in the middle pane. It isn't, for two reasons.

Claude never sees it. The only path into the session is `{type:'input'}` ->
`pty.write` (`server.js`), which is what `sendToClaude` uses. So a notice
written this way and *addressed* to Claude ("re-read any open files" was one,
until 2026-09-05) is read by nobody. prcoder has no way to put anything into
Claude's context except a typed user turn; issue #21 lists the options.

And Claude Code owns that viewport. With `"tui": "fullscreen"` it is on the
alternate screen, repainting frames over whatever is there, so anything prcoder
writes survives only until the next frame. The exception is `ws.onclose`, which
writes `[coding agent exited]` (or `[prcoder quit]`) because the PTY is dead
and nothing will repaint.

Notices for the human go to `toast()` or `notice()`, neither of which has
anything to do with the terminal. `toast()` is for something already done: it
sits over the panes and goes by itself. `notice()` is for something that
stays true until someone acts on it: a line in the list over the right-hand
panes, which waits to be dismissed. Keep its text to about a line, what is
true and then what to do, and put the reasons in the docs. A `kind` on a notice keeps a repeat to
one line and lets the page take it down (`dismissNotice`).

## The UI says "coding agent", not Claude

prcoder already runs agents other than Claude Code -- `PRCODER_AGENT_BIN` picks
the executable, and the drivers run a stub -- so any new text in the UI that
refers to the agent (page copy, toasts, tooltips, lines written to the terminal)
says "coding agent", or names the running agent once the page knows it. The docs
can keep saying Claude Code until a second agent is fully supported, and code
names like `sendToClaude` wait for that too (#30). The owner asked for this on
2026-09-23; the UI strings that still say Claude are listed in #76.

## Check a UI change in Firefox, not only Chromium

prcoder is used in Firefox, and one Firefox-only bug survived every Chromium
screenshot: a mousedown inside a `draggable` element goes to the drag
machinery, so clicking into a `contentEditable` child puts the caret at offset
0 instead of where you clicked. The comment above the `pointerdown` handler in
`queue.js` has the fix -- the grip -- and the fixes that do not work, so don't
retry those. The bug was still live on 2026-09-17;
`tools/firefox-runner/caret-repro.html` is the re-check.

`tools/browser.mjs` defaults to Firefox for this reason, and `test/browser/`
runs its suite in both engines: a header-height test written against Chromium
failed in Firefox (2026-09-26).

## Console lines go through `debug()`

`debug()` in `ui.js` is the page's one way to write to the browser console,
for a path that fails with nothing on screen. It writes only when the
`prcoder:debug` preference is `on` -- `localStorage['prcoder:debug'] = 'on'`
in the console, then reload -- so a line can be as chatty as it needs to be
without costing anything when it is off. An argument that takes work to build,
like a list of every open PR's number, goes in as a function; it is called only
when the line is written.
