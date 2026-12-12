// The queue pane's History column: what you sent the coding agent from this
// working copy, by day and by session, with times -- where you are in a pull
// request's round of write, review and fix, seen as the prompts you typed.
// The server reads it from Claude Code's own file (history.js at the root);
// nothing here records anything.
//
// A column beside the queue's tabs rather than one of them, because it is
// read alongside Local -- what was done next to what is next -- and a tab
// shows one or the other. The header's ↺ opens and minimises it, and open is
// how the page knows it is wanted: only then is the file read on a timer.
//
// Imported by queue.js, which test/queue-pane.test.js loads in Node, so
// nothing at module scope touches the DOM (public/CLAUDE.md).

import { h, btn, api, toast, notice, kept, fold, actions, pref, setPref } from './ui.js';
import { byDay, dayLabel, timeLabel, commandOf, hasPaste, historyMatches, age, historyStage, shortAge } from './items.js';

// How often the file is read again while the column is open and the page is
// in view. A read that finds nothing new is a stat of each file on the
// server, with none opened, and a few bytes back (`have`, below), so this is
// set by how soon a prompt typed in the terminal should show, not by what a
// read costs.
export const HISTORY_EVERY = 5000;
// How long a prompt that just arrived keeps its tint: the animation's length
// (style.css). A row is drawn new only this long after the read that brought
// it, and a repaint inside that -- a key in the search box -- picks the tint
// up where it had got to (row), rather than starting it again.
const NEW_FOR = 3000;
// How often the ↺ is drawn again, so the age on it stays true. From what is
// already held: nothing is read, so this runs minimised too.
const LABEL_EVERY = 30_000;

// Open or minimised, kept as the diff's outline is (OUTLINE_KEY in diff.js).
const SHOWN_KEY = 'prcoder:history';
let shown = true;
// Whether there is a history to read at all: /api/whoami's `history`, which
// app.js hands over when it lands (setHistoryOn). Off until then, and off for
// good under --no-history, so the column is never drawn and then taken away.
let there = false;
let timer = null;
let labelTimer = null;

const toggle = () => document.getElementById('queue-history-toggle');
const column = () => document.getElementById('queue-history');

// The queue's two ways out of a row, handed over by initQueue (queue.js): `type`
// puts text into the coding agent's prompt, unsent, and says whether it went;
// `pull` copies text into Local. Through a hook rather than an import, since
// queue.js imports this file and the reverse would be a cycle.
let ways = {};
export function initHistory(w) {
  ways = w;
  shown = pref(SHOWN_KEY) !== 'off';
  toggle().onclick = () => showHistory(!shown);
  document.addEventListener('visibilitychange', watch);
}

/** Whether the toggle has anything to do: the shortcut asks (app.js). */
export const historyThere = () => there;

/**
 * The column switched on, once whoami has said there is a history to read --
 * and read at once, so the ↺ says where the work has got to even while it is
 * minimised: the file is local and cheap, and that is the question on coming
 * back. Built once and repainted in place after that
 * (paintHistory), so the queue's own repaints leave its search box and its
 * scroll alone.
 */
export function setHistoryOn(on) {
  if (there === !!on) return;
  there = !!on;
  if (there) {
    column().replaceChildren(historyList());
    loadHistory();
  }
  place();
  watch();
}

/**
 * Open or minimise the column, and remember it. Alt+H and the ↺.
 *
 * Opening repaints the rows: a CSS animation does not run under `display:
 * none` and starts when its element is shown, so a row painted `new` while
 * the column was minimised would take the tint whenever the column was next
 * opened, however much later. Repainted, it is new only if it still is.
 *
 * Minimising moves the focus to the ↺ first when it is inside the column --
 * a row's ▶ ↓ ⧉ or the ⟳, where Alt+H fires -- since an element under
 * `display: none` keeps no focus: the next key would go nowhere, and a
 * screen reader would announce nothing.
 */
export function showHistory(on = !shown) {
  if (!there) return;
  const opening = !!on && !shown;
  shown = !!on;
  setPref(SHOWN_KEY, shown ? 'on' : 'off');
  if (!shown && column().contains(document.activeElement)) toggle().focus();
  place();
  if (opening) paintHistory();
  watch();
}

