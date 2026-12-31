import { describe, it, expect } from 'vitest';
import { parseCode } from '../../lib/language/code';
import { reverseSupported } from '../../lib/provider/languages';
import type { AuthContext } from '../../lib/run/types';
import {
  SONIOX_DEFAULTS,
  participantVoiceFor,
  SONIOX_KEY_FIELDS,
  migrateSonioxSettings,
  sonioxCredentials,
  sonioxKeyField,
  sonioxKeyRegion,
  SONIOX_LANGUAGES,
  sonioxLanguages,
  sonioxSpeakerVoice,
  sonioxVoiceField,
} from './settings';
import { SONIOX_REGIONS } from '../../lib/soniox/regions';

const signedOut: AuthContext = { signedIn: false, getToken: async () => null };

describe('SONIOX_DEFAULTS', () => {
  it('defaults to the US region, Adrian in every region, split Both, speaker labels on, agent text on, and Soniox\'s server defaults', () => {
    expect(SONIOX_DEFAULTS).toEqual({
      region: 'us',
      voice: 'Adrian',
      voiceEu: 'Adrian',
      voiceJp: 'Adrian',
      voiceIn: 'Adrian',
      participantVoice: 'Grace',
      bothModeSharedSession: false,
      speakerLabels: true,
      agentText: true,
      endpointSensitivity: 0,
      endpointLatencyAdjustmentLevel: 0,
      endpointMaxDelayMs: 2000,
      endpointsWhileHeld: false,
      speechWaitMs: 400,
    });
  });
});

describe('migrateSonioxSettings', () => {
  it('migrates the defaults, stored as they are, into the defaults; an unknown region to US; a wrong-typed field to its default', () => {
    // A literal, not a `SonioxSettings`: an interface type has no index signature, so it would not pass as a stored record.
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS })).toEqual(SONIOX_DEFAULTS);

    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, region: 'mars' }).region).toBe('us');

    const wrongTyped = migrateSonioxSettings({
      ...SONIOX_DEFAULTS,
      endpointMaxDelayMs: 'x',
      voiceJp: 7,
      bothModeSharedSession: 'yes',
    });
    expect(wrongTyped.endpointMaxDelayMs).toBe(2000);
    expect(wrongTyped.voiceJp).toBe('Adrian');
    expect(wrongTyped.bothModeSharedSession).toBe(false);

    // An unlisted stored field is not carried into the result.
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, model: 'stt-rt-v5' })).not.toHaveProperty('model');
  });

  it('keeps a stored shared choice: only an unset or wrong-typed value takes the split default', () => {
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, bothModeSharedSession: true }).bothModeSharedSession).toBe(true);
    expect(migrateSonioxSettings({}).bothModeSharedSession).toBe(false);
  });

  it('keeps a stored speaker-labels choice: only an unset or wrong-typed value takes the default, on', () => {
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, speakerLabels: false }).speakerLabels).toBe(false);
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, speakerLabels: 'no' }).speakerLabels).toBe(true);
    expect(migrateSonioxSettings({}).speakerLabels).toBe(true);
  });

  it('keeps a stored agent text choice: only an unset or wrong-typed value takes the default, on (spec 2026-11-05 §4.4)', () => {
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, agentText: false }).agentText).toBe(false);
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, agentText: 'no' }).agentText).toBe(true);
    expect(migrateSonioxSettings({}).agentText).toBe(true);
  });

  it('keeps a stored wait and held-key choice; anything else takes the defaults, 400 ms and off', () => {
    const stored = migrateSonioxSettings({ ...SONIOX_DEFAULTS, speechWaitMs: 900, endpointsWhileHeld: true });
    expect([stored.speechWaitMs, stored.endpointsWhileHeld]).toEqual([900, true]);
    for (const bad of [{}, { speechWaitMs: '900', endpointsWhileHeld: 'yes' }]) {
      const s = migrateSonioxSettings(bad);
      expect([s.speechWaitMs, s.endpointsWhileHeld]).toEqual([400, false]);
    }
  });
});

describe('sonioxCredentials.fields', () => {
  it("shows one secret field: the region's key, with Soniox's placeholder", () => {
    expect(sonioxCredentials.fields({ ...SONIOX_DEFAULTS, region: 'jp' })).toEqual([
      { key: 'apiKeyJp', labelKey: 'setup.credentials.apiKey', secret: true, placeholderKey: 'providers.soniox.apiKeyPlaceholder' },
    ]);
    expect(sonioxCredentials.fields({ ...SONIOX_DEFAULTS, region: 'eu' })[0].key).toBe('apiKeyEu');
    expect(sonioxCredentials.fields({ ...SONIOX_DEFAULTS, region: 'nowhere' as never })[0].key).toBe('apiKey');
  });
});

describe('sonioxCredentials.keys', () => {
  it('lists all four region keys, so a region switch never waits on storage', () => {
    expect(sonioxCredentials.keys).toEqual(['apiKey', 'apiKeyEu', 'apiKeyJp', 'apiKeyIn']);
    expect(SONIOX_KEY_FIELDS).toEqual(['apiKey', 'apiKeyEu', 'apiKeyJp', 'apiKeyIn']);
  });
});

