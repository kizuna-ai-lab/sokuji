#!/usr/bin/env node
// Checks a build ships Mecari's wasm, and only that: exactly one
// sokuji_mecari*.wasm per build, of the committed file's size, and neither the
// readings model (the app downloads it on first use of Japanese readings: it is
// data, which browser stores allow fetched) nor a script chunk large enough to
// carry it inlined. A wasm fetched at run time is what the stores call remotely
// hosted code, so the wasm has to be here.
// Usage: node scripts/check-reading-assets.mjs build extension/dist
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** src/lib/reading/ja/vendor/mecari/sokuji_mecari.wasm. readingModel.test.ts checks it against the file. */
export const MECARI_WASM_BYTES = 3_794_257;
/** The inflated model. readingModel.test.ts checks it against src/lib/reading/ja/readingModel.ts. */
export const READING_MODEL_BYTES = 17_265_192;
/**
 * The model as gzip is 15.4 MB, and as base64 in a chunk would be 20 MB or more;
 * the largest chunk the builds have today (the Electron main chunk) is 1.6 MB.
 */
const INLINED_JS_BYTES = 8_000_000;

/** Calls `visit(path, size)` for every file under `dir`. */
function walk(dir, visit) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path, visit);
    else visit(path, st.size);
  }
}

/** The problems with the builds in `dirs`; none means each ships the wasm and not the model. */
export function checkReadingAssets(dirs) {
  const problems = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) {
      problems.push(`${dir} does not exist`);
      continue;
    }
    const wasms = [];
    walk(dir, (path, size) => {
      const name = basename(path);
      if (/^sokuji_mecari.*\.wasm$/.test(name)) {
        if (size === MECARI_WASM_BYTES) wasms.push(path);
        else problems.push(`${path} (${size} bytes) is not the committed Mecari wasm (${MECARI_WASM_BYTES} bytes)`);
      } else if (/^mecari_.*\.bin(\.gz|\.xz)?$/.test(name) || size === READING_MODEL_BYTES) {
        problems.push(`${path} (${size} bytes) is the readings model, which the app downloads`);
      } else if (/\.m?js$/.test(name) && size > INLINED_JS_BYTES) {
        problems.push(`${path} (${size} bytes) is large enough to carry the readings model inlined`);
      }
    });
    if (wasms.length === 0) problems.push(`${dir} has no Mecari wasm: the app would fetch it at run time`);
    else if (wasms.length > 1) problems.push(`${dir} has ${wasms.length} Mecari wasms: ${wasms.join(', ')}`);
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('usage: node scripts/check-reading-assets.mjs <build dir>...');
    process.exit(2);
  }
  const problems = checkReadingAssets(dirs);
  if (problems.length > 0) {
    console.error(`The Japanese readings assets are wrong in the build:\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`Mecari wasm in, readings model out of ${dirs.join(', ')}`);
}
