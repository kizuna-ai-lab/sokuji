import { describe, expect, it } from 'vitest';
import { buildRows, defaultQuant, mainRepos, offeredPackages, parseGgufTable, parsePins, renderTs, resolvePins, usablePackages, type ModelSpec, type SizeOf } from './lib';
import type { TtsFamilyOverride } from '../../electron/engine/catalog/ttsOverrides';

// Trimmed copies of audio.cpp v0.9.6's model_specs (packages, recommendation, languages).
const M5: ModelSpec = {
  family: 'm5_tts',
  languages: ['zh', 'yue', 'zh-Sichuan', 'en', 'de', 'fr', 'ja', 'ko'],
  ui: { recommended_package: 'm5_tts_50m_voiceclone_f16' },
  package_defaults: { download: { repo: 'audio-cpp/audio.cpp-gguf', revision: 'main' } },
  packages: [
    { id: 'm5_tts_50m_voiceclone_f16', default: true, format: 'gguf', precision: 'f16', files: ['M5-TTS-GGUF/m5-tts-50m-voiceclone-f16.gguf'] },
    { id: 'm5_tts_50m_voiceclone_q8_0', format: 'gguf', precision: 'q8_0', files: ['M5-TTS-GGUF/m5-tts-50m-voiceclone-q8_0.gguf'] },
    { id: 'm5_tts_50m_customvoice_f16', format: 'gguf', precision: 'f16', files: ['M5-TTS-GGUF/m5-tts-50m-customvoice-f16.gguf'] },
    { id: 'm5_tts_50m_customvoice_q8_0', format: 'gguf', precision: 'q8_0', files: ['M5-TTS-GGUF/m5-tts-50m-customvoice-q8_0.gguf'] },
  ],
};
const ZONOS3: ModelSpec = {
  family: 'zonos3',
  languages: ['en', 'fr', 'de', 'es', 'it', 'pt', 'ja', 'zh', 'ko'],
  ui: { recommended_package: 'zonos3_mini_ptq' },
  package_defaults: { download: { repo: 'Zyphra/ZONOS3-Mini', revision: 'main' } },
  packages: [
    { id: 'zonos3_mini_ptq', default: true, format: 'gguf', precision: 'q4_0', files: ['gguf/backbone-ptq.gguf', 'gguf/zac-keep2.gguf', 'gguf/spk-encoder.gguf'] },
    { id: 'zonos3_mini_ptq_raw_reference', format: 'gguf', precision: 'q4_0', files: ['gguf/backbone-ptq.gguf', 'gguf/zac-keep2.gguf', 'gguf/spk-encoder.gguf', 'gguf/zac-encoder.gguf', 'gguf/ssl-teacher.gguf'] },
  ],
};
const REV = 'fcfae9027c00a6f3f872c48a841cfeb77e2b5a1c';
const LFM3: ModelSpec = {
  family: 'lfm3_audio',
  languages: ['en', 'ja'],
  ui: { recommended_package: 'lfm3_audio_2b_q8_0' },
  package_defaults: { download: { repo: 'LiquidAI/LFM3-Audio-2B-GGUF', revision: REV } },
  packages: ['q8_0', 'f16', 'bf16', 'q4_k_m', 'q4_0'].map((q) => ({
    id: `lfm3_audio_2b_${q}`, format: 'gguf', precision: q, default: q === 'q8_0',
    files: [`LFM3-Audio-2B-${q.toUpperCase()}.gguf`, `mmproj-LFM3-Audio-2B-${q.startsWith('q4') ? 'Q8_0' : q.toUpperCase()}.gguf`],
  })),
};
const SUPERTONIC_LIKE: ModelSpec = {
  family: 'supertonic',
  languages: ['en'],
  ui: { recommended_package: 'st_q8_0' },
  package_defaults: { download: { repo: 'audio-cpp/audio.cpp-gguf', revision: 'main' } },
  packages: [
    { id: 'st_q8_0', format: 'gguf', precision: 'q8_0', files: ['S/st-q8_0.gguf'] },
    { id: 'st_f16', format: 'gguf', precision: 'f16', files: ['S/st-f16.gguf'] },
    { id: 'st_f32', format: 'gguf', precision: 'f32', files: ['S/st-f32.gguf'] },
    { id: 'st_safetensors', format: 'safetensors', precision: 'f32', files: ['S/model.safetensors'] },
    { id: 'st_rk3588', format: 'gguf', precision: 'f16', files: ['S/st-rk3588.gguf'] },
  ],
};
const GGUF_MD = `
| Family | Package-spec refactor | Safetensors tested after refactor | \`orig\` GGUF tested | 16-bit GGUF tested | \`q8_0\` GGUF tested |
|---|---|---|---|---|---|
| \`supertonic\` | Done | Pass | Pass | Pass | No (Q8 blockers unresolved) |
| \`ming3_tts\` | Done | --- | Pass (BF16; TTS + clone, drift) | Pass (BF16; TTS + clone, drift) | Pass (TTS + clone) |
`;
const size: SizeOf = (_repo, _rev, path) => {
  const m = /(q8_0|f16|bf16|f32|q4_k_m|q4_0|Q8_0|F16|BF16|F32|Q4_K_M|Q4_0)/.exec(path);
  const base = { q8_0: 100, f16: 200, bf16: 200, f32: 400, q4_k_m: 60, q4_0: 55 }[(m?.[1] ?? 'q8_0').toLowerCase()] ?? 1;
  return base + (path.includes('mmproj') ? 7 : 0) + path.length;
};
const ov = (family: string, cards: TtsFamilyOverride['cards']): TtsFamilyOverride => ({ batch: 1, cards });

