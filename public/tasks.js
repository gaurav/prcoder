// The markdown grammar of a PR description -- checklists, fences, mentions,
// and the blocks the pane draws one from -- shared by the pane that renders one
// and the server that reads and writes it.
//
// It lives in one file because a tick is sent as a *position* in the body's
// list of checklist lines. If the two sides disagree about which lines count,
// every index past the first difference addresses the wrong line -- and they
// did disagree, for as long as each walked the body with its own fence rule.

/**
 * A bare `#N` mention: group 2 is the number. The server lists these in the
 * Mentions row and the pane links them in the text, so the two agree by
 * construction. A factory for the same lastIndex reason as fence() below.
 *
 * A tilde is a boundary so that `~#5 dropped~` is a link, struck, as it is on
 * GitHub. The pane holds a mention before it strikes anything, so the two
 * readers see the same tilde and nothing here has to know about strikethrough.
 */
export const mention = () => /(^|[\s(~])#(\d+)\b/g;

/**
 * A block's text without \u0000 and \u0001, the placeholders inline() in pr.js
 * and mentions() hold things aside with, so a description gets none of its own:
 * typed, `\u00010\u0001` was put back as `undefined`, or as a copy of another
 * link. Both readers start from this, or a `#5` after one is linked by one of
 * them and not the other.
 */
export const unmarked = (s) => s.replace(/[\u0000\u0001]/g, '');

/**
 * A markdown link, `[text](href)`. A `#N` inside one is not a mention: the
 * pane would draw a link inside the link, which the browser splits in two. So
 * inline() in pr.js holds these aside before it looks for mentions and
 * mentions() strips them, by this one pattern.
 *
 * No `[` in the text: with one allowed, the `[` in `array[0 and #5, see
 * [docs](x)` opened a link that ran to the far `]`, where GitHub links `docs`.
 */
export const mdLink = () => /\[([^[\]]+)\]\(([^)\s]+)\)/g;

/**
 * A bare URL: group 1 is what is before it, group 2 the URL. Stops at a
 * placeholder (unmarked()): `https://a.com[x](…)` took the held link into its
 * own href, where the link's quotes closed the attribute and the rest of it was
 * read as new ones -- an event handler among them. A `#N` in one is not a
 * mention, so inline() holds these aside and mentions() strips them too.
 *
 * A `*`, `_` or `~` can come just before one and a trailing one is not the
 * URL's, as in GFM's autolinks. inline() holds a URL before it looks for emphasis or tildes, so
 * `~https://a.com~` needs both of its tildes left behind to strike the link.
 */
export const bareUrl = () => /(^|[\s(*_~])(https?:\/\/[^\s)\u0000\u0001]*[^\s)\u0000\u0001*_~])/g;

/**
 * Whether the pane opens a markdown link to `href`: http(s), or a path in the
 * repository. Not another scheme, `javascript:` and `data:` among them, and
 * not a bare `#anchor`, a position on a page prcoder is not. target() in pr.js
 * guards its hrefs with this; a link it fails stays its own source there, so
 * mentions() counts the `#N` in its text as the pane draws it, and neither
 * counts one in its href: the `(#5` in `[x](#5)` is an anchor, not pull request 5.
 */
export const opens = (href) =>
  /^https?:\/\//.test(href) || !(/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#'));

/**
 * Whether a terminal hyperlink (OSC 8) to `uri`, drawn as the text `shown`,
 * opens on a click without asking first. An OSC 8 link's text need not be its
 * target, which is why xterm asks before opening one; app.js asks the same
 * question for any link this turns down.
 *
 * Two kinds go straight through. A link that shows its own target hides
 * nothing. And a pull request, issue or commit page on github.com (GITHUB_PAGE),
 * which is what Claude Code links to: a GET there changes nothing, so the
 * worst a misleading link does is open the wrong page. Not the rest of
 * github.com, which is not all pages: `/releases/download/…`, `/archive/…`,
 * `/raw/…`, `/user-attachments/files/…` and an Actions run's `/artifacts/…`
 * each start a download without a page in between, and a denylist of those
 * would miss the next one. Not with a query either: `/login/oauth/authorize?
 * client_id=…` is the one GitHub GET with an effect, sending a code to an app
 * you have authorized before. A `#fragment` is never sent to the server, so
 * `#issuecomment-…` links still go through.
 */
