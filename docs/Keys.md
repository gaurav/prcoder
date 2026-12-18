# Keys

Every Alt key a shortcut could use, and what already holds it. The page's shortcuts are listed for
the reader in [Panes.md](Panes.md); the comment above the `bindKeys` table in `public/app.js` argues
why each one is the key it is. This page is the map to read before choosing one more. A key is
named by where it sits on a US keyboard, since a binding is the physical key (`e.code`), not what
it types.

A shortcut fires from the coding agent's terminal too, while it has something to do, and then the
agent does not get the key. So a key costs whatever else would have had it:

- **Claude Code** binds it in its prompt, and loses it while the shortcut fires.
- **A browser** binds it on Linux and Windows. A keydown's `preventDefault` is expected to keep
  Firefox's menus shut (#127 and #128 are where to confirm that), but not a browser's own
  accelerators, such as tab switching or the address bar.
- **A Mac** types a character with Option and it, which the prompt then cannot be given. A *dead
  key* is worse: it starts an accent that waits for the next letter, and a `preventDefault` on the
  keydown may not clear it, so the next letter typed anywhere comes out accented. No test can
  catch that, since a browser driven by Playwright gets its keys below the Mac's input method;
  `test/keys.test.js` instead refuses a binding on a dead key at all.

The Mac column is a US keyboard's. Other layouts are noted where the loss is a character a
language or a prompt needs: Option+L types @ on a German Mac, Option+3 types # on a UK one, and
the Polish Pro layout types its own letters with Option (ą ć ł ś ź ż and others). Where what a
Mac types is an ASCII symbol, the shortcut gives it up in the terminal: `bindKeys` leaves such a
press to the agent, so on an Italian or Spanish Mac, which types [ and ] with Option and the two
keys right of P, Alt+[ and Alt+] type brackets there and switch the queue's tab only from the rest
of the page. A symbol the key types without Option too (/ on a Greek Mac) stays the shortcut's,
but only in Chromium, the one browser that says what a key types alone (#250). A non-ASCII character is still taken, so it is still a cost to weigh, and so is an
ASCII letter or digit, which many non-Latin Macs type with Option (`typesSymbol` in
`public/keys.js` says why). `swift tools/option-layer.swift` prints, for every layout the Mac has,
what each key types with and without Option.

The dead-key rule is a US Mac's, because no key escapes it everywhere: every key prcoder binds is a
dead key with Option on some layout macOS ships, from Alt+/ on Croatian alone to Alt+J on 32
layouts, and Alt+[ and Alt+= on a German Mac. On those layouts the accent risk above is a cost
already accepted. Weigh it when choosing between keys, by counting the `DEAD` lines the script
prints for each.

Claude Code's column was read from 2.1.341's default key bindings (`/keybindings`, or
[the docs](https://code.claude.com/docs/en/keybindings)), plus the word-editing keys its prompt
has had all along, which that list leaves out.

`test/keys.test.js` reads this table: every key the `bindKeys` table binds has to have its row
here with the prcoder column filled in, no other row may, and none of them may be a dead key or a
digit. A key bound in both prcoder and Claude Code fails it too, unless the test lists it as a
cost already accepted.

| Key   | prcoder                         | Claude Code                    | Browsers, Linux and Windows       | Option+key, US Mac |
|-------|---------------------------------|--------------------------------|-----------------------------------|--------------------|
| Alt+A |                                 |                                |                                   | å                  |
| Alt+B |                                 | word back                      | Firefox's Bookmarks menu          | ∫                  |
| Alt+C |                                 |                                |                                   | ç                  |
| Alt+D |                                 | delete the next word           | the address bar                   | ∂                  |
| Alt+E |                                 |                                | Firefox's Edit menu, Chrome's menu | dead key: ´       |
| Alt+F |                                 | word forward                   | Firefox's File menu, Chrome's menu | ƒ                 |
| Alt+G | go to the coding agent          |                                |                                   | ©                  |
| Alt+H | the History column              |                                | Firefox's Help menu               | ˙                  |
| Alt+I |                                 |                                |                                   | dead key: ˆ        |
| Alt+J | next file                       |                                |                                   | ∆                  |
| Alt+K | previous file                   |                                |                                   | ˚                  |
| Alt+L |                                 |                                |                                   | ¬ (German Mac: @)  |
| Alt+M | mention the open file           |                                |                                   | µ                  |
| Alt+N |                                 |                                |                                   | dead key: ˜        |
| Alt+O |                                 | fast mode                      |                                   | ø                  |
| Alt+P |                                 | model picker                   |                                   | π                  |
| Alt+Q |                                 |                                |                                   | œ                  |
| Alt+R | type the pull request's URL     |                                |                                   | ®                  |
| Alt+S |                                 |                                | Firefox's History menu            | ß                  |
| Alt+T |                                 | thinking on and off            | Firefox's Tools menu              | †                  |
| Alt+U |                                 |                                |                                   | dead key: ¨        |
| Alt+V | tick *viewed*                   | paste an image (Windows)       | Firefox's View menu               | √                  |
| Alt+W | wrap the diff                   | workflow keyword on and off    |                                   | ∑                  |
| Alt+X | tick and open the next file     |                                |                                   | ≈                  |
| Alt+Y |                                 | cycle what Ctrl+Y pastes       |                                   | ¥                  |
| Alt+Z |                                 |                                |                                   | Ω                  |
| Alt+1 |                                 |                                | switch to tab 1, and so on to 9   | ¡                  |
| Alt+2 |                                 |                                |                                   | ™                  |
| Alt+3 |                                 |                                |                                   | £ (UK Mac: #)      |
| Alt+4 |                                 |                                |                                   | ¢                  |
| Alt+5 |                                 |                                |                                   | ∞                  |
| Alt+6 |                                 |                                |                                   | §                  |
| Alt+7 |                                 |                                |                                   | ¶                  |
| Alt+8 |                                 |                                |                                   | •                  |
| Alt+9 |                                 |                                |                                   | ª                  |
| Alt+0 |                                 |                                |                                   | º                  |
| Alt+` |                                 |                                | GNOME: the app's next window      | dead key: `        |
| Alt+- |                                 |                                |                                   | –                  |
| Alt+= | go to the open diff             |                                |                                   | ≠                  |
| Alt+[ | the queue's Local tab           |                                |                                   | “                  |
| Alt+] | the queue's PRs tab             |                                |                                   | ‘                  |
| Alt+\ | the queue's Issues tab          |                                |                                   | «                  |
| Alt+; |                                 |                                |                                   | …                  |
| Alt+' |                                 |                                |                                   | æ                  |
| Alt+, |                                 |                                |                                   | ≤                  |
| Alt+. | the pull request switcher       |                                |                                   | ≥                  |
| Alt+/ | this list of shortcuts          |                                |                                   | ÷                  |
| Alt+↩ |                                 | a new line                     |                                   |                    |
| Alt+↑ |                                 | the /diff panel's file list    | opens a focused `<select>` (Firefox) |                 |
| Alt+↓ |                                 | the /diff panel's file list    | opens a focused `<select>` (Firefox) |                 |
| Alt+← |                                 |                                | back                              |                    |
| Alt+→ |                                 |                                | forward                           |                    |

Alt+V and Alt+W are the two keys prcoder shares with Claude Code. Alt+V takes the image paste
only while a file is open, and only on Windows. Alt+W takes the workflow-keyword toggle while a
file is open and the diff is unfolded; Claude Code bound it after prcoder chose W, and #242 is where to decide whether it stays shared.
