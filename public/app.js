import { Terminal } from '/vendor/xterm.mjs';
import { FitAddon } from '/vendor/addon-fit.mjs';
import { WebLinksAddon } from '/vendor/addon-web-links.mjs';
import { renderPr, renderNoPr, renderHeader, pageTitle, prRepo, WORKTREES_DOC } from './pr.js';
import { openPicker } from './picker.js';
import { fileFrom, nextUnviewed, revealFile } from './filelist.js';
import { h, api, toast, notice, dismissNotice, pref, setPref, debug, QUIT_CODE } from './ui.js';
import { viewingFor, kindsFrom, kindsText, KINDS_KEY } from './milestone.js';
import { openDiff, closeDiff, selectedPath, setViewed, showViewed, canTickViewed, toggleViewed, toggleWrap, canWrap, openMention } from './diff.js';
import { initQueue, addItem, setAddTo, setItems, paintPulls, primeIssues } from './queue.js';
import { historyStale, lastPrompt, setHistoryOn, showHistory, historyThere } from './history.js';
import { age, dayLabel, timeLabel } from './items.js';
import { opensUnasked, printable } from './tasks.js';
import { bindKeys, keyLabel, isTyping, mac } from './keys.js';
import { fold, folded, canFold } from './folds.js';
import './panes.js';   // draggable pane gutters; nothing here calls into it

const term = new Terminal({
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 14,   // one step up from the default, matching the panes' 14px body
  cursorBlink: true,
  theme: { background: '#1c1f26', foreground: '#d5d9e0' },
  // OSC 8 hyperlinks, which Claude Code prints its PR links as. Without this
  // xterm confirm()s every one; opensUnasked in tasks.js says which skip that.
  // xterm drops non-http(s) targets before they get here.
  linkHandler: {
    activate(_e, uri, { start, end }) {
      // The range is 1-based and inclusive, one line of it: a link that wraps
      // arrives a line at a time, and each part asks, even one whose text is its
      // own URL, since one line holds only part of that. So the question says
      // what the text is and leaves the judging to whoever reads it.
      const shown = term.buffer.active.getLine(start.y - 1)?.translateToString(true, start.x - 1, end.x) ?? '';
      if (opensUnasked(uri, shown) || confirm(`Open ${uri}?\n\nThe terminal shows this link as "${shown}".`)) {
        window.open(uri, '_blank', 'noopener');
      }
    },
  },
  // Claude Code's fullscreen view turns on mouse reporting (?1000h, ?1002h,
  // ?1003h, ?1006h, read from 2.1.330's output on 2026-11-22; `node
  // tools/tui-probe.mjs` checks the current one still does), and then a drag
  // goes to the agent, not to xterm's selection. xterm forces a selection with
  // Shift-drag, except on a Mac, where it is Option-drag, as in Terminal.app
  // and iTerm2, and only with this set: without it nothing in the pane could
  // be selected by xterm there, only by the agent's own drag.
  macOptionClickForcesSelection: true,
});
const fit = new FitAddon();
term.loadAddon(fit);
term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank', 'noopener')));
term.open(document.getElementById('term-host'));
// Every shortcut the page has, in one table; keys.js says what a binding may
// and may not do, and docs/Panes.md lists them for the reader.
//
// Each one fires from the terminal as well, while its `terminal` says it has
// something to do: the review loop -- open a file, read it, tick it, ask the
// agent about it -- ends in the terminal, and the next step is the next file.
// While it does, the agent does not get the key (Option+letter on a Mac, ESC
// letter elsewhere); when it does not, the agent does, as if the key were not
// bound. Each `terminal` asks whether the key has anything to work on, not
// whether this press would change something: Alt+J on the last file is still
// the agent's loss, since a step off the end typing into the prompt is worse.
//
// The letters, and what each one steers round. Alt+digit is out everywhere:
// Chrome and Firefox on Linux and Windows switch tabs with it. Firefox's menu
// letters there (F E V S B T H) are avoided where there is a choice, and so
// are the Option+letter dead keys of a US Mac keyboard (E I N U `), which
// would leave a composition pending, and the keys Claude Code binds in its
// prompt (Alt+B D F O P T W Y, W taken all the same, Alt+Enter, and Alt+Up/Down in its /diff panel;
// docs/Keys.md has the whole map, and test/keys.test.js holds the table to it).
// W for wrap: the owner chose it over VS Code's Alt+Z, before Claude Code
// bound Alt+W to its workflow keyword, which the agent now loses while a file
// is open and the diff unfolded (#242). M for mention, the
// diff header's @: not Alt+2, the key @ is on. V for the viewed box, the one
// Firefox letter taken, since nothing else says it: a keydown's preventDefault
// is expected to keep the View menu shut on Linux and Windows, which #128 and
// #127 are where to confirm, and Claude Code's Alt+V (image paste, Windows
// only) is lost only while a file is open. X ticks and moves on: free in every
// browser and in Claude Code, no dead key, and "cross it off". J and K step
// through the files as vim does, rather than Alt+Up and Alt+Down, which
// Claude Code's /diff panel scrolls with and which open a focused <select> in
// Firefox. G goes to the coding agent (goTo). It fires from the terminal
// always, so the agent never gets it, and the letter is chosen for what Option+letter types on a Mac: G and R give ©
// and ®, which nobody types into a prompt, where every other free letter
// types one somebody does -- C ç, A å and Polish ą, Q œ, L ¬ and German @, Z
// Ω and Polish ż. G over R for "go to the agent". = (the key + is on, as in a
// diff's added line) goes to the diff the same way. Not the diff's own
// letters: D is Claude Code's delete-next-word and the address bar on Linux
// and Windows, which a keydown's preventDefault is not expected to hold back,
// so the key would take the focus out of the page from there; F is Claude
// Code's word forward and Chrome's menu; I is a dead key. Alt+= is free in
// every browser and in Claude Code, and a US Mac types ≠ with it. Its cost is
// the Mac layouts where Option and that key start an accent (German, Swiss,
// Czech, Slovak, Italian and six others, from tools/option-layer.swift), as
// G's is on Dvorak and the Sámi layouts. R
// types the pull request's URL and copies it: the owner asked for P, Claude
// Code's model switch, then U, a dead key, and took R, whose ® nobody types
// into a prompt either. Period opens the switcher with the caret in its
// search field, so a pull request is Alt+. and a number and Enter away: no
// letter is left that passes all of the above (A C L Q Z
// type something on a Mac, which a key that fires from the terminal whenever
// the switcher is there would take from a prompt), and Option+. types ≥, which
// a prompt can spare. No browser, Claude Code or desktop takes Alt+. itself.
// It fires from the terminal while the switcher is there to open, and the
// pick hands the focus back to the terminal (picker.js). H for history, the
// second Firefox letter taken, as V is and for the same reason: no letter is
// left free of all of the above, and H costs only Firefox's Help menu on Linux
// and Windows, which the keydown's preventDefault is expected to keep shut
// (#128 and #127 again). Claude Code binds no Alt+H, and Option+H types ˙ on a
// Mac, which nobody types into a prompt; so firing from the terminal whenever
// there is a history, which is nearly always, costs the agent nothing. [, ]
// and \ switch the queue to its Local, PRs and Issues tabs: three keys in a
// row on a US keyboard, in the strip's order, left to right. No letter was
// left for them: the owner asked for L, I and P, but Option+L types @ on a
// German Mac, Option+I is a dead key and Alt+P is Claude Code's model switch,
// and the free letters that remain (A C Q S Z) all type a letter some language
// needs. Nor digits: besides tab switching, Option+3 types # on a UK Mac,
// which takes #123 from the prompt. Claude Code binds no Alt+punctuation, no
// browser or desktop takes these three, and on a US Mac they type “ ‘ and «,
// which a prompt can spare. The three tabs are always on the strip, so the
// keys fire from the terminal always -- and the agent never gets ESC [, which
// a terminal reads as the start of a control sequence -- except on a Mac
// whose layout types an ASCII symbol with them, as an Italian or Spanish one types [
// and ], which bindKeys leaves to the agent. docs/Keys.md has every
// Alt key and what holds it.
//
// Each binding's `label` is its row on the shortcut sheet (Alt+/ below), which
// is built from this table and so can only list keys the page has. `at` is the
// control it presses, or for = and G the ▼ of the pane it goes to, which shows
// the key while Alt is held (keys.js). The
// order here is the sheet's order: the review loop first, then the rest.
const switcher = document.getElementById('pr-switch');
const KEYS = {
  'Alt+KeyV': { fn: toggleViewed, terminal: canTickViewed, at: '#diff-viewed-label', label: 'mark the open file viewed, or unviewed' },
  'Alt+KeyX': { fn: tickAndNext, terminal: () => selectedPath() != null || nextUnviewed(last?.pr?.files, null) != null, label: 'mark the open file viewed and open the next unviewed one' },
  'Alt+KeyJ': { fn: () => stepFile(1), terminal: anyFiles, label: 'open the next file' },
  'Alt+KeyK': { fn: () => stepFile(-1), terminal: anyFiles, label: 'open the previous file' },
  'Alt+KeyM': { fn: mentionOpenFile, terminal: () => openMention('') != null, at: '#diff-mention', label: 'mention the open file to the coding agent' },
  'Alt+KeyW': { fn: toggleWrap, terminal: canWrap, at: '#diff-wrap', label: 'wrap long lines in the diff' },
  'Alt+KeyR': { fn: mentionPr, terminal: () => last?.pr?.url != null, label: 'type the pull request\'s URL into the coding agent and copy it' },
  'Alt+KeyH': { fn: () => showHistory(), terminal: historyThere, at: '#queue-history-toggle', label: 'show or hide what you sent the coding agent, beside the queue' },
  'Alt+BracketLeft': { fn: () => showQueueTab('local'), terminal: () => true, at: '#queue-body .tab[data-tab="local"]', label: 'switch the queue to the Local tab' },
  'Alt+BracketRight': { fn: () => showQueueTab('pulls'), terminal: () => true, at: '#queue-body .tab[data-tab="pulls"]', label: 'switch the queue to the PRs tab' },
  'Alt+Backslash': { fn: () => showQueueTab('issues'), terminal: () => true, at: '#queue-body .tab[data-tab="issues"]', label: 'switch the queue to the Issues tab' },
  'Alt+Period': { fn: findPr, terminal: () => !switcher.hidden, at: '#pr-switch', label: 'find a pull request by number or title, and switch to it' },
  'Alt+Equal': { fn: () => goTo('diff'), terminal: canGoToDiff, at: '#diff-fold', label: 'go to the open diff; pressed there, fold the coding agent or bring it back' },
  'Alt+KeyG': { fn: () => goTo('term'), terminal: () => true, at: '#term-fold', label: 'go to the coding agent; pressed there, fold the diff or bring it back' },
  'Alt+Slash': { fn: toggleKeys, terminal: () => true, modal: true, label: 'show these shortcuts' },
};
bindKeys(KEYS, term);

