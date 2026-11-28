/** Prints the speech catalog as JSON for the measurement harness (native/tests/bench/tts_bench.py): one entry per card. */
import { VOICE_REQUIRED_FAMILIES, ttsModels } from '../../electron/engine/catalog';

const cards = ttsModels().map((m) => {
  const rungs = new Map<string, { quant: string; artifact: string; revision: string | null; extraFiles: ReadonlyArray<readonly [string, number]> }>();
  for (const d of m.deployments) if (!rungs.has(d.computeType)) rungs.set(d.computeType, { quant: d.computeType, artifact: d.artifact, revision: d.revision, extraFiles: d.extraFiles });
  return {
    id: m.id, family: m.family, graphFamily: m.graphFamily, languages: m.languages, clones: m.clones,
    transcriptRequired: m.transcriptRequired, voiceRequired: VOICE_REQUIRED_FAMILIES.has(m.family), namedVoices: m.namedVoices,
    sampleRate: m.sampleRate, loadLanguage: m.loadLanguage, extraFiles: m.extraFiles, defaultQuant: m.deployments[0].computeType,
    rungs: [...rungs.values()],
  };
});
process.stdout.write(`${JSON.stringify(cards)}\n`);
