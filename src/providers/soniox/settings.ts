/**
 * Soniox's `S`, languages and credentials (survey §2.2–2.5). `S` is the old
 * slice (`SonioxProviderConfig.ts:13-71`) without what leaves it: the pair
 * (the one global pair `providerStore` keeps under
 * `settings.common.sourceLanguage` / `targetLanguage`), the three region keys (credentials now, same keys), and
 * `model` (only ever `stt-rt-v6`: a constant in `sttStream.ts`; its stored value
 * stays in storage, unread). Stored under `settings.soniox.*` as before.
 */
import { AUTO } from '../../lib/provider/languages';
import type { CredentialsMissing, Provider } from '../../lib/provider/types';
import type { LatencySetting } from '../../lib/run/types';
import { distinctVoice } from '../../lib/provider/voices';
import { asSonioxRegion, DEFAULT_SONIOX_REGION, SONIOX_REGIONS, type SonioxRegion } from '../../lib/soniox/regions';
import { SONIOX_DEFAULT_VOICE, SONIOX_PARTICIPANT_DEFAULT_VOICE, SONIOX_VOICES } from '../../lib/soniox/ttsCatalog';
import { SONIOX_LANGUAGES, sonioxWire } from './languages';

export { SONIOX_LANGUAGES };

export interface SonioxSettings {
  /** Which deployment: each region is a separate Soniox project with its own key. */
  region: SonioxRegion;
  /** The TTS voice per region: a cloned voice is a UUID inside one project. */
  voice: string;
  voiceEu: string;
  voiceJp: string;
  voiceIn: string;
  /** The voice that reads the other person's words to me: built-in only, one for every region (D12). */
  participantVoice: string;
  /** Both mode on one shared two_way session (true) or two sessions (false). */
  bothModeSharedSession: boolean;
  /** The other side's people numbered (Speaker 1, Speaker 2…); off, no utterance carries a person. */
  speakerLabels: boolean;
  /**
   * Use the read-aloud text to improve recognition (spec 2026-11-05 §4.4): a run that speaks asks for agent text
   * on its microphone socket and sends the text about to be read aloud. Read at Start (the builder); never in split
   * Both, where the settings view shows it off, the stored value kept.
   */
  agentText: boolean;
  /** endpoint_sensitivity, -1..1; 0 = the server default. */
  endpointSensitivity: number;
  /** endpoint_latency_adjustment_level, 0..3; 0 = the server default. */
  endpointLatencyAdjustmentLevel: number;
  /** max_endpoint_delay_ms, 500..3000; 2000 = the server default. */
  endpointMaxDelayMs: number;
  /** Under a held key (push-to-talk, push-to-translate) Soniox still ends sentences at pauses; off, the key alone does. A shared socket always detects, whatever is stored. */
  endpointsWhileHeld: boolean;
  /** How long translated text that ended no sentence waits for more words before it is read aloud, 0..2000. */
  speechWaitMs: number;
}

/**
 * The wait's default and range, ms, below the 3 s idle cut (`ttsStream.ts`). 0 hands over each piece of text as it comes:
 * a clause at a time, measured live 2027-01-03, and the voice started about 0.3 s sooner than with 400.
 */
export const SPEECH_WAIT_MS = { min: 0, max: 2000, initial: 400 } as const;

export const SONIOX_DEFAULTS: SonioxSettings = {
  region: DEFAULT_SONIOX_REGION,
  voice: SONIOX_DEFAULT_VOICE,
  voiceEu: SONIOX_DEFAULT_VOICE,
  voiceJp: SONIOX_DEFAULT_VOICE,
  voiceIn: SONIOX_DEFAULT_VOICE,
  participantVoice: SONIOX_PARTICIPANT_DEFAULT_VOICE,
  bothModeSharedSession: false,
  speakerLabels: true,
  agentText: true,
  endpointSensitivity: 0,
  endpointLatencyAdjustmentLevel: 0,
  endpointMaxDelayMs: 2000,
  endpointsWhileHeld: false,
  speechWaitMs: SPEECH_WAIT_MS.initial,
};

