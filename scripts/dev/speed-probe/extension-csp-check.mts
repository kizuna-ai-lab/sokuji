/**
 * Extension check for the playback-speed stretch worker: does it start, and stretch, in an extension page under the
 * extension's own CSP (script-src 'self' 'wasm-unsafe-eval'; worker-src 'self')?
 *
 * Run (needs a display; opens a headed Chromium):
 *   (cd extension && npm install)   # vite-plugin-static-copy, which the extension build needs, is declared in
 *                                    # extension/package.json only, not in the root one
 *   npm run extension:build          # builds extension/dist
 *   npx tsx scripts/dev/speed-probe/extension-csp-check.mts [path/to/extension/dist]
 *
 * It loads the unpacked extension, opens chrome-extension://<id>/fullpage.html, starts the built stretch worker as a
 * module Worker, pushes ten 1 s tone clips (6 s of queued speech ahead), flushes, and prints the samples in and out,
 * rateMax, and whether the worker fell back (an error, or `unavailable`). Exit code 0 when it stretched, 1 otherwise.
 * Set CHROMIUM=/path/to/chrome to use another Chromium than the one Playwright expects (branded Chrome 137+ ignores
 * --load-extension). Observed: 240000 samples in, 212206 out, rateMax 1.26, 10 clips back, entries 1, no fallback.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const dist = path.resolve(process.argv[2] ?? 'extension/dist');
const worker = fs.readdirSync(path.join(dist, 'assets')).find((f) => /^stretch\.worker-.*\.js$/.test(f));
if (!worker) throw new Error(`no assets/stretch.worker-*.js in ${dist}: build the extension first`);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-ext-'));
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: process.env.CHROMIUM || undefined, // a Chromium build that Playwright's own version does not know
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
let ok = false;
try {
  let sw = context.serviceWorkers()[0];
  sw ??= await context.waitForEvent('serviceworker', { timeout: 30_000 });
  const id = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/fullpage.html`);
  // Evaluated as a source string: the runner's transpiler must not inject helpers into the page function.
  const source = `(async (url) => {
    const RATE = 24_000;
    const clips = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1, hint: 1, engine: 1, cap: 1.5,
      samples: Float32Array.from({ length: RATE }, (_, n) => 0.3 * Math.sin((2 * Math.PI * 220 * n) / RATE)),
    }));
    const inSamples = clips.reduce((n, c) => n + c.samples.length, 0);
    const w = new Worker(url, { type: 'module' });
    const call = (msg) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 20_000);
        const on = (e) => { clearTimeout(timer); w.removeEventListener('message', on); resolve(e.data); };
        w.addEventListener('message', on);
        w.addEventListener('error', () => reject(new Error('worker error')), { once: true });
        w.postMessage(msg, msg.clips?.map((c) => c.samples.buffer) ?? []);
      });
    try {
      const out = [];
      const pushed = await call({ id: 1, voice: 'speaker', type: 'push', clips, aheadS: 6, atS: 0 });
      if (!('reply' in pushed)) return { error: pushed.error, unavailable: !!pushed.unavailable };
      out.push(...pushed.reply.clips);
      const flushed = await call({ id: 2, voice: 'speaker', type: 'flush', atS: 10 });
      if (!('reply' in flushed)) return { error: flushed.error, unavailable: !!flushed.unavailable };
      out.push(...flushed.reply.clips);
      return {
        clips: out.length, inSamples, outSamples: out.reduce((n, c) => n + c.samples.length, 0),
        rateMax: Math.max(...out.map((c) => c.rateMax)), entries: flushed.reply.entries,
      };
    } catch (e) {
      return { error: String(e), unavailable: true };
    } finally {
      w.terminate();
    }
})`;
  const result = await page.evaluate(`(${source})(${JSON.stringify(`chrome-extension://${id}/assets/${worker}`)})`) as Record<string, any>;
  console.log(`extension ${id}, worker assets/${worker}`);
  console.log(JSON.stringify(result));
  ok = !('error' in result) && result.rateMax > 1 && result.outSamples < result.inSamples;
  console.log(ok ? 'OK: the worker started and stretched under the extension CSP' : 'FAILED: fell back or did not stretch');
} finally {
  await context.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
