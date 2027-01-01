// src/components/SettingsPage/categories.ts
//
// The categories of the settings page, in the agreed order (providers and
// stages design, section 8.1), and where each of today's navigation targets
// lands on the page. They are one list, without group headings (owner,
// 2026-12-09: seven categories need no second level).
import { allCaps } from '../../lib/lineup/catalog';
import { accountAnchor, accountKeyOf, providerOfTarget } from './accountRows';

export type CategoryId = 'lineup' | 'words' | 'accounts' | 'models' | 'display' | 'history' | 'general';
/** The tabs under the session's languages (owner, 2026-12-08): the line-up of services, the audio, and the latency trial. */
export type SessionTab = 'lineup' | 'audio' | 'trial';

export interface Category {
  id: CategoryId;
  /** `settingsPage.categories.<id>` */
  titleKey: string;
  /** `settingsPage.words.<id>`: the search words in the interface language, space-separated. */
  wordsKey: string;
  /** English search words, used too when a locale has none. */
  words: readonly string[];
  /** Translation keys of names that find this category too, as the interface shows them (a provider's name, a switch's). */
  nameKeys?: () => readonly string[];
  desktopOnly?: true;
  /** During a session: everything locked, part of it, or nothing. */
  lockedInSession: 'locked' | 'partly' | 'open';
  /** Whether the category is listed at all in this build. */
  shown(): boolean;
}

const category = (c: Omit<Category, 'titleKey' | 'wordsKey'>): Category => ({
  ...c, titleKey: `settingsPage.categories.${c.id}`, wordsKey: `settingsPage.words.${c.id}`,
});

export const CATEGORIES: readonly Category[] = [
  // One category for the session and its audio (owner, 2026-12-08): the line-up is locked during a session, the audio mostly not.
  category({ id: 'lineup', words: ['language', 'languages', 'speech mode', 'push to talk', 'transcription', 'translation', 'speech', 'voice', 'provider', 'model', 'line-up', 'microphone', 'noise suppression', 'echo', 'speaker', 'headphones', 'monitor', 'passthrough', 'virtual microphone', 'system audio', 'audio', 'hallucination', 'silence', 'webgpu', 'speaker labels', 'optimize', 'polish', 'latency', 'delay', 'trial'], nameKeys: () => ['settings.sonioxSpeakerLabels', 'simpleConfig.optimizeSpeech', 'settingsPage.lineup.stages.optimize'], lockedInSession: 'partly', shown: () => true }),
  // The app's one word list and the session background (spec §9); the extension has it too.
  category({ id: 'words', words: ['word list', 'terms', 'glossary', 'background'], lockedInSession: 'locked', shown: () => true }),
  // Every provider by the name the interface gives it: their keys and sign-ins are on this page.
  category({ id: 'accounts', words: ['account', 'sign in', 'api key', 'keys', 'credential', 'balance', 'volcengine' /* Doubao's maker, whose console issues its keys */], nameKeys: () => allCaps().map((c) => `providers.${c.id}.name`), lockedInSession: 'partly', shown: () => true }),
  // Every download, delete and import there waits for the session to end (the owner, 2026-11-17).
  category({ id: 'models', words: ['models', 'download', 'storage', 'delete', 'disk'], lockedInSession: 'locked', shown: () => true }),
  category({ id: 'display', words: ['font', 'size', 'colour', 'color', 'view', 'detailed', 'compact', 'focus view', 'subtitles', 'captions', 'preview'], lockedInSession: 'open', shown: () => true }),
  // Desktop only: the extension has no History.
  category({ id: 'history', words: ['history', 'notes', 'folder'], desktopOnly: true, lockedInSession: 'open', shown: () => true }),
  // The interface language and the setup wizard wait for the session to end; the rest stays open.
  category({ id: 'general', words: ['interface language', 'appearance', 'theme', 'updates', 'logs', 'setup', 'help', 'version'], lockedInSession: 'partly', shown: () => true }),
];

/** Today's `navigateToSettings` targets: the category that holds each, and the element to highlight (`#<anchor>-section`). */
interface Target {
  category: CategoryId;
  anchor: string | null;
  /** The tab of the session page the element is in; none for what is above the tabs (the languages). */
  tab?: SessionTab;
  /** The anchor to use when `anchor`'s element is not on the page. */
  fallback?: string;
}