/**
 * Alt+[, ] and \: press the queue's tab `name`, unfolding the queue first. The
 * focus stays where it was, in the terminal or not. The same key again within
 * AGAIN_MS gives the queue the column: see bigQueue. The second press does not
 * click the tab again, since a click on the tab that is showing reloads it.
 */
const AGAIN_MS = 500;
let lastTabKey = { name: null, at: -Infinity };
function showQueueTab(name) {
  const tab = document.querySelector(`#queue-body .tab[data-tab="${name}"]`);
  if (!tab) return;
  const at = performance.now();
  const again = lastTabKey.name === name && at - lastTabKey.at < AGAIN_MS;
  lastTabKey = again ? { name: null, at: -Infinity } : { name, at };   // a third press starts over
  if (folded('queue')) setFold('queue', false);
  if (again) bigQueue();
  else tab.click();
}

/**
 * Fold the diff (when a file is open) and the coding agent pane, so the queue
 * has the whole column. This is the one way to fold both, which settleFolds
 * otherwise refuses, so it folds them without asking it. A fold that hides the
 * focus puts it on that pane's ▼ (folds.js), so Alt+G or Enter brings the
 * terminal back.
 */
function bigQueue() {
  if (selectedPath() && canFold('diff')) foldAndStore('diff', true);
  if (canFold('term')) foldAndStore('term', true);
}

/**
 * Alt+G and Alt+=: go to `pane`, the coding agent or the diff, unfolding it and
 * putting the focus in it. Pressed with the focus there already, it folds the
 * other pane to give this one the room, or brings the other back. It never folds the pane it names: a key pressed to
 * reach a pane must not be the one that hides it, as a toggle of the pane's own
 * fold would whenever the pane was open.
 *
 * The same key again within AGAIN_MS never brings the other pane back, so two
 * quick presses end with this pane enlarged wherever they started, as a queue
 * tab's do for the queue. Without that, two from inside the pane would fold
 * the other and unfold it again.
 */
const PANE_BODY = { term: '#term-host', diff: '#diff-main' };
function canGoToDiff() { return selectedPath() != null && canFold('diff'); }
let lastGo = { pane: null, at: -Infinity };
function goTo(pane) {
  if (pane === 'diff' && !canGoToDiff()) return;
  const other = pane === 'diff' ? 'term' : 'diff';
  const at = performance.now();
  const again = lastGo.pane === pane && at - lastGo.at < AGAIN_MS;
  lastGo = { pane, at };
  const there = !folded(pane) && document.querySelector(PANE_BODY[pane]).contains(document.activeElement);
  if (!there) {
    if (folded(pane)) setFold(pane, false);
    if (pane === 'term') term.focus();
    else document.getElementById('diff-body').focus();   // what scrolls, so the arrows do
    return;
  }
  if (!(other === 'diff' ? canGoToDiff() : canFold('term'))) return;   // nothing to take the room from
  // foldAndStore and not setFold, which would send the focus to the terminal
  // it brings back. Neither of settleFolds's rules can apply: this pane is open.
  if (!folded(other)) foldAndStore(other, true);
  else if (!again) foldAndStore(other, false);
}

const PTY_SEEN = 'prcoder:pty';
// The server serves only public/, so the docs are linked where they live.
const PORTS_DOC = 'https://github.com/gaurav/prcoder/blob/main/docs/Ports.md#finding-it-again';
// Replaced, not reopened, by the exit panel's "Start coding agent": one
// socket is one PTY.
let ws;
// Lines sent to the agent so far, for the last-prompt notice to tell whether
// one went while it was reading (lastPromptNotice).
let sends = 0;
// `WebSocket.OPEN` is read off the global constructor, so a Playwright init
// script that wraps `window.WebSocket` without copying its four state statics
// makes it undefined. Every send then returns false, and the page silently
// stops talking to the PTY, with no error and no closed socket.
const send = (msg) => {
  if (ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(msg));
  // A line sent is the start of a turn -- Enter in the terminal, or an item
  // sent from the queue, which appends its own. See the tab icon below. It is
  // also a prompt the History column does not have yet, and the end of what the
  // last-prompt notice was for.
  if (msg.type === 'input' && msg.data.endsWith('\r')) {
    turn(true);
    historyStale();
    sends++;
    dismissLastPrompt();
  }
  return true;
};

// A splitter drag resizes #term-host on every frame, but the PTY only cares
// when the character grid changes — which is every few pixels at most. `sent`
// records what the *server* was told, so a resize dropped while the socket was
// still opening is re-sent by the sync() in ws.onopen rather than skipped.
let sent = '';
const sync = () => {
  fit.fit();
  const dims = `${term.cols}x${term.rows}`;
  if (dims !== sent && send({ type: 'resize', cols: term.cols, rows: term.rows })) sent = dims;
};