export function opensUnasked(uri, shown) {
  if (shown.trim() === uri) return true;
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' && u.host === 'github.com' && !u.username && !u.password && !u.search
      && GITHUB_PAGE.test(u.pathname);
  } catch { return false; }
}

/**
 * `/owner/repo/pull/N`, `/issues/N` or `/commit/<sha>`, and the tabs under
 * one (`/pull/N/files`, `/pull/N/commits/<sha>`) or its `.diff` / `.patch`,
 * which GitHub shows as text. `new URL` has already collapsed `..` and
 * `%2e%2e`, and a `%` anywhere fails this, so nothing climbs back out.
 */
const GITHUB_PAGE = /^\/[\w.-]+\/[\w.-]+\/(?:(?:pull|issues)\/\d+|commit\/[0-9a-f]{7,40})(?:[/.][\w./-]*)?$/;

/**
 * A reference to an issue or pull request in any repo, the four ways people
 * type one: `#91`, `owner/name#91`, `name#91`, and a github.com `/issues/` or
 * `/pull/` URL, whatever follows its number. Wider than mention(), which stays
 * as it is: that is what GitHub links in a description, and this is what the
 * queue input accepts, where `name#91` means this repo (see refs()).
 *
 * Group 1 is the boundary, as in mention(); 2-4 are a URL's owner, name and
 * number, and 5-7 the same for the other three shapes.
 */
const REF = () => new RegExp('(^|[\\s(])(?:'
  + 'https?://github\\.com/([\\w.-]+)/([\\w.-]+)/(?:issues|pull)/(\\d+)(?:[/?#][^\\s)]*)?'
  + '|(?:(?:([\\w.-]+)/)?([\\w.-]+))?#(\\d+)'
  + ')(?=$|[\\s),.;:!?])', 'g');

/**
 * Every reference in `text`, in order: `owner` and `name` as written, null
 * where the shape leaves them out, and `index` and `text` for where it was.
 *
 * `home` is the repo prcoder is in, as `owner/name`. Given it, `name#91` counts
 * only when `name` is this repo's: any word before a `#N` has that shape, and
 * `Learn C#7` or `bug#12` read as another repo's issue were looked up and
 * refused, so the item could not be added at all. Another repo is reached by
 * `owner/name#91` or its link. Without `home` every `name#91` is kept, for a
 * caller that cannot tell yet and leaves the server to.
 */
export function refs(text = '', home = null) {
  const homeName = home?.split('/')[1]?.toLowerCase();
  return [...text.matchAll(REF())].map((m) => ({
    owner: m[2] ?? m[5] ?? null,
    name: m[3] ?? m[6] ?? null,
    number: Number(m[4] ?? m[7]),
    index: m.index + m[1].length,
    text: m[0].slice(m[1].length),
  })).filter((r) => !homeName || r.owner || !r.name || r.name.toLowerCase() === homeName);
}

/** The one reference `text` is, if it is nothing else, trimmed; otherwise null. */
export function wholeRef(text = '', home = null) {
  const t = text.trim();
  const [r, more] = refs(t, home);
  return r && !more && r.index === 0 && r.text.length === t.length ? r : null;
}

/**
 * A reference as `owner/name` and number, filled in from `home` -- the repo
 * prcoder is in, as `owner/name` -- where it leaves them out. `repo` is null
 * when that is home itself, which GitHub compares case-insensitively and so
 * does this: that is how a stored item says "this repo".
 *
 * Without `home` -- prcoder could not read this repo's GitHub name -- only a
 * reference that names its owner resolves, and any other throws saying so.
 */