// The pane's class and the button's state, from `there` and `shown`.
function place() {
  document.getElementById('queue').classList.toggle('history-off', !there || !shown);
  const t = toggle();
  t.hidden = !there;
  t.setAttribute('aria-pressed', String(shown));
  t.classList.remove('flash');
  paintToggle();
}

const ago = (at) => `${age(new Date(at).toISOString())} (${dayLabel(at, now())} ${timeLabel(at)})`;
const cut = (text, n) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > n ? `${line.slice(0, n)}…` : line; };

/**
 * What the ↺ says: the last stage -- the newest slash command, how long ago
 * it was sent, and how many prompts have followed it, `/code-review 2h +3` --
 * or only how long ago the last prompt was when no command has been sent;
 * `…` before the first read and `?` after one that failed. Not a count of
 * prompts: how many were sent today says little about where a pull request
 * is, and the command that was last run says most of it (historyStage). The
 * hover has the rest in words, under which way a click goes, and the name
 * for a screen reader is the same.
 */
function paintToggle() {
  const t = toggle();
  if (!t) return;
  const says = `${shown ? 'hide' : 'show'} what you sent the coding agent (Alt+H)`;
  const stage = listing ? historyStage(listing.prompts) : null;
  let label = [listing ? '' : failed ? ' ?' : ' …'];
  const more = [];
  if (stage?.command) {
    label = [' ', h('span', { className: 'stage' }, stage.command), ` ${shortAge(stage.at, now())}${stage.since ? ` +${stage.since}` : ''}`];
    more.push(`${cut(stage.text, 80)}, ${ago(stage.at)}`);
    if (stage.since) more.push(`${stage.since} prompt${stage.since === 1 ? '' : 's'} since; the last ${ago(stage.last.at)}: ${cut(stage.last.text, 80)}`);
  } else if (stage) {
    label = [` ${shortAge(stage.last.at, now())}`];
    more.push(`Last prompt ${ago(stage.last.at)}: ${cut(stage.last.text, 80)}`);
  }
  t.replaceChildren('↺', ...label);
  t.title = [says, ...more].join('\n');
  t.ariaLabel = [says, ...more].join('. ');
}

/**
 * The timer, running only while someone can see what it fetches: the column
 * open, in a page that is in view. Minimising it is how to say the history is
 * not wanted just now, and then nothing asks but the read after an Enter
 * (historyStale), which keeps the ↺ up to date. Starting -- the column
 * opened, the page come back to -- reads at once, since what is on screen may
 * be as old as the absence.
 */
function watch() {
  const on = there && shown && document.visibilityState === 'visible';
  if (on && !timer) {
    timer = setInterval(() => loadHistory(true), HISTORY_EVERY);
    loadHistory(true);
  } else if (!on && timer) {
    clearInterval(timer);
    timer = null;
  }
  // The ↺'s own clock: its age moves whether or not the column is open.
  const label = there && document.visibilityState === 'visible';
  if (label && !labelTimer) {
    labelTimer = setInterval(paintToggle, LABEL_EVERY);
    paintToggle();
  } else if (!label && labelTimer) {
    clearInterval(labelTimer);
    labelTimer = null;
  }
}

// /api/history's answer -- prompts newest first, the sessions' titles, `read`,
// when, in ms, and `version`, handed back on the next read -- or null before
// the first; `failed` is why the last read did not land, shown in place of
// the groups.
let listing = null;
let failed = null;
// The read out, for one asked for while another is running, and whether
// another is wanted once it lands (historyStale).
let loading = null;
let again = false;
let query = '';
// The prompts that arrived lately, each with when it stops being drawn as
// new. Each has its own time, and a read adds to them rather than replacing
// them: a second prompt a second after the first would otherwise end the
// first one's tint at once, on the repaint that drew the second.
const fresh = new Map();
// The days folded shut, kept across repaints and not across a reload, as the
// Issues tab's groups are. Everything after the second day starts closed: the
// question is what happened today and last night, and the rest is there to
// open. A day seen is remembered so a later read does not fold it again.
const closedDays = new Set();
const seen = new Set();
// Rows opened past the three-line clamp.
const opened = new Set();

const now = () => Date.now();
const keyOf = (p) => `${p.session}:${p.at}`;

const matching = () => (listing?.prompts ?? []).filter((p) => historyMatches(p, query));