const TARGETS: Record<string, Target> = {
  languages: { category: 'lineup', anchor: 'languages' },
  // The preset control in the title row of Session and audio.
  'session-presets': { category: 'lineup', anchor: 'session-presets' },
  'turn-detection': { category: 'lineup', tab: 'lineup', anchor: 'turn-detection' },
  'turn-detection-tuning': { category: 'lineup', tab: 'lineup', anchor: 'turn-detection-tuning' },
  'system-instructions': { category: 'lineup', tab: 'lineup', anchor: 'system-instructions' },
  'voice-settings': { category: 'lineup', tab: 'lineup', anchor: 'voice-settings' },
  'model-management': { category: 'lineup', tab: 'lineup', anchor: 'model-management' },
  'model-asr': { category: 'lineup', tab: 'lineup', anchor: 'model-asr' },
  // A text model has no row of its own: its card, unfolded.
  'model-translation': { category: 'lineup', tab: 'lineup', anchor: 'model-translation', fallback: 'lineup-translation' },
  'model-tts': { category: 'lineup', tab: 'lineup', anchor: 'model-tts' },
  // Edge's voices, in the speech card when Edge speaks.
  'edge-voices': { category: 'lineup', tab: 'lineup', anchor: 'edge-voices' },
  // Each stage's models in Local models and storage, where an engine slot's "Browse library…" goes (B-20).
  'models-asr': { category: 'models', anchor: 'models-asr' },
  'models-translation': { category: 'models', anchor: 'models-translation' },
  'models-tts': { category: 'models', anchor: 'models-tts' },
  // The native engine's models, in its own tab (#578 ruling 27): where its slot's "Browse library…" goes.
  'native-models-asr': { category: 'models', anchor: 'native-models-asr' },
  'native-models-translation': { category: 'models', anchor: 'native-models-translation' },
  'native-models-tts': { category: 'models', anchor: 'native-models-tts' },
  // The native engine's card at the top of its tab, where it is downloaded and updated: a notice about the engine.
  'native-engine': { category: 'models', anchor: 'native-engine' },
  // Local models and storage itself, from This device's row in Accounts and keys.
  models: { category: 'models', anchor: null },
  // The local engine's voices, in the speech card when this device speaks (B-20).
  'local-voices': { category: 'lineup', tab: 'lineup', anchor: 'local-voices' },
  // The stage rows: where a provider is chosen (a notice with no provider).
  lineup: { category: 'lineup', tab: 'lineup', anchor: 'lineup' },
  // What a provider needs besides a key (models, memory, voices, an engine slot): its own options, unfolded.
  'provider-options': { category: 'lineup', tab: 'lineup', anchor: 'provider-options' },
  // The three line-up cards the notices and prompts lead to: the translation, the speech and the notes.
  'lineup-translation': { category: 'lineup', tab: 'lineup', anchor: 'lineup-translation' },
  'lineup-speech': { category: 'lineup', tab: 'lineup', anchor: 'lineup-speech' },
  'lineup-notes': { category: 'lineup', tab: 'lineup', anchor: 'lineup-notes' },
  // Today's 'provider' target is the key or the sign-in: the accounts, without scrolling or highlighting.
  provider: { category: 'accounts', anchor: null },
  'user-account': { category: 'accounts', anchor: 'user-account' },
  microphone: { category: 'lineup', tab: 'audio', anchor: 'microphone' },
  speech: { category: 'lineup', tab: 'audio', anchor: 'speech' },
  participant: { category: 'lineup', tab: 'audio', anchor: 'participant' },
  // Lands on the other side's audio, the section that holds the system audio choice.
  'system-audio': { category: 'lineup', tab: 'audio', anchor: 'participant' },
  // The speech rows, one by one: where the audio page's drawing takes you (B-27).
  'speech-other-hears': { category: 'lineup', tab: 'audio', anchor: 'speech-other-hears' },
  'speech-review': { category: 'lineup', tab: 'audio', anchor: 'speech-review' },
  'speech-me-too': { category: 'lineup', tab: 'audio', anchor: 'speech-me-too' },
  'speech-passthrough': { category: 'lineup', tab: 'audio', anchor: 'speech-passthrough' },
  'speech-i-hear': { category: 'lineup', tab: 'audio', anchor: 'speech-i-hear' },
  // Where the other side's audio comes from, and the playback row: the Audio tab's two new ways in. The picker is not
  // there in the extension or with no sources, so the page falls back to the whole participant section.
  'participant-source': { category: 'lineup', tab: 'audio', anchor: 'participant-source', fallback: 'participant' },
  'speech-playback': { category: 'lineup', tab: 'audio', anchor: 'speech-playback' },
  // The speed of the translated speech, and polishing: where a trial's hint leads.
  'speech-speed': { category: 'lineup', tab: 'audio', anchor: 'speech-speed', fallback: 'speech' },
  'lineup-optimize': { category: 'lineup', tab: 'lineup', anchor: 'lineup-optimize', fallback: 'lineup-translation' },
  // The latency trial: where its links beside the settings that change the delay lead.
  trial: { category: 'lineup', tab: 'trial', anchor: 'trial' },
  // History and notes, and each notes switch: where the feature prompts lead (feature prompts design, 2026-12-01).
  history: { category: 'history', anchor: null },
  liveNotes: { category: 'history', anchor: 'live-notes' },
  notesAfterSession: { category: 'history', anchor: 'notes-after-session' },
  // The card that holds the transcription stage: what importing a recording needs.
  'lineup-transcription': { category: 'lineup', tab: 'lineup', anchor: 'lineup-transcription' },
  // The drawing's stage names, each to its own stage (owner, 2026-12-09): its part of a card it shares with other
  // stages, or its own card.
  'lineup-transcription-part': { category: 'lineup', tab: 'lineup', anchor: 'lineup-transcription-part', fallback: 'lineup-transcription' },
  'lineup-translation-part': { category: 'lineup', tab: 'lineup', anchor: 'lineup-translation-part', fallback: 'lineup-translation' },
  'lineup-speech-part': { category: 'lineup', tab: 'lineup', anchor: 'lineup-speech-part', fallback: 'lineup-speech' },
  // The notice that leads from the WASM/WebGPU engine to the native one (owner, 2026-12-09), where the launch reminder
  // goes; with nothing left to move it is not drawn, and the transcription card is.
  'lineup-local-engine': { category: 'lineup', tab: 'lineup', anchor: 'lineup-local-engine', fallback: 'lineup-transcription' },
};