// The tab icon, a red octagon while a turn is running, so a session left in a
// background tab says whether it is still going without switching to it. The
// folded pane's header says the same with `⯃ working`, from the same state, so
// a session you folded away says when it is done without unfolding it.
// The PTY carries no "thinking" signal and nothing here reads the frames, so a
// turn is bracketed rather than detected: sending a line starts one, and the
// output holds it open. Claude repaints its spinner every few hundred ms
// mid-turn -- measured 2026-09-11 against a turn with a 12s tool call in it, no
// gap ran over 750ms until the turn ended -- so QUIET without output is the end
// of one. It was 2s, which that measurement allowed, but in use the icon still
// went green on turns that were not over, so it is 5s since 2026-10-11, and
// 10s is the next step if that happens again. The cost is only a later green.
//
// Output cannot *start* a turn, because a PTY echoes what is typed at it:
// Claude repainting its prompt as you type is output too, and keying off that
// alone turned the icon busy while it was waiting on the operator -- which is
// the one state it exists to tell apart.
//
// Amber is deliberately not used: it is held for the third state, "stopped to
// ask you something", which prcoder cannot see yet -- issue #51.
//
// One sequence has to come out of the signal even so, because it is a question
// rather than output, and it arrives *during* a turn where the bracketing above
// cannot help: Claude asks the terminal where the cursor is (DSR,
// `ESC [ ? 6 n`) every ~200ms for as long as the session is up, and xterm
// answers every one, so the stream is never quiet long enough and a turn
// once started never ended. It only happens against a terminal that answers:
// measured 2026-09-12 against a bare PTY with nothing replying, Claude asks
// once and never again, which is why a driver on a `cat` stub saw nothing
// wrong. Dropping a frame that is nothing but probes is not parsing the TUI --
// it is a question for the terminal, answered by the terminal, and this never
// looks at anything Claude drew.
const PROBE = /^(?:\x1b\[\?6n)+$/;
const link = document.querySelector('link[rel=icon]');
const busyLabel = document.getElementById('term-busy');
// Both from index.html, where the busy one sits on the link as `data-busy`,
// and both as written there: `link.href` would be the idle one as the browser
// re-resolved it, a different string from an attribute read as it stands.
// A red octagon rather than the green square recoloured: plenty of sites have
// a blue square icon, and a busy prcoder was lost among them in a row of tabs.
// #da3633 and not a lighter red: the white *PR* on it is 4.6:1, as on the
// green, where on #f85149 it was 3.3:1 and the first thing to blur at 16px.
const IDLE = link.getAttribute('href');
const BUSY = link.dataset.busy;
// Re-inserted rather than mutated in place: browsers disagree about whether an
// href changed on a live <link rel=icon> is noticed at all.
// Tracked here rather than read back off the element: `link.href` returns the
// URL re-resolved, and a compare against that is a compare against something
// the browser wrote, not something this did.
let shown = IDLE;
// The tile in the corner (the menu's summary) is the same picture: one signal,
// drawn twice, and nothing to keep in step but this assignment.
const logo = document.getElementById('logo');
logo.src = IDLE;
const icon = (href) => {
  if (shown === href) return;
  shown = link.href = href;
  logo.src = href;
  link.remove();
  document.head.append(link);
  // Here rather than in turn(): the quiet timer ends a turn through icon()
  // alone, and this is the one place the two can never disagree.
  busyLabel.hidden = href !== BUSY;
};
const QUIET = 5000;
let quiet;
const turn = (on) => {
  clearTimeout(quiet);
  icon(on ? BUSY : IDLE);
  // ponytail: typing during a turn echoes, and the echo holds the turn open, so
  // busy can outlast the turn's real end by as long as you keep typing. Closing
  // that needs what the frames say rather than when they arrive -- see #51,
  // which is the same wall from the other side.
  if (on) quiet = setTimeout(() => icon(IDLE), QUIET);
};
// `query` is the exit panel's settings, which the server turns into claude's
// flags (sessionArgs in server.js). The first socket sends none.
let sockets = 0;
function connect(query = '') {
  sockets++;
  ws = new WebSocket(`ws://${location.host}/pty${query && `?${query}`}`);
  // Whether this socket ever reached a server, for ws.onclose: one that closes
  // without opening reached no agent, and maybe no prcoder.
  let opened = false;
  ws.onmessage = (e) => {
    term.write(e.data);
    if (PROBE.test(e.data)) return;
    if (shown === BUSY) turn(true);   // holds an open turn open; cannot start one
  };
  // A tab the browser unloaded in the background comes back as a fresh page, and
  // the socket it closed on the way out has already killed the PTY — so this is a
  // new Claude session nobody asked for. sessionStorage is per-tab and survives
  // the restore, which is exactly what tells that apart from a first open. A
  // deliberate reload lands here too, and the message is just as true there.
  // Starting the agent again from the exit panel does not: you asked for that
  // one, and chose whether to continue.
  ws.onopen = () => {
    opened = true;
    sent = '';   // a new PTY starts at 80x24, whatever the last one was told
    sync();
    term.focus();
    if (sockets > 1) return;
    try {
      if (sessionStorage.getItem(PTY_SEEN)) {
        // Not the error style: the session did end, but on a deliberate reload
        // that is the answer to what you just did, not something that went wrong.
        // A tab the browser unloaded is different: nobody asked, and the fix is
        // in the browser, not here (Ports.md, "Tab unloaders"). A notice, since
        // a link needs longer than 4s to click.
        //
        // Only document.wasDiscarded, Chrome's, says so for certain. Elsewhere a
        // restored tab is just a load that was not a reload, and so are Back to
        // a tab you navigated away from and a duplicated tab, which copies
        // sessionStorage (and whose original is still running). Firefox's
        // restore can't be driven to see which type it reports, so none of them
        // is ruled out: they share a notice that names the other causes rather
        // than claiming the browser did it.
        const nav = performance.getEntriesByType('navigation')[0]?.type;
        const unloaders = { href: PORTS_DOC, text: 'Keep tab unloaders off prcoder' };
        if (document.wasDiscarded) {
          notice('The browser unloaded this tab, and the coding agent\'s session went with it. '
            + '/resume picks it back up, or start prcoder with -- --continue.', { link: unloaders, kind: 'reloaded' });
        } else if (nav && nav !== 'reload') {
          notice('This page was loaded again, so the coding agent started a new session here. If you '
            + 'didn\'t come back to it or duplicate it yourself, the browser unloaded the tab. '
            + '/resume picks the old session back up, or start prcoder with -- --continue.',
          { link: unloaders, kind: 'reloaded' });
        } else {
          toast('Claude was restarted — this tab\'s previous session ended when it disconnected. '
            + '/resume picks it back up, or start prcoder with -- --continue.');
        }
      }
      sessionStorage.setItem(PTY_SEEN, '1');
    } catch { /* private mode: no memory, so no claim about a previous session */ }
    lastPromptNotice();
  };
  // 1008 is the server refusing before the spawn (sameOrigin, sessionArgs), so
  // no agent ever ran: say why, since after a start-again with a model it would
  // not take, the reason is the only clue that the setting was the problem.
  ws.onclose = (e) => {
    turn(false);
    // 1006 is the browser's own code for a socket that got no close frame. With
    // any other code a server answered, open or not: Playwright's mock socket
    // closed in its handler never fires onopen, but a real prcoder always does.
    const reached = opened || e.code !== 1006;
    // The terminal's last line, and what is left to copy once the box over a
    // gone prcoder is closed, so it names prcoder when prcoder is what went.
    // A socket that never opened reached no agent to exit.
    const why = e.code === 1008 ? `refused: ${e.reason}`
      : e.code === QUIT_CODE || dead ? 'prcoder quit'
        : reached ? 'coding agent exited' : 'could not reach prcoder';
    term.write(`\r\n\x1b[31m[${why}]\x1b[0m\r\n`);
    // The PTY a quit killed closes the socket after quitPrcoder has said so
    // over the whole window, so there is nothing left to do here.
    if (dead) return;
    // A socket also closes because prcoder itself is quitting -- q or Ctrl-C
    // in its terminal, a Quit in another tab, a signal -- and then the bar
    // below would offer a Start that reaches nothing. quit() in server.js says
    // so with QUIT_CODE on every tab's socket, and waits for each to close,
    // before it exits. A /api/whoami fetch a moment after any close, calling a
    // refused fetch a dead server, was tried on this branch first and dropped:
    // a guess at the timing, fooled by anything else on the port and hung by a
    // server too stuck to answer. A crash may get no code out, and a prcoder
    // killed outright sends none: either way the bar goes up, until loadStatus
    // finds prcoder gone.
    if (e.code === QUIT_CODE) return gone();
    // The bar's note repeats the terminal's line, not the reason: that is
    // already there in red, a line up.
    exitForm.querySelector('span').textContent = e.code === 1008 ? 'Start refused.'
      : reached ? 'Coding agent has exited.' : 'Could not reach prcoder.';
    exitForm.hidden = false;
    // Refit now rather than waiting on the ResizeObserver: in a page that isn't
    // in front it never delivered the shrink, and the terminal went on
    // covering the bar -- Playwright could not click Quit (2026-09-23).
    sync();
    // Start, not the first button: Quit is first in the bar, and Enter after
    // an exit should start again rather than ask about quitting.
    document.getElementById('term-start').focus();
    // A quit while the bar is up comes down the page's own socket (/page,
    // below). One that sends no code, a crash or a kill, is the poll's to find
    // (loadStatus). A Start that never connected asks at once: a prcoder that
    // quit while the bar was up is the usual reason.
    if (!reached) loadStatus();
  };
}

// What to do once Claude is gone: start it again, perhaps differently, or stop
// prcoder from here rather than from the terminal it was started in.
const exitForm = document.getElementById('term-exit');
// Filled once, with what prcoder's command line started the agent with. Never
// reset after, so the next exit offers whatever the last start chose instead.
// Only into a field still blank: one already set was set by you, or by a start
// from the bar, and a reply landing late must not take it back. An effort the
// select has no option for (`--effort extreme`) gets one: setting a select to
// a value it lacks blanks it, which shows "as started" rather than the value.
// Kept, not only awaited: the last-prompt notice asks it whether there is a
// history to read at all.
const whoami = api('/api/whoami', undefined, 'GET');
whoami.then(({ started, version, history }) => {
  document.getElementById('menu-version').textContent = version ? `prcoder ${version}` : '';
  setHistoryOn(history);
  const { model, effort } = exitForm.elements;
  if (!model.value) model.value = started.model;
  if (effort.value || !started.effort) return;
  if (![...effort.options].some((o) => o.value === started.effort)) effort.add(new Option(started.effort));
  effort.value = started.effort;
}).catch(() => { /* blank fields still mean "as started" */ });
exitForm.onsubmit = (e) => {
  e.preventDefault();
  exitForm.hidden = true;
  term.reset();
  connect(new URLSearchParams(new FormData(exitForm)).toString());
};

// The last prompt sent from this working copy, when the agent connects: on
// opening the page after a break, what you were doing; after Start in the
// exit bar, the prompt the session died on. Text only: the History column's
// rows have ▶ to type one back in, and a button here was the one thing on
// the page that typed text the user could not see whole. A notice, since it
// waits to be read; the next Enter in the terminal takes it down
// (dismissLastPrompt), since by then it has been. From the History column's own
// listing (lastPrompt), not a read of its own. It goes up beside whatever
// ws.onopen said about the reconnect -- a reload's toast, or the notice a
// restored or duplicated tab gets -- which it used to give way to when the two
// shared the toast's slot. Not after a line has been sent while it read: that
// Enter came before there was a notice to take down, and the notice would go
// up over the session you had already moved on with, until the next one.
async function lastPromptNotice() {
  const before = sends;
  let on;
  try { ({ history: on } = await whoami); } catch { return; }
  if (!on) return;
  const p = await lastPrompt();
  if (!p || sends !== before) return;
  const text = p.text.replace(/\s+/g, ' ').trim();
  const cut = text.length > 140 ? `${text.slice(0, 139)}…` : text;
  const when = `${age(new Date(p.at).toISOString())} (${dayLabel(p.at)} ${timeLabel(p.at)})`;
  notice(`Last prompt, ${when}: ${cut}`, { kind: 'last-prompt' });
}
const dismissLastPrompt = () => dismissNotice('last-prompt');
// prcoder is gone, and with it everything on the page: the pull request pane,
// the queue and the terminal all talk to the server, so none of it works and
// none of it should look as if it might. One modal over the window says so,
// and the panes behind it are dimmed. Until 2026-11-09 a quit filled the exit
// bar with a line and left the rest looking alive, and a prcoder quit from its
// own terminal showed as the coding agent having exited.
//
// ✕ or Escape closes the box, so the terminal's last screen can be selected
// and copied; the panes stay dimmed (main.dead in style.css, opacity rather
// than `inert`, which would stop the selecting) and the title stays, so the
// page still reads as switched off. It had a Reload button, dropped: with
// prcoder gone there is nothing to reload from, and once it is started again
// the coding agent's session is /resume away in the new tab.
//
// `dead` stops the poll, which is the one thing here that fetches without
// being asked. A click on something left on the page after the box is closed
// fails as any request to a server that is not there does, with a toast.
let dead = false;
function gone(removed = null) {
  // Before the guard: the socket's close can get here first, with nothing to
  // say about a worktree, and the quit's own answer comes after it.
  if (removed) {
    const line = document.getElementById('dead-worktree');
    line.textContent = `Its worktree, ${removed}, was removed with it. The branch and its commits are kept.`;
    line.hidden = false;
  }
  if (dead) return;
  dead = true;
  turn(false);
  document.title = 'prcoder (not running)';
  const box = document.getElementById('dead');
  // The shortcut sheet may be up, listing keys that no longer do anything,
  // and the box would sit over it.
  document.getElementById('keys').close();
  // The exit bar is up if its own Quit got us here, and its Start would reach
  // nothing; the terminal takes the room back, as on a Start.
  exitForm.hidden = true;
  sync();
  document.getElementById('dead-close').onclick = () => box.close();
  // The dialog hands the focus back to what had it when it opened, and that is
  // hidden by now -- the menu's Quit in the closed menu, the exit bar's Quit --
  // so it would fall to <body>. The terminal is what the box is closed to get
  // at. The close event comes after the dialog's own hand-back, so this wins.
  box.addEventListener('close', () => term.focus(), { once: true });
  document.querySelector('main').classList.add('dead');
  box.showModal();
}
/**
 * The quit question in a worktree, which has three answers where the usual
 * one has two: quitting can take the worktree away with it. Resolves
 * `'remove'`, `'keep'`, or null for no quit at all (the third button, or
 * Escape). `worktree` is the server's account of it: its name, its path, and
 * `lose`, what removing it would delete that git does not have -- ignored
 * files and the queue included, which git itself removes without a word --
 * and `unpushed`, how many commits on its branch no remote has.
 * A box of our own because the browser's confirm() has two buttons.
 */
function askLeave({ risk = [], worktree }) {
  const box = document.getElementById('leave');
  document.getElementById('leave-risk').textContent = risk.length ? `Quitting: ${risk.join('; ')}.` : '';
  // Commits on no remote are not lost with it, and are said for that reason:
  // the worktree was the one place that showed them as unfinished.
  const n = worktree.unpushed ?? 0;
  const stays = n ? `Its branch stays, with ${n} commit${n > 1 ? 's' : ''} that ${n > 1 ? 'are' : 'is'} on no remote.` : 'Its branch and commits stay.';
  document.getElementById('leave-lose').textContent = worktree.lose.length
    ? `Removing ${worktree.path} deletes what git does not have: ${worktree.lose.join(', ')}. ${stays}`
    : `${worktree.path} has nothing git does not have. ${stays}`;
  box.returnValue = '';
  return new Promise((resolve) => {
    box.addEventListener('close', () => resolve(box.returnValue || null), { once: true });
    box.showModal();
  });
}

// Quit, from the exit bar or the menu.
async function quitPrcoder() {
  try {
    let r = await api('/api/quit', {});
    // The same question the terminal's q asks, put where you are. Asked
    // again when the server answers a Remove with it: what removing would
    // delete has grown since it was shown (`lose`, POST /api/quit).
    if (r.worktree) {
      while (r.worktree) {
        const answer = await askLeave(r);
        if (!answer) return;
        r = await api('/api/quit', { force: true, worktree: answer, lose: r.worktree.lose });
      }
    } else if (r.risk) {
      if (!confirm(`Quit prcoder? ${r.risk.join('; ')}.`)) return;
      r = await api('/api/quit', { force: true });
    }
    gone(r.removed);
  } catch (e) {
    toast(e.message, true);
  }
}
document.getElementById('term-quit').onclick = () => quitPrcoder();

// The corner menu (index.html says what it is). A <details> opens and closes
// itself; this closes it the ways a menu is expected to close -- a pick, a
// click anywhere else, Escape -- none of which a <details> does on its own.
// Escape only outside a text field: in the terminal it is the agent's.
// Neither a click nor an Escape in a dialog counts: Alt+/ from an item opens
// the sheet over the open menu, and the sheet hands the focus back to that
// item when it closes, so the menu has to be open still to show it.
const menu = document.getElementById('menu');
document.addEventListener('click', (e) => {
  if (!menu.open || e.target.closest('dialog')) return;
  if (!menu.contains(e.target) || e.target.closest('#menu-list a, #menu-list button')) menu.open = false;
});
// Escape from an item hands the focus to the summary, as a menu does, since
// the item it was on has just been hidden. Not while a modal is up: that
// Escape is the sheet's, and a menu closed under it would have hidden the item
// the sheet gives the focus back to, dropping it onto <body>.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !menu.open || isTyping(e.target) || document.querySelector('dialog:modal')) return;
  menu.open = false;
  if (menu.contains(document.activeElement)) menu.querySelector('summary').focus();
});
document.getElementById('menu-quit').onclick = () => quitPrcoder();
// The dialog gives the focus back to the pick it was opened from, which the
// pick has just hidden in the closed menu, so the focus would fall out of the
// page. The menu itself is where it was before the pick; the close event comes
// after the dialog's own hand-back, so this one wins.
document.getElementById('menu-keys').onclick = () => {
  toggleKeys();
  keysDialog.addEventListener('close', () => menu.querySelector('summary').focus(), { once: true });
};