/**
 * Read the history: once, unless `force` (the timer, ⟳, lastPrompt). A read
 * already out is shared; the read after an Enter is the one that cannot share
 * it, and asks for another instead (historyStale). The listing held goes back as `have`, and an
 * answer of `unchanged` keeps it, so the rows on screen -- a selection in
 * them, a fold half read -- are not rebuilt every few seconds for nothing;
 * only the line saying when it was read moves. The groups stay until a new
 * listing lands, and stay if it does not.
 *
 * A prompt newer than the newest held is drawn as new for a moment, and
 * flashes the ↺ when the column is minimised: it is the one thing a read can
 * bring that is worth a glance. Not on the first read, when everything is.
 * The flash is only for a prompt sent from the working copy itself, the only
 * kind the ↺'s label counts (historyStage): a worktree's prompt flashing it
 * would leave the label after the flash saying just what it said before.
 */
export function loadHistory(force = false) {
  if (loading) return loading;
  if (listing && !force) return Promise.resolve();
  let same = false;
  loading = api('/api/history', listing?.version ? { have: listing.version } : {}).then((h) => {
    failed = null;
    if (h.unchanged && listing) {
      same = true;
      listing.read = h.read;
      return;
    }
    const before = listing ? (listing.prompts[0]?.at ?? 0) : null;
    listing = h.enabled ? h : { prompts: [], sessions: {}, read: now() };
    const added = before === null ? [] : listing.prompts.filter((p) => p.at > before);
    if (added.length) {
      const t = now();
      for (const [key, until] of fresh) if (until <= t) fresh.delete(key);
      for (const p of added) fresh.set(keyOf(p), t + NEW_FOR);
      if (!shown && added.some((p) => p.where === '')) flashToggle();
    }
  }, (e) => {
    failed = e.message;
    if (!listing) toast(`Could not read the prompt history: ${e.message}`, true);
  }).finally(() => {
    loading = null;
    if (same) paintRead(); else paintHistory();
    if (!again) return;
    again = false;
    loadHistory(true);
  });
  return loading;
}

// Twice, as Local's tab (tab-flash in style.css); the class comes off first so
// a second prompt flashes again.
function flashToggle() {
  const t = toggle();
  t.classList.remove('flash');
  void t.offsetWidth;
  t.classList.add('flash');
}

// Slash commands that end, leave or wipe a session rather than ask for work:
// the newest prompt is very often the /exit that ended the session, and
// "Last prompt: /exit" says nothing about what you were doing.
const LEAVING = new Set(['/exit', '/quit', '/clear', '/resume']);

/**
 * The prompt for the notice the Claude pane puts up when the agent connects
 * (lastPromptNotice in app.js): the newest sent from the working copy itself,
 * where this pane's agent runs -- not a worktree under data/, whose sessions
 * are another pull request's -- that is not one of the commands above. After
 * a read, forced, since after Start in the exit bar it is the prompt the
 * session died on that is wanted, and loadHistory(true) joins a read already
 * out -- on opening the page, setHistoryOn's. Null with nothing sent, or
 * nothing readable.
 */
export async function lastPrompt() {
  await loadHistory(true);
  return listing?.prompts?.find((p) => p.where === '' && !LEAVING.has(commandOf(p.text))) ?? null;
}

/**
 * A prompt was just sent from this page: once Claude Code has written it,
 * the file is read again, so the ↺'s last stage and the list do not wait for
 * the timer's turn -- and, with the column minimised and no timer, so the
 * stage keeps up with the terminal. A second, since the file is written as
 * the turn starts. Nothing when nothing has ever been read: History is off,
 * and there is no stage to keep.
 *
 * Not by joining a read already out, as loadHistory(true) would: that one may
 * have looked at the file before the prompt was written, answer `unchanged`,
 * and leave the prompt to the next tick -- or, minimised, with no tick, to the
 * next Enter. So one out has another asked for once it lands, as the Issues
 * tab's `again` does (loadIssues in queue.js).
 */
export function historyStale() {
  if (!listing && !failed && !loading) return;
  setTimeout(() => { if (loading) again = true; else loadHistory(true); }, 1000);
}

/**
 * The ↺ and the column's groups, repainted on their own, so the search box
 * keeps its focus. Minimised too: the column is still there to paint, and is
 * then right the moment it is opened.
 */