/**
 * The category that holds each element the tour points at (its `data-tour`
 * value): the Audio tab's three sections, the account rows, and the line-up's local
 * engine in the provider's options.
 */
const ANCHOR_CATEGORY: Readonly<Record<string, CategoryId>> = {
  'microphone-section': 'lineup',
  'speech-section': 'lineup',
  'participant-section': 'lineup',
  'provider-section': 'accounts',
  'engine-chips': 'lineup',
};

/** The category whose body draws the tour anchor, or null when no category does. */
export function categoryHolding(anchor: string): CategoryId | null {
  return ANCHOR_CATEGORY[anchor] ?? null;
}

/** Where a target lands; a target the page does not know opens "General" without a highlight. */
export function targetToCategory(target: string): Target {
  // One provider's key or sign-in (owner, 2026-11-17): its own row in the accounts.
  const provider = providerOfTarget(target);
  if (provider) return { category: 'accounts', anchor: accountAnchor(accountKeyOf(provider)) };
  return TARGETS[target] ?? { category: 'general', anchor: null };
}

/** The categories whose title or search words contain the query, in order; an empty query keeps them all. */
export function filterCategories(query: string, t: (key: string) => string, list: readonly Category[] = CATEGORIES): readonly Category[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  // A name matches with its spaces left out on both sides ("kizuna ai" finds "KizunaAI"); the other words as typed, so a
  // query does not run across their spaces ("sand" does not find "Accounts and keys").
  const squash = (text: string) => text.toLowerCase().replace(/\s+/g, '');
  return list.filter((c) => [t(c.titleKey), t(c.wordsKey), ...c.words].some((text) => text.toLowerCase().includes(q))
    || (c.nameKeys?.() ?? []).some((k) => squash(t(k)).includes(squash(q))));
}