// The shortcut sheet, built once from KEYS: a row per binding, the key as the
// reader's keyboard has it. A modal <dialog> closes on Escape by itself, and
// gives the focus back to where it was -- the terminal, when Alt+/ was pressed
// there -- so the sheet is a glance, not a detour. A click on the backdrop has
// the dialog itself as its target, but so does one on the dialog's padding,
// so it is the click's position, outside the dialog's box, that says backdrop.
const keysDialog = document.getElementById('keys');
// `mac` (keys.js) is what xterm decides, so the sheet calls the key what the
// terminal treats it as.
document.getElementById('keys-list').replaceChildren(...Object.entries(KEYS).map(([name, { label }]) =>
  h('tr', {}, h('td', {}, h('kbd', {}, keyLabel(name, mac))), h('td', {}, label))));
// keyLabel spells a key as a US keyboard prints it, and a binding is the key's
// position, so on another layout the key is where a US keyboard has it: on a
// German one, Alt+/ is the key that types -. The note says so, since the
// label alone names a key that layout does not have there.
document.getElementById('keys-note').textContent = (mac ? 'Alt is Option. ' : '')
  + 'Keys are named as on a US keyboard; on another layout, press the key in the same place. '
  + 'Each key works from the coding agent\'s terminal too, while it has something to do; otherwise the agent gets it. '
  + `Hold ${mac ? 'Option' : 'Alt'} to see the keys on the buttons they press.`;
document.querySelector('#menu-keys kbd').textContent = keyLabel('Alt+Slash', mac);   // the menu's hint, in the same spelling
document.getElementById('keys-close').onclick = () => keysDialog.close();
keysDialog.addEventListener('click', (e) => {
  if (e.target !== keysDialog) return;
  const r = keysDialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) keysDialog.close();
});
function toggleKeys() {
  // Alt+/ is modal, so keys.js fires it over any dialog, the box gone() puts
  // up among them; and the sheet would list keys that no longer do anything,
  // which is why gone() closes it.
  if (dead) return;
  if (keysDialog.open) keysDialog.close();
  else keysDialog.showModal();
}
connect();

// The page's own socket, open for as long as the page is, which is how the
// server counts tabs (`pages` in server.js): the agent's socket closes when
// the agent exits, and a page at the exit bar is still someone's, with a
// Start or Continue that `prcoder cleanup` must not quit out from under them.
// It carries nothing but the quit's QUIT_CODE, which reaches a page at the
// exit bar through it at once. Not reopened when it drops for any other
// reason: prcoder is local, so that is prcoder gone, and the poll finds that.
new WebSocket(`ws://${location.host}/page`).onclose = (e) => { if (e.code === QUIT_CODE) gone(); };

term.onData((d) => send({ type: 'input', data: d }));
new ResizeObserver(sync).observe(document.getElementById('term-host'));

// Copying from the terminal pane. A drag there makes one of two selections,
// and either way "drag, then paste" holds what was dragged over:
//
// - The agent's, when it reports the mouse (Claude Code's fullscreen view
//   does) and the press is a plain one. Claude Code copies it itself (its
//   copyOnSelect, on by default) two ways at once: with the clipboard tool of
//   the machine it runs on -- pbcopy, or xclip or wl-copy on Linux, which a
//   machine may not have -- and with OSC 52, which the handler below takes.
// - xterm's own, for a plain drag when the agent is not reporting the mouse,
//   or Option-drag on a Mac and Shift-drag elsewhere when it is, by the rule
//   xterm forces a selection by (macOptionClickForcesSelection above). The
//   page copies that one when the button comes up, so nothing needs a copy
//   key: Ctrl+C goes to the agent on Linux and Windows, and Chrome keeps
//   Ctrl+Shift+C for its inspector.
//
// Whose press it was is decided at mousedown, and only for a press on the
// cells (.xterm-screen): a press on the host's padding changes no selection,
// and copying on its release would put an old one back over whatever was
// copied since. (xterm 6's scrollbar sends no mousedown here at all.)
// Decided there rather than from onSelectionChange, which stays quiet when a
// drag selects the same range as the last one did, and would leave a second
// identical drag uncopied. A plain drag the agent takes is then never
// followed by xterm's older selection copied over the agent's own copy. On
// mouseup, so a drag is copied once, at its end; on the window, because a
// drag can end outside the pane.
const termHost = document.getElementById('term-host');
let press = null;   // 'xterm' or 'agent', from mousedown to mouseup
// When the button last came up on a press of the agent's that selected
// something, which is when Claude Code sends its OSC 52; see the handler
// below. A press selects something there when it is a drag, the pointer
// reaching another cell before the button comes up, or the second or third
// click of a double- or triple-click, which select a word and a line. A
// plain click selects nothing and sends no OSC 52 (tools/tui-probe.mjs
// checks both), so it opens no window: a click to focus the pane, made while
// the agent streams a tool's output, would otherwise let that output write
// the clipboard.
//
// Each such release lets one OSC 52 through, not as many as arrive in the
// window: Claude Code sends one for a drag or a double-click, so a second
// one after a drag is something else's, and taking it would replace what was
// dragged. They add up within the window because a triple-click's second
// and third clicks each send one, the word and then the line, and the third
// release can come before the second click's copy has arrived.
//
// An owed one that comes after AGENT_COPY_MS, but within AGENT_LATE_MS, is
// offered rather than dropped without a word: the agent can be slow
// to send it (busy rendering a long turn, or behind an SSH tunnel), and where
// its machine has no clipboard tool, a paste would otherwise park whatever
// was copied before. Offered, not taken: a notice with the start of the text
// and a Copy button, so writing it is the user's click on text they can see,
// since anything in the output could be what arrived.
let agentReleased = -Infinity;
let agentCopies = 0;   // OSC 52s still to take for the releases in the window
const AGENT_COPY_MS = 2000;
const AGENT_LATE_MS = 10000;
function agentSelected() {
  const now = performance.now();
  if (now - agentReleased > AGENT_COPY_MS) agentCopies = 0;
  agentCopies += 1;
  agentReleased = now;
}
// The cell an agent press started on, and whether the pointer has left it.
let agentPress = null;
const cellAt = (screen, e) => {
  const r = screen.getBoundingClientRect();
  return `${Math.floor((e.clientX - r.left) / (r.width / term.cols))},${Math.floor((e.clientY - r.top) / (r.height / term.rows))}`;
};
termHost.addEventListener('mousedown', (e) => {
  press = null;
  agentPress = null;
  const screen = e.button === 0 && e.target.closest('.xterm-screen');
  if (!screen) return;
  const forced = term.modes.mouseTrackingMode === 'none' || (mac ? e.altKey : e.shiftKey);
  press = forced ? 'xterm' : 'agent';
  if (press === 'agent') agentPress = { screen, cell: cellAt(screen, e), dragged: false };
}, true);
window.addEventListener('mousemove', (e) => {
  if (press === 'agent' && !agentPress.dragged) agentPress.dragged = cellAt(agentPress.screen, e) !== agentPress.cell;
}, true);
window.addEventListener('mouseup', (e) => {
  const was = press;
  press = null;
  if (was === 'agent' && (agentPress.dragged || e.detail >= 2)) agentSelected();
  if (was !== 'xterm' || !term.hasSelection()) return;
  copyOrOffer(term.getSelection(), 'The browser refused the clipboard, so the selection was not copied.');
});

// A copy from the pane the browser refuses leaves the clipboard holding
// whatever was copied before, and the next paste puts that into the queue
// instead. So a refusal is a notice that waits, not a toast that goes, and
// it keeps the text for a Copy button: that click is a fresh user
// activation, which is what the refused write lacked. Firefox and Chromium
// let a page write the clipboard only within five seconds of the press that
// started a gesture, and nothing during a drag renews it -- for a mouse,
// only a press counts -- so a drag that took longer than that is refused,
// whether the write is the page's own on mouseup or the agent's OSC 52 just
// after. `node tools/clipboard-probe.mjs` measures it. A copy that does go
// takes down a notice an earlier one left, which offers text that is no
// longer the latest.
function copyOrOffer(text, refused) {
  navigator.clipboard.writeText(text).then(() => dismissNotice('clipboard'), () => notice(
    `${refused} Browsers refuse after a drag that took more than five seconds; Copy puts it there now.`,
    { bad: true, kind: 'clipboard', action: { label: 'Copy', run: () => copyOrOffer(text, refused) } }));
}

