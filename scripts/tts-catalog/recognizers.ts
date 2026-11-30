/**
 * Writes native/tests/bench/recognizers.json: per language, the recognizer the measurement harness transcribes speech
 * back with — Handy's most accurate curated model for that language (its `accurate` pick) that our ASR catalog ships,
 * at the quant Handy measured. A language Handy grades no shipped model in falls back to Whisper large-v3.
 *   npx tsx scripts/tts-catalog/recognizers.ts <lang>…   (default: every language a speech card lists)
 */
import fs from 'node:fs';
import { catalog } from '@handy-computer/models';
import { asrModels, ttsModels } from '../../electron/engine/catalog';

const key = (repo: string) => repo.split('/').slice(0, 2).join('/').toLowerCase().replace(/-gguf$/, '');
const shipped = new Set(asrModels().map((m) => key(m.deployments[0].artifact)));
const pool = catalog.curatedModels.filter((m) => shipped.has(key(m.repository)));
const whisper = pool.find((m) => /whisper-large-v3-gguf$/i.test(m.repository));

const langs = process.argv.slice(2).length > 0 ? process.argv.slice(2)
  : [...new Set(ttsModels().flatMap((m) => m.languages).filter((l) => l !== 'multi'))].sort();
const out: Record<string, { model: string; repo: string; file: string }> = {};
for (const lang of langs) {
  const pick = catalog.recommendModels(pool, [lang]).find((r) => r.roles.includes('accurate'))?.model ?? whisper;
  if (!pick) continue;
  const file = pick.files[pick.quant]?.filename;
  if (file) out[lang] = { model: pick.id, repo: pick.repository, file };
}
fs.writeFileSync('native/tests/bench/recognizers.json', `${JSON.stringify(out, null, 1)}\n`);
console.log(Object.entries(out).map(([l, r]) => `${l}:${r.model}`).join(' '));
