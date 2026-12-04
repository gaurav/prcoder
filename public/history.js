// The queue pane's History tab: what you sent the coding agent from this
// working copy, by day and by session, with times -- where you are in a pull
// request's round of write, review and fix, seen as the prompts you typed.
// The server reads it from Claude Code's own file (history.js at the root);
// nothing here records anything.
//
// It is the strip's first tab, and its label is not a name and a count but
// the last stage of the work (stageLabel), so the tab says where things are
// while Local is the one showing. Showing is how the page knows the list is
// wanted: only then is the file read on a timer.
//
// Imported by queue.js, which test/queue-pane.test.js loads in Node, so
// nothing at module scope touches the DOM (public/CLAUDE.md).

import { h, btn, api, toast, notice, kept, fold, actions } from './ui.js';
import { byDay, dayLabel, timeLabel, commandOf, hasPaste, historyMatches, age, historyStage, shortAge } from './items.js';

// How often the file is read again while the tab is showing and the page is
// in view. A read that finds nothing new is a stat on the server and a few
// bytes back (`have`, below), so this is set by how soon a prompt typed in
// the terminal should show, not by what a read costs.
export const HISTORY_EVERY = 5000;
// How long a prompt that just arrived keeps its tint: the animation's length
// (style.css), so a repaint inside it -- a key in the search box -- does not
// start it again on a row seen a minute ago.
const NEW_FOR = 3000;
// How often the tab's label is drawn again, so the age in it stays true. From
// what is already held: nothing is read, so this runs on any tab.
const LABEL_EVERY = 30_000;

// Whether there is a History tab at all, and whether it is the one showing:
// queue.js says, on every render (historyState).
let there = false;
let showing = false;
let timer = null;
let labelTimer = null;

const tabEl = () => document.querySelector('#queue-body .tab[data-tab="history"]');

// The queue's two ways out of a row, handed over by initQueue (queue.js): `type`
// puts text into the coding agent's prompt, unsent, and says whether it went;
// `pull` copies text into Local. Through a hook rather than an import, since
// queue.js imports this file and the reverse would be a cycle.
let ways = {};
export function initHistory(w) {
  ways = w;
  document.addEventListener('visibilitychange', watch);
}

/** What queue.js's render found: the tab is in the strip, and is or is not the one showing. */
export function historyState(on, shown) {
  there = !!on;
  showing = there && !!shown;
  watch();
}

/**
 * The timer, running only while someone can see what it fetches: the tab
 * showing, in a page that is in view. On another tab nothing asks but the
 * read after an Enter (historyStale), which keeps the label up to date.
 * Starting -- the tab visited, the page come back to -- reads at once, since
 * what is held may be as old as the absence.
 */
