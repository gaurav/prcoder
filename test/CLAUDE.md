# test/

`npm test` runs every `*.test.js` under this directory, at any depth. Anything
else here runs only when a test file imports it, which is how
`browser/suite.js` runs once per engine, in two halves, and never on its own. That is also why
the drivers live in `tools/` and not here: none of them should be one rename
away from running on every `npm test`, spawning a server and driving a browser
or a PTY. `docs/Verifying.md` explains why the command is a quoted glob.

In `browser/suite.js`, read a computed style of an element a render may still
replace -- a custom property such as `--level-2` included -- with `styleOf`,
not `page.$eval` or `locator.evaluate`: those find the element and run on it
in two round trips, the pane and the milestone viewer build new elements on
every render, and a render between the two reads `''` off a detached element.
It passes locally and fails in CI.

A move in the queue is followed by a read of the listing, and the page believes
what it says. So a test of one has to answer that read with the row moved, or
hold it (`holdRoute`): the fixture's own listing puts the row back, in some runs
before the assertion and in others after.

Playwright's `selectOption` does not focus the select. Where the focus is what
the test is about -- a focused select holds back a redraw -- call `focus()`
first, as a user's click would.

What a screen reader hears is an element's accessible name, which is neither
its `title` nor its text: a button or an option is named by its content, run
together across spans ("Outline2"), unless it has an `aria-label`. Check it
with `getByRole(role, { name, exact: true })`, which runs the engine's own
name computation, not by reading an attribute. Role queries skip hidden
elements, so for one hidden by design check the attribute instead.

`node:test` is a preference, not a constraint. If it ever gets in the way --
maintainability, a matcher you keep hand-rolling, watch mode, anything -- the
owner is fine with switching to a real test framework (stated 2026-09-05).

A test file that runs git has to delete git's own variables (`GIT_DIR`,
`GIT_WORK_TREE` and the rest of `GIT_*`) from its environment first, as
`git.test.js` does at the top. A git hook exports them, and git reads them
before `cwd`, so under a hook a throwaway repo's commands land in the clone the
suite was run from: on 2026-10-14 that rewrote `origin`, renamed the checked-out
branch and committed to it. To try a test under such a variable, point it at a
bare repo made in `data/`, never at this one.

A test run that has printed nothing for a minute is hung, not slow: don't
wait it out. "A run that prints nothing" in `docs/Verifying.md` says what to
check and capture before stopping it.