export function resolveRef(ref, home) {
  if (!home && !ref.owner) throw new Error(`${ref.text ?? `#${ref.number}`}: this repo's GitHub name is not known, so there is nothing to read it against`);
  const [owner, name] = home?.split('/') ?? [];
  const full = `${ref.owner ?? owner}/${ref.name ?? name}`;
  return { repo: full.toLowerCase() === home?.toLowerCase() ? null : full, number: ref.number };
}

/** The repository a pull request's URL is under, on any host. */
export const repoUrl = (prUrl) => prUrl.replace(/\/pull\/\d+$/, '');

/**
 * A branch name or a file path as URL path segments, `/` kept as the separator.
 * Both come from git, not from anything escaped: git allows `"`, `<`, `#`, `?`
 * and `%` in a branch name and a file name alike, and raw in a URL a `#` ends
 * the path, a `?` starts a query, and a `"` inside an href="..." closes it.
 */
export const urlPath = (p) => p.split('/').map(encodeURIComponent).join('/');

/**
 * `s` with every run of control characters -- C0, DEL and C1 -- as one space.
 * For text that is typed into the agent's PTY, where a `\r` submits the turn
 * and an escape starts a sequence: whoever wrote it, none of that gets through.
 */
export const printable = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');

/** The same checklist line GitHub renders as a checkbox. */
export const TASK = /^\s*[-*]\s*\[( |x|X)\]\s*(.*)$/;

// A factory rather than a constant: a /g regex carries lastIndex between calls.
const fence = () => /^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;

/**
 * HTML comments gone, and every line where it was. The pane renders from this
 * and the server counts and reads checklist lines from it, so a comment can
 * neither hide a task from one side nor change a task's text for one side.
 *
 * `fill` replaces each character of a comment that is not a newline. The pane
 * wants nothing there; the server passes a space so a character offset in the
 * result is still the same offset in the raw line it has to edit.
 */
export const hideComments = (body, fill = '') =>
  body.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, fill));

/**
 * A `<details>` block's `<summary>`, whose first group is its content. GitHub
 * renders that content as the disclosure's label -- inline text, so a `- [ ]`
 * written inside one is no checkbox. The pane turns it into one heading line
 * and the server blanks it, and both have to agree that nothing in it counts.
 */
export const summary = () => /<summary[^>]*>([\s\S]*?)<\/summary>/g;

/**
 * The three pieces of raw HTML a PR description actually contains, dealt with
 * before anything is escaped. Everything else stays escaped and shows as text:
 * this is an allowlist of three, not the beginning of an HTML renderer.
 *
 * Comments go because GitHub hides them and prcoder's own block markers are
 * comments -- without this the pane shows a literal marker above the list it
 * delimits.
 *
 * `<details>` is unwrapped rather than reproduced. It used to be because the
 * pane merely scrolled and a collapsed half was usually history; now it is the
 * better reason: the pane folds its own sections, so an author's fold and
 * prcoder's are the same idea twice. Unwrapping it and promoting its summary to
 * a heading feeds it into that machinery instead of nesting inside it.
 *
 * One consequence, live in this repo: a <details> in a description shows up in
 * the pane as its summary promoted to a level-4 heading, which is deeper than
 * the level sections fold at -- so it renders *inside* whichever fold precedes
 * it rather than as one of its own. That is the intended trade (the alternative
 * is two kinds of fold competing), but it is why a collapsed block in this
 * repo's own pull request description reads differently here and on github.com.
 *
 * This is what the pane shows, and so what the server reads too: taskLines()
 * counts checklist lines in it, toggleTask() reads a box's text from it, and
 * mentions() looks for `#N` in it. A second rule on the server was how a comment
 * mid-line made a box untickable -- the pane sent `fix  the parser` with the
 * comment gone, the server read spaces where it had been, and no refresh could
 * make the two agree.
 *
 * Every substitution here must leave the body's *lines* where they are: a tick
 * is sent as a line's position among the checklist lines, and the server edits
 * the raw body at that line number. A `<details>` tag broken across lines
 * therefore keeps its newlines.
 */
export const withoutHtml = (text) => hideComments(text ?? '')
  .replace(/<\/?details[^>]*>/g, (t) => t.replace(/[^\n]/g, ''))
  // The heading is one line, and the summary's other lines stay behind it empty.
  .replace(summary(), (s, t) =>
    `#### ${t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}${'\n'.repeat(s.split('\n').length - 1)}`);

/**
 * The body cut into fenced blocks and the text between them, in order. Fences
 * come out before paragraphs are split on blank lines, because a fence is
 * allowed to contain them.
 *
 * A fence is a *pair*. An opener with no closer is a stray backtick, not a
 * block that swallows everything after it: a description is prose someone is
 * still editing, and blanking the rest of the pane over one typo is worse than
 * rendering a line of it as prose.
 */
