import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../../providers/registry';
import { keyRef, placeOf } from '../keys/types';
import { isPresetKey, OTHER_PAGE_FIELDS, PRESET_EXCLUDED_KEYS, PRESET_EXCLUDED_PREFIXES } from './keys';

// 1. Every provider field is classified. A field added to a provider fails here until it is put in the provider's
//    list below (it is drawn on the two pages) or in OTHER_PAGE_FIELDS (it is drawn elsewhere).
const INCLUDED: Record<string, readonly string[]> = {
  kizunaai_soniox: ['region', 'voice', 'voiceEu', 'voiceJp', 'voiceIn', 'participantVoice', 'bothModeSharedSession', 'speakerLabels', 'agentText', 'endpointSensitivity', 'endpointLatencyAdjustmentLevel', 'endpointMaxDelayMs', 'endpointsWhileHeld', 'speechWaitMs'],
  kizunaai_qwen: ['voice', 'participantVoice', 'pauseMs', 'region', 'screenContext', 'speakerLabels'],
  local_native: ['selections', 'speakerLabelsOther', 'speakerLabelsMine', 'useTemplateMode', 'systemPrompt', 'participantSystemPrompt'],
  local_inference: ['selections', 'voices', 'useTemplateMode', 'systemPrompt', 'participantSystemPrompt'],
  bing: [],
  edge: ['voices'],
  gemini: ['useTemplateMode', 'systemInstructions', 'participantSystemInstructions', 'model', 'voice', 'participantVoice', 'temperature', 'maxTokens', 'vadStartSensitivity', 'vadEndSensitivity', 'vadSilenceDurationMs', 'vadPrefixPaddingMs'],
  volcengine_ast2: ['hotWordTableId', 'replacementTableId', 'glossaryTableId', 'voices', 'authMode'],
  openai: ['useTemplateMode', 'systemInstructions', 'participantSystemInstructions', 'model', 'voice', 'participantVoice', 'turnDetectionMode', 'threshold', 'prefixPadding', 'silenceDuration', 'semanticEagerness', 'maxTokens', 'transcriptModel', 'noiseReduction', 'reasoningEffort'],
  openai_translate: ['noiseReduction'],
  openai_live: ['useTemplateMode', 'systemInstructions', 'participantSystemInstructions', 'voice', 'participantVoice'],
  soniox: ['region', 'voice', 'voiceEu', 'voiceJp', 'voiceIn', 'participantVoice', 'bothModeSharedSession', 'speakerLabels', 'agentText', 'endpointSensitivity', 'endpointLatencyAdjustmentLevel', 'endpointMaxDelayMs', 'endpointsWhileHeld', 'speechWaitMs'],
  qwen_livetranslate: ['voice', 'participantVoice', 'pauseMs', 'region', 'screenContext', 'speakerLabels'],
  palabraai: ['authMode', 'voiceId', 'participantVoiceId', 'segmentConfirmationSilenceThreshold', 'sentenceSplitterEnabled', 'translatePartialTranscriptions', 'desiredQueueLevelMs', 'maxQueueLevelMs', 'voiceName', 'participantVoiceName'],
  moss: ['model', 'voices'],
  openai_text: ['translationModel', 'translationReasoning', 'notesModel', 'notesReasoning', 'optimizeModel', 'optimizeReasoning'],
  gemini_transcribe: ['model'],
  gemini_text: ['translationModel', 'translationReasoning', 'notesModel', 'notesReasoning', 'optimizeModel', 'optimizeReasoning'],
  openai_compatible: ['translationModel', 'translationReasoning', 'notesModel', 'notesReasoning', 'optimizeModel', 'optimizeReasoning'],
  fake: ['script', 'participantScript', 'requireKey', 'checkFails', 'buildRefused', 'startThrows', 'startDelayMs', 'failAfterMs'],
  fake_leased: ['script', 'participantScript', 'requireKey', 'checkFails', 'buildRefused', 'startThrows', 'startDelayMs', 'failAfterMs', 'prepareFallback', 'leaseEndsAfterMs', 'sharedBoth', 'acquireRefused', 'minimumBalanceMicroUsd'],
  fake_voice: [],
  fake_transcriber: ['script'],
  fake_translator: ['delayMs', 'failOn', 'dieOn'],
};