// OSC 52, the agent asking the terminal to put text on the clipboard: Claude
// Code's copy of a drag, above. Taken only within AGENT_COPY_MS of the button
// coming up on a press of the agent's that selected something. Anything that reaches the PTY's output
// can send OSC 52 -- a file the agent prints, a tool's output -- and the
// browser's clipboard may be on a machine the agent cannot otherwise reach,
// so an OSC 52 at any other time is dropped. The cost is that a copy the
// agent makes without a drag (its /copy) reaches only the clipboard of its
// own machine. Two seconds is far more than the round trip from a release to
// the copy. It narrows what other output can do rather than ending it: an OSC
// 52 that happens to arrive in the two seconds after a drag, ahead of the
// agent's own copy, is still taken, and the agent's is then dropped.
// See "The clipboard" in docs/Security.md.
// Writes only: `?` asks for the clipboard back, and an answer would type
// whatever is on it into the session, so it gets none. An empty payload,
// which some terminals take as "clear it", is ignored too. A refusal gets a
// notice with a Copy button (copyOrOffer): where the agent's machine has no
// clipboard tool this was the only copy.
// Read from 2.1.337's bundle on 2026-12-07; `node tools/tui-probe.mjs`
// checks that a drag still sends it.
term.parser.registerOscHandler(52, (data) => {
  const since = performance.now() - agentReleased;
  if (!agentCopies || since > AGENT_LATE_MS) return true;
  const sep = data.indexOf(';');
  const payload = sep < 0 ? '' : data.slice(sep + 1);
  if (payload === '' || payload === '?') return true;
  let text;
  try {
    text = new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)));
  } catch {
    return true;   // not base64: nothing to copy
  }
  agentCopies -= 1;
  if (since > AGENT_COPY_MS) {
    agentCopies = 0;
    const start = text.replace(/\s+/g, ' ').trim();
    const shown = start.length > 60 ? `${start.slice(0, 60)}…` : start;
    const refused = 'The browser refused the coding agent\'s copy.';
    notice(`The coding agent's copy came ${(since / 1000).toFixed(1)}s after the drag, too late to take on its own, so it `
      + `is on the clipboard only if the agent's own machine copied it: “${shown}”`,
    { bad: true, kind: 'clipboard', action: { label: 'Copy', run: () => copyOrOffer(text, refused) } });
    return true;
  }
  copyOrOffer(text, 'The browser refused the coding agent\'s copy, so it is on the clipboard only if the agent\'s own machine copied it.');
  return true;
});

// Folding a pane to its header line (folds.js paints; this is the rules).
// The PTY keeps its size while the terminal is folded: a display:none host has
// no height, so fit() gets NaN rows and returns without resizing, and the
// ResizeObserver above re-fits it on the way back out. The panes that are
// always there remember their fold, like the outline's ✕ in diff.js; the
// diff's is not stored (closeDiff says why).
const FOLD_KEY = { term: 'prcoder:term', queue: 'prcoder:queue' };
function foldAndStore(pane, off) {
  fold(pane, off);
  if (FOLD_KEY[pane]) setPref(FOLD_KEY[pane], off ? 'off' : 'on');
}
function setFold(pane, off) {
  foldAndStore(pane, off);
  settleFolds(off ? pane : null);
  if (pane === 'term' && !off) term.focus();   // expanding it is to talk to it
}
// Two rules, checked after everything that changes what is folded or open --
// a click on a bar, the folds a reload restores, a closed diff -- rather than
// beside each one, which is how a way round them got in. Never the diff and
// the terminal both: each fold hands its room to the other, and both folded
// would hand it to the queue, which a click on a bar does not ask for. A
// queue tab's key pressed twice does, and bigQueue folds both without asking
// here; nothing this checks after undoes that. And never every pane:
// with no diff open, a folded terminal and a folded queue leave the column
// empty. Whichever pane was just folded keeps its fold and the other comes
// back; with none (a reload, a closed diff) the terminal does.
function settleFolds(just) {
  const other = folded('diff') && folded('term') ? 'diff'
    : !selectedPath() && folded('term') && folded('queue') ? 'queue' : null;
  if (!other) return;
  const back = just === 'term' ? other : 'term';
  foldAndStore(back, false);
  if (back === 'term' && just) term.focus();   // a fold made to talk to it
}
for (const pane in FOLD_KEY) if (canFold(pane) && pref(FOLD_KEY[pane]) === 'off') fold(pane, true);
settleFolds(null);
// The whole bar is the toggle, and the ▼ is only the part of it that says so
// -- and the part a keyboard can reach, since a button's Enter is a click and
// bubbles here. One listener for both, so a click on the ▼ toggles once. A
// control on the bar -- the diff's viewed box, its links, Wrap -- keeps its own
// click, so the fold is the rest of the bar: the title, the path, the gaps.
// No double-click: two clicks would already have folded and unfolded it.
for (const pane of ['diff', 'term', 'queue']) {
  document.querySelector(`#${pane} > header`).addEventListener('click', (e) => {
    const control = e.target.closest('a, button, label, input, textarea, select');
    if (!canFold(pane) || (control && control.id !== `${pane}-fold`)) return;
    setFold(pane, !folded(pane));
  });
}

// Types `data` into the agent's prompt exactly as given, as keystrokes, and
// puts the focus there so typing carries on where it landed. Whether it went is
// the return value: `send` refuses on a socket that is not open -- a dead PTY,
// a reload in flight -- and then the focus stays where it was, rather than
// moving to a terminal nothing is reading.
function typeIntoAgent(data) {
  const sent = send({ type: 'input', data });
  if (sent) term.focus();
  return sent;
}

// Type an item into Claude's prompt. If Claude is mid-turn it queues the
// message itself, which is exactly the behaviour we want.
//
// `submit` false types the text and stops there: the prompt is left ready to
// edit and send by hand, which is what the queue's ▶ wants. Trailing
// whitespace is cut either way -- a newline in the text *is* the Enter that
// would have sent it half-written -- and any control character inside it is
// a space: an item's text can come from a hand-edited queue file or anyone's
// issue title, and a `\r` there would submit the turn without the click.
//
// The queue ticks an item off on the strength of the return value, and an item
// checked off after a refused send is one nobody has done and nobody is going
// to be reminded of.
function sendToClaude(text, submit = true) {
  return typeIntoAgent(printable(text).replace(/\s+$/, '') + (submit ? '\r' : ''));
}

// The diff header's @: the open file's mention, typed and not sent, so the
// sentence about it can go on around it. Nothing while no file is open or the
// open one was deleted (openMention says which). The path is from where the
// agent runs, which the status carries as `prefix`.
function mentionOpenFile() {
  const text = openMention(last?.prefix ?? '');
  if (text != null && !typeIntoAgent(text)) toast('The coding agent is not connected — nothing was typed.', true);
}
document.getElementById('diff-mention').onclick = mentionOpenFile;

// Alt+R: the pull request's URL, typed and not sent like the @, for a command
// that wants a target (/simplify, /update-pr), and onto the clipboard for
// anywhere else. Nothing with no pull request. One toast for whichever half
// failed, since a second would replace the first in toast's one slot.
async function mentionPr() {
  const url = last?.pr?.url;
  if (url == null) return;
  const typed = typeIntoAgent(` ${url} `);
  const copied = await navigator.clipboard.writeText(url).then(() => true, () => false);
  if (typed && copied) return;
  toast(!typed && !copied ? 'The coding agent is not connected and the browser refused the clipboard — the URL was neither typed nor copied.'
    : !typed ? 'The coding agent is not connected — nothing was typed, but the URL is on the clipboard.'
    : 'The browser refused the clipboard — the URL was not copied.', true);
}

// The diff header's ⧉: the open file's path from the repository root, the way
// the bar and GitHub name it, onto the clipboard, with a ✓ for a moment to say
// it went. It is a button because the path itself cannot be selected off the
// bar: the bar is user-select: none so a quick second click does not select its
// title, and giving the path alone user-select: text let Chromium select it with
// a drag but not Firefox, where a drag selected nothing although the computed
// style said text and a Range set from script selected it fine. The drag also
// ends in a click, which would have folded the pane.
const copyButton = document.getElementById('diff-copy');
let copied;
copyButton.onclick = async () => {
  const path = selectedPath();
  if (path == null) return;
  try {
    await navigator.clipboard.writeText(path);
  } catch {
    return toast('The browser refused the clipboard — the path was not copied.', true);
  }
  copyButton.textContent = '✓';
  clearTimeout(copied);
  copied = setTimeout(() => { copyButton.textContent = '⧉'; }, 1200);
};

// The switcher only changes when PRs are opened or closed, so it is not worth a
// call every minute — page load, reaching for the dropdown, opening the Stack
// tab, a checkout and the PR on screen changing are enough. The branch-only pane's list of what merges into
// this branch comes out of the same array, and is as fresh as that. The Stack
// tab is too, but it states outright that nothing is stacked on a branch, so it
// asks for the list itself rather than trust one from minutes ago.
//
// Null until the first list lands: no list, which the panes say, rather than an
// empty one, which they would read as "nothing is stacked" or "nothing merges
// into this branch". A failed fetch is not a banner, and it keeps the list we
// had for the same reason -- an empty list in its place told the Stack tab that
// the pull requests it showed a moment ago had gone, because gh had a blip.
let prs = null;
let last = null;
// `why` is only for the console: which of the triggers above asked.
//
// Numbered, and a list that lands after a later fetch was asked for is
// dropped: `gh pr list` can take seconds, and a slow one from before a merge,
// landing after the one the merge asked for, put the merged PR back with
// nothing left to fetch it again.
//
// A trigger that only means someone is looking -- the switcher, the Stack tab
// -- joins a fetch already in flight rather than queueing a second whole
// `gh pr list` behind it on the server's lock, which the next poll then waits
// behind too. `fresh` is for one that knows the list has changed since a fetch
// in flight left: a checkout, the PR on screen merging.
let asks = 0;
let asking = null;
let listedAt = 0;
const loadPrs = (why, { fresh = false } = {}) => {
  if (asking && !fresh) {
    debug('joining the PR list fetch in flight:', why);
    return asking;
  }
  const n = ++asks;
  debug('fetching the PR list:', why);
  // Repaint, or a PR opened since page load stays invisible until the next
  // poll; an open switcher takes the new rows where it is (picker.js). The
  // whole status, because the branch-only pane reads this list too; `last` is
  // already the branch this fetch was for, so nothing asks for it again.
  asking = api('/api/prs', undefined, 'GET').then((l) => {
    if (n !== asks) return debug('PR list dropped: a later fetch was asked for', why);
    debug('PR list landed:', () => l.map((p) => p.number).join(',') || '(empty)');
    prs = l;
    listedAt = Date.now();
    // The list is what says which branches have a pull request, so what git
    // said under the others is asked again against it, in place.
    asked.clear();
    [...below.keys()].forEach(loadBelow);
    if (last) paint(last);
  }, (e) => debug('PR list failed:', why, e.message))
    .finally(() => { if (n === asks) asking = null; });
  return asking;
};