describe('sonioxCredentials.read', () => {
  it('reads the region from the field it was handed; one key serves both sockets; no client reference (ruling 7)', () => {
    expect(sonioxCredentials.read({ apiKeyEu: 'k' }, signedOut)).toEqual({ region: 'eu', stt: 'k', tts: 'k' });
    expect(sonioxCredentials.read({ apiKey: 'k' }, signedOut)).toEqual({ region: 'us', stt: 'k', tts: 'k' });
  });

  it("reads an empty key as missing, worded by the runner's own code", () => {
    const missing = sonioxCredentials.read({ apiKeyJp: '' }, signedOut);
    expect(missing).toEqual({ missing: 'Enter your Soniox API key for the JP region.' });
    expect(missing).not.toHaveProperty('code');
  });
});

describe('sonioxLanguages', () => {
  const p = { languages: sonioxLanguages };

  it('offers AUTO and the 60 languages as sources, the 60 as every source\'s targets, never AUTO, and starts auto → en', () => {
    const sources = sonioxLanguages.sources(SONIOX_DEFAULTS);
    expect(sources).toHaveLength(61);
    expect(sources[0]).toEqual({ value: 'auto' });

    const targets = sonioxLanguages.targets('ja', SONIOX_DEFAULTS);
    expect(targets).toHaveLength(60);
    expect(targets.some((l) => l.value === 'ja')).toBe(true);
    expect(targets.some((l) => l.value === 'auto')).toBe(false);

    expect(sonioxLanguages.initial?.(SONIOX_DEFAULTS)).toEqual({ source: 'auto', target: 'en' });
  });

  it('an auto source never reverses, so it refuses the participant leg (D20)', () => {
    expect(reverseSupported(p, SONIOX_DEFAULTS, { source: 'auto', target: 'en' })).toBe(false);
    expect(reverseSupported(p, SONIOX_DEFAULTS, { source: 'ja', target: 'en' })).toBe(true);
  });
});

describe('India has its own key and voice fields', () => {
  it('maps every region to its own key and voice field — India never reuses Japan', () => {
    expect(SONIOX_REGIONS.map((r) => sonioxKeyField(r))).toEqual(['apiKey', 'apiKeyEu', 'apiKeyJp', 'apiKeyIn']);
    expect(SONIOX_REGIONS.map((r) => sonioxVoiceField(r))).toEqual(['voice', 'voiceEu', 'voiceJp', 'voiceIn']);
    expect(sonioxCredentials.read({ apiKeyIn: 'k' }, signedOut)).toEqual({ region: 'in', stt: 'k', tts: 'k' });
    expect(sonioxSpeakerVoice({ ...SONIOX_DEFAULTS, region: 'in', voiceIn: 'clone-in', voiceJp: 'clone-jp' })).toBe('clone-in');
  });

  it('migration keeps voiceIn and defaults a wrong-typed one', () => {
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, voiceIn: 'clone-in' }).voiceIn).toBe('clone-in');
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, voiceIn: 7 }).voiceIn).toBe('Adrian');
  });
});

describe('sonioxKeyRegion', () => {
  it("is the region of the field that holds a key: the given region's first, none without one", () => {
    expect(sonioxKeyRegion({ apiKeyEu: 'k' }, 'us')).toBe('eu');
    expect(sonioxKeyRegion({ apiKey: 'k', apiKeyJp: 'k' }, 'jp')).toBe('jp');
    expect(sonioxKeyRegion({ apiKey: ' ' }, 'us')).toBeUndefined();
  });
});

describe('sonioxKeyField / sonioxVoiceField', () => {
  it("maps each region to its key and voice fields, US keeping the suffix-less names", () => {
    expect(sonioxKeyField('us')).toBe('apiKey');
    expect(sonioxKeyField('eu')).toBe('apiKeyEu');
    expect(sonioxKeyField('jp')).toBe('apiKeyJp');
    expect(sonioxVoiceField('us')).toBe('voice');
    expect(sonioxVoiceField('eu')).toBe('voiceEu');
    expect(sonioxVoiceField('jp')).toBe('voiceJp');
  });
});

it('offers app codes; Tagalog is fil here and tl at Soniox (unified language codes)', () => {
  const values = SONIOX_LANGUAGES.map((o) => o.value);
  for (const v of values) expect(parseCode(v), v).not.toBeNull();
  expect(values).toContain('fil');
  expect(values).not.toContain('tl');
  expect(sonioxLanguages.wire?.toWire('fil')).toBe('tl');
  expect(sonioxLanguages.wire?.fromWire('tl')).toBe('fil');
});

describe('the participant voice', () => {
  it('keeps a stored built-in voice and drops anything else to Grace', () => {
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, participantVoice: 'Kenji' }).participantVoice).toBe('Kenji');
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, participantVoice: 'a1b2-clone-uuid' }).participantVoice).toBe('Grace');
    expect(migrateSonioxSettings({ ...SONIOX_DEFAULTS, participantVoice: 7 }).participantVoice).toBe('Grace');
  });

  it("never matches the speaker's voice by default", () => {
    expect(participantVoiceFor({ participantVoice: 'Grace' }, 'Adrian')).toBe('Grace');
    expect(participantVoiceFor({ participantVoice: 'Grace' }, 'Grace')).toBe('Adrian');
    expect(participantVoiceFor({ participantVoice: 'Adrian' }, 'Adrian')).toBe('Grace');
    expect(participantVoiceFor({ participantVoice: 'Kenji' }, 'Grace')).toBe('Kenji');
  });
});
