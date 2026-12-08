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

## A run that prints nothing

A test run that has printed nothing for a minute is hung, not slow: a whole
`npm test` takes a minute or two, and one browser half filtered by
`--test-name-pattern` takes seconds. Don't wait it out. Open hangs are tracked
in [#230](https://github.com/gaurav/prcoder/issues/230).

First, if the run was filtered, check that the pattern matches a test in each
file it was given (`docs/Verifying.md` has which half holds which test). A
file where nothing matches passes with no tests run, rather than hanging,
because `after()` in `browser/suite.js` waits for `before()`. If such a file
hangs again, that wait has been lost, and `browser/halves.test.js` should be
failing.

Otherwise, before stopping it:

1. Keep the exact command, and list what is still alive with
   `ps -ax -o pid,ppid,etime,command | grep -E "[.]test[.]js|[c]hrome-headless-shell|[p]laywright_firefox"`.
   Each half is a `node` process whose command line ends in its file name,
   so this says which halves are stuck and whether their browsers are up.
2. Stop it by PID, not by a `pkill` pattern: another session may be running
   the suite in this clone at the same time. Kill the `node --test` runner and
   then each half it names: a half outlives its runner, and goes on holding
   its server and browser.
3. Run the same command again once, and note whether it passes.
4. Add the command, the date, the OS, `node --version`, the process list and
   the rerun's result to #230.

To see what holds a half open, run it from a file in `data/` that sets
`PRCODER_TEST_BROWSER` and `PRCODER_TEST_HALF` as the half's file does,
imports `../../test/browser/suite.js`, and prints
`process.getActiveResourcesInfo()` from an `unref()`'d timer before calling
`process.exit()`. That is how the filtered-half hang was found: a server
socket and a browser process still open after every `after()` had run.