/** What each endpoint knob takes: its control, the config sent and the latency trial read these. */
export const ENDPOINT_SENSITIVITY_RANGE = { min: -1, max: 1, step: 0.1 } as const;
export const ENDPOINT_MAX_DELAY_RANGE = { min: 500, max: 3000, step: 100 } as const;
/** From the default to the most aggressive. */
export const ENDPOINT_LATENCY_LEVELS = [0, 1, 2, 3] as const;

/** What decides when Soniox ends an utterance, in the order to try it. Under a held key only with `endpointsWhileHeld`. */
export function sonioxCutSettings(s: Pick<SonioxSettings, 'endpointsWhileHeld'>): readonly LatencySetting[] {
  const common: Pick<LatencySetting, 'governs' | 'target' | 'whileHeld'> = { governs: 'cut', target: 'turn-detection-tuning', ...(s.endpointsWhileHeld ? { whileHeld: 'inside' } : {}) };
  return [
    { ...common, key: 'endpointSensitivity', faster: 'higher', values: { kind: 'range', ...ENDPOINT_SENSITIVITY_RANGE, unit: '' }, suggest: true, labelKey: 'settings.sonioxEndpointSensitivity' },
    { ...common, key: 'endpointMaxDelayMs', faster: 'lower', values: { kind: 'range', ...ENDPOINT_MAX_DELAY_RANGE, unit: 'ms' }, suggest: true, labelKey: 'settings.sonioxEndpointMaxDelay' },
    { ...common, key: 'endpointLatencyAdjustmentLevel', faster: 'higher', values: { kind: 'choice', slowToFast: ENDPOINT_LATENCY_LEVELS }, suggest: false, labelKey: 'settings.sonioxEndpointLatencyLevel' },
  ];
}

/** How long its voice waits for more words. */
export const SONIOX_WAIT_SETTING: LatencySetting = {
  key: 'speechWaitMs', governs: 'wait', faster: 'lower',
  values: { kind: 'range', min: SPEECH_WAIT_MS.min, max: SPEECH_WAIT_MS.max, step: 100, unit: 'ms' },
  suggest: true, target: 'voice-settings', labelKey: 'settings.sonioxSpeechWait',
};

type StringField = 'voice' | 'voiceEu' | 'voiceJp' | 'voiceIn';
type NumberField = 'endpointSensitivity' | 'endpointLatencyAdjustmentLevel' | 'endpointMaxDelayMs' | 'speechWaitMs';