// What git says each branch with no pull request is built on (#93), for the
// branch-only pane and a Stack tab that reaches one: branch -> `{ branch,
// names, toDefault }`. Asked for by the pane that needs it, once per list. A
// map rather than the last answer, or a stack with two such branches in it
// asks for one, loses the other, and asks for that again. A failed ask keeps
// what we had, as loadPrs does.
const below = new Map();
const asked = new Set();
const loadBelow = (branch) => {
  if (asked.has(branch)) return;
  asked.add(branch);
  const pairs = (prs ?? []).filter((p) => !p.isCrossRepository)
    .map(({ headRefName, baseRefName }) => ({ headRefName, baseRefName }));
  api('/api/below', { branch, prs: pairs })
    .then((b) => { below.set(branch, b); if (last) paint(last); paintPulls(); }, () => {});
};
// Asked for as the pointer or the keyboard reaches the switcher, and as its
// list opens (Alt+. opens it with neither), so the list is as new as it can be
// by the time it is read; one that lands with the list open brings its rows up
// to date in place. Not again within ten seconds of a list landing, or
// hovering and then clicking would be two fetches.
const reachSwitcher = (how) => { if (Date.now() - listedAt > 10_000) loadPrs(how); };
switcher.addEventListener('pointerenter', () => reachSwitcher('pointer reached the switcher'));
switcher.addEventListener('focus', () => reachSwitcher('switcher focused'));

// The open milestones of the repository the pull request on screen is in, for
// the milestone viewer's picker and the counts the head's milestone line draws
// its pie from: `{ repo, list }`, or null before one lands. Read when that
// repository changes (`milestonesFor`), which the server answers from its last
// read of it while that is a few minutes old, so a reload or a move back is not
// a gh call; and read from GitHub as the pointer or the focus reaches the line
// or the viewer's picker opens its list, not within ten seconds of the last one
// that landed -- the switcher's rule, for the same reason: a milestone made on
// GitHub since is there to pick. Not only on reach: a list opened faster than
// that read would offer nothing but none and the pull request's own. A failed
// read keeps what we had, and the picker still has the pull request's own
// milestone and none; reaching for it tries again. There is one read at a time, so the pane
// moving to another repository during one waits for it to end, whatever its
// answer, and then asks about that one.
//
// `written` is a read asked for after a write to GitHub -- a move -- which a
// read already under way does not answer: it may have been sent before the
// write, and then has the counts from before it. So it waits for that one and
// reads again, as the PRs tab's `pullsStale` does. Only a write sets it: a
// reach during a read is answered by that read.
let milestones = null;
let milestonesFor = null;
let milestonesAsking = null;
let milestonesAgain = null;
let milestonesAt = 0;
const loadMilestones = (why, fresh = false, { written = false } = {}) => {
  if (milestonesAsking) {
    if (written) milestonesAgain = why;
    return milestonesAsking;
  }
  const asked = milestonesFor;
  debug('fetching the milestones:', why, fresh ? 'from GitHub' : '');
  milestonesAsking = api('/api/milestones', { fresh }).then((m) => {
    if (m.repo !== milestonesFor) return debug('milestones dropped: the pane has moved to', milestonesFor);
    milestonesAt = Date.now();
    milestones = { repo: m.repo, list: m.milestones };
    paint(last);
  }, (e) => debug('milestones failed:', why, e.message))
    .finally(() => {
      milestonesAsking = null;
      const again = milestonesAgain;
      milestonesAgain = null;
      // On another repository by now, whose counts the move did not change.
      if (milestonesFor !== asked) loadMilestones(`now on ${milestonesFor}`);
      else if (again) loadMilestones(again, true);
    });
  return milestonesAsking;
};
// The ten seconds hold only while there is a list: with none for the repository
// on screen -- its first read failed -- every reach tries again. A single
// time for every repository let a list read for one hold up the retry of
// another's failed read, and the picker offered nothing for the rest of the ten.
const reachMilestones = () => {
  if (!milestones || Date.now() - milestonesAt > 10_000) loadMilestones('picker reached', true);
};

// The repository's working copies, for the head's worktree line: the main one
// and each `git worktree add` made, with where the prcoder in each is. Read
// when the page loads and as the line is reached, on the milestones' ten
// seconds, and never on the poll: the server probes each one's prcoder to
// answer. A repository with one working copy has no line to reach, so a
// worktree made since shows when the tab is next come back to (the
// visibilitychange below), or on a reload. A failed read keeps what we had.
let worktrees = null;
let worktreesAsking = null;
let worktreesAt = 0;
const loadWorktrees = (why) => {
  if (worktreesAsking) return worktreesAsking;
  debug('fetching the working copies:', why);
  worktreesAsking = api('/api/worktrees', undefined, 'GET').then((list) => {
    worktreesAt = Date.now();
    worktrees = list;
    if (last) paint(last);
  }, (e) => debug('working copies failed:', why, e.message))
    .finally(() => { worktreesAsking = null; });
  return worktreesAsking;
};
const reachWorktrees = () => {
  if (Date.now() - worktreesAt > 10_000) loadWorktrees('worktree line reached');
};

/**
 * A pick on the worktree line. This prcoder stays where it is -- its coding
 * agent, queue and port are this working copy's -- so the pick answers with
 * where the other one's prcoder is, as a notice with the link, or how to
 * start one. Not opened here: a tab on it is very likely open already, and a
 * second one starts a second coding agent there, since each tab is a session
 * of its own. A page cannot bring another tab forward, so the notice says so
 * and leaves the choice.
 */
function pickWorktree(where) {
  const w = worktrees?.find((x) => x.path === where);
  if (!w) return;
  const on = w.branch ? ` (on ${w.branch})` : '';
  // With its tabs counted (a prcoder from before `whoami` said has none),
  // the notice can say which: no tab open is the one case where the link is
  // the way back in rather than a second session.
  if (w.url && w.tabs === 0) {
    notice(`${w.name}${on} has a prcoder running with no tab open: this link opens one, `
      + 'and starts a coding agent there.', { link: { href: w.url, text: w.url }, kind: 'worktree' });
  } else if (w.url) {
    const open = w.tabs ? `, with ${w.tabs} tab${w.tabs > 1 ? 's' : ''} open` : '';
    notice(`${w.name}${on} has a prcoder running${open}. If a tab is already open on it, use that one: `
      + 'a second tab starts a second coding agent there.', { link: { href: w.url, text: w.url }, kind: 'worktree' });
  } else if (w.prunable) {
    notice(`${w.name}${on} is still listed by git, but its directory is gone: \`git worktree prune\` forgets it, `
      + 'and its branch can be checked out again.', { kind: 'worktree' });
  } else {
    notice(`No prcoder is running in ${w.name}${on}. To start one, in a terminal: cd ${w.path} && prcoder`,
      { link: { href: WORKTREES_DOC, text: 'About worktrees' }, kind: 'worktree' });
  }
}
// The milestone viewer (milestoneView in milestone.js), which the head's
// milestone line opens in the PR pane's body: what is open on one milestone of
// the pull request's repository, by `owner/name#4` (`#none` for what is on no
// milestone), as POST /api/milestone answered. Which one it shows is
// viewingFor's: `viewPicked` is what its picker was set to for the pull
// request on screen (`viewPickedFor`), forgotten as that one leaves the
// screen (paint), and `viewLast` the last milestone picked at all, which a
// pull request on none opens on while it is open (lastListed). `viewKinds`
// is which of pull requests and issues it lists, remembered the way Wrap is.
//
// Read as the viewer opens, from GitHub, since that is when it is looked at;
// as the picker changes, from the server's few minutes' memory; and after a
// move. An answer is filed under its own milestone, so one that lands late
// is kept rather than dropped, and only the last ask says what is loading. A
// failed read keeps what was shown and says so in the viewer.
//
// But not one older than what is filed: a non-fresh ask can be answered from
// the server's memory after a fresh one has landed, and its `read` (when the
// server's read began) says so. Nor one asked before the last forgetViews --
// a move or another repository -- which may have been read before the move,
// and would put the list back to one without the pull request just moved.
const views = new Map();
let viewsEpoch = 0;
const forgetViews = () => { views.clear(); viewsEpoch += 1; };
let viewPicked;
let viewPickedFor = null;
let viewLast;
let viewAsks = 0;
let viewLoading = null;
let viewError = null;
let viewKinds = kindsFrom(pref(KINDS_KEY));
const viewKey = (repo, number) => `${repo}#${number ?? 'none'}`;
// The last pick opens a pull request on none only while the picker lists it
// open: the server shows a pull request on none nothing else (pickerMove), and
// the last pick can be another pull request's own closed milestone, or one
// closed since, which opened the viewer on an error.
const lastListed = () => (milestones?.list.some((m) => m.number === viewLast) ? viewLast : undefined);
const viewing = (pr) => viewingFor(pr, viewPickedFor === pr.url ? viewPicked : undefined, lastListed());
function loadMilestone(why, number, { fresh = false } = {}) {
  const repo = milestonesFor;
  if (!repo) return;
  const key = viewKey(repo, number);
  const n = ++viewAsks;
  viewLoading = key;
  viewError = null;
  const epoch = viewsEpoch;
  debug('fetching a milestone:', why, key, fresh ? 'from GitHub' : '');
  api('/api/milestone', { number, fresh }).then((v) => {
    const k = viewKey(v.repo, v.number);
    if (epoch !== viewsEpoch) return debug('milestone dropped: asked before a move', k);
    if ((views.get(k)?.read ?? 0) <= v.read) views.set(k, v);
  }, (e) => {
    debug('milestone failed:', why, key, e.message);
    if (n === viewAsks) viewError = { key, message: e.message };
  }).finally(() => {
    if (n === viewAsks) viewLoading = null;
    if (last) paint(last);
  });
}
// What renderPr is handed as `milestone`: the viewer's state, and its asks.
const milestoneHandlers = (pr) => {
  const repo = prRepo(pr);
  const number = viewing(pr);
  const key = viewKey(repo, number);
  return {
    viewing: number, view: views.get(key) ?? null, loading: viewLoading === key,
    error: viewError?.key === key ? viewError.message : null,
    kinds: viewKinds, repo, home: last?.nameWithOwner,
    // No repaint of its own: the press that opened the viewer is drawing it,
    // and the answer repaints when it lands, as the Stack tab's list does.
    onOpen: () => loadMilestone('viewer opened', viewing(pr), { fresh: true }),
    onRefresh: () => { loadMilestone('asked again', viewing(pr), { fresh: true }); if (last) paint(last); },
    onView: (picked) => {
      viewPicked = picked;
      viewPickedFor = pr.url;
      if (picked != null) viewLast = picked;
      loadMilestone('picked', picked);
      if (last) paint(last);
    },
    onKinds: (kinds) => {
      viewKinds = kinds;
      setPref(KINDS_KEY, kindsText(kinds));
      if (last) paint(last);
    },
    onType: (text) => { if (!sendToClaude(text, false)) toast('The coding agent is not connected — nothing was typed.', true); },
  };
};