export function paintHistory() {
  paintToggle();
  const groups = document.querySelector('#queue-history .history-groups');
  if (!groups) return;
  const focused = document.activeElement;
  const inside = groups.contains(focused);
  const row = inside && focused.closest('.item.history');
  const day = inside && focused.closest('details.day');
  const action = row ? [...row.querySelectorAll('.actions button')].indexOf(focused) : -1;
  groups.replaceChildren(...historyGroups());
  if (!inside) return;

  // A refresh rebuilds the rows, but a keyboard user is still on the same prompt and action.
  const nextRow = row && [...groups.querySelectorAll('.item.history')]
    .find((item) => item.dataset.promptKey === row.dataset.promptKey);
  const nextDay = day && [...groups.querySelectorAll('details.day')]
    .find((item) => item.dataset.group === day.dataset.group);
  if (nextRow && action >= 0) {
    const button = nextRow.querySelectorAll('.actions button')[action];
    button?.focus();
    if (document.activeElement === button) return;
  }
  (nextDay?.querySelector('summary') ?? column().querySelector('.history-reload'))?.focus();
}

// When the file was read, and that a read is out: the line under the days,
// as the PRs tab says under its groups, and all an unchanged read repaints.
const readLine = () => `Read ${age(new Date(listing.read).toISOString())}${loading ? ' · updating…' : ''}`;
function paintRead() {
  const note = document.querySelector('#queue-history .history-groups .pull-note');
  if (note && listing) note.textContent = readLine();
}

/**
 * The column: a search over the prompts' text, ⟳, and the days, each a fold of
 * its sessions, each session its prompts. A row's ▶ types its prompt back into
 * the agent, unsent, as every queue row's ▶ types (docs/Security.md, "Nothing
 * sends to Claude without a click"): the prompt is one the user already sent.
 */
export function historyList() {
  const search = h('input', {
    id: 'queue-history-search', type: 'search', placeholder: 'Search what was sent', value: query,
    autocomplete: 'off', spellcheck: false, ariaLabel: 'search the prompts sent to the coding agent',
  });
  search.oninput = () => { query = search.value; paintHistory(); };
  const reload = btn('⟳', () => loadHistory(true), { className: 'history-reload', title: 'read the prompt history again', ariaLabel: 'read the prompt history again' });
  return h('div', { className: 'history-pane' },
    h('div', { className: 'pull-controls' }, search, reload),
    h('div', { className: 'history-groups' }, ...historyGroups()));
}

function historyGroups() {
  if (!listing && failed) {
    return [h('p', { className: 'empty' }, `Could not read the prompt history: ${failed} `,
      btn('try again', () => loadHistory(true), { title: 'read the prompt history again' }))];
  }
  if (!listing) return [h('p', { className: 'empty' }, 'Reading what was sent to the coding agent…')];
  if (!listing.prompts.length) return [h('p', { className: 'empty' }, 'Nothing sent to the coding agent from this working copy yet.')];
  const searching = !!query.trim();
  const days = byDay(matching(), now());
  if (!days.length) return [h('p', { className: 'empty' }, 'No prompts match.')];
  // While searching every day with a match is open, without touching what was
  // chosen: fold() reports its initial state too.
  if (!searching) {
    for (const [n, d] of days.entries()) {
      if (seen.has(d.key)) continue;
      seen.add(d.key);
      if (n > 1) closedDays.add(d.key);
    }
  }
  const state = (key) => (searching ? { open: true, onToggle: () => {} } : kept(closedDays, key, 'closed'));
  const out = days.map((d) => {
    const n = d.sessions.reduce((sum, s) => sum + s.rows.length, 0);
    return fold({
      className: 'day', dataset: { group: d.key },
      title: [d.label, ' ', h('span', { className: 'count', title: `${n} prompt${n === 1 ? '' : 's'}${searching ? ' matching' : ''}` }, String(n))],
      ...state(d.key),
    }, d.sessions.map((s) => session(s)));
  });
  out.push(h('p', { className: 'pull-note' }, readLine()));
  if (listing.skipped) {
    out.push(h('p', { className: 'pr-note' }, `${listing.skipped} line${listing.skipped === 1 ? '' : 's'} of the history file could not be read as a prompt.`));
  }
  return out;
}

