# tools/ -- the drivers

This also applies to a one-off Playwright script under `data/`. Start any new
driver from `driver.mjs`. It has the port check, the stubbed server
environment (the agent stubbed, `CLAUDE_CONFIG_DIR` pointed at a made-up
prompt history, so no screenshot carries the owner's real prompts, and
`PRCODER_QUEUE` at a file under `data/`), kill-on-exit,
`firefoxEnv()` and `launchBrowser()`, and every one
of them fixes a bug that cost a run. `docs/Verifying.md` covers what each driver reaches.

`tui-probe.mjs` is the exception, and not a driver: it runs the real agent, logged
in, because the real agent's mouse reporting and clipboard copy are what it
checks, so nothing from `driver.mjs`'s stubbed environment belongs in it. Its
header says what it may and may not do with that session.

## Name a queue file for every server you start

Without `--queue` or `PRCODER_QUEUE`, a prcoder started in this repository opens
the owner's real queue, from a worktree under `data/` as much as from here,
since the queue is in the git directory they share. Just starting one also moves
that working copy's older queue into it. `serverEnv` names a file; a server
spawned any other way has to. The exception is a throwaway repository, which has
a git directory of its own (`shared-queue.mjs`).

## Launching browsers

Launch with `launchBrowser()`, which picks the engine, falls back to Chromium,
and passes `firefoxEnv()` to every Firefox launch. Without that, macOS 27 stops a
terminal-launched Firefox from starting at all, and the launch hangs until the
timeout with nothing in the output to say why. `existsSync(executablePath())`
is true throughout, so "installed" does not mean "starts". This is a temporary
workaround: #80 says when it comes out, and `firefox-runner/` has the whole
story. `PRCODER_PLAYWRIGHT=chromium` is the way past it for work that is not about
Firefox.

Chromium's build is in two halves. Playwright runs a headless launch from
`chromium_headless_shell-<build>` and a headed one from `chromium-<build>`,
which are separate downloads, and a machine can have one without the other.
`Executable doesn't exist at .../chromium-<build>/...` on a headed run looks
like a broken Playwright install, but it is only the missing half:
`npx playwright install chromium` fetches it.

## Running `browser.mjs`

A run takes minutes and looks like a hung server. `node tools/browser.mjs |
tail` shows nothing until the very end, because `tail` buffers the whole
stream, so redirect the output to a file and watch that instead.

The caret check prints `caret: 12 of 34`, an offset into the first Local row's
text and that text's length, and passes only strictly between the two. `0 of n`
is the Firefox drag bug; `n of n` means the click missed the glyphs. The comment
on the check says why it aims at the text node rather than the box.

What the driver waits on and clicks assumes what each pane shows first. It
waited on `.file` to decide the panes had loaded, which held until the pull
request pane gained tabs and opened on the description; after that `.file`
does not exist until something clicks Files. Later it opened "the first file"
expecting a highlighted `.js`, which held until Config & docs became the first
group and the first row was `.gitignore`. Both failed as a 30-second timeout
that looks like a hung server, not a stale selector. So a change to what the
panes show first -- the default tab, the order of the file groups -- needs a
driver run in the same commit, not the next one.

## Driving another branch's PR without a checkout here

The owner's own prcoder is often this working tree: the global `prcoder` is an
npm link to it, so it serves `public/` from here and runs its checkouts here.
A driver that needs a branch with a PR (or a merged one) must not `git
checkout` it in this tree. Use `git worktree add data/wt-<name> <branch>`, and
spawn `server.js` *from this tree* with `cwd` set to the worktree: the server
takes its repo from `cwd` and its page from its own directory, so you drive
this tree's code against that branch's PR. A switch the driver makes then
happens in the worktree. Remove the worktree when done, and any local branch
`gh pr checkout` made there. `onPullRequest` in `driver.mjs` does all of
that for a pull request's number. It brings a stale local branch of that
name up to origin before making the worktree, and when the branch is
already checked out in another worktree it answers that one, since git
will not check a branch out twice. A run holds `data/wt-<n>.pid` until it
exits, so a second driver on the same pull request stops with the first's pid
instead of removing its worktree from under it; one left by a killed run is
taken over.

Never hand `server.js` a pull request in this tree, `server.js 87` or
`prcoder choose` answered with a number: prcoder checks out what it is
started on, so that is a checkout of the owner's working copy.
`server.js --worktree 87` does not move this tree, but a driver keeps to
`onPullRequest`: it cleans up after itself, where `--worktree` leaves a
worktree in the owner's `~/.prcoder/worktrees` unless `PRCODER_WORKTREES`
points under `data/`, and a local branch either way.

A worktree you *work* in -- a branch off `main` edited and tested there -- has
no `node_modules`, and `npm test` in it fails a couple of hundred browser and
vendor tests with nothing in common. Its imports resolve anyway, from this
tree's `node_modules` two directories up, but the server serves xterm and
Prism from `node_modules` beside its own `server.js` (`vendor` in server.js),
which is the worktree's. `ln -s ../../node_modules node_modules` in the
worktree fixes it; `.gitignore`'s `node_modules` covers the link (2026-10-21).