// What both views of the pane draw the line from.
const worktreeHandlers = () => ({ worktrees, onWorktree: pickWorktree, onWorktreeReach: reachWorktrees });

/**
 * Something moved from one milestone to another: the pull request on screen,
 * from the viewer, or a row of the queue's Issues or PRs tab. Where it was and
 * where it is have each changed by one: the viewer's lists, read again if it
 * has read any or is reading one -- an answer to that is dropped now, as it may
 * be from before the move -- and the counts the line's pie is drawn from.
 */
function milestonesMoved(why) {
  const looked = views.size > 0 || viewLoading != null;
  forgetViews();
  if (looked && last?.pr) loadMilestone(why, viewing(last.pr), { fresh: true });
  loadMilestones(why, true, { written: true });
}

/**
 * The pull request moved to another milestone, or off them, by the milestone
 * viewer's button (Move it here, Add it here, Take it off). The route answers
 * with the milestone GitHub now has, which becomes the pane's, as a ticked
 * box's body does. A refusal is a toast, and the pull request stays where it
 * was. `url` is the pull request the button was drawn for, not `last`'s: that
 * is the one a poll has moved the pane to, and sending it would pass the
 * server's check that the move is about the pull request on screen, and move
 * the wrong one.
 *
 * `picking` is the move on its way, here and in the draw key rather than a
 * `disabled` on the button, which the next repaint would replace with an
 * enabled one, as if the move had been undone.
 */
let picking = null;
async function pickMilestone(url, number) {
  picking = { url, number };
  if (last) paint(last);
  try {
    const { milestone } = await api('/api/pr/milestone', { url, number });
    if (last?.pr?.url === url) last.pr.milestone = milestone;
    milestonesMoved('moved');
  } catch (e) {
    toast(e.message, true);
  }
  if (picking?.url === url) picking = null;
  if (last) paint(last);
}

/**
 * A checkbox in the description, ticked through to GitHub -- the one edit to a
 * description prcoder makes, on your click. The route answers with the body
 * GitHub now has, which becomes the pane's, so the Detail count, the section's
 * pie and the queue's PR #N tab move with the box rather than a poll later.
 * Rethrown so the box snaps back, and the status reload is for the one error
 * that matters: the description moved under us, and the pane is now showing a
 * stale copy of it.
 */
async function toggleTask(task) {
  let body;
  try {
    ({ body } = await api('/api/pr/task', task));
  } catch (e) {
    toast(e.message, true);
    loadStatus();
    throw e;
  }
  if (last?.pr) {
    last.pr.body = body;
    paint(last);
  }
}

// The ticks GitHub has not answered yet, by path, so Alt+X can wait for one
// made with a click before reading `viewed` -- which changes only once GitHub
// answers, and read early would skip an untick's re-tick or send a second PUT.
const marking = new Map();
/** A file marked viewed or not, on GitHub and then in every place that shows it. */
async function markViewed(path, viewed) {
  const run = writeViewed(path, viewed);
  marking.set(path, run);
  try {
    await run;
  } finally {
    if (marking.get(path) === run) marking.delete(path);
  }
}
async function writeViewed(path, viewed) {
  await setViewed(path, viewed);
  const f = last?.pr?.files.find((x) => x.path === path);
  if (!f) return;
  f.viewed = viewed;
  paint(last);
  // The diff pane's box is static markup, outside anything paint() draws.
  showViewed(path, viewed);
}

// A click on a row unfolds the pane: you asked for the file. The refresh in
// paint() below does not -- a push from the agent must not undo a fold made to
// talk to it.
const openFile = (f) => { fold('diff', false); return openDiff(f, markViewed); };
// Closing unfolds the diff (closeDiff says why), and can leave the terminal and
// the queue folded with nothing between them; settleFolds brings one back.
// A close with the focus in the diff -- its ✕, or a poll that finds the file
// gone while it is being read after Alt+= -- would drop the focus on <body>, so
// it goes to the terminal, unfolded if Alt+= had folded it for the diff's room.
function closeFile() {
  const reading = document.getElementById('diff').contains(document.activeElement);
  closeDiff();
  settleFolds(null);
  if (!reading) return;
  if (folded('term')) foldAndStore('term', false);
  term.focus();
}
document.getElementById('diff-close').onclick = closeFile;
const fileHandlers = {
  onViewed: markViewed,
  onOpen: openFile,
  onTask: toggleTask,
};

// The keys that walk the files (the table at the top). Each opens through
// openFile, so a key unfolds the diff as a click does, and then reveals the
// row: a click is already on screen, but Alt+J can walk the selection off the
// bottom of the list or into a fold the user closed. The tab is left where it
// was -- from Detail the diff pane's bar names the file -- since the key is
// about the file and not about which tab is open.
function openByKey(f) {
  openFile(f);
  revealFile(last?.pr?.files, f.path);
}
// Function declarations, not consts: the table at the top names these before
// this line has run.
function anyFiles() { return (last?.pr?.files?.length ?? 0) > 0; }
/** Alt+J and Alt+K: the row under or above the open file, stopping at the ends; the first or last with none open. */
function stepFile(step) {
  const f = fileFrom(last?.pr?.files, selectedPath(), step);
  if (f) openByKey(f);
}
// Alt+X: tick the open file and open the next unviewed one, round to the top
// past the end; with none open, the first unviewed. The tick goes through
// markViewed, not the box: the box may already be ticked, and a click would
// untick it. Held while the tick is in flight, so a second press does not
// write twice or step past a file the first is still marking. A tick that
// failed says so and stays: moving on from a file GitHub still has unviewed
// would lose it from the count. A tick of the same file still in flight, from
// the box or its row, is waited for first; one that failed left `viewed` as it
// was, so Alt+X decides from that.
let ticking = false;
async function tickAndNext() {
  if (ticking) return;
  ticking = true;
  try {
    const open = selectedPath();
    await marking.get(open)?.catch(() => {});
    const f = open && last?.pr?.files.find((x) => x.path === open);
    if (f && !f.viewed) await markViewed(open, true);
    const next = nextUnviewed(last?.pr?.files, open);
    if (next) openByKey(next);
    else toast('Every file is viewed.');
  } catch (e) {
    toast(`Not marked viewed: ${e.message}`, true);
  } finally {
    ticking = false;
  }
}

// What the pull request pane was last drawn from. A poll that finds nothing new
// -- most of them -- skips rebuilding it: every row, fold and listener, and the
// scroll, focus and fold state put back afterwards.
let drawn = null;

function paint(status) {
  // A new head, or another pull request: two of a branch's share a head and
  // differ by base, so a pick in "On this branch" is a new patch too.
  const moved = last?.pr?.headRefOid !== status.pr?.headRefOid || last?.pr?.url !== status.pr?.url;
  // A checkout is the one thing that changes which pull requests merge into the
  // branch under you, and the branch-only pane lists them. Refreshed here rather
  // than on the poll, which is the whole reason that list is affordable.
  // `last &&`, or the first paint counts as a change and fetches the list a
  // second time behind the one the page load already asked for.
  const switched = last && last.branch !== status.branch;
  // The PR on screen merging or closing takes it out of the open list, and
  // GitHub retargets the ones stacked on it. Fetched now, from the poll that
  // noticed -- the one that runs as you come back to the tab -- rather than
  // left to reaching for the switcher: a fetch that starts then lands with
  // the list already open and being read, and its rows move under the pick.
  // Any change to which PR is on the branch, not only its state: one closed and
  // another opened in its place from the terminal is the same branch with a
  // new number, and a PR opened on a bare branch is a new entry in the list.
  const replaced = last && (last.pr?.url !== status.pr?.url
    || last.pr?.state !== status.pr?.state);
  const first = !last;
  last = status;
  // A milestone picked in the viewer is kept while its pull request is on
  // screen, and no longer: one come back to opens on its own milestone again.
  if (viewPickedFor !== status.pr?.url) {
    viewPicked = undefined;
    viewPickedFor = null;
  }
  // Named for the tab strip, not the page: which PR, in which repo. A poll
  // that fails leaves the last good name up rather than reverting to
  // "prcoder", which is why this is here and not in loadStatus's catch.
  document.title = pageTitle(status);
  // What was under the old branch is not what is under this one. Cleared
  // before anything is drawn, as the header and the panes below all draw from
  // these answers: cleared after, the first paint on the new branch drew its
  // stack mark from the old branch's, and an ask the old `asked` had already
  // made was skipped. The asks this paint makes still carry the old branch's
  // list; the fresh list loadPrs fetches below asks them all again.
  if (switched) {
    below.clear();
    asked.clear();
  }
  // `below` and `onBelow` for the switcher's stack mark, which draws the same
  // chain the Stack tab lists and so needs git's answers about the bare
  // branches in it, and the way to ask.
  renderHeader(status, prs, { ...handlers, below: [...below.values()], onBelow: loadBelow });
  if (status.pr) {
    // The Stack tab reads `prs`, which is this repository's list: against a pull
    // request in another one it would name strangers. Null rather than empty,
    // so the tab says it has no list instead of saying the list is empty, and
    // `otherRepo` says which of the two reasons for having none it is: a fork's
    // pull request into its parent is the branch's own, and still not one the
    // list knows.
    const otherRepo = prRepo(status.pr) !== status.nameWithOwner;
    const stack = otherRepo ? null : prs;
    const blocked = status.dirtyFiles.length > 0;
    // Everything the pane is drawn from, the Stack tab's inputs included: a
    // fresh PR list, or a tree going dirty, is a redraw even when the PR is not.
    // The day is one of them, as the milestone's due date counts from it: without
    // it a pane left open overnight said "due today" past the day, in yellow
    // rather than overdue's red, until something else redrew the head.
    if (milestonesFor !== prRepo(status.pr)) {
      milestonesFor = prRepo(status.pr);
      milestones = null;
      // Another repository's milestones: nothing looked at there is here.
      forgetViews();
      viewLast = undefined;
      viewPicked = undefined;
      loadMilestones(`now on ${milestonesFor}`);
    }
    const looking = milestoneHandlers(status.pr);
    const key = JSON.stringify([status.pr, stack, blocked, [...below.values()], status.remotes, milestones, picking, worktrees, new Date().toDateString(),
      looking.viewing, looking.view, looking.loading, looking.error, looking.kinds, status.nameWithOwner]);
    if (key !== drawn) {
      drawn = key;
      renderPr(status.pr, {
        ...fileHandlers,
        selected: selectedPath,
        prs: stack,
        otherRepo,
        remotes: status.remotes,
        onStackOpen: () => loadPrs('Stack tab opened'),
        below: [...below.values()],
        onBelow: loadBelow,
        defaultBranch: status.defaultBranch,
        onSwitch: switchPr,
        blocked,
        milestones: milestones?.list ?? null,
        picking: picking?.url === status.pr.url ? picking : null,
        onMilestone: pickMilestone,
        onMilestoneReach: reachMilestones,
        milestone: looking,
        ...worktreeHandlers(),
      });
    }
  } else {
    drawn = null;
    renderNoPr(status, prs, { onCreate: createPr, onSwitch: switchPr, onBelow: loadBelow, below: [...below.values()], creating, ...worktreeHandlers() });
  }
  if (switched) {
    loadPrs('branch changed', { fresh: true });
  } else if (replaced) {
    loadPrs(status.pr ? `#${status.pr.number} is now ${status.pr.state}` : 'no PR on this branch now',
      { fresh: true });
  }
  // Reading its checklist into the PR #N tab needs only a PR on screen.
  if (status.queue) setItems(status.queue, status.pr);
  // The issues, once, a few seconds on, for the Issues tab's count: after the
  // first status and not in loadStatus's catch, since a failed first poll has
  // given the server no pull request to look the mentions up for.
  if (first) primeIssues();

  // Keep an open diff honest: close it if its file left the PR (or the PR
  // switched away), refresh it if the branch moved — the server cache is
  // keyed by URL and head oid, so a re-open shows the freshly pushed version.
  const open = selectedPath();
  if (!open) return;
  const f = status.pr?.files.find((x) => x.path === open);
  if (!f) closeFile();
  else if (moved) openDiff(f, markViewed);   // not openFile: keeps the fold
}

