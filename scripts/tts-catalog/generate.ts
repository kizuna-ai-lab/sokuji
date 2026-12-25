/**
 * Writes electron/engine/catalog/ttsGenerated.ts from audio.cpp's model specs and the hub's file sizes.
 *
 *   npx tsx scripts/tts-catalog/generate.ts --audiocpp native/build/<dir>/_deps/audiocpp-src \
 *     [--families ming3_tts,m5_tts,…] [--pin <repo>=<40-hex sha> …] [--out electron/engine/catalog/ttsGenerated.ts]
 *
 * Families default to every family in TTS_FAMILY_OVERRIDES that the native library compiles (AUDIOCPP_MODELS in
 * native/cmake/upstreams.cmake): a card appears with the build that can run it. Within a batch, cards are ordered by their default rung's
 * download size, smallest first, after the cards shipped before batch 1 (spec §8 falls back to this order for cards
 * not measured yet). A pinRevision repo's `main` is resolved to its current commit unless `--pin <repo>=<sha>` names
 * it: pass the pins of the cards already shipped so a regeneration does not move them when the hub's main has. Read-only on the hub: one tree listing per (repo, revision, directory).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TTS_FAMILY_OVERRIDES } from '../../electron/engine/catalog/ttsOverrides';
import { buildRows, mainRepos, parseGgufTable, parsePins, renderTs, resolvePins, type ModelSpec, type SizeOf } from './lib';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/** The audio.cpp families native/cmake/upstreams.cmake compiles (its AUDIOCPP_MODELS list). */
function compiledFamilies(): string[] {
  const cmake = fs.readFileSync(path.join('native', 'cmake', 'upstreams.cmake'), 'utf8');
  const m = /set\(AUDIOCPP_MODELS\s+"([^"]+)"/.exec(cmake);
  if (!m) throw new Error('native/cmake/upstreams.cmake: no AUDIOCPP_MODELS list');
  return m[1].split(';').map((f) => f.trim()).filter(Boolean);
}

async function listTree(repo: string, revision: string | null, dir: string): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  // A directory may hold spaces and parentheses (GLM-TTS's "Text to audio (TTS)"): encode each segment.
  const path = dir ? `/${dir.split('/').map(encodeURIComponent).join('/')}` : '';
  let url: string | null = `https://huggingface.co/api/models/${repo}/tree/${revision ?? 'main'}${path}?recursive=true`;
  while (url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    for (const e of (await res.json()) as Array<{ type: string; path: string; size: number; lfs?: { size: number } }>) {
      if (e.type === 'file') sizes.set(e.path, e.lfs?.size ?? e.size);
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '');
    url = next ? next[1] : null;
  }
  return sizes;
}

/** The commit a repo's main branch points at now (the hub's model-info API). */
async function mainCommit(repo: string): Promise<string> {
  const url = `https://huggingface.co/api/models/${repo}/revision/main`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const sha = ((await res.json()) as { sha?: string }).sha;
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${url}: no commit sha`);
  return sha;
}

async function main(): Promise<void> {
  const src = arg('audiocpp');
  if (!src) throw new Error('--audiocpp <audio.cpp source dir> is required');
  const out = arg('out') ?? 'electron/engine/catalog/ttsGenerated.ts';
  const families = arg('families')?.split(',').filter(Boolean) ?? compiledFamilies().filter((f) => f in TTS_FAMILY_OVERRIDES);
  const commit = execFileSync('git', ['-C', src, 'rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
  const table = parseGgufTable(fs.readFileSync(path.join(src, 'docs', 'gguf.md'), 'utf8'));

  const trees = new Map<string, Map<string, number>>();
  const pinned = parsePins(process.argv);   // explicit --pin first: mainCommit runs only for a repo with none
  const rowsByBatch = new Map<number, Array<{ row: ReturnType<typeof buildRows>[number]; bytes: number }>>();
  for (const family of families) {
    const ov = TTS_FAMILY_OVERRIDES[family];
    if (!ov) throw new Error(`${family}: no entry in TTS_FAMILY_OVERRIDES`);
    const spec = JSON.parse(fs.readFileSync(path.join(src, 'model_specs', `${family}.json`), 'utf8')) as ModelSpec;
    const pins = ov.pinRevision ? await resolvePins(mainRepos(spec, ov.cards), pinned, mainCommit) : new Map<string, string>();
    for (const [repo, sha] of pins) pinned.set(repo, sha);   // one commit per repo for the whole run
    // Sizes are looked up lazily per directory: the first file of a directory lists it.
    const pending: Array<[string, string | null, string]> = [];
    const probe: SizeOf = (repo, rev, p) => {
      const key = `${repo}@${rev ?? 'main'}:${p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''}`;
      const tree = trees.get(key);
      if (!tree) { pending.push([repo, rev, p]); return 0; }
      const bytes = tree.get(p);
      if (bytes === undefined) throw new Error(`${repo}@${rev ?? 'main'}: no file ${p}`);
      return bytes;
    };
    buildRows(spec, ov, table.get(family), probe, pins);   // first pass: learn which directories to list
    for (const [repo, rev, p] of pending) {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      const key = `${repo}@${rev ?? 'main'}:${dir}`;
      if (!trees.has(key)) trees.set(key, await listTree(repo, rev, dir));
    }
    for (const row of buildRows(spec, ov, table.get(family), probe, pins)) {
      const [, mainBytes, extras] = row.quants[row.defaultQuant];
      const batch = ov.cards.find((c) => c.id === row.id)?.batch ?? ov.batch;
      const list = rowsByBatch.get(batch) ?? [];
      list.push({ row, bytes: mainBytes + [...extras, ...(row.extraFiles ?? [])].reduce((s, [, b]) => s + b, 0) });
      rowsByBatch.set(batch, list);
    }
  }

  const rows = [...rowsByBatch.entries()].sort(([a], [b]) => a - b).flatMap(([batch, list]) =>
    list.sort((x, y) => x.bytes - y.bytes || x.row.id.localeCompare(y.row.id)).map(({ row }, i) => ({ ...row, order: 100 * batch + i })));
  fs.writeFileSync(out, renderTs(rows, commit));
  for (const r of rows) console.log(`${r.order}  ${r.id.padEnd(24)} ${r.defaultQuant.padEnd(7)} ${Object.keys(r.quants).join(',')}  ${r.repo}${r.revision ? `@${r.revision.slice(0, 8)}` : ''}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
