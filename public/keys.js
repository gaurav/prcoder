// Keyboard shortcuts, in one place. Register a binding here, through bindKeys
// in app.js, rather than with a keydown listener beside the thing it drives,
// so the rules below hold for every shortcut the page ever gains:
//
// - Nothing fires while typing. The coding agent's terminal is an xterm
//   textarea and every key pressed in it belongs to the agent; the queue's
//   input is a textarea and its items are contentEditable. A shortcut that
//   fired in any of them would steal a character from what was being typed.
//   An input that takes no text is not typing, though: a checkbox keeps focus
//   after it is clicked, so counting it would leave Alt+W dead after a tick
//   of *viewed*, which is the usual thing to do just before reading on.
//   The exception is the terminal: a binding written `{ fn, terminal }` fires
//   from there too while its `terminal()` says it has something to do
//   (bindKeys says how), since the loop the keys serve -- read a file, ask the
//   agent about it, next file -- ends in the terminal. Every binding in
//   app.js's table has one.
// - A binding names a physical key (`e.code`, Alt+KeyW), not what it types:
//   on macOS Option+W types ∑, and on other layouts Alt+letter types other
//   things again, while the key itself stays where it is.
// - On a Mac, a terminal binding never takes a press whose Option typed an
//   ASCII symbol the key does not type alone. Option types a character there,
//   and where it is ASCII punctuation some layout needs it for code or
//   Markdown: [ and ] are Option and the two keys right of P on an Italian or
//   Spanish Mac, and @ is Option+L on a German one. Such a press goes to the
//   agent, and the shortcut still fires from the rest of the page. On Linux
//   and Windows Alt types nothing, and `e.key` is the key's own character, so
//   the rule is a Mac's only (see `mac` below). An ASCII letter or digit is still the shortcut's: see
//   typesSymbol for why.
// - A held key fires once. Its repeats are taken and dropped, so holding
//   Alt+M a moment too long does not type the mention over and over into the
//   agent's prompt, and holding Alt+W does not flicker the wrap.
// - Nothing fires behind a modal <dialog>. The page under one is inert, so a
//   key that acted on it would change panes nobody can see or reach -- and
//   Alt+G would unfold the terminal and focus it, which the inert page
//   refuses, so the focus is lost. A binding written `{ fn, modal: true }`
//   fires anyway, so the key that opens the shortcut sheet can close it.
// - Holding Alt (Option) alone for HINT_MS shows each binding's key on the
//   control it presses, a binding written `{ fn, at }` with `at` that
//   control's selector.
//   A key that presses nothing on screen (J, K, X, R) has no `at`, and the
//   shortcut sheet is where to find it. While they show, a control a render
//   replaced gets its badge again, and letting go of Alt is kept from the
//   browser's menu bar (bindKeys says why).
// - Modifiers are spelled in a fixed order, Ctrl+Alt+Shift+Meta, so a binding
//   is a plain string with one spelling.
//
// This file loads only in the browser; nothing on the server imports it.

/**
 * How long Alt is held alone before the keys show on the controls (bindKeys).
 * Long enough that holding Option for a character, or pausing on Alt before
 * the rest of a shortcut, never shows them; someone looking for a key waits
 * it out once. 300ms flashed them in ordinary use. 3s is the next to try if
 * 2s still does; #247 is where that is decided.
 */
export const HINT_MS = 2000;
/**
 * How far a key badge reaches past its control's top and right edges: the
 * raise in style.css's `.alt-held [data-hint]::after` (11px and 12px) and its
 * 2px ring. A control nearer the window's edge than this has its badge moved.
 */
const HINT_ROOM = 14;

/** The inputs nothing is typed into, which a shortcut may fire from. */
const NOT_TEXT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color', 'range']
  .map((t) => `[type=${t}]`).join(', ');

/** Whether a key pressed on `target` is text being typed, and so not ours. */
export const isTyping = (target) => target instanceof Element
  && (target.closest(`input:not(${NOT_TEXT}), textarea, select, [contenteditable]`) != null);

/**
 * A binding's name as the shortcut sheet shows it: `Alt+KeyV` is `Alt+V`, or
 * `⌥V` on a Mac, where the key is Option and is drawn as its symbol. Only
 * the codes a binding here has ever used are spelled; any other is shown as
 * it is, which is wrong-looking enough to be fixed at once.
 */