/**
 * One session's prompts under its heading: the title Claude Code gave it, or
 * the time its first prompt of the day was sent; and where it ran, when that
 * was a worktree under data/ rather than the working copy itself.
 */
function session(s) {
  const title = listing.sessions[s.id]?.title;
  const first = s.rows[s.rows.length - 1];
  const where = first.where ? h('span', { className: 'where', title: 'the worktree this session ran in' }, ` in ${first.where}`) : null;
  return h('div', { className: 'session' },
    h('h4', { className: title ? 'titled' : '' }, title ?? `Session from ${timeLabel(first.at)}`, where),
    h('ul', { className: 'items' }, ...s.rows.map((p) => row(p))));
}

/**
 * A prompt: when, then its text as typed, clamped to three lines until
 * clicked (a click that selected something is a selection, not a toggle),
 * then the row's ways out in the order every queue row keeps them: ▶ types
 * the prompt into the agent again, unsent, to edit and send -- the way back
 * into the task a session died on; ↓ copies it into Local, untagged, for a
 * prompt worth sending again later; ⧉ puts it on the clipboard. A slash
 * command is marked by its word. A prompt that held a paste has only the
 * paste's placeholder (hasPaste), so ▶ and ↓ say so once they have done it:
 * sent as it is, the agent would get `[Pasted text #1 +40 lines]` and none
 * of the forty lines.
 */
function row(p) {
  const key = keyOf(p);
  const paste = hasPaste(p.text);
  const command = commandOf(p.text);
  const rest = command ? p.text.trimStart().slice(command.length) : p.text;
  const text = h('div', { className: 'text', title: opened.has(key) ? 'show less' : 'show the whole prompt' },
    command ? h('span', { className: 'cmd' }, command) : null, rest);
  const until = fresh.get(key) ?? 0;
  const isNew = now() < until;
  const li = h('li', { className: `item history${command ? ' command' : ''}${opened.has(key) ? ' open' : ''}${isNew ? ' new' : ''}`, dataset: { promptKey: key } },
    h('span', { className: 'when', title: new Date(p.at).toLocaleString('en', { dateStyle: 'full', timeStyle: 'short' }) }, timeLabel(p.at)),
    text,
    actions(
      btn('▶', () => { if (ways.type?.(p.text) && paste) pasteMissing('Typed in'); }, { title: 'type this prompt into the coding agent again, to edit and send', ariaLabel: 'type this prompt into the coding agent again, to edit and send' }),
      btn('↓', async () => { if (await ways.pull?.(p.text) && paste) pasteMissing('Added to your queue'); }, { title: 'copy into your queue', ariaLabel: 'copy this prompt into your queue' }),
      copyButton(p.text)));
  // Every repaint builds the row afresh, and a fresh element starts its
  // animation from the beginning, so a key in the search box two seconds in
  // would give the tint three more. The delay, negative by the time already
  // gone, starts it where it had got to.
  if (isNew) li.style.animationDelay = `${until - NEW_FOR - now()}ms`;
  text.onclick = () => {
    if (!getSelection()?.isCollapsed) return;
    if (opened.has(key)) opened.delete(key); else opened.add(key);
    li.classList.toggle('open', opened.has(key));
    text.title = opened.has(key) ? 'show less' : 'show the whole prompt';
  };
  return li;
}

// After ▶ or ↓ on a prompt that held a paste, in place of what they would
// have said: a notice, since it is about the prompt now waiting in the
// terminal or the queue, until it is dealt with. One line however many rows
// it is said for.
const pasteMissing = (done) => notice(`${done}, but that prompt held a paste and the history keeps only its placeholder: `
  + 'paste the text again in its place before sending.', { kind: 'paste-missing' });

// As the diff header's ⧉ (app.js): a ✓ for a moment to say it went, and a
// toast when the browser refused the clipboard.
function copyButton(text) {
  const b = btn('⧉', async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return toast('The browser refused the clipboard — the prompt was not copied.', true);
    }
    b.textContent = '✓';
    setTimeout(() => { b.textContent = '⧉'; }, 1200);
  }, { className: 'copy', title: 'copy this prompt', ariaLabel: 'copy this prompt' });
  return b;
}