describe('parseGgufTable', () => {
  it('reads each family row, first row wins', () => {
    const t = parseGgufTable(GGUF_MD);
    expect(t.get('supertonic')).toEqual({ orig: 'Pass', b16: 'Pass', q8: 'No (Q8 blockers unresolved)' });
    expect(t.get('ming3_tts')?.q8).toBe('Pass (TTS + clone)');
    expect(t.has('m5_tts')).toBe(false);
  });
});

describe('packages', () => {
  it('drops safetensors, rk3588 and raw-reference packages', () => {
    expect(usablePackages(SUPERTONIC_LIKE).map((p) => p.id)).toEqual(['st_q8_0', 'st_f16', 'st_f32']);
    expect(usablePackages(ZONOS3).map((p) => p.id)).toEqual(['zonos3_mini_ptq']);
  });

  it('drops a precision audio.cpp marks No', () => {
    const t = parseGgufTable(GGUF_MD);
    expect(offeredPackages(usablePackages(SUPERTONIC_LIKE), t.get('supertonic')).map((p) => p.precision)).toEqual(['f16', 'f32']);
  });

  it('defaults to the recommended precision, else the next one up in size', () => {
    const t = parseGgufTable(GGUF_MD);
    const st = offeredPackages(usablePackages(SUPERTONIC_LIKE), t.get('supertonic'));
    expect(defaultQuant(SUPERTONIC_LIKE, st, size)).toBe('f16');
    const custom = usablePackages(M5).filter((p) => p.id.startsWith('m5_tts_50m_customvoice'));
    expect(defaultQuant(M5, custom, size)).toBe('f16');   // the family's recommended precision, on this checkpoint
  });
});