const CODE = { Slash: '/', Comma: ',', Period: '.', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Enter: '↩', Space: '␣', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
const MOD = { Ctrl: ['Ctrl', '⌃'], Alt: ['Alt', '⌥'], Shift: ['Shift', '⇧'], Meta: ['Win', '⌘'] };
/** The key a binding's last part names, as a US keyboard prints it: `KeyV` is `V`. */
export const keyOf = (code) => CODE[code] ?? code.replace(/^(Key|Digit)/, '');
export function keyLabel(name, mac = false) {
  const parts = name.split('+');
  const key = keyOf(parts.pop());
  const mods = parts.map((m) => MOD[m]?.[mac ? 1 : 0] ?? m);
  return mac ? [...mods, key].join('') : [...mods, key].join('+');
}

/**
 * Whether this is a Mac, the way xterm decides it (its Platform.ts reads
 * navigator.platform, deprecated as it is), so the page treats Option as the
 * terminal does. A browser that reports a false platform makes a Mac look
 * like a PC: the shortcut sheet then says Alt, which is printed on the Option
 * key anyway, and a terminal binding takes a key that types an ASCII symbol.
 */
export const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');

/**
 * Whether a keydown types one ASCII symbol -- printable ASCII other than a
 * letter, a digit or a space -- which on a Mac is what Option typed with the
 * key, and one other than `alone`, what the key types without Option. A
 * letter or digit does not count, because many non-Latin Macs (Bulgarian,
 * Serbian, Macedonian, Korean, Kana, Zhuyin, Cangjie) type the
 * key's Latin letter with Option, and the Stroke and Wubihua layouts type the
 * same letter as without it; counting those would leave every Alt+letter shortcut
 * dead in the terminal there, for a letter that is a layout switch away.
 * `swift tools/option-layer.swift` lists what each Mac layout types with
 * Option. A letter a language needs (ç, ą) is still taken from the prompt,
 * which is why docs/Keys.md still matters for choosing a key.
 *
 * A symbol Option types the same as the key alone does not count either:
 * Option+/ types / on 18 layouts whose / key types it alone too (Greek,
 * 2-Set Korean, Bulgarian – QWERTY), and the agent loses nothing a plain /
 * does not give it, while counting it would leave the shortcut sheet
 * unreachable from the terminal there. Where the / key alone types
 * something else (め on Kana, य on the InScript layouts), Option+/ may be how
 * the layout types /, and it still goes to the agent. `alone` comes
 * from `navigator.keyboard.getLayoutMap()`, which only Chromium has; where it
 * is undefined (Firefox, Safari) every ASCII symbol counts, so those layouts
 * still lose Alt+/, Alt+. and the queue's tab keys in the terminal: #250.
 */
export const typesSymbol = (e, alone) => /^[!-/:-@[-`{-~]$/.test(e.key) && e.key !== alone;

/** The name a keydown event binds under: its modifiers, then its physical key. */
export const keyName = (e) => [
  e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', e.code,
].filter(Boolean).join('+');

/**
 * Install the page's shortcuts: `{ 'Alt+KeyW': () => ... }`. A bound key that
 * is not being typed runs its handler and goes no further, so the browser does
 * not also act on it. A binding written `{ fn, terminal }` fires from `term`,
 * the agent's xterm, as well, whenever `terminal()` says it has something to
 * do. When it says no, the key goes to the agent as if it were not bound, so
 * the agent loses the key only while the shortcut would actually do something.
 */
export function bindKeys(map, term) {
  const fnOf = (binding) => (typeof binding === 'function' ? binding : binding?.fn);
  document.addEventListener('keydown', (e) => {
    const binding = map[keyName(e)];
    const fn = fnOf(binding);
    if (!fn || isTyping(e.target) || (!binding.modal && document.querySelector('dialog:modal'))) return;
    e.preventDefault();
    if (!e.repeat) fn(e);
  });
  // Alt alone, and not AltGr, which arrives with Ctrl on Windows: capturing,
  // on the window, so a press in the terminal is seen before xterm's own
  // listener. Only once Alt has been held HINT_MS with no other key: a Mac
  // types with Option, and Option+letter, or a shortcut pressed by someone
  // who knows it, comes well inside that, so the badges do not flash on every
  // one. One fixed delay, set by feel (HINT_MS says what to try next). Once
  // they are up they stay while Alt is held, through Alt+[ and the like. A
  // keyup of Alt, any key without Alt, or the window losing focus (Alt+Tab
  // away, whose keyup never comes back) puts them away.
  //
  // A badge is a data-hint on the control, so a control a render replaces
  // loses it: Alt+[ redraws the queue's tabs, and so does a push from the
  // server. While the badges are up, an observer stamps them again after
  // every change to the page. A repeat of the held Alt would not do: a Mac
  // never repeats Option, and elsewhere the repeat moves to the key pressed
  // after it. The observer watches childList only, so stamping, an attribute
  // change, does not wake it.
  //
  // The badge is raised off the control's top-right corner (style.css), so
  // where that would leave the window it is marked to hang below the corner or
  // tuck in from the right instead. HINT_ROOM is the raise and the badge's ring
  // there; which controls lack it depends on the notices and folds, so it is
  // measured on every stamp.
  const stamp = () => {
    for (const [name, binding] of Object.entries(map)) {
      if (!binding?.at) continue;
      for (const el of document.querySelectorAll(binding.at)) {
        el.dataset.hint = keyOf(name.split('+').pop());
        const r = el.getBoundingClientRect();
        el.toggleAttribute('data-hint-below', r.top < HINT_ROOM);
        el.toggleAttribute('data-hint-inside', innerWidth - r.right < HINT_ROOM);
      }
    }
  };
  const redraws = new MutationObserver(stamp);
  const hints = (on) => {
    if (on) {
      stamp();
      redraws.observe(document.body, { childList: true, subtree: true });
    } else redraws.disconnect();
    document.documentElement.classList.toggle('alt-held', on);
  };
  let pending = null;
  const wait = () => { clearTimeout(pending); pending = null; };
  const hide = () => { wait(); hints(false); };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Alt' && !e.ctrlKey && !e.metaKey) {
      if (!document.documentElement.classList.contains('alt-held')) {
        pending ??= setTimeout(() => { pending = null; hints(true); }, HINT_MS);
      }
    } else if (!e.altKey) hide();
    else wait();
  }, true);
  // A release of Alt alone hands Firefox on Windows and Linux its menu bar,
  // and Chromium on Windows its menu button, and the focus goes with it, so
  // the next letter typed opens a browser menu instead of reaching the agent.
  // Holding Alt to read the badges ends in that release, so once they have
  // shown, the release is taken. A quick tap, short of HINT_MS, is left to
  // the browser, for a reader who reaches its menus that way.
  window.addEventListener('keyup', (e) => {
    if (e.key !== 'Alt') return;
    if (document.documentElement.classList.contains('alt-held')) e.preventDefault();
    hide();
  }, true);
  window.addEventListener('blur', hide);

  // xterm reads a key before the page does, so a terminal binding is hooked
  // into xterm. Returning false there makes xterm leave the key alone: it
  // neither types it nor stops it, so the keydown still bubbles up to the
  // listener above. That listener ignores it only because its target is
  // xterm's textarea, which isTyping counts as typing. That is what keeps one
  // press from firing twice, so isTyping must keep counting the terminal.
  //
  // On a Mac, a key whose Option typed an ASCII symbol is left to xterm too,
  // as the header says. What each key types alone is read from the layout
  // map, where the browser has one, and read again on every Alt press. The
  // map comes back asynchronously and the press is decided now, so the first
  // Alt press after a switch of input source is still judged by the old one.
  //
  // A key pressed in the middle of an IME composition is left to xterm, whose
  // composition helper runs after this hook: taken here, the mention would
  // reach the agent ahead of the text still being composed. So is every
  // keyup, which only resets xterm's own state (its cursor style, and whether
  // a keypress was handled), and which xterm skips entirely on a false.
  let layout;
  const readLayout = () => navigator.keyboard?.getLayoutMap?.().then((m) => { layout = m; }, () => {});
  if (mac) readLayout();
  term.attachCustomKeyEventHandler((e) => {
    const binding = map[keyName(e)];
    if (mac && e.altKey && e.type === 'keydown') readLayout();
    if (e.type === 'keyup' || e.isComposing || (mac && typesSymbol(e, layout?.get(e.code))) || !binding?.terminal?.()) return true;
    if (e.type === 'keydown') {
      e.preventDefault();
      if (!e.repeat) binding.fn(e);
    }
    return false;
  });
}
