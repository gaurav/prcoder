// Whether a browser lets a page write the clipboard after a long drag, in
// about half a minute. Re-run it after a Firefox or Playwright update.
//
//   node tools/clipboard-probe.mjs      one line per engine, hold and write
//
// Not a driver: it boots no prcoder, only a blank page on a port of its own,
// and writes the strings below to the browser's clipboard, never this
// machine's. It holds the mouse down over the page for 300ms and then for 6s,
// moving it as a drag does, and writes the clipboard two ways when the button
// comes up: in the mouseup handler itself, as the page copies an xterm
// selection, and 100ms later from a timer, as the page writes the coding
// agent's OSC 52, which arrives over the socket after the release.
//
// What it checks is what copyOrOffer in public/app.js and docs/Panes.md say:
// that a browser refuses both writes after a press held longer than its
// five-second user activation (only a press renews it, for a mouse), so a
// refusal has to be a notice with a Copy button, whose click is a new press.
// Chromium gets clipboard-write, which it grants a focused tab without
// asking; not clipboard-read, which in Chromium also lifts the need for an
// activation and made it allow all four writes in a first version of this.
// The writes run in the page's own handlers, not a page.evaluate, because a
// write from page.evaluate succeeded in Firefox on a fresh page with no
// press at all.
// On 2026-12-13, with Playwright's builds, both engines: ok at 300ms and
// NotAllowedError at 6s, for both writes.

import http from 'node:http';
import { chromium, firefox } from 'playwright';
import { firefoxEnv } from './driver.mjs';

const page = `<!doctype html><body style="margin:0"><div style="width:400px;height:200px"></div><script>
window.log = [];
const write = (how) => navigator.clipboard.writeText(how).then(() => log.push(how + ': ok'), (e) => log.push(how + ': ' + e.name));
addEventListener('mouseup', () => {
  write('in mouseup');
  setTimeout(() => write('100ms after mouseup'), 100);
});
</script>`;
const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(page); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://localhost:${server.address().port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const engine of [chromium, firefox]) {
  let browser;
  try {
    browser = await engine.launch(engine === firefox ? { env: { ...process.env, ...firefoxEnv() } } : {});
  } catch (e) {
    console.log(`${engine.name()}: did not start: ${String(e).split('\n')[0]}`);
    continue;
  }
  const ctx = await browser.newContext(engine === chromium ? { permissions: ['clipboard-write'] } : {});
  for (const hold of [300, 6000]) {
    const p = await ctx.newPage();
    await p.goto(url);
    await p.mouse.move(50, 50);
    await p.mouse.down();
    await p.mouse.move(150, 50, { steps: 5 });
    await sleep(hold);
    await p.mouse.up();
    await sleep(600);
    console.log(`${engine.name()}, held ${hold}ms: ${(await p.evaluate(() => window.log)).join('; ')}`);
    await p.close();
  }
  await browser.close();
}
server.close();