function watch() {
  const visible = document.visibilityState === 'visible';
  const on = showing && visible;
  if (on && !timer) {
    timer = setInterval(() => loadHistory(true), HISTORY_EVERY);
    loadHistory(true);
  } else if (!on && timer) {
    clearInterval(timer);
    timer = null;
  }
  // The label's own clock: its age moves whichever tab is showing.
  const label = there && visible;
  if (label && !labelTimer) {
    labelTimer = setInterval(paintLabel, LABEL_EVERY);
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
// The read out, for one asked for while another is running.
let loading = null;
let query = '';
// The prompts that arrived with the last read that brought any, and until
// when they are drawn as new.
let fresh = new Set();
let freshUntil = 0;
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

const ago = (at) => `${age(new Date(at).toISOString())} (${dayLabel(at, now())} ${timeLabel(at)})`;
const cut = (text, n) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > n ? `${line.slice(0, n)}…` : line; };

/**
 * The tab's label and its hover: the last stage -- the newest slash command,
 * how long ago it was sent, and how many prompts have followed it,
 * `↺ /code-review 2h +3` -- or only how long ago the last prompt was when no
 * command has been sent; `…` before the first read and `?` after one that
 * failed. Not a name and a count like the other tabs': how many prompts were
 * sent says little about where a pull request is, and the command that was
 * last run says most of it (historyStage in items.js). The ↺ stands for the
 * name, so the hover starts with it, and the name for a screen reader is the
 * hover.
 */
export function stageLabel() {
  const stage = listing ? historyStage(listing.prompts) : null;
  const says = ['History: what you sent the coding agent'];
  let label = listing ? '↺' : failed ? '↺ ?' : '↺ …';
  if (stage?.command) {
    label = `↺ ${stage.command} ${shortAge(stage.at, now())}${stage.since ? ` +${stage.since}` : ''}`;
    says.push(`${cut(stage.text, 80)}, ${ago(stage.at)}`);
    if (stage.since) says.push(`${stage.since} prompt${stage.since === 1 ? '' : 's'} since; the last ${ago(stage.last.at)}: ${cut(stage.last.text, 80)}`);
  } else if (stage) {
    label = `↺ ${shortAge(stage.last.at, now())}`;
    says.push(`Last prompt ${ago(stage.last.at)}: ${cut(stage.last.text, 80)}`);
  }
  return { label, title: says.join('\n'), ariaLabel: says.join('. ') };
}

function paintLabel() {
  const t = tabEl();
  if (!t) return;
  const { label, title, ariaLabel } = stageLabel();
  t.textContent = label;
  t.title = title;
  t.ariaLabel = ariaLabel;
}

const matching = () => (listing?.prompts ?? []).filter((p) => historyMatches(p, query));

/**
 * Read the history: once, unless `force` (the timer, ⟳, a prompt just sent).
 * A read already out is shared. The listing held goes back as `have`, and an
 * answer of `unchanged` keeps it, so the rows on screen -- a selection in
 * them, a fold half read -- are not rebuilt every few seconds for nothing;
 * only the line saying when it was read moves. The groups stay until a new
 * listing lands, and stay if it does not.
 *
 * A prompt newer than the newest held is drawn as new for a moment, and
 * flashes the tab when another one is showing, as an item added from
 * elsewhere flashes Local: it is the one thing a read can bring that is
 * worth a glance. Not on the first read, when everything is.
 */
export function loadHistory(force = false) {
  if (loading) return loading;
  if (listing && !force) return Promise.resolve();
  let same = false;
  let flash = false;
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
      fresh = new Set(added.map(keyOf));
      freshUntil = now() + NEW_FOR;
      flash = !showing;
    }
  }, (e) => {
    failed = e.message;
    if (!listing) toast(`Could not read the prompt history: ${e.message}`, true);
  }).finally(() => {
    loading = null;
    if (same) paintRead(); else paintHistory();
    // After the paint; the class goes with the next render of the strip.
    if (flash) tabEl()?.classList.add('flash');
  });
  return loading;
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
 * the file is read again, so the tab's label and, when it is showing, its
 * list do not wait for the timer or lag behind the terminal beside them. A second, since the file
 * is written as the turn starts. Nothing when nothing has ever been read:
 * the tab is off, and there is no label to keep.
 */
export function historyStale() {
  if (!listing && !failed && !loading) return;
  setTimeout(() => loadHistory(true), 1000);
}

/**
 * The tab's label, and the groups when the tab is showing, repainted on
 * their own, so the search box keeps its focus. The label whatever tab
 * shows: the file is read before a visit (setHistoryOn in queue.js).
 */
export function paintHistory() {
  paintLabel();
  document.querySelector('#queue-body .history-pane .history-groups')?.replaceChildren(...historyGroups());
}

// When the file was read, and that a read is out: the line under the days,
// as the PRs tab says under its groups, and all an unchanged read repaints.
const readLine = () => `Read ${age(new Date(listing.read).toISOString())}${loading ? ' · updating…' : ''}`;
function paintRead() {
  const note = document.querySelector('#queue-body .history-pane .history-groups .pull-note');
  if (note && listing) note.textContent = readLine();
}

/**
 * The tab: a search over the prompts' text, ⟳, and the days, each a fold of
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
  const isNew = fresh.has(key) && now() < freshUntil;
  const li = h('li', { className: `item history${command ? ' command' : ''}${opened.has(key) ? ' open' : ''}${isNew ? ' new' : ''}` },
    h('span', { className: 'when', title: new Date(p.at).toLocaleString('en', { dateStyle: 'full', timeStyle: 'short' }) }, timeLabel(p.at)),
    text,
    actions(
      btn('▶', () => { if (ways.type?.(p.text) && paste) pasteMissing('Typed in'); }, { title: 'type this prompt into the coding agent again, to edit and send', ariaLabel: 'type this prompt into the coding agent again, to edit and send' }),
      btn('↓', async () => { if (await ways.pull?.(p.text) && paste) pasteMissing('Added to your queue'); }, { title: 'copy into your queue', ariaLabel: 'copy this prompt into your queue' }),
      copyButton(p.text)));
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