describe('buildRows', () => {
  it('m5: two cards, each with an f16/q8_0 ladder, f16 by default', () => {
    const rows = buildRows(M5, ov('m5_tts', [
      { id: 'm5-tts-voiceclone', name: 'VC', family: 'm5_tts_voiceclone', packages: /^m5_tts_50m_voiceclone_/, clones: true, sampleRate: 24000 },
      { id: 'm5-tts-customvoice', name: 'CV', family: 'm5_tts_customvoice', packages: /^m5_tts_50m_customvoice_/, clones: false, sampleRate: 24000 },
    ]), undefined, size);
    expect(rows.map((r) => r.id)).toEqual(['m5-tts-voiceclone', 'm5-tts-customvoice']);
    expect(Object.keys(rows[0].quants).sort()).toEqual(['f16', 'q8_0']);
    expect(rows[0]).toMatchObject({ repo: 'audio-cpp/audio.cpp-gguf', revision: null, dir: 'M5-TTS-GGUF', defaultQuant: 'f16', graphFamily: 'm5_tts' });
    expect(rows[0].quants.q8_0[0]).toBe('m5-tts-50m-voiceclone-q8_0.gguf');
    expect(rows[0].languages).toEqual(['zh', 'yue', 'en', 'de', 'fr', 'ja', 'ko']);   // "zh-Sichuan" is not an app code
  });

  it('zonos3: one card, the backbone plus its two files next to it', () => {
    const [row] = buildRows(ZONOS3, ov('zonos3', [
      { id: 'zonos3-mini', name: 'Z', family: 'zonos3', packages: /^zonos3_mini_ptq$/, clones: true, sampleRate: 44100 },
    ]), undefined, size);
    expect(row.dir).toBe('gguf');
    expect(row.quants.q4_0[0]).toBe('backbone-ptq.gguf');
    expect(row.quants.q4_0[2].map(([n]) => n)).toEqual(['zac-keep2.gguf', 'spk-encoder.gguf']);
  });

  it('lfm3: five rungs at the pinned revision, each with its own mmproj', () => {
    const [row] = buildRows(LFM3, ov('lfm3_audio', [
      { id: 'lfm3-audio-2b', name: 'L', family: 'lfm3_audio', packages: /^lfm3_audio_2b_/, clones: false, sampleRate: 24000 },
    ]), undefined, size);
    expect(row.revision).toBe(REV);
    expect(row.defaultQuant).toBe('q8_0');
    expect(Object.keys(row.quants).sort()).toEqual(['bf16', 'f16', 'q4_0', 'q4_k_m', 'q8_0']);
    expect(row.quants.q4_k_m[2][0][0]).toBe('mmproj-LFM3-Audio-2B-Q8_0.gguf');
    expect(row.quants.f16[2][0][0]).toBe('mmproj-LFM3-Audio-2B-F16.gguf');
  });

  it('drops a language with its reason, and a card may replace the list', () => {
    const [row] = buildRows(LFM3, ov('lfm3_audio', [
      { id: 'x', name: 'L', family: 'lfm3_audio', packages: /^lfm3_audio_2b_/, clones: false, sampleRate: 24000, dropLanguages: { ja: 'loopback 41% error' } },
    ]), undefined, size);
    expect(row.languages).toEqual(['en']);
    const [row2] = buildRows(LFM3, ov('lfm3_audio', [
      { id: 'y', name: 'L', family: 'lfm3_audio', packages: /^lfm3_audio_2b_/, clones: false, sampleRate: 24000, languages: ['de'] },
    ]), undefined, size);
    expect(row2.languages).toEqual(['de']);
  });

  it('a card that matches no package is an error, not a silent gap', () => {
    expect(() => buildRows(M5, ov('m5_tts', [
      { id: 'nope', name: 'N', family: 'm5_tts', packages: /^nothing_/, clones: false, sampleRate: 24000 },
    ]), undefined, size)).toThrow(/nope/);
  });
});

describe('renderTs', () => {
  it('writes a data module the catalog can import', () => {
    const rows = buildRows(ZONOS3, ov('zonos3', [
      { id: 'zonos3-mini', name: 'Z', family: 'zonos3', packages: /^zonos3_mini_ptq$/, clones: true, sampleRate: 44100 },
    ]), undefined, size).map((r) => ({ ...r, order: 101 }));
    const ts = renderTs(rows, '04a37f2e');
    expect(ts).toContain('export const TTS_GENERATED_ROWS: readonly GeneratedTtsRow[] = [');
    expect(ts).toContain("id: 'zonos3-mini'");
    expect(ts).toContain('GENERATED');
  });
});