## A stub that only echoes is not a session

A real Claude session asks the terminal for the cursor position every ~200ms,
forever, and xterm answers every time, so the PTY is never quiet. `/bin/cat`
never asks, which let the tab icon's idle check pass for as long as it was
broken. `claude-stub.mjs` echoes *and* probes; its header says why it needs
raw mode and has to swallow the answers. Anything that depends on the PTY's
timing has to be driven against that stub, not cat. cat is fine for
`cli.mjs`, which only needs the terminal half.

## Playwright traps

- **Don't wrap `window.WebSocket` in an init script** unless the wrapper copies
  `CONNECTING`/`OPEN`/`CLOSING`/`CLOSED`. Without them, `send` in
  `public/app.js` silently stops sending (the comment there says how). Three
  driver runs investigating an always-busy tab icon came back green because
  the instrumentation had switched off the traffic causing it. Listen without
  wrapping, or, to keep the page from opening a PTY at all, use
  `page.routeWebSocket(/\/pty(\?|$)/, () => {})` as `test/browser/suite.js` does.
- **Open a page with `openPage()`, or pin its platform with `pinPlatform`.**
  On a Mac, a page that knows it is on one leaves an Alt shortcut on a
  punctuation key pressed in the terminal to the agent, because Playwright's
  Alt+key looks like Option typing an ASCII symbol (`pinPlatform` in
  `driver.mjs` says why). Without the pin,
  `browser.mjs`'s Alt+/ from the terminal waits for a sheet that never opens.
  `newPage` in `test/browser/suite.js` pins every test page the same way.
- **Match `/pty` with a regex, not `'**/pty'`.** A glob has to match the whole
  URL, so it misses the exit bar's `/pty?model=...`, which then reaches the
  in-process server and spawns a real `claude --continue` in this repo
  (2026-09-23). `test/browser/suite.js` also sets `PRCODER_AGENT_BIN=/usr/bin/false`
  so a socket that slips past spawns nothing.
- **Tick a box that its own save redraws with `click()`, not `check()` or
  `uncheck()`.** Those two read the box again after clicking, and a detached
  box makes them retry on whatever the locator now finds -- so a refused queue
  tick was ticked twice, and an untick that moves the row off its tab waits
  30s for a box that is gone. It failed only on CI, where the stubbed save
  answers before Playwright's re-read (2026-10-02). This goes for
  `test/browser/suite.js` too.
- **A key can't drive a native `<select>`'s open dropdown here.** On this Mac, headless, Alt+Down,
  Space, Enter or F4 then an arrow and Enter send no `change` in either engine, so a script waiting
  on one sees nothing, which looks like the page ignoring the pick (2026-11-02). A letter on the
  closed select does change it. `selectOption()` is the way to make a pick, and it is a change with
  no key behind it. The PR pane's switcher and the milestone viewer's picker are not selects
  (`public/picker.js`), and keys drive them like any other element.
- **A picker's rows exist only while its list is open, and not beside its button.** The list is
  `.picker-pop[data-picker="<id>"]` on `<body>`, drawn as it opens, so wait on the button to know
  a list has landed (`#pr-switch[data-listed]`, and `data-listed` on the milestone line -- a line a
  pull request on no milestone does not have in a repository with none open, so allow for it) and
  open it to read the rows; `openPicker`, `pickRow` and `switcherLabels` in
  `test/browser/suite.js` do. A click on a row that cannot be picked needs `{ force: true }`,
  since Playwright waits on `aria-disabled`.
- **Wait for a `<dialog>` to close with `{ state: 'attached' }`.**
  `waitForSelector('#leave:not([open])')` waits for the element to be
  *visible*, and a closed dialog never is, so it runs its 30 seconds and fails
  on a page that did exactly what was asked (2026-11-14). `#dead:modal` is
  fine as it is: an open modal is visible.
- **Install `MutationObserver`s after `goto`, not in `addInitScript`.** At
  init time there is no `document.head` to observe, and the throw takes the
  rest of the init script with it.
- **`dragTo` a target that is on screen without scrolling.** Playwright presses
  the mouse on the source first and scrolls to the target after, and Chromium's
  emulated drag then starts on whatever row has scrolled under the pointer -- a
  real drag has started before anything scrolls. Dragging an issue row onto a
  milestone group below an open 40-row group carried a different issue's number
  (2026-10-15). Close the other groups, or shrink the list, so the target is
  visible before the press; and log the drag's source from the page
  (`dragstart` on `document`, capturing) rather than trusting the locator.
  Firefox does not get HTML5 drag events from `dragTo` at all.

## `browser.mjs` needs a description with `##` sections

The driver's sections step clicks the second `.md-section > summary`, so a
pull request whose body has no `##` headings -- a placeholder written before
`/pr-update` has run -- makes it time out there with a bare `TimeoutError`
after everything before it has printed (2026-10-19). Write the body first,
or read the steps above the timeout as the run's result.
