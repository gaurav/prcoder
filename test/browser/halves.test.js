// suite.js's guard on PRCODER_TEST_HALF: a value that is neither half would
// register no tests, and the file that set it would pass. Run in a child, since
// the guard throws at import, before any test exists to fail. No engine, so
// that without the guard the child skips its browser and exits 0 at once:
// with a real one it launches a browser that holds the child's pipes open, and
// spawnSync waits on it past its own timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const suite = fileURLToPath(new URL('./suite.js', import.meta.url));

test('a PRCODER_TEST_HALF that is neither half stops the suite at import', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(suite)})`], {
    env: { ...process.env, PRCODER_TEST_BROWSER: 'none', PRCODER_TEST_HALF: '3' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stderr, /PRCODER_TEST_HALF is "3": it has to be '1', '2' or unset/);
});

// A half whose every test the name pattern filters out has to exit. `node:test`
// runs the after hooks then without waiting for before(), so unless after()
// waits on it, before() starts the server and a browser after the teardown has
// run, and the process sits with no output until it is killed (#230). This is
// the run docs/Verifying.md describes, and the one most likely to be typed:
// a pattern naming a first-half test, given the second half's file. A real
// engine, since the bug is a browser outliving the teardown; skipped without
// one. `spawn` in its own process group, not spawnSync: on a timeout the
// whole group is killed, so a regression fails here rather than hanging too.
// Playwright starts the browser in a process group of its own, out of reach
// of that kill, but it still goes: it talks to Playwright over a pipe, and
// quits when the killed half's end closes. POSIX only: Windows has no process
// groups to kill.
test('a half with no test matching the name pattern exits', { timeout: 120_000 }, async (t) => {
  if (process.platform === 'win32') return t.skip('needs POSIX process groups');
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { /* not installed */ }
  if (!chromium || !existsSync(chromium.executablePath())) return t.skip('Chromium is not installed');
  // NODE_TEST_CONTEXT would make the child report to this runner rather than
  // run as one of its own.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const child = spawn(process.execPath, ['--test', '--test-name-pattern=no test has this name',
    fileURLToPath(new URL('./chromium-2.test.js', import.meta.url))], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 60_000);
  const [code, signal] = await once(child, 'exit');
  clearTimeout(timer);
  assert.equal(signal, null, `killed after 60 s: the half never exited\n${output}`);
  assert.equal(code, 0, output);
});