describe('batch-2 generator features', () => {
  const MIO: ModelSpec = {
    family: 'miotts',
    languages: ['en', 'ja'],
    ui: { recommended_package: 'miotts_1_7b_q8_0' },
    package_defaults: { download: { repo: 'audio-cpp/audio.cpp-gguf', revision: 'main' } },
    packages: [{ id: 'miotts_1_7b_q8_0', format: 'gguf', precision: 'q8_0', default: true, files: ['MioTTS-1.7B-GGUF/miotts-1.7b-q8_0.gguf'] }],
  };
  const CODEC = 'MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf';
  const ov: TtsFamilyOverride = {
    batch: 2, pinRevision: true,
    cards: [{ id: 'miotts-1.7b', name: 'MioTTS 1.7B', family: 'miotts', packages: /^miotts_1_7b_/, clones: true, sampleRate: 44100, companions: [CODEC] }],
  };
  const sized: SizeOf = (repo, rev, path) => (rev === 'abc123' && path === CODEC ? 299068928 : 100);

  it("pins a family's main revision to the commit it resolves to", () => {
    const [row] = buildRows(MIO, ov, undefined, sized, new Map([['audio-cpp/audio.cpp-gguf', 'abc123']]));
    expect(row.revision).toBe('abc123');
  });

  it("a card's own pin wins over the run's, and its repo then needs no commit resolved", () => {
    const own: TtsFamilyOverride = { ...ov, cards: [{ ...ov.cards[0], companions: undefined, pin: 'def456' }] };
    const [row] = buildRows(MIO, own, undefined, sized, new Map([['audio-cpp/audio.cpp-gguf', 'abc123']]));
    expect(row.revision).toBe('def456');
    expect(buildRows(MIO, own, undefined, sized)[0].revision).toBe('def456');
    expect(mainRepos(MIO, own.cards)).toEqual([]);
    expect(mainRepos(MIO, ov.cards)).toEqual(['audio-cpp/audio.cpp-gguf']);
  });

  it('refuses to pin without the commit', () => {
    expect(() => buildRows(MIO, ov, undefined, sized)).toThrow(/audio-cpp\/audio.cpp-gguf/);
  });

  it("a card's companion files come from the repo root, sized at the card's revision", () => {
    const [row] = buildRows(MIO, ov, undefined, sized, new Map([['audio-cpp/audio.cpp-gguf', 'abc123']]));
    expect(row.extraFiles).toEqual([[`/${CODEC}`, 299068928]]);
    expect(renderTs([{ ...row, order: 200 }], 'x')).toContain(`extraFiles: [['/${CODEC}', 299068928]],`);
  });

  it('a family without pinRevision keeps main as null, and a card without companions has none', () => {
    const [row] = buildRows(M5, { batch: 1, cards: [{ id: 'm5', name: 'M5', family: 'm5_tts_voiceclone', packages: /voiceclone/, clones: true, sampleRate: 24000 }] }, undefined, size);
    expect(row.revision).toBeNull();
    expect(row.extraFiles ?? []).toEqual([]);
    expect(renderTs([{ ...row, order: 100 }], 'x')).not.toContain('extraFiles');
  });
});