export function fences(body) {
  const out = [];
  const re = fence();
  let last = 0;
  let m;
  while ((m = re.exec(body)) !== null) {
    if (m.index > last) out.push({ text: body.slice(last, m.index) });
    out.push({ code: m[1].replace(/\n$/, '') });
    last = re.lastIndex;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

/**
 * The `#N` numbers the pane turns into links, in order: in the shown text, and
 * outside fences and code spans, which is everywhere inline() does not reach.
 * The Mentions row is built from this, so a `Fixes #123` inside a template's
 * comment no longer lists an issue the description never shows.
 *
 * A code span or a link is replaced by a character, not removed, because
 * inline() leaves a placeholder where each was, and a placeholder is not the
 * space or line start a mention needs. Removed, the `#5` in `[x](y)#5` was
 * listed here and not linked there. A link the pane will not open (opens())
 * is left, as the pane leaves it, and the `#12` in `[see #12](#notes)` counts;
 * only its `](href)` goes.
 *
 * Read a block at a time, from blocks(), because inline() is handed one at a
 * time. Over the whole text, a stray `[` or backtick paired with one paragraphs
 * later and took the `#5` between them, which the pane still linked. A quote's
 * marker is gone from a block too, so `>#5` is listed as it is linked.
 *
 * One difference is left: a top-level heading is a fold's title, drawn as plain
 * text, so the `#5` in `## After #5` is listed here and not linked there.
 */
export function mentions(body = '') {
  return blocks(body).flatMap((b) => (b.kind === 'code' ? [] : b.items ?? [b.text]))
    .flatMap((text) => [...unmarked(text).replace(/`[^`]+`/g, '\u0000')
      .replace(mdLink(), (m, text, href) => (opens(href) ? '\u0001' : `[${text}\u0001`))
      .replace(bareUrl(), (_, pre) => `${pre}\u0001`)
      .matchAll(mention())].map(([, , n]) => Number(n)));
}

/**
 * The indices of the body's checklist lines, in the order a tick counts them.
 *
 * Fenced lines are skipped: a `- [ ]` in a fence is a sample, not a task, and
 * this repo's own README and description each contain one. The pair rule above
 * is the whole reason this is derived from fences() rather than walked
 * separately -- a second walk toggling on every ``` counts the lines after an
 * unterminated one as code, where the pane counts them as prose, and the two
 * lists then disagree from that point on.
 *
 * Counted in withoutHtml()'s output, the text the pane counts in, so a task in
 * an HTML comment or a <summary> is no task on either side. Counting the raw
 * body made every pane index one low after a commented-out template task, and
 * since toggleTask checks the text it found against the text the pane sent,
 * the tick did not go to the wrong line: no box in that description could be
 * ticked at all. withoutHtml() keeps every line where it was, so the indices
 * still address the raw body.
 */
export function taskLines(body = '') {
  const shown = withoutHtml(body);
  const fenced = fencedLines(shown);
  return shown.split('\n').flatMap((line, i) => (!fenced.has(i) && TASK.test(line) ? [i] : []));
}

/**
 * Flip one checkbox in a PR description, so the boxes rendered in the PR pane
 * are the real ones. The line is found by its position among the body's
 * checklist lines -- counted by the same taskLines() the pane counts with --
 * and then checked against the text the client saw, so a body that moved on
 * fails loudly instead of ticking the line next door. Answers the new body.
 */
export function toggleTask(body, index, done, expected) {
  const lines = (body ?? '').split('\n');
  const at = taskLines(body ?? '')[index];
  if (at === undefined) throw new Error('that checkbox is no longer in the description -- refresh');

  // Read from the text the pane rendered: its text for `- [ ] fix <!-- note -->
  // the parser` has the comment gone, and the raw line's never would.
  const text = TASK.exec(withoutHtml(body).split('\n')[at])[2].trim();
  if (text !== (expected ?? '').trim()) {
    throw new Error(`the description changed under that checkbox (now "${text}") -- refresh`);
  }
  // The first [ ] outside a comment is the box -- found in a copy with comments
  // blanked to spaces, whose offsets are the raw line's.
  const box = hideComments(body ?? '', ' ').split('\n')[at].search(/\[( |x|X)\]/);
  lines[at] = `${lines[at].slice(0, box)}${done ? '[x]' : '[ ]'}${lines[at].slice(box + 3)}`;
  return lines.join('\n');
}

/**
 * The numbers of the lines that sit inside a fence, fence lines included. Takes
 * withoutHtml()'s output, the order the pane uses, so a ``` inside a comment
 * opens nothing.
 */
function fencedLines(visible) {
  const fenced = new Set();
  const lineAt = (index) => visible.slice(0, index).split('\n').length - 1;
  // The same expression fences() matches with, so the two agree by
  // construction rather than by being read side by side.
  const re = fence();
  let m;
  while ((m = re.exec(visible)) !== null) {
    for (let i = lineAt(m.index); i <= lineAt(re.lastIndex - 1); i++) fenced.add(i);
  }
  return fenced;
}

// A heading needs its space: `#hashtag` is prose, and rendering it as a heading
// would swallow the line.
export const HEADING = /^(#{1,6})\s+(.*)$/;

/**
 * A PR description as blocks, in body order: `code`, `p`, `heading`, `task`,
 * `list` and `quote`. No DOM -- blockNode() in pr.js turns one of these into an element, and
 * sectionize() regroups them into folds. Splitting it this way is what lets the
 * whole renderer be tested without a browser.
 *
 * `index` counts every checklist line as it goes, because a tick is sent as a
 * *position* in that list and taskLines() above recounts it the same way
 * on the server -- the two walks have to agree line for line (this file's
 * header says what happens when they do not, and test/tasks.test.js pins it).
 *
 * The numbering happens here, once, before anything downstream groups or hides
 * anything. So sectionize() may regroup these blocks and the pane may fold them
 * without renumbering a thing. Anything that wants to change *which lines
 * count* belongs in TASK and fences(), which both sides read.
 */
export function blocks(text) {
  const out = [];
  let index = 0;

  for (const chunk of fences(withoutHtml(text))) {
    // A fence is not markdown, so nothing inside it is a heading, a task or a
    // list -- which is why this repo's own description can show a `## Queue`
    // sample without growing a fold, and a `- [ ]` sample without growing a
    // checkbox the server would refuse.
    if (chunk.code !== undefined) {
      out.push({ kind: 'code', code: chunk.code });
      continue;
    }
    for (const para of chunk.text.split(/\n{2,}/).filter(Boolean)) {
      let prose = [];
      let list = null;
      let quote = null;
      // Prose, a list and a quote are the three things that can be open, never
      // two at once: every branch that opens one closes the others, which is
      // what keeps the output in body order.
      const flush = () => {
        if (prose.length) out.push({ kind: 'p', text: prose.join('\n') });
        if (list) out.push(list);
        if (quote) out.push(quote);
        prose = [];
        list = null;
        quote = null;
      };
      for (const line of para.split('\n')) {
        const task = TASK.exec(line);
        if (task) {
          flush();
          out.push({
            kind: 'task', done: task[1].toLowerCase() === 'x', text: task[2], index: index++,
          });
          continue;
        }
        // A heading is one line, so it is handled here rather than per
        // paragraph: one can open a paragraph that runs straight on into prose.
        const head = HEADING.exec(line);
        if (head) {
          flush();
          out.push({ kind: 'heading', level: head[1].length, text: head[2] });
          continue;
        }

        const quoted = QUOTE.exec(line);
        if (quoted) {
          if (prose.length || list) flush();
          quote ??= { kind: 'quote', text: null };
          quote.text = quote.text === null ? quoted[1] : `${quote.text}\n${quoted[1]}`;
          continue;
        }

        const num = ORDERED.exec(line);
        const bul = num ? null : BULLET.exec(line);
        if (num || bul) {
          // A change of marker starts a new list, the way GitHub renders it.
          if (list && list.ordered !== Boolean(num)) flush();
          // Conditional, unlike the branches above, because flush() would close
          // the very list this line is appending to. Anything else that can be
          // open has to be named here or it comes out after the list instead of
          // before it.
          if (prose.length || quote) flush();
          list ??= { kind: 'list', ordered: Boolean(num), start: num ? Number(num[1]) : 1, items: [] };
          list.items.push(num ? num[2] : bul[1]);
          continue;
        }
        // A plain line under a list item is that item wrapping, not new prose.
        // Descriptions arrive from an editor with no hard wrap, and this repo's
        // own bullets run to four hundred characters.
        if (list) {
          list.items[list.items.length - 1] += `\n${line.trim()}`;
          continue;
        }
        // Lazy continuation: an unmarked line under a quote is still the quote,
        // the way GitHub reads it and the way the list above reads its own. A
        // marked line is not -- every branch over this one flushes first, so a
        // heading or a list after a quote ends it rather than joining it.
        if (quote !== null) {
          quote.text += `\n${line.trim()}`;
          continue;
        }
        prose.push(line);
      }
      flush();
    }
  }
  return out;
}

/**
 * A bullet needs its space, the way a heading does: `-flag` and `--body-file`
 * are prose, and this repo's own description is full of both.
 *
 * Both are matched *after* TASK, which matches `- [ ] x` as well. A checklist
 * line rendered as a bullet is a line that never gets an index, and every tick
 * after it in the body would then address the line above -- so the order of
 * those two tests in blocks() is load-bearing, and test/tasks.test.js pins it.
 *
 * One level only. Leading whitespace is allowed but not counted, so an indented
 * sub-bullet becomes a sibling rather than being lost or mis-parsed: at 375px
 * there is nothing to indent into, and a real indent stack would need a notion
 * of a line that taskLines() does not have.
 */
const BULLET = /^[ \t]*[-*+][ \t]+(.*)$/;
/** `1.` and `1)`, the two GitHub renders. The author's start number is kept. */
const ORDERED = /^[ \t]*(\d{1,9})[.)][ \t]+(.*)$/;

/**
 * A quote needs no space after its `>`, unlike a bullet: `>text` is a quote on
 * GitHub, and there is no `>flag` the way there is a `-flag` for it to eat.
 * Exactly one space is eaten if there is one, so an indent inside a quote is
 * the author's and survives.
 *
 * ponytail: a quote's content is one prose paragraph, whatever it contains --
 * a bullet, a heading, a fence or a nested `> >` inside one shows as its own
 * text. Give the quote its own blocks() pass when a description needs it. A
 * checklist line is the one that cannot wait quietly: `> - [ ]` is a checkbox
 * on GitHub and prose here, but TASK above does not match it either, so
 * both sides skip it and the tick indices stay in step. Anything that starts
 * counting quoted lines has to change both.
 */
const QUOTE = /^[ \t]*>[ \t]?(.*)$/;

/**
 * The description as an outline: everything before the first heading, then one
 * section per heading at the *shallowest* level the body actually uses.
 *
 * Deriving that level from the body rather than fixing one here is what lets a
 * description written with `#` and one written with `##` each fold at their own
 * top level -- the mirrored block an earlier prcoder wrote starts `## TODO`, and
 * a description someone typed may well start at `#`. Anything deeper stays a
 * plain heading inside the section it belongs to.
 *
 * Regrouping only. Every block comes out exactly once, in the order it went in,
 * carrying the `index` it went in with -- see blocks() for why that is the whole
 * safety argument for folding at all.
 */
export function sectionize(list) {
  const levels = list.filter((b) => b.kind === 'heading').map((b) => b.level);
  const top = Math.min(...levels);   // Infinity for a body with no headings
  if (!Number.isFinite(top)) return { lead: list, sections: [] };

  const lead = [];
  const sections = [];
  const seen = new Map();
  for (const b of list) {
    if (b.kind === 'heading' && b.level === top) {
      // Keyed by its own text, so the key survives the poll rebuilding this
      // list and survives a section being added above it -- an index would not.
      // A description with two `## Why` gets `Why` and `Why#2`: duplicates are
      // rare, and an ordinal is cheaper than pretending they cannot happen.
      const n = (seen.get(b.text) ?? 0) + 1;
      seen.set(b.text, n);
      sections.push({ title: b.text, key: n === 1 ? b.text : `${b.text}#${n}`, nodes: [] });
    } else (sections.at(-1)?.nodes ?? lead).push(b);
  }
  return { lead, sections };
}
