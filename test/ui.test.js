// public/ui.js: the page's building blocks. Most of them build elements and
// are driven by the browser suite; what runs in Node without a page is here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { shellWord, tabDone } from '../public/ui.js';

// A count is done once it has run out, and never when there was nothing to
// count -- so a description with no checklist never claims to have finished one.
test('a count is done when all of it is, and never when it is nothing', () => {
  assert.equal(tabDone({ done: 10, total: 10 }), true);
  assert.equal(tabDone({ done: 9, total: 10 }), false);
  assert.equal(tabDone({ done: 0, total: 0 }), false);
});

// Read back by the shell itself: the command the worktree line offers to copy
// is pasted into one, and a directory can be called anything.
test('shellWord leaves a plain path alone and quotes any other for a shell', { skip: process.platform === 'win32' }, () => {
  assert.equal(shellWord('/Users/me/wt-1/my_repo.git'), '/Users/me/wt-1/my_repo.git');
  assert.equal(shellWord('/w/my repo'), "'/w/my repo'");
  for (const s of ['/w/my repo', "/w/it's; echo no", '/w/$(echo no)`echo no`', '/w/a\\b"c', '/w/~&*', '/w/two\nlines', '']) {
    assert.equal(execFileSync('sh', ['-c', `printf %s ${shellWord(s)}`], { encoding: 'utf8' }), s);
  }
});