describe('provider fields', () => {
  it.each(PROVIDERS.map((p) => [p.id, p] as const))('classifies every field of %s', (id, p) => {
    const fields = Object.keys(p.settings.defaults as object).sort();
    expect([...(INCLUDED[id] ?? []), ...(OTHER_PAGE_FIELDS[id] ?? [])].sort()).toEqual(fields);
  });

  it('lists every provider', () => {
    for (const p of PROVIDERS) expect(INCLUDED).toHaveProperty(p.id);
  });

  it('names only real fields in OTHER_PAGE_FIELDS', () => {
    for (const [id, fields] of Object.entries(OTHER_PAGE_FIELDS)) {
      const p = PROVIDERS.find((x) => x.id === id);
      expect(p, id).toBeDefined();
      for (const f of fields) expect(Object.keys(p!.settings.defaults as object), `${id}.${f}`).toContain(f);
    }
  });
});

// 2. Every storage key the app's code names is classified.
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === 'locales' || name === '__tests__') continue;
      walk(path, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

/** The quoted storage-key literals in files that read or write settings; the look-behind drops translation keys such as t('settings.failedToSaveSetting'). */
function storageKeyLiterals(): string[] {
  const found = new Set<string>();
  const pattern = /(?<!\bt\(\s*)['"]((?:audio|settings|soniox)\.[A-Za-z][\w.]*)['"]/g;
  for (const file of walk(join(process.cwd(), 'src'))) {
    const text = readFileSync(file, 'utf8');
    if (!/getSetting|setSetting|persistSetting/.test(text)) continue;
    for (const m of text.matchAll(pattern)) found.add(m[1]);
  }
  return [...found].sort();
}

/** `settings.<a provider's key, or where its credentials are stored>.<one of its credential keys>`. */
function isCredentialKey(key: string): boolean {
  return PROVIDERS.some((p) => {
    const places = [p.settings.key, p.credentials.storedAt?.key, ...(p.credentials.storedAt?.fallbacks ?? [])];
    return places.some((place) => place !== undefined && p.credentials.keys.some((c) => key === `settings.${place}.${c}`));
  });
}

const excluded = (k: string) => PRESET_EXCLUDED_KEYS.has(k) || PRESET_EXCLUDED_PREFIXES.some((p) => k.startsWith(p));

describe('storage keys named in src', () => {
  it('finds keys to classify', () => {
    expect(storageKeyLiterals().length).toBeGreaterThan(50);
  });

  it('classifies every storage key named in src', () => {
    const unclassified = storageKeyLiterals().filter((k) => !isPresetKey(k) && !excluded(k) && !isCredentialKey(k));
    expect(unclassified).toEqual([]);
  });

  it('excludes nothing it also includes', () => {
    for (const k of PRESET_EXCLUDED_KEYS) expect(isPresetKey(k), k).toBe(false);
    for (const k of storageKeyLiterals().filter(isPresetKey)) expect(excluded(k), k).toBe(false);
  });

  it('holds which key a service uses, and what goes with that key', () => {
    for (const p of PROVIDERS.filter((x) => x.credentials.keys.length > 0)) {
      expect(isPresetKey(keyRef(placeOf(p))), p.id).toBe(true);
      for (const field of p.credentials.boundSettings ?? []) expect(isPresetKey(`settings.${p.settings.key}.${field}`), `${p.id}.${field}`).toBe(true);
    }
  });

  it('keeps credentials out of a preset', () => {
    for (const k of storageKeyLiterals().filter(isCredentialKey)) expect(isPresetKey(k), k).toBe(false);
  });
});