/** What was stored, made valid field by field; clamping stays in `build`, as the old descriptor did. Nothing is written back. */
export function migrateSonioxSettings(stored: Readonly<Record<string, unknown>>): SonioxSettings {
  const str = (k: StringField) => (typeof stored[k] === 'string' ? (stored[k] as string) : SONIOX_DEFAULTS[k]);
  const num = (k: NumberField) => {
    const v = stored[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : SONIOX_DEFAULTS[k];
  };
  return {
    region: asSonioxRegion(stored.region),
    voice: str('voice'),
    voiceEu: str('voiceEu'),
    voiceJp: str('voiceJp'),
    voiceIn: str('voiceIn'),
    // Built-in voices only: a clone id (or anything else) falls to the default, never into the participant's mouth.
    participantVoice: typeof stored.participantVoice === 'string' && SONIOX_VOICES.some((v) => v.value === stored.participantVoice)
      ? stored.participantVoice
      : SONIOX_DEFAULTS.participantVoice,
    bothModeSharedSession: typeof stored.bothModeSharedSession === 'boolean' ? stored.bothModeSharedSession : SONIOX_DEFAULTS.bothModeSharedSession,
    speakerLabels: typeof stored.speakerLabels === 'boolean' ? stored.speakerLabels : SONIOX_DEFAULTS.speakerLabels,
    agentText: typeof stored.agentText === 'boolean' ? stored.agentText : SONIOX_DEFAULTS.agentText,
    endpointSensitivity: num('endpointSensitivity'),
    endpointLatencyAdjustmentLevel: num('endpointLatencyAdjustmentLevel'),
    endpointMaxDelayMs: num('endpointMaxDelayMs'),
    endpointsWhileHeld: typeof stored.endpointsWhileHeld === 'boolean' ? stored.endpointsWhileHeld : SONIOX_DEFAULTS.endpointsWhileHeld,
    speechWaitMs: num('speechWaitMs'),
  };
}

/**
 * Whether Both runs on one shared session: face-to-face always does (one
 * microphone, nothing to split), else the shared-session choice. In Both,
 * the opposite is split Both, a session per direction. The settings view
 * (the shared-session choice and the agent text lock), the builder's
 * `sharedBoth`, the text unit's `oneConnection` and the lease's `bothSplit`
 * all read this one rule.
 */
export function sonioxSharedBoth(faceToFace: boolean, s: Pick<SonioxSettings, 'bothModeSharedSession'>): boolean {
  return faceToFace || s.bothModeSharedSession;
}

/** The speaker's voice for a run: the active region's voice, or the default when none is stored. */
export function sonioxSpeakerVoice(s: Pick<SonioxSettings, 'region' | SonioxVoiceField>): string {
  return s[sonioxVoiceField(asSonioxRegion(s.region))] || SONIOX_DEFAULT_VOICE;
}

/** The participant's voice for a run: the choice, unless it is the speaker's own — then the other default, so the two people never sound alike. */
export function participantVoiceFor(s: Pick<SonioxSettings, 'participantVoice'>, speakerVoice: string): string {
  return distinctVoice(s.participantVoice || SONIOX_PARTICIPANT_DEFAULT_VOICE, speakerVoice, { participant: SONIOX_PARTICIPANT_DEFAULT_VOICE, speaker: SONIOX_DEFAULT_VOICE });
}

export type SonioxKeyField = 'apiKey' | 'apiKeyEu' | 'apiKeyJp' | 'apiKeyIn';
export type SonioxVoiceField = 'voice' | 'voiceEu' | 'voiceJp' | 'voiceIn';

/** Exhaustive on purpose: a fifth region is a compile error here, never a silent reuse of another region's key or voice. */
export const SONIOX_KEY_FIELD: Readonly<Record<SonioxRegion, SonioxKeyField>> = { us: 'apiKey', eu: 'apiKeyEu', jp: 'apiKeyJp', in: 'apiKeyIn' };
export const SONIOX_VOICE_FIELD: Readonly<Record<SonioxRegion, SonioxVoiceField>> = { us: 'voice', eu: 'voiceEu', jp: 'voiceJp', in: 'voiceIn' };

export const SONIOX_KEY_FIELDS: readonly SonioxKeyField[] = SONIOX_REGIONS.map((r) => SONIOX_KEY_FIELD[r]);
const REGION_OF_KEY = Object.fromEntries(SONIOX_REGIONS.map((r) => [SONIOX_KEY_FIELD[r], r])) as Readonly<Record<SonioxKeyField, SonioxRegion>>;

/** The field holding a region's key: the only mapping from region to storage (the old descriptor's rule). */
export function sonioxKeyField(region: SonioxRegion): SonioxKeyField {
  return SONIOX_KEY_FIELD[region];
}

/** The region a kept key works in, by the field it is in: `region`'s, where that one is filled; none without a key. */
export function sonioxKeyRegion(values: Readonly<Record<string, string | undefined>>, region: SonioxRegion): SonioxRegion | undefined {
  return [region, ...SONIOX_REGIONS].find((r) => (values[SONIOX_KEY_FIELD[r]] ?? '').trim() !== '');
}

/** The field holding a region's voice: a cloned voice is a UUID inside one region's project. */
export function sonioxVoiceField(region: SonioxRegion): SonioxVoiceField {
  return SONIOX_VOICE_FIELD[region];
}

/** The answer to `reissue()`: a fresh single-use STT key for the same lease and role, or why there is none. */
export type SonioxReissue =
  | { ok: true; stt: string; clientReferenceId: string; expiresAt: number }
  | { ok: false; retry: true; message: string }
  | { ok: false; retry: false; code: 'lease_ended' | 'reissue_limit' | 'sign_in_required' | 'wallet_frozen' | 'org_wallet_frozen' | 'not_org_member' | 'org_balance_held' | 'org_insufficient_balance' | 'unsupported'; message: string; params?: Record<string, string | number> };

/** What Kizuna Soniox's lease will hand the adapter (Plan B's seam; survey §2.12). An own key has none. */
export interface SonioxLeasePort {
  /** Soniox accepted the key: the first frame on each STT socket (the managed `session-started`). */
  streamAccepted(): void;
  /** That socket ended — dropped, stopped, failed or cut off: a report of its key not yet acknowledged is tried no more. */
  streamEnded(): void;
  /** Whether a 403 now is the granted duration ending rather than an error. */
  atGrantEnd(now: number): boolean;
  /** The granted duration ended: the lease ends the run with the grant's words, decided at acquire — `segment_ended` at the per-session cap, else `budget_exhausted`. */
  cutoff(): void;
  /** Asks the backend for a fresh single-use STT key for this port's role, after an unexpected disconnect. The next `streamAccepted` reports that key. */
  reissue(): Promise<SonioxReissue>;
}

/** One leg's credentials. An own key serves both sockets and sends no client reference (ruling 7). */
export interface SonioxCredentials {
  region: SonioxRegion;
  /** The STT socket's key. */
  stt: string;
  /** The TTS socket's key, read by the voice (`ttsUnit.ts`); absent, the leg runs text-only (a managed lease that issued none). */
  tts?: string;
  /** Managed only: inert on the wire — Soniox bills by the reference bound to the key (survey §3.7.1). */
  clientReferenceId?: string;
  /** Managed only: the lease the adapter reports to, and asks for a fresh STT key when a dropped socket reconnects. */
  lease?: SonioxLeasePort;
}

/** What a voice-only lease hands a leg's voice: where the voice says its connection opened. A session's lease hands the voice none: its STT socket reports the start. */
export interface SonioxVoiceLeasePort {
  /** Soniox accepted the speech key: the voice's connection opened for the first time (a voice-only lease's `session-started` for this leg). */
  streamAccepted(): void;
}

/**
 * All a leg's voice reads of its credentials (`ttsUnit.ts`). A leg's `SonioxCredentials` are these too, an own key's
 * and a session lease's alike; a voice-only lease hands nothing more than these, with its port: it issues no
 * transcription key, another provider transcribing.
 */
export interface SonioxVoiceCredentials {
  region: SonioxRegion;
  /** The TTS socket's key; absent, the leg's voice says nothing. */
  tts?: string;
  clientReferenceId?: string;
  /** A voice-only lease only: named apart from `lease`, so a session's lease port never reaches the voice. */
  voiceLease?: SonioxVoiceLeasePort;
}

export const sonioxCredentials: Provider<SonioxSettings, SonioxCredentials, never>['credentials'] = {
  keys: SONIOX_KEY_FIELDS,
  // A key works in one region only.
  boundSettings: ['region'],
  fields: (s) => [{ key: sonioxKeyField(asSonioxRegion(s.region)), labelKey: 'setup.credentials.apiKey', secret: true, placeholderKey: 'providers.soniox.apiKeyPlaceholder' }],
  // `values` holds exactly the one field `fields(s)` shows, so its key names the region (spec: "read sees the values of exactly the fields").
  read: (values): SonioxCredentials | CredentialsMissing => {
    const field = SONIOX_KEY_FIELDS.find((k) => k in values) ?? 'apiKey';
    const region = REGION_OF_KEY[field];
    const key = values[field] ?? '';
    if (!key) return { missing: `Enter your Soniox API key for the ${region.toUpperCase()} region.` };
    return { region, stt: key, tts: key };
  },
};

export const sonioxLanguages: Provider<SonioxSettings, never, never>['languages'] = {
  sources: () => [{ value: AUTO }, ...SONIOX_LANGUAGES],
  // Every language, the source's own included, as the old resolveTargetLanguages returned (survey §2.5).
  targets: () => SONIOX_LANGUAGES,
  initial: () => ({ source: AUTO, target: 'en' }),
  wire: sonioxWire,
};
