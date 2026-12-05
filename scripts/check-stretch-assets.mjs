#!/usr/bin/env node
// Checks each build ships the stretch worker with its WASM inlined: a chunk
// named stretch.worker-*.js that carries the module's bytes. Every WASM binary
// starts with the magic \0asm; emscripten's single-file output holds the binary
// as a string literal, so the chunk has it as the escape \0asm (minified) or as
// a NUL byte followed by asm; a base64 copy would carry "AGFzbQ". A WASM
// fetched at run time is what the browser stores call remotely hosted code, and
// a build without the chunk would silently play at normal speed.
// Usage: node scripts/check-stretch-assets.mjs build extension/dist
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The WASM magic as a chunk can carry it: an escaped or raw NUL before `asm`, or base64. */
export const WASM_MAGIC = /\\0asm|\\x00asm|\\u0000asm|\0asm|AGFzbQ/;

/** Calls `visit(path)` for every file under `dir`. */
function walk(dir, visit) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, visit);
    else visit(path);
  }
}

/** The problems with the builds in `dirs`; none means each has a stretch worker chunk with the WASM inside. */
export function checkStretchAssets(dirs) {
  const problems = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) {
      problems.push(`${dir} does not exist`);
      continue;
    }
    const chunks = [];
    walk(dir, (path) => {
      if (/[\\/]stretch\.worker[^\\/]*\.m?js$/.test(path)) chunks.push(path);
    });
    if (chunks.length === 0) {
      problems.push(`${dir} has no stretch worker chunk`);
      continue;
    }
    for (const path of chunks) {
      if (!WASM_MAGIC.test(readFileSync(path, 'latin1'))) {
        problems.push(`${path} does not carry the wasm: it would be fetched at run time`);
      }
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('usage: node scripts/check-stretch-assets.mjs <build dir>...');
    process.exit(2);
  }
  const problems = checkStretchAssets(dirs);
  if (problems.length > 0) {
    console.error(`The stretch worker is wrong in the build:\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`Stretch worker with inlined wasm in ${dirs.join(', ')}`);
}