/**
 * A failed fetch must not read as "no pull request" — that is a real state with
 * its own UI, and a laptop on a train would hit it every minute.
 */
let polledAt = 0;
async function loadStatus({ search = false } = {}) {
  if (dead) return;   // gone(): nothing is there to ask
  polledAt = Date.now();
  try {
    paint(await api('/api/status', undefined, search ? 'POST' : 'GET'));
  } catch (e) {
    // No answer at all -- fetch's TypeError, not an error the server sent --
    // with the agent's socket closed. A quit's QUIT_CODE reaches such a tab
    // down its /page socket, but a prcoder that crashed or was killed sends
    // none; this is how it finds out. With the agent's socket open, that
    // socket says it, so a poll that fails then is left to read as one.
    if (e instanceof TypeError && ws.readyState === WebSocket.CLOSED) return gone();
    const failed = { error: e.message, dirtyFiles: [], pr: null };
    renderHeader(failed, prs, handlers);
  }
}

/**
 * A checkout of the pull request at `url`, from the switcher or a Stack row
 * -- or of `{ number }`, one the switcher's list does not have, typed into its
 * search field: the server looks that up in this repository.
 */
async function switchPr(url) {
  debug('switching to', url);
  try {
    const status = await api('/api/pr/switch', typeof url === 'string' ? { url } : { number: url.number });
    debug('switched: now on', status.branch, status.pr?.url);
    paint(status);
    // Claude's cwd survives a checkout, but its idea of the files does not, and
    // nothing tells it: prcoder has no channel into the session that isn't a
    // typed user turn (issue #21). So this is addressed to you, not to Claude,
    // and it is a notice because it stays true until you have said something.
    notice(`Switched to ${status.branch}${status.pr ? ` (#${status.pr.number})` : ''}. Claude still has the old`
      + " branch's files in mind — tell it to re-read anything it had open.", { kind: 'switched' });
  } catch (e) {
    debug('switch failed:', e.message);
    toast(e.message, true);
    await loadStatus();   // re-derive: the checkout may have half-succeeded
  }
}

// Held here, not on the button: the pane with no PR is redrawn on every poll,
// and a push can outlast one. Disabling only the button that was clicked put
// an enabled one back in its place a poll later, and a second click was a
// second push and a second compare tab.
let creating = false;

async function createPr(btn) {
  if (creating) return;
  // Opened before the await, or the popup blocker eats it. Blocked outright and
  // this is null -- which used to throw on `win.location`, throw again on
  // `win.close()` inside the catch, and leave the button disabled for good with
  // nothing said. The request is still worth making; only the tab is lost.
  const win = window.open('', '_blank');
  creating = true;
  btn.disabled = true;
  try {
    const { url, pushed, base } = await api('/api/pr/create');
    if (win) win.location = url;
    else notice('Popup blocked — the compare page is at', { bad: true, link: { href: url, text: url }, kind: 'popup' });
    // The base is said when it is not the default branch, which is what a
    // compare page used to be against and what a reader expects of one.
    const said = [pushed && 'Pushed this branch to origin first.',
      base && base !== last?.defaultBranch && `Comparing against ${base}, the branch this is built on.`].filter(Boolean);
    if (said.length) toast(said.join(' '));
  } catch (e) {
    win?.close();
    toast(e.message, true);
  }
  creating = false;
  btn.disabled = false;
  // The button on screen may be a redrawn one, drawn disabled from `creating`.
  if (last && !last.pr) paint(last);
}

const askClaudeToCommit = (files) =>
  sendToClaude(`Commit the current changes: ${files.join(', ')}`);

/**
 * One of the branch's own pull requests picked in the switcher's group: shown
 * from now on, with nothing checked out, so no toast about the agent's files.
 */
async function choosePr(url) {
  debug('choosing', url);
  try {
    const status = await api('/api/pr/choose', { url });
    paint(status);
    // No pull request after all when the one picked went between the last
    // poll and the click -- deleted, or its repository unreadable now.
    toast(status.pr ? `Showing ${prRepo(status.pr)}#${status.pr.number} for ${status.branch}.`
      : `That pull request is gone; ${status.branch} has none to show.`, !status.pr);
  } catch (e) {
    debug('choose failed:', e.message);
    toast(e.message, true);
    await loadStatus();   // snap the switcher back to what is really shown
  }
}

const handlers = {
  onSwitch: switchPr, onSwitchNumber: (number) => switchPr({ number }), onChoose: choosePr, onCommit: askClaudeToCommit,
  onReach: reachSwitcher,
};

// Alt+.: the switcher's list, open, with the caret in its search field. With
// uncommitted work and no pull request of the branch's own to pick between,
// the switcher is hidden behind Commit, and this says why nothing opened.
function findPr() {
  if (!openPicker('pr-switch')) toast('Commit or stash your changes first: a switch would check out another branch.', true);
}

// ⟳ also searches for the branch's pull requests, where a poll reads only the
// ones the server remembers: one just opened on github.com shows now, not in
// ten minutes.
document.getElementById('pr-refresh').onclick = () => loadStatus({ search: true });

// Polling is the client's job: no server timer, and a hidden tab costs nothing.
setInterval(() => { if (document.visibilityState === 'visible') loadStatus(); }, 60_000);
// Coming back to the tab polls too, but no sooner than ten seconds after the
// last poll: a poll is a gh call plus half a dozen git spawns behind the
// server's serial lock, and alt-tabbing to Claude and back is a thing you do
// every few seconds. Put off rather than skipped -- skipping it lost a merge
// made in another tab within ten seconds of the last poll until the minute's
// poll came round -- and dropped if another poll runs first.
let returning;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  clearTimeout(returning);
  const since = polledAt;
  returning = setTimeout(() => {
    if (document.visibilityState === 'visible' && polledAt === since) loadStatus();
  }, Math.max(0, since + 10_000 - Date.now()));
  // A worktree made or removed, or a prcoder started in one, while this tab
  // was out of sight: the line may not be there to reach yet.
  reachWorktrees();
});

const input = document.getElementById('queue-input');
input.addEventListener('keydown', async (e) => {
  // Which end the next item goes to, without leaving the input for the arrow
  // button: the key's arrow is the button's. Here and not in bindKeys, whose
  // bindings never fire while the input is being typed into -- and this one
  // only means anything there. It takes the textarea's own
  // extend-the-selection-by-a-paragraph on a Mac, which a queue item rarely
  // has enough of to miss. Of keys.js's rules it keeps the one that matters
  // here, leaving a key mid-composition to the IME; a held key repeats, which
  // only sets the same end again. On Windows Alt+Shift also switches keyboard
  // layout, which nobody has checked against this yet (#218).
  if (!e.isComposing && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    setAddTo(e.key === 'ArrowUp' ? 'top' : 'bottom');
    return;
  }
  // Shift-Enter is the newline; plain Enter still saves, which is the whole
  // reason this is a textarea with a key handler rather than a form.
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  // A reference is looked up on GitHub before it is added, which takes a
  // second; an Enter meanwhile would add it twice. Read-only rather than
  // disabled, which would take the focus away from the input.
  if (input.readOnly) return;
  input.readOnly = true;
  // Cleared only once the server has the item. addItem is async and save()
  // reports a refusal with a toast rather than a throw, so clearing on the way
  // past threw the text away on any API failure.
  try {
    if (await addItem(input.value)) {
      input.value = '';
      grow();
    }
  } finally {
    input.readOnly = false;
  }
});
/** One line until it needs more, then up to a third of the pane. */
const grow = () => {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
};
input.addEventListener('input', grow);

// Not awaited: the switcher's list is a whole `gh pr list` and nothing below
// needs it — renderHeader makes a row for the current PR until it
// lands, and loadPrs repaints the header itself when it does.
loadPrs('page load');
loadWorktrees('page load');
// `home` for ▶, which reads a bare #N in an item's text as this repo's.
// `onSwitch` and `blocked` are the PR pane's own Switch and its guard, for the
// PRs tab's: a checkout is a checkout wherever it is asked for.
// `defaultBranch` is where the tab's stack lines bottom out (stackUnder), and
// `below` and `onBelow` are git's answers about bare branches in them and the
// way to ask, the PR pane's own.
await initQueue({
  sendToClaude, onTask: toggleTask, home: () => last?.nameWithOwner,
  onSwitch: switchPr, blocked: () => (last?.dirtyFiles?.length ?? 0) > 0,
  defaultBranch: () => last?.defaultBranch, below: () => [...below.values()], onBelow: loadBelow,
  onMoved: () => milestonesMoved('moved in the queue'),
});
loadStatus();