describe('batch-3 generator features', () => {
  const REPO = 'audio-cpp/audio.cpp-gguf';
  const SHA = '260c7cdefe0c7508190235869deae079782dd5e4';
  const POCKET: ModelSpec = {
    family: 'pocket_tts_small',
    languages: ['en'],
    ui: { recommended_package: 'pocket_tts_small_english_18m_refl_f32' },
    package_defaults: { download: { repo: REPO, revision: 'main' } },
    packages: [{
      id: 'pocket_tts_small_english_18m_refl_f32', format: 'gguf', precision: 'f32', default: true,
      files: ['PocketTTS-Small-GGUF/english-18m-refl/english-18m-refl-f32.gguf', 'PocketTTS-Small-GGUF/english-18m-refl/embeddings/alba.safetensors'],
    }],
  };
  const pocketSize: SizeOf = (_r, _v, p) => (p.endsWith('.gguf') ? 111809536 : p.endsWith('alba.safetensors') ? 4163992 : 1);
  const pov: TtsFamilyOverride = {
    batch: 3, pinRevision: true,
    cards: [{ id: 'pocket-tts-small', name: 'P', family: 'pocket_tts_small', packages: /^pocket_tts_small_english_18m_refl_f32$/, clones: true, sampleRate: 24000 }],
  };

  it('a file below the GGUF folder is a rung file named by its path under it', () => {
    const [row] = buildRows(POCKET, pov, undefined, pocketSize, new Map([[REPO, SHA]]));
    expect(row.dir).toBe('PocketTTS-Small-GGUF/english-18m-refl');
    expect(row.quants.f32).toEqual(['english-18m-refl-f32.gguf', 111809536, [['embeddings/alba.safetensors', 4163992]]]);
  });

  const SANO: ModelSpec = {
    family: 'sanotts',
    languages: ['en', 'de'],
    ui: { recommended_package: 'sanotts_heart_nano_orig' },
    package_defaults: { download: { repo: 'ampixa/sanoTTS', revision: 'main' } },
    packages: [
      { id: 'sanotts_heart_nano_orig', format: 'gguf', precision: 'orig', default: true, files: ['gguf/heart-nano-f32.gguf', 'gguf/config.json'] },
      { id: 'sanotts_de_orig', format: 'gguf', precision: 'orig', files: ['gguf/de/de-f32.gguf', 'gguf/de/config.json'] },
    ],
  };
  const sanoSize: SizeOf = (_r, _v, p) => ({ 'gguf/heart-nano-f32.gguf': 1197376, 'gguf/config.json': 489, 'gguf/de/de-f32.gguf': 5000, 'gguf/de/config.json': 600 })[p] ?? 0;

  it('sanoTTS: each voice carries the config.json beside its GGUF, in gguf/ or gguf/<lang>/', () => {
    const rows = buildRows(SANO, { batch: 3, pinRevision: true, cards: [
      { id: 'sanotts-heart-nano', name: 'H', family: 'sanotts', packages: /^sanotts_heart_nano_orig$/, clones: false, sampleRate: 24000 },
      { id: 'sanotts-de', name: 'D', family: 'sanotts', packages: /^sanotts_de_orig$/, clones: false, sampleRate: 22050 },
    ] }, undefined, sanoSize, new Map([['ampixa/sanoTTS', '72ad9e997d03724e100aa0ca86200cd67ab5e8f2']]));
    expect(rows.map((r) => r.dir)).toEqual(['gguf', 'gguf/de']);
    expect(rows[0].quants.orig[2]).toEqual([['config.json', 489]]);
    expect(rows[1].quants.orig).toEqual(['de-f32.gguf', 5000, [['config.json', 600]]]);
  });

  it('a package file in a sibling folder still throws', () => {
    const bad: ModelSpec = { ...POCKET, packages: [{ ...POCKET.packages[0], files: ['A/x-f32.gguf', 'B/embeddings/alba.safetensors'] }] };
    expect(() => buildRows(bad, pov, undefined, pocketSize, new Map([[REPO, SHA]]))).toThrow(/spreads its files over directories/);
    const bad2: ModelSpec = { ...POCKET, packages: [{ ...POCKET.packages[0], files: ['A/x-f32.gguf', 'A2/alba.safetensors'] }] };
    expect(() => buildRows(bad2, pov, undefined, pocketSize, new Map([[REPO, SHA]]))).toThrow(/spreads its files over directories/);
  });

  it('parsePins reads every --pin and refuses a malformed one', () => {
    const sha2 = '72ad9e997d03724e100aa0ca86200cd67ab5e8f2';
    const pins = parsePins(['--audiocpp', 'x', '--pin', `a/b=${SHA}`, '--pin', `c/d=${sha2}`]);
    expect(pins.get('a/b')).toBe(SHA);
    expect(pins.get('c/d')).toBe(sha2);
    expect(pins.size).toBe(2);
    expect(() => parsePins(['--pin', 'a/b=main'])).toThrow(/--pin/);
    expect(() => parsePins(['--pin', SHA])).toThrow(/--pin/);
    expect(() => parsePins(['--pin'])).toThrow(/--pin/);
  });

  it('resolvePins looks a revision up only for a repo with no explicit --pin, and buildRows takes the pin', async () => {
    const other = 'b'.repeat(40);
    const asked: string[] = [];
    const lookup = async (repo: string) => { asked.push(repo); return other; };
    const pins = await resolvePins([REPO, 'someone/else'], parsePins(['--pin', `${REPO}=${SHA}`]), lookup);
    expect([...pins]).toEqual([[REPO, SHA], ['someone/else', other]]);
    expect(asked).toEqual(['someone/else']);
    const [row] = buildRows(POCKET, pov, undefined, pocketSize, pins);
    expect(row.revision).toBe(SHA);
  });
});
