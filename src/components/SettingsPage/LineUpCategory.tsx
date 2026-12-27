// src/components/SettingsPage/LineUpCategory.tsx
//
// The Line-up tab of "Session and audio": the speech mode, and one row per
// stage choosing the provider that serves it (Plan 4's line-up). Which model or
// setting a provider uses is that provider's own options, folded under the rows.
// On the desktop a fourth card chooses who writes the notes: Kizuna AI (signed
// in, paid from the balance, through our relay), or a text model with the user's
// own key (text models, part C): OpenAI's, Gemini's or a compatible service's,
// with its notes model and reasoning folded under the choice.
import { useWordList } from '../../lib/words/list';
import { modelTakesWords, wordServiceOf, wordsFor } from '../../lib/words/forService';
import { effectiveGeminiModel } from '../../providers/gemini/settings';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, ChevronDown, ChevronRight, Link2, ListX } from 'lucide-react';
import { useAnalytics } from '../../lib/analytics';
import { caps, carriedTogether, goesWith } from '../../lib/lineup/catalog';
import { refusalNotice } from '../../lib/plan/checks';
import { choiceInput, refusedChoice } from '../../lib/plan/choice';
import { usePlan } from '../../lib/plan/fromStores';
import type { PlanRefusalCode } from '../../lib/plan/types';
import { useLineUpNotice } from '../../lib/session/useLineUpNotice';
import { noticeText } from '../../lib/view/noticeText';
import { settingsTargetForCode } from '../../lib/view/noticeTargets';
import {
  COMPATIBLE_NOTES, GEMINI_KEY_HOLDERS, GEMINI_NOTES, KIZUNA_NOTES, notesProviderOf, notesServiceOf, OPENAI_KEY_HOLDERS, OPENAI_NOTES,
} from '../../lib/notes/notesService';
import { perHour, useNotesPricing } from '../../lib/notes/notesPricing';
import { RUN_STAGES, type LineUp, type RunStage, type StageName } from '../../lib/lineup/types';
import { presentProviders } from '../../providers/registry';
import { providerNameKey } from '../../providers/nameKey';
import { useStagesToNative } from '../../lib/lineup/useStagesToNative';
import { lineUpChangedEvent, useLineUpStore, useStoredLocalStages, useTranslateSide } from '../../stores/lineUpStore';
import { runningTranslate } from '../../lib/lineup/translateSides';
import { useModelStatuses, useModelStore } from '../../stores/modelStore';
import { useNativeModelStatuses, useNativeModelStore } from '../../stores/nativeModelStore';
import { ALL_LOCAL_STAGES } from '../../lib/lineup/localStages';
import { useProviderStore } from '../../stores/providerStore';
import { entryOf, useKeyStore } from '../../stores/keyStore';
import { entryLabel } from '../../lib/keys/mask';
import { placeOf } from '../../lib/keys/types';
import { useMode } from '../../stores/audioStore';
import { useEngineSlotTarget, useNavigateToSettings, useSetEngineSlotTarget, useSettingsNavigationTarget } from '../../stores/settingsStore';
import { supportsBaseSelect } from '../../utils/supportsBaseSelect';
import { isElectron } from '../../utils/environment';
import { getManifestEntry } from '../../lib/local-inference/modelManifest';
import { directionKey, type Selections, type Stage } from '../../lib/local-inference/selection/types';
import { useReceiveChoices } from './SessionSentence';
import { ProviderEngine, ProviderOwnSettings, ProviderTurnDetectionControls } from '../providers/ProviderOwnSettings';
import { WebgpuRecognitionFilter } from './WebgpuRecognitionFilter';
import { ProviderOption, optionText, useOptionModel, type ProviderOptionModel } from '../providers/ProviderOption';
import { KizunaOpenAIIcon } from '../Icons/ProviderIcons';
import { SettingsStage, cardOptions, useStageList } from '../providers/stageParts';
import { useAuthContext } from '../providers/useAuthContext';
import { SpeechSection } from '../Settings/sections/SpeechSection';
import { asSonioxRegion, SONIOX_REGION_LABELS } from '../../lib/soniox/regions';
import { LocalVoices } from './LocalVoices';
import { OptimizeSpeech } from './OptimizeSpeech';
import { providerTarget } from './accountRows';
import { targetToCategory } from './categories';
import type { AnyProvider } from '../../lib/provider/types';
import { transcribesAlone } from '../../lib/plan/transcribesAlone';
import { credentialsMissing, listedFor } from './listedFor';
import type { CategoryBodyProps } from './SettingsPage';

const STAGE_TITLES: Record<RunStage, string> = { transcription: 'Transcription', translation: 'Translation', speech: 'Speech' };

/**
 * The navigation targets that live in a stage card's folded options (mock v19): the card each one unfolds first.
 * 'first' is the first card that has options.
 */
const TARGET_CARD: Readonly<Record<string, RunStage | 'first'>> = {
  'provider-options': 'first', 'model-management': 'first',
  'model-asr': 'transcription', 'turn-detection-tuning': 'transcription',
  'model-translation': 'translation', 'system-instructions': 'translation',
  'model-tts': 'speech', 'voice-settings': 'speech', 'edge-voices': 'speech', 'local-voices': 'speech',
};
/** An engine slot's stage, as the line-up names it. */
const SLOT_CARD: Readonly<Record<string, RunStage>> = { asr: 'transcription', translation: 'translation', tts: 'speech' };

/** The refusals that say the chosen services do not go together. */
const CANNOT_COMBINE: ReadonlySet<string> = new Set(['lineup_voice_not_alone', 'lineup_voice_not_taken', 'lineup_stage_split', 'lineup_translation_bound', 'lineup_no_unit', 'lineup_two_managed', 'lineup_face_to_face_apart']);

import { stageInSentence } from '../../lib/lineup/stageWords';
import { isTextModelProvider } from '../../lib/textModel/ids';
import type { TextModelService } from '../../lib/textModel/client';
import type { TextModelSettings } from '../../lib/textModel/unit';
import type { Readiness } from '../../stores/providerStore';
import { TextModelSettingsView } from '../providers/TextModelSettings';
import { useNotesReadiness } from './notesReadiness';
export { stageInSentence };

/**
 * The stages one connection of `id` carries together with `stage` when the line-up gives it all of them, when that
 * is more than `stage` alone: an end-to-end provider's three, or Soniox's transcription and translation.
 */
function carriedWith(id: string, stage: RunStage): readonly RunStage[] | undefined {
  const option = caps(id);
  const group = option && carriedTogether(option);
  return group && group.length > 1 && group.includes(stage) ? group : undefined;
}

/** The model stage a line-up stage runs on a local engine. */
const MODEL_STAGE: Readonly<Record<RunStage, Stage>> = { transcription: 'asr', translation: 'translation', speech: 'tts' };
/** A local engine's own codes for the engine itself: they hold every stage. */
const ENGINE_CODES: ReadonlySet<string> = new Set(['native_engine_required', 'native_engine_update_required']);

/** The stage a local provider's check names as missing, or null for a code about something else. */
function stageNamed(code: string | undefined, params: Readonly<Record<string, string | number>> | undefined): Stage | null {
  if (code === 'local_models_missing') return params?.stage === 'translation' ? 'translation' : 'asr';
  if (code === 'no_asr' || code === 'native_asr_missing') return 'asr';
  if (code === 'native_translation_missing') return 'translation';
  return null;
}

export function LineUpCategory({ locked }: CategoryBodyProps) {
  const wordEntries = useWordList((s) => s.entries);
  const wordBackground = useWordList((s) => s.background);
  // The Gemini model a session would run: the list goes to some models only.
  const geminiModel = useProviderStore((s) => {
    const settings = s.entries.gemini?.settings as { model?: string } | undefined;
    return settings ? effectiveGeminiModel({ model: settings.model ?? '' }, s.models.gemini ?? []) : null;
  });
  const { t, i18n } = useTranslation();
  const { trackEvent } = useAnalytics();
  const providers = useMemo(() => presentProviders(), []);
  const auth = useAuthContext();
  const mode = useMode();
  const lineUp = useLineUpStore((s) => s.lineUp);
  // Each side's Translate (the drawing's switches, spec 2026-12-12 per-side Translate §6.4), read for the sides that
  // run in the mode (§5): a side that does not run neither restricts the transcribers nor greys a card.
  const mineTranslates = useTranslateSide('speaker');
  const theirsTranslates = useTranslateSide('participant');
  const { transcriptionOnly, servesOnly } = runningTranslate(mode, { speaker: mineTranslates, participant: theirsTranslates });
  /** A running side only transcribes: the transcriber must then work alone. */
  const anySideOff = transcriptionOnly || servesOnly !== null;
  const entries = useProviderStore((s) => s.entries);
  // What a local card says is read from this device's models: drawn again when a download finishes or is deleted.
  const wasmStatuses = useModelStatuses();
  const nativeStatuses = useNativeModelStatuses();
  const localStages = useStoredLocalStages();
  /**
   * Whether a local provider has no model for a card's stage, for the directions a session runs, as its check asks
   * (owner, 2026-11-28: "Needs a model" is each card's own): recognition in every direction that runs, translation and
   * speech in the one the session cannot run without (mine, or the other side's when only theirs runs or only theirs
   * translates, spec 2026-12-12 §7.1).
   */
  const lacksModel = useCallback((id: string, stage: RunStage): boolean => {
    // The pair its check is asked about: the transcriber's, where another provider transcribes (review).
    const pair = useProviderStore.getState().checkedPair(id);
    if (!pair) return false;
    const selections = (entries[id]?.settings as { selections?: Selections } | undefined)?.selections ?? {};
    const resolve = (src: string, tgt: string) => (id === 'local_native'
      ? useNativeModelStore.getState().resolve(src, tgt, selections)
      : useModelStore.getState().resolve(src, tgt, selections, localStages ?? ALL_LOCAL_STAGES));
    const forward = resolve(pair.source, pair.target);
    const reverse = mode === 'speaker' ? null : resolve(pair.target, pair.source);
    const want = MODEL_STAGE[stage];
    if (want === 'asr') return (mode !== 'participant' && !forward.asr) || (reverse !== null && !reverse.asr);
    const theirsOnly = mode === 'participant' || servesOnly === 'participant';
    const main = theirsOnly && reverse ? reverse : forward;
    return !main[want];
    // The statuses are what the resolution reads: a change to them is a new answer.
  }, [entries, mode, localStages, wasmStatuses, nativeStatuses, servesOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  const readiness = useProviderStore((s) => s.readiness);
  const target = useSettingsNavigationTarget();
  const navigateToSettings = useNavigateToSettings();
  // The sentence above the tabs (SessionSentence) says who hears and who reads; the speech stage is used only while a
  // running leg is read aloud.
  const { hearing, theirs, mine } = useReceiveChoices(locked);
  // The sentence shows once the plan is ready, its providers' entries loaded (ProviderLanguages); until then nothing points to it.
  const plan = usePlan();
  const sentenceShown = plan.state === 'ready';
  // A line-up that cannot run is never silent: the composer's refusal of it, or what its plan cannot do for the
  // pair and the legs a start would open, in the start gate's words. The hook follows everything it is read from:
  // the plan, a provider's pair, the mode and who hears.
  const refusal = useLineUpNotice();
  const model = useOptionModel();
  const keys = useKeyStore();
  /** An option with the key the service uses, masked: there may be several, one per session preset. */
  const withKey = (m: ProviderOptionModel, provider: AnyProvider | undefined): ProviderOptionModel => {
    const inUse = provider?.kind === 'own-key' ? entryOf(placeOf(provider), keys) : null;
    return inUse && provider ? { ...m, usedKey: entryLabel(provider, inUse) } : m;
  };
  const [rich] = useState(() => supportsBaseSelect());
  // Which stage cards have their provider's options open (mock v19: each card its own).
  const [openCards, setOpenCards] = useState<Partial<Record<RunStage, boolean>>>({});
  // A slot a notice asked for (a voice to fix, #619): the engine opens it, then it is spent.
  const engineSlotTarget = useEngineSlotTarget();
  const setEngineSlotTarget = useSetEngineSlotTarget();
  // Speech followed the last choice (its voice could not stay beside the chosen text side): said on the speech
  // card while the line-up is the one that choice made, and until the next choice.
  const [followedBy, setFollowedBy] = useState<{ text: string; lineUp: LineUp } | null>(null);
  const followed = followedBy && lineUp && RUN_STAGES.every((s) => lineUp[s] === followedBy.lineUp[s]) ? followedBy.text : null;
  // Once the line-up is another one, the line is spent: it is not said again should the line-up come back.
  useEffect(() => {
    if (followedBy && !followed) setFollowedBy(null);
  }, [followedBy, followed]);
  // Counts the choices made on this page, the notes' included: a choice whose save completes after a later one was
  // made says nothing, the line having been taken away by that later choice.
  const choiceCount = useRef(0);

  // Every provider with a key is loaded, so that its row can say whether the key is there.
  useEffect(() => {
    for (const p of providers) if (p.kind === 'own-key' && !useProviderStore.getState().entries[p.id]) void useProviderStore.getState().load(p);
  }, [providers]);

  const stageName = (s: StageName) => stageInSentence(t(`settingsPage.lineup.stages.${s}`, STAGE_TITLES[s as RunStage] ?? s), i18n?.language ?? 'en');

  // What the composer is asked with for a choice not made yet: what the store asks it with when the choice is made.
  const composing = choiceInput(providers, entries);

  /** Why an option cannot be combined with the other stages, short enough to stand after its name. */
  const shortReason = (code: PlanRefusalCode): string | undefined => {
    if (code === 'lineup_voice_not_alone') return t('settingsPage.lineup.voiceNotAlone', 'reads only its own translation');
    if (code === 'lineup_voice_not_taken') return t('settingsPage.lineup.voiceNotTaken', 'uses only its own voice');
    if (code === 'lineup_two_managed') return t('settingsPage.lineup.twoManaged', 'one Kizuna AI service at a time');
    return undefined;
  };

  /** What a service lacks before a session can start on it, short enough to stand after its name in a list. */
  const needsText = (missing: 'key' | 'sign-in' | 'address' | null): string | undefined => {
    if (missing === 'key') return t('settingsPage.lineup.needsKey', 'needs a key');
    if (missing === 'sign-in') return t('settingsPage.lineup.needsSignIn', 'needs a sign-in');
    if (missing === 'address') return t('settingsPage.lineup.needsAddress', 'needs an address');
    return undefined;
  };

  // A list offers what can be used (owner, 2026-12-08): a service that needs the user's own key and has none, and a
  // compatible service with no address, are left out, and the list ends with where the others come from. KizunaAI is
  // always offered, first. The current choice stays, with what it needs: the select shows the chosen option as it was
  // when chosen, so an option that lost its note once chosen would still show it there. "Current" is a choice on any
  // stage of the line-up: Soniox chosen to transcribe is still offered to translate.
  const isCurrent = (id: string) => Boolean(lineUp) && RUN_STAGES.some((s) => lineUp![s] === id);
  const listed = (p: AnyProvider) => listedFor(p, { signedIn: auth.signedIn, loaded: Boolean(entries[p.id]), current: isCurrent(p.id) });
  /** The list's last line, where something was left out: no choice, it says where the rest come from. */
  const moreAfterSetup: ProviderOptionModel = { id: '', name: t('settingsPage.lineup.moreAfterSetup', 'Other services appear here once set up in Accounts and keys.'), footer: true };

  const optionsFor = (stage: RunStage): ProviderOptionModel[] => {
    // A running side transcribing only, the transcription list offers the services that can transcribe on their own,
    // and the current choice whatever it is (an older or imported line-up): it stays selected and says so on its card
    // (spec §8.3; per side, spec 2026-12-12 §6.4).
    const aloneOnly = anySideOff && stage === 'transcription';
    const serving = providers.filter((p) => caps(p.id)?.stages.includes(stage) && (!aloneOnly || transcribesAlone(p) || lineUp?.transcription === p.id));
    const offered = serving.filter(listed);
    const options = offered
      .map((p) => {
        const id = p.id;
        const m = model(id, p);
        const needs = needsText(credentialsMissing(p, auth.signedIn));
        if (needs) m.needs = needs;
        // The current choice is never held back: it is shown, and can be left.
        if (lineUp?.[stage] === id) return m;
        // A choice that would leave a line-up the composer refuses, the other stages as they are: said before it
        // is made, in a few words, and not a choice; the whole sentence is the card's, once such a line-up is stored.
        const refused = lineUp ? refusedChoice(lineUp, stage, id, composing) : null;
        if (refused) m.blocked = shortReason(refused.refusal.refused) ?? noticeText(t, refusalNotice(refused.refusal, refused.lineUp, providers));
        return m;
      });
    return offered.length < serving.length ? [...options, moreAfterSetup] : options;
  };

  // The notes card: Kizuna AI wherever the hosted services are; OpenAI; Gemini's text model and a compatible service
  // where the desktop app offers them (text models, part C), read from the compatible service's provider, offered on
  // the desktop alone (Gemini's text model also translates in the extension, which writes no notes). As on the other
  // stages, one that cannot be used yet (no key, no address) is left out unless it is the current choice, which says
  // what it needs (owner, 2026-12-08). It always names one (owner, 2026-11-17: no "None"): with none stored, the
  // default; whether notes are written is the switches' call in History and notes.
  const openAi = providers.find((p) => p.id === 'openai');
  const keyedAmong = (ids: readonly string[]) => ids.some((id) => {
    const p = providers.find((x) => x.id === id);
    return Boolean(p) && credentialsMissing(p, auth.signedIn) === null;
  });
  const openAiKeyed = keyedAmong(OPENAI_KEY_HOLDERS);
  const kizunaOffered = isElectron() && providers.some((p) => p.kind === 'managed');
  const textModelsOffered = providers.some((p) => p.id === notesProviderOf(COMPATIBLE_NOTES));
  const geminiKeyed = keyedAmong(GEMINI_KEY_HOLDERS);
  const notesService = notesServiceOf(lineUp, { hostedOffered: kizunaOffered, signedIn: auth.signedIn, openAiKeyed, geminiKeyed, textModelsOffered });
  const kizunaChosen = notesService === KIZUNA_NOTES;
  // The provider that writes them with the user's own key (OpenAI's notes are its text model's), and what it lacks.
  const notesProvider = providers.find((p) => p.id === notesProviderOf(notesService));
  const notesMissing = credentialsMissing(notesProvider, auth.signedIn);
  // The notes are no run stage: nothing checks their service by itself. The card asks the provider's check about the
  // notes (the key, then the notes' model with their reasoning) while it shows a service that has what it needs; not
  // during a session (the owner, 2026-11-17: "Key not verified" for ever otherwise), and not in the browser extension,
  // which has no notes card and writes no notes (OpenAI's text model also translates there).
  const notesReadiness = useNotesReadiness(isElectron() && notesProvider && !notesMissing ? notesProvider : undefined, auth, locked);
  const notesPricing = useNotesPricing(kizunaOffered);
  const providerName = (id: string, fallback: string) => t(`providers.${id}.name`, fallback);
  const compatibleMissing = credentialsMissing(providers.find((p) => p.id === notesProviderOf(COMPATIBLE_NOTES)), auth.signedIn);
  /** The notes services with the user's own key: their names, icons and lines, whether each is offered here, and what each lacks. */
  const ownKeyNotes: Array<{ id: string; name: string; line: string; offered: boolean; missing: 'key' | 'address' | null }> = [
    {
      id: OPENAI_NOTES, name: providerName('openai_text', 'OpenAI Text Model'), line: t('settingsPage.lineup.notesOpenAiLine', 'Writes the notes with your own OpenAI key.'),
      offered: providers.some((p) => (OPENAI_KEY_HOLDERS as readonly string[]).includes(p.id)), missing: openAiKeyed ? null : 'key',
    },
    {
      id: GEMINI_NOTES, name: providerName('gemini_text', 'Gemini Text Model'),
      line: t('settingsPage.lineup.notesGeminiLine', 'Writes the notes with your own Gemini key.'), offered: textModelsOffered, missing: geminiKeyed ? null : 'key',
    },
    {
      id: COMPATIBLE_NOTES, name: providerName('openai_compatible', 'OpenAI-Compatible Service'),
      line: t('settingsPage.lineup.notesCompatibleLine', 'Writes the notes with the service at the address you enter.'), offered: textModelsOffered,
      missing: compatibleMissing === 'address' ? 'address' : null,
    },
  ];
  // The notes' choices, as the other stages draw theirs; their lines say how each writes the notes, and each says what
  // it needs, the current one too (the stages' choices say why).
  const notesNeeds = (missing: 'key' | 'sign-in' | 'address' | null) => {
    const needs = needsText(missing);
    return needs ? { needs } : {};
  };
  // The current choice stays; so does a service with what it needs (its entries loaded: until then it lacks its key).
  const listedNote = (o: (typeof ownKeyNotes)[number]) => notesService === o.id || (o.offered && o.missing === null);
  const notesOptions: ProviderOptionModel[] = [
    ...(kizunaOffered || kizunaChosen ? [{
      id: KIZUNA_NOTES, name: 'Kizuna AI', icon: KizunaOpenAIIcon,
      description: t('settingsPage.lineup.notesKizunaLine', 'OpenAI writes the notes through Kizuna AI, paid from your balance. In regions OpenAI does not support, Cloudflare may process the text.'),
      ...notesNeeds(kizunaOffered && !auth.signedIn ? 'sign-in' : null),
    }] : []),
    ...ownKeyNotes.filter((o) => listedNote(o)).map((o) => ({
      id: o.id, name: o.name, icon: providers.find((p) => p.id === notesProviderOf(o.id))?.icon ?? (o.id === OPENAI_NOTES ? openAi?.icon : undefined),
      description: o.line,
      ...notesNeeds(o.missing),
    })),
    ...(ownKeyNotes.some((o) => o.offered && !listedNote(o)) ? [moreAfterSetup] : []),
  ].map((m) => (m.id === notesService ? withKey(m, notesProvider) : m));
  const shownNotes = notesOptions.find((m) => m.id === notesService);
  const notesName = ownKeyNotes.find((o) => o.id === notesService)?.name ?? notesService;
  const [notesOpen, setNotesOpen] = useState(false);
  const chooseNotes = async (id: string) => {
    choiceCount.current += 1;
    setFollowedBy(null);
    const before: LineUp | null = useLineUpStore.getState().lineUp;
    const choice = await useLineUpStore.getState().choose('summarisation', id);
    if (choice && before) trackEvent('lineup_changed', lineUpChangedEvent('summarisation', before, choice));
  };

  const choose = async (stage: RunStage, id: string) => {
    // What the last choice made speech do is not said of this one, whatever comes of it.
    const made = (choiceCount.current += 1);
    setFollowedBy(null);
    const before: LineUp | null = useLineUpStore.getState().lineUp;
    const choice = await useLineUpStore.getState().choose(stage, id);
    if (!choice || !before) return;
    trackEvent('lineup_changed', lineUpChangedEvent(stage, before, choice));
    // Named as an option's text names it: a hosted provider with its engine.
    const name = (option: string) => optionText(model(option, providers.find((p) => p.id === option)));
    if (choice.followed && made === choiceCount.current) {
      setFollowedBy({
        text: t('settingsPage.lineup.voiceFollowed', 'Speech switched to {{provider}}. The previous speech service only supports its own translations.', { provider: name(choice.followed.to) }),
        lineUp: choice.lineUp,
      });
    }
    // A one-shot target that opened this page is spent once something is chosen here.
    if (target) navigateToSettings(null);
  };

  // Where the native engine is offered the WASM/WebGPU engine is no longer updated (owner, 2026-12-09): while a stage
  // the switch can move is on it, one notice at the top of the line-up says so, and its button moves each such stage
  // to the native engine as choosing it in that stage's card would, counted the same. Nothing is downloaded: the cards
  // then say what the native engine still needs, and lead to it. During a session it waits, as the choices do.
  const toNative = useStagesToNative();
  const [switching, setSwitching] = useState(false);
  const switchToNative = async () => {
    setSwitching(true);
    try {
      // In the line-up's order; a stage an earlier choice already moved is not chosen again.
      for (const stage of toNative) {
        if (useLineUpStore.getState().lineUp?.[stage] === 'local_inference') await choose(stage, 'local_native');
      }
    } finally {
      setSwitching(false);
    }
  };
  const nativeName = t('providers.local_native.name', 'This device (Native)');
  const localEngineNotice = toNative.length > 0 && (
    <div className="lineup-local-engine" id="lineup-local-engine-section">
      <p className="lineup-local-engine__text">
        {t('settingsPage.lineup.localEngine.notice', '{{old}} is no longer updated. {{native}} is faster and can use more recognition models.', {
          old: t(providerNameKey('local_inference'), 'This device (WASM/WebGPU)'), native: nativeName,
        })}
      </p>
      <button type="button" className="lineup-local-engine__switch" disabled={locked || switching} onClick={() => void switchToNative()}>
        {t('settingsPage.lineup.localEngine.switch', 'Switch to {{native}}', { native: nativeName })}
      </button>
    </div>
  );

  // Each card's options (mock v19): the host serving the card's stage, and the stages that host serves. A provider
  // with no options (Bing) declares none (`settingsStages`), and its card has no fold.
  const hostOf = (id: string) => caps(id)?.host ?? id;
  const ownerOf = (stage: RunStage): string | null => {
    const id = lineUp?.[stage];
    return id ? hostOf(id) : null;
  };
  const servedBy = (owner: string) => RUN_STAGES.filter((s) => ownerOf(s) === owner);
  const optionsOf = (stage: RunStage) => {
    const owner = ownerOf(stage);
    const provider = owner ? providers.find((p) => p.id === owner) : undefined;
    if (!owner || !provider) return null;
    const served = servedBy(owner);
    return { owner, provider, served, ...cardOptions(provider.settingsStages, served, stage, Boolean(provider.TurnDetection)) };
  };
  const firstWithOptions = RUN_STAGES.find((s) => optionsOf(s)?.has);
  const openCard = (stage: RunStage | undefined) => { if (stage) setOpenCards((o) => (o[stage] ? o : { ...o, [stage]: true })); };

  // A target inside a card's options unfolds that card before the page scrolls to it; so does an engine slot asked for.
  useEffect(() => {
    const card = target ? TARGET_CARD[target] : undefined;
    if (card) openCard(card === 'first' ? firstWithOptions : card);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (engineSlotTarget) openCard(SLOT_CARD[engineSlotTarget.stage]);
  }, [engineSlotTarget]); // eslint-disable-line react-hooks/exhaustive-deps
  const stageList = useStageList();

  /**
   * One stage's options: the rows acting on it alone, and those acting on several stages when it is the first of them
   * (owner, 2026-11-17: in a card of several stages each keeps its own). A stage whose options all sit under an earlier
   * stage of the same card has no fold; one whose options sit in another card points there.
   */
  const stageOptions = (stage: RunStage, id: string, cardStages: readonly RunStage[]) => {
    const o = optionsOf(stage);
    if (!o) return null;
    const pointerTo = o.pointerTo && !cardStages.includes(o.pointerTo) ? o.pointerTo : null;
    if (!o.rows && !pointerTo) return null;
    const open = Boolean(openCards[stage]);
    const name = model(id, providers.find((p) => p.id === id)).name;
    return (
      <div className="lineup-stage__options" id={stage === firstWithOptions ? 'provider-options-section' : `lineup-options-${stage}`}>
        <button type="button" className="lineup-options__fold" aria-expanded={open} onClick={() => setOpenCards((c) => ({ ...c, [stage]: !open }))}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {t('settingsPage.lineup.options', '{{provider}} options', { provider: name })}
        </button>
        {open && (
          <div className="lineup-stage__options-body">
            {o.provider.settingsStages ? (
              <SettingsStage stage={stage} served={o.served}>
                <ProviderEngine providers={providers} providerId={o.owner} disabled={locked}
                  initialSlot={engineSlotTarget && SLOT_CARD[engineSlotTarget.stage] === stage ? engineSlotTarget : null}
                  onInitialSlotConsumed={() => setEngineSlotTarget(null)} />
                {/* This device speaking: its voices under its speech model (B-20, out of the old model library). */}
                {stage === 'speech' && id === 'local_inference' && <LocalVoices disabled={locked} />}
                {/* Edge speaking: its voices and speed are its own settings (`#edge-voices-section`, the `edge-voices` target). */}
                <ProviderOwnSettings providers={providers} providerId={o.owner} auth={auth} disabled={locked} />
                {stage === 'transcription' && <ProviderTurnDetectionControls providers={providers} providerId={o.owner} disabled={locked} />}
                {/* This device transcribing: the WebGPU recognizers' filter, after its turn detection (owner, 2026-12-15). */}
                {stage === 'transcription' && o.owner === 'local_inference' && <WebgpuRecognitionFilter disabled={locked} />}
              </SettingsStage>
            ) : (
              <>
                <ProviderEngine providers={providers} providerId={o.owner} disabled={locked}
                  initialSlot={engineSlotTarget} onInitialSlotConsumed={() => setEngineSlotTarget(null)} />
                <ProviderOwnSettings providers={providers} providerId={o.owner} auth={auth} disabled={locked} />
                <ProviderTurnDetectionControls providers={providers} providerId={o.owner} disabled={locked} />
              </>
            )}
            {pointerTo && (
              <p className="lineup-stage__pointer">
                {t('settingsPage.lineup.pointer', 'The options acting on {{stages}} are in the “{{card}}” card.', {
                  stages: stageList(o.pointerStages), card: t(`settingsPage.lineup.stages.${pointerTo}`, STAGE_TITLES[pointerTo]),
                })}
              </p>
            )}
          </div>
        )}
      </div>
    );
  };

  /**
   * The line-up's cards: one per stage, but the stages one provider carries over one connection, next to each
   * other, in one (owner, 2026-11-17). Soniox transcribing for another service's translation has a card of its own.
   */
  const cards: RunStage[][] = [];
  for (let i = 0; i < RUN_STAGES.length; ) {
    const stage = RUN_STAGES[i];
    const id = lineUp?.[stage] ?? '';
    const group = carriedWith(id, stage);
    let j = i + 1;
    while (group && j < RUN_STAGES.length && group.includes(RUN_STAGES[j]) && (lineUp?.[RUN_STAGES[j]] ?? '') === id) j += 1;
    cards.push(RUN_STAGES.slice(i, j) as RunStage[]);
    i = j;
  }

  /** A row's state: what the chosen provider lacks, or Ready; a key it lacks or that does not work, or a sign-in it waits for, takes you to
   *  that provider's row in Accounts and keys, and a model or engine it lacks to Local models and storage. `own`: a readiness of the
   *  card's own in place of the provider's (the notes'). */
  const stateOf = (id: string, own?: Readiness, stage?: RunStage): { ok: boolean; text: string; toAccount?: boolean; toModels?: string } => {
    const p = providers.find((x) => x.id === id);
    const missing = credentialsMissing(p, auth.signedIn);
    if (missing === 'key') return { ok: false, text: t('settingsPage.lineup.state.needsKey', 'Needs a key'), toAccount: true };
    if (missing === 'address') return { ok: false, text: t('settingsPage.lineup.state.needsAddress', 'Needs an address'), toAccount: true };
    if (missing === 'sign-in') return { ok: false, text: t('settingsPage.lineup.state.needsSignIn', 'Needs a sign-in'), toAccount: true };
    const r = own ?? (p ? readiness[p.id] : undefined);
    if (p?.kind === 'local' && (r?.state === 'not-ready' || r?.state === 'ready')) {
      // What is missing is downloaded in Local models and storage (owner, 2026-11-28), and each card says its own: a
      // card whose stage has no model, or the stage the check names, leads to that stage in its engine's library. The
      // native engine missing or old holds every stage: its card. Not ready for another reason (the engine
      // starting), nothing there answers it.
      const needs = (to?: string | null) => ({ ok: false, text: t('settingsPage.lineup.state.needsModel', 'Needs a model'), ...(to ? { toModels: to } : {}) });
      if (r.state === 'not-ready' && r.code !== undefined && ENGINE_CODES.has(r.code)) return needs('native-engine');
      const named = r.state === 'not-ready' ? stageNamed(r.code, r.params) : null;
      if (r.state === 'not-ready' && !named) return needs();
      if (!stage) {
        const target = r.state === 'not-ready' ? settingsTargetForCode(r.code, r.params) : null;
        return r.state === 'not-ready' ? needs(target && targetToCategory(target).category === 'models' ? target : null) : { ok: true, text: t('settingsPage.lineup.state.ready', 'Ready') };
      }
      const want = MODEL_STAGE[stage];
      if (named === want || lacksModel(p.id, stage)) return needs(`${p.id === 'local_native' ? 'native-models' : 'models'}-${want}`);
      return { ok: true, text: t('settingsPage.lineup.state.ready', 'Ready') };
    }
    // A saved key is Ready only once its check passed (B-11; Rudolf's review: saved is not working). The store keeps a
    // passed check for the same key and region, so a key that worked before stays Ready when the service is out of reach.
    if (p?.kind === 'own-key') {
      if (r?.state === 'ready') return { ok: true, text: t('settingsPage.lineup.state.ready', 'Ready') };
      if (r?.state === 'checking') return { ok: false, text: t('settingsPage.lineup.state.checkingKey', 'Checking the key…') };
      // Refused: a Soniox key works in one region's project only, so it names the region it was tried in.
      if (r?.state === 'not-ready' && r.code === 'auth') {
        const region = p.id === 'soniox' ? SONIOX_REGION_LABELS[asSonioxRegion((entries[p.id]?.settings as { region?: string } | undefined)?.region)] : null;
        return {
          ok: false, toAccount: true,
          text: region ? t('settingsPage.lineup.state.noKeyForRegion', 'No working key for {{region}}', { region })
            : t('settingsPage.lineup.state.keyRefused', 'Key not accepted'),
        };
      }
      // A text model's check said what else is wrong (the model, the reasoning, the service): its words are on the
      // card (`checkWords`); an address that cannot be used is fixed where it is entered.
      if (r?.state === 'not-ready' && isTextModelProvider(p.id) && r.code !== undefined) {
        return { ok: false, text: t('settingsPage.lineup.state.notReady', 'Not ready'), ...(r.code.startsWith('address_') ? { toAccount: true } : {}) };
      }
      // Never checked, or the check could not reach the service.
      return { ok: false, toAccount: true, text: t('settingsPage.lineup.state.keyNotVerified', 'Key not verified') };
    }
    // Signed in, its models there, or an online service (Bing, Edge), whose check needs nothing and always says ready.
    return { ok: true, text: t('settingsPage.lineup.state.ready', 'Ready') };
  };
  /**
   * A row's state as drawn: a key it lacks or that does not work, or a sign-in it waits for, is a way to its account row.
   * `o.readiness`: the card's own (the notes'); `o.target`: the id whose account row it leads to, when not `id`.
   */
  const stateTag = (id: string, o: { readiness?: Readiness; target?: string; stage?: RunStage } = {}) => {
    const s = stateOf(id, o.readiness, o.stage);
    const className = `lineup-stage__state${s.ok ? ' is-ready' : ''}`;
    const to = s.toAccount ? providerTarget(o.target ?? id) : s.toModels;
    return to
      ? <button type="button" className={`${className} lineup-stage__state--link`} onClick={() => navigateToSettings(to)}>{s.text}</button>
      : <em className={className}>{s.text}</em>;
  };

  /**
   * A stage's state while the line-up is refused on that stage: why, in a few words, in place of its provider's
   * readiness (the line-up has to change before a key or a sign-in matters). Plain text: nothing in Accounts and
   * keys answers it. Undefined for a stage with no service, which keeps the state it has.
   */
  const refusalTag = (code: string | undefined) => {
    const language = code === 'lineup_language_not_spoken' || code === 'lineup_pair_not_translated' || code === 'lineup_source_not_fixed';
    const text = language ? t('settingsPage.lineup.state.languageNotSpoken', 'Unsupported language')
      : code === 'lineup_not_offered' ? t('settingsPage.lineup.state.notAvailable', 'Not available here')
      : code && CANNOT_COMBINE.has(code) ? t('settingsPage.lineup.state.cannotCombine', "Can't be combined")
      : code === 'lineup_not_transcribing_alone' ? t('settingsPage.lineup.state.notTranscribingAlone', 'This service cannot transcribe on its own.')
      : undefined;
    return text === undefined ? undefined : <em className="lineup-stage__state">{text}</em>;
  };

  /**
   * What a text model's check found wrong, in its words, on the card of the stage it serves (the model the service
   * does not offer, a reasoning value it refuses), while the line-up itself is not refused there.
   */
  const checkWords = (stage: RunStage) => {
    const id = lineUp?.[stage];
    if (!isTextModelProvider(id) || refusal?.stage === stage) return null;
    const r = readiness[id!];
    if (r?.state !== 'not-ready' || r.code === undefined || r.code === 'auth' || credentialsMissing(providers.find((p) => p.id === id), auth.signedIn)) return null;
    return <p className="lineup-stage__refusal" role="status">{noticeText(t, { code: r.code, message: r.reason, ...(r.params ? { params: r.params } : {}) })}</p>;
  };

  // The notes card's state: Kizuna AI's from the sign-in; a service with the user's own key reads as a stage's does
  // (stateTag), from the notes' own check, so a key that is missing, rejected or not yet checked reads the same here as
  // on a stage, and takes you to the key (review); a model or a reasoning value the service refuses is "Not ready",
  // in the service's words under the choice.
  const kizunaNotesState = auth.signedIn
    ? { ok: true, text: t('settingsPage.lineup.state.ready', 'Ready') }
    : { ok: false, text: t('settingsPage.lineup.state.needsSignIn', 'Needs a sign-in') };
  /** What the notes' check found wrong, in the service's words, under the Notes card's choice. */
  const notesCheckWords = (() => {
    if (kizunaChosen || !notesProvider || notesMissing) return null;
    const r = notesReadiness;
    if (r.state !== 'not-ready' || r.code === undefined || r.code === 'auth') return null;
    return <p className="lineup-stage__refusal" role="status">{noticeText(t, { code: r.code, message: r.reason, ...(r.params ? { params: r.params } : {}) })}</p>;
  })();
  /** The service each text-model provider asks. */
  const TEXT_SERVICE: Readonly<Record<string, TextModelService>> = { openai_text: 'openai', gemini_text: 'gemini', openai_compatible: 'compatible' };
  const notesEntry = notesProvider ? entries[notesProvider.id] : undefined;
  const notesTextService = notesProvider ? TEXT_SERVICE[notesProvider.id] : undefined;

  // Granite Speech is a local model: when the local transcription and translation choices are the same Granite
  // Speech model, today's code turns speech straight into the translation (Plan 4, Task 3).
  const graniteDirect = (() => {
    if (lineUp?.transcription !== 'local_inference' || lineUp.translation !== 'local_inference') return false;
    const local = entries.local_inference;
    const selections = (local?.settings as { selections?: Selections } | undefined)?.selections;
    if (!local || !selections) return false;
    const chosen = selections[directionKey(local.pair.source, local.pair.target)];
    const id = chosen?.asr.modelId;
    return Boolean(id) && chosen?.translation.modelId === id && getManifestEntry(id!)?.asrEngine === 'granite-speech';
  })();

  // Speech is used this time when a running leg is read aloud; idle, its stage says why and, when a word above can
  // still be switched to hearing, how.
  // A side that only transcribes reads nothing aloud.
  const speechIdle = !((hearing.myLegRuns && mineTranslates && hearing.otherOn) || (hearing.theirLegRuns && theirsTranslates && hearing.themOn));
  const canHear = sentenceShown && ((hearing.myLegRuns && !theirs.blocked) || (hearing.theirLegRuns && !mine.blocked));
  const speechUnusedNote = (
    <p className="lineup-stage__unused">
      <span>{t('settingsPage.lineup.speechNotUsed', 'Nothing is read aloud this time: the translation shows as text only.')}</span>
      {canHear && <span>{t('settingsPage.lineup.speechHowToHear', 'To have it read aloud, choose “hear” in the sentence above.')}</span>}
    </p>
  );

  return (
    <div className="lineup-category">
      <SpeechSection locked={locked} />
      <div className="config-section lineup-section" id="lineup-section">
        <h3 className="settings-subhead">
          <span>{t('settingsPage.lineup.title', 'Line-up')}</span>
          <small>{t('settingsPage.lineup.hint', 'Which service does each stage')}</small>
        </h3>
        {localEngineNotice}
        {cards.map((stages) => {
          const first = stages[0];
          const id = lineUp?.[first] ?? '';
          const option = caps(id);
          // The stages this service serves with this one in this line-up and the card does not hold (not next to it):
          // named under the choice. A stage it must serve too and another service was given is not joined with this
          // one: the refusal says so on its card, and neither the line nor the frame of a joint card is drawn.
          const partners = option ? goesWith(option, first).filter((s) => !stages.includes(s) && lineUp?.[s] === id) : [];
          const joint = stages.length > 1;
          // One connection carries the card's stages, and yet they can be parted: Soniox's translation can be given
          // to another service, which its transcription then stands beside. The later stages get a choice of their own.
          const partable = joint && !option?.joint;
          const titleOf = (stage: RunStage) => t(`settingsPage.lineup.stages.${stage}`, STAGE_TITLES[stage]);
          const title = joint ? [titleOf(first), ...stages.slice(1).map(stageName)].join(t('settingsPage.lineup.and', ' and ')) : titleOf(first);
          // Transcribing only (no running side translates), translation and speech are not used; the speech stage is
          // also not used when nothing a running leg says is read aloud.
          const notUsed = (stage: RunStage) => transcriptionOnly && stage !== 'transcription';
          const idle = (stage: RunStage) => notUsed(stage) || (stage === 'speech' && speechIdle);
          // Why the line-up cannot run a session now, on the card of the stage it is about.
          // On the speech card, first: that the voice changed with the last choice.
          const refusalLine = (stage: RunStage) => (
            <>
              {/* News, in the secondary text colour: the voice followed, nothing is wrong and nothing is a standing rule. */}
              {stage === 'speech' && followed && <p className="lineup-stage__joint lineup-stage__joint--news" role="status">{followed}</p>}
              {refusal?.stage === stage && <p className="lineup-stage__refusal" role="status">{noticeText(t, refusal)}</p>}
            </>
          );
          // A stage is one row, as on the General page (owner, 2026-12-09): its name and state on the left, the service
          // chosen for it on the right. Where the window is narrow the row falls back to one under the other (the stylesheet).
          const row = (left: ReactNode, choice: ReactNode) => <div className="lineup-stage__row">{left}{choice}</div>;
          const head = (stage: RunStage) => (
            <div className="lineup-stage__head">
              <span className="lineup-stage__name">{titleOf(stage)}</span>
              {(refusal?.stage === stage ? refusalTag(refusal.code) : undefined) ?? (idle(stage)
                ? <em className="lineup-stage__state is-unused">{t('settingsPage.lineup.state.notUsed', 'Not used this time')}</em>
                : stateTag(id, { stage }))}
            </div>
          );
          // Idle: why the line-up cannot run, and why the stage is not used; no options (the choice stays for next time).
          const idleBody = (stage: RunStage) => (
            <>
              {refusalLine(stage)}
              {notUsed(stage)
                ? <p className="lineup-stage__unused"><span>{t('settingsPage.lineup.onlyTranscribes', 'This session only transcribes. Turn Translate back on above to translate.')}</span></p>
                : speechUnusedNote}
            </>
          );
          // What one stage of the card says about itself, then its own options. Speech not used this time: why, and
          // no options (the choice stays, for when something is read aloud again).
          const stageBody = (stage: RunStage) => (idle(stage) ? idleBody(stage) : (
            <>
              {stage === 'transcription' && graniteDirect && (
                <p className="lineup-stage__joint">
                  <Link2 size={12} aria-hidden="true" />
                  {t('settingsPage.lineup.granite', 'With translation: Granite Speech turns speech straight into the translation.')}
                </p>
              )}
              {/* Every recognition that also does files (Soniox with a key, and Kizuna AI's Soniox through the sign-in) says so. */}
              {stage === 'transcription' && isElectron() && providers.some((p) => p.id === lineUp?.transcription && p.fileRecognition) && (
                <p className="lineup-stage__joint">
                  <AudioLines size={12} aria-hidden="true" />
                  {t('settingsPage.lineup.alsoFiles', 'Also transcribes imported files and records again.')}
                </p>
              )}
              {(() => {
                // The word list goes to the services that hear and translate: over a service's limit, its first stage says so.
                if (stage !== 'transcription' && stage !== 'translation') return null;
                const id = lineUp?.[stage] ?? null;
                if (stage === 'translation' && id === lineUp?.transcription) return null;
                const service = wordServiceOf(id);
                if (!service) return null;
                // A model that takes no word list: said, not left silent (the list is not sent to it).
                if (service === 'gemini' && wordEntries.length > 0 && !modelTakesWords('gemini', geminiModel)) {
                  return (
                    <p className="lineup-stage__joint">
                      <ListX size={12} aria-hidden="true" />
                      {t('settingsPage.lineup.wordsUnused', 'Word list: this model cannot use it.')}
                    </p>
                  );
                }
                const leftOut = wordsFor(service, wordEntries, wordBackground).leftOut;
                if (leftOut === 0) return null;
                return (
                  <p className="lineup-stage__joint">
                    <ListX size={12} aria-hidden="true" />
                    {t('settingsPage.lineup.wordsLeftOut', 'Word list: {{count}} entries over this service’s limit are left out.', { count: leftOut })}
                  </p>
                );
              })()}
              {/* One side translates, the other only transcribes: whose words this stage serves (spec 2026-12-12 §6.4),
                  said once a card, on its translation, else on its speech. */}
              {servesOnly && (stage === 'translation' || (stage === 'speech' && !stages.includes('translation'))) && (
                <p className="lineup-stage__joint lineup-stage__serves">
                  {servesOnly === 'speaker'
                    ? t('settingsPage.lineup.usedOnlyForMe', 'Used only for what I say this time.')
                    : t('settingsPage.lineup.usedOnlyForThem', 'Used only for what the other side says this time.')}
                </p>
              )}
              {refusalLine(stage)}
              {checkWords(stage)}
              {stageOptions(stage, id, stages)}
            </>
          ));
          const selectFor = (stage: RunStage, label: string) => {
            const options = optionsFor(stage).map((m) => (m.id === lineUp?.[stage] ? withKey(m, providers.find((p) => p.id === m.id)) : m));
            // The select shows a copy of the chosen option made when it was chosen: drawn anew when what the chosen
            // service needs changes here (a sign-in through the title bar), or its key does (another preset), so the copy never says it still needs it.
            const shown = options.find((m) => m.id === lineUp?.[stage]);
            return (
              <select key={`${stage}:${shown?.needs ?? ''}:${shown?.usedKey ?? ''}`} className="select-dropdown provider-select" value={lineUp?.[stage] ?? ''} disabled={locked} aria-label={label}
                onChange={(e) => void choose(stage, e.target.value)}>
                {rich && <button type="button"><selectedcontent /></button>}
                {options.map((m) => <ProviderOption key={m.id} model={m} rich={rich} />)}
              </select>
            );
          };
          // The card's choice: over a card whose stages change together; in one whose translation can be given to another
          // service, under the first stage's name, as each stage's choice is (owner, 2026-11-28). Named for both stages
          // there too: another service chosen in it takes the translation that goes with it.
          const select = selectFor(first, title);
          const partnersLine = partners.length > 0 && (
            <p className="lineup-stage__joint">
              <Link2 size={12} aria-hidden="true" />
              {t('settingsPage.lineup.joint', 'Goes with {{stages}} over one connection; they change together.', { stages: partners.map(stageName).join(t('settingsPage.lineup.and', ' and ')) })}
            </p>
          );
          return (
            // A card per stage (the mock's): its name and state on one line, the choice under them. The stages one
            // provider carries over one connection share one card (owner, 2026-11-17): the line saying so and the one
            // choice on top, then a part per stage, each with its name and state and its own options under them (the
            // options are not merged). Stages that merely use the same provider keep their own cards.
            // The card holding the transcription is the `lineup-transcription` target: what importing a recording needs.
            // `data-stages` lets a target name any stage of a shared card: `lineup-translation` finds the card holding it.
            // Each stage's part of a shared card is `lineup-<stage>-part`, where the drawing's stage names go.
            <Fragment key={stages.join('+')}>
            <div className={`lineup-stage${joint || partners.length > 0 ? ' is-joint' : ''}`}
              id={`lineup-${first}-section`} data-stages={stages.join(' ')}>
              {joint ? (
                <>
                  <p className="lineup-stage__joint">
                    <Link2 size={12} aria-hidden="true" />
                    {partable
                      ? t('settingsPage.lineup.partableCard', '{{stages}} go over one connection. Another service can do the translation: choose it below.', { stages: title })
                      : t('settingsPage.lineup.jointCard', '{{stages}} go over one connection; they change together.', { stages: title })}
                  </p>
                  {/* The one choice of stages that change together, named for all of them. */}
                  {!partable && row(<div className="lineup-stage__head"><span className="lineup-stage__name">{title}</span></div>, select)}
                  {partnersLine}
                  {stages.map((stage) => (
                    <div className="lineup-stage__part" key={stage} id={`lineup-${stage}-part-section`}>
                      {/* A stage that can be given to another service keeps a choice of its own in the shared card. */}
                      {partable ? row(head(stage), stage === first ? select : selectFor(stage, titleOf(stage))) : head(stage)}
                      {stageBody(stage)}
                    </div>
                  ))}
                </>
              ) : (
                <>
                  {row(head(first), select)}
                  {partnersLine}
                  {stageBody(first)}
                </>
              )}
            </div>
            {/* Between the translation and the speech, as it runs; no stage of its own: no session needs it. */}
            {stages.includes('translation') && <OptimizeSpeech locked={locked} />}
            </Fragment>
          );
        })}
        {isElectron() && (
          <div className="lineup-stage" id="lineup-notes-section">
            {/* One row, as the other stages (owner, 2026-12-09). */}
            <div className="lineup-stage__row">
              <div className="lineup-stage__head">
                <span className="lineup-stage__name">{t('settingsPage.lineup.stages.summarisation', 'Notes')}</span>
                {kizunaChosen
                  ? kizunaNotesState.ok
                    ? <em className="lineup-stage__state is-ready">{kizunaNotesState.text}</em>
                    : <button type="button" className="lineup-stage__state lineup-stage__state--link" onClick={() => navigateToSettings('user-account')}>{kizunaNotesState.text}</button>
                  : stateTag(notesProvider?.id ?? notesService, { readiness: notesReadiness, target: notesService })}
              </div>
              {/* Drawn like the other stages' choices (owner, 2026-11-17): an icon, the name, a line about writing notes. */}
              <select key={`notes:${shownNotes?.needs ?? ''}:${shownNotes?.usedKey ?? ''}`} className="select-dropdown provider-select" value={notesService} disabled={locked} aria-label={t('settingsPage.lineup.stages.summarisation', 'Notes')}
                onChange={(e) => void chooseNotes(e.target.value)}>
                {rich && <button type="button"><selectedcontent /></button>}
                {notesOptions.map((m) => <ProviderOption key={m.id} model={m} rich={rich} />)}
              </select>
            </div>
            {/* Kizuna AI's prices where Kizuna AI writes the notes, not under OpenAI's own key (the owner, 2026-11-17). */}
            {kizunaChosen && auth.signedIn && notesPricing && (
              <p className="lineup-stage__joint">{t('settingsPage.lineup.notesKizunaPrice', 'Kizuna AI estimates: live notes about {{live}} an hour, notes after a session about {{after}} an hour, paid from the balance that pays for your sessions.', { live: perHour(notesPricing.liveUsdPerHour), after: perHour(notesPricing.afterSessionUsdPerHour) })}</p>
            )}
            {/* Where OpenAI would write them and has no key. */}
            {notesService === OPENAI_NOTES && !openAiKeyed && <p className="lineup-stage__joint">{t('settingsPage.lineup.notesNeedKey', 'Add an OpenAI key in Accounts and keys to have notes written.')}</p>}
            {/* Gemini's text model or a compatible service without what it needs: the notes service only by choice. */}
            {notesService === GEMINI_NOTES && notesMissing === 'key' && <p className="lineup-stage__joint">{t('settingsPage.lineup.notesNeedGeminiKey', 'Add a Gemini key in Accounts and keys to have notes written.')}</p>}
            {notesService === COMPATIBLE_NOTES && notesMissing === 'address' && <p className="lineup-stage__joint">{t('settingsPage.lineup.notesNeedAddress', "Add the compatible service's address in Accounts and keys to have notes written.")}</p>}
            {/* Signed out where Kizuna AI writes the notes: chosen on purpose, adding a key does not change the choice, so
                the line says to choose OpenAI here too (review); by default, a key is enough. */}
            {kizunaOffered && !auth.signedIn && (lineUp?.summarisation === KIZUNA_NOTES
              ? <p className="lineup-stage__joint">{openAiKeyed
                ? t('settingsPage.lineup.notesNeedSignInOrChoose', 'Sign in, or choose OpenAI here, to have notes written.')
                : t('settingsPage.lineup.notesNeedSignInOrKeyAndChoose', 'Sign in, or add an OpenAI key in Accounts and keys and choose OpenAI here, to have notes written.')}</p>
              : kizunaChosen && !openAiKeyed && <p className="lineup-stage__joint">{t('settingsPage.lineup.notesNeedSignInOrKey', 'Sign in, or add an OpenAI key in Accounts and keys, to have notes written.')}</p>)}
            {notesCheckWords}
            {/* The service's notes model and reasoning (text models, part C), folded as a stage's options are. */}
            {notesProvider && notesEntry && notesTextService && (
              <div className="lineup-stage__options" id="lineup-options-notes">
                <button type="button" className="lineup-options__fold" aria-expanded={notesOpen} onClick={() => setNotesOpen(!notesOpen)}>
                  {notesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  {t('settingsPage.lineup.options', '{{provider}} options', { provider: notesName })}
                </button>
                {notesOpen && (
                  <div className="lineup-stage__options-body">
                    <TextModelSettingsView service={notesTextService} stage="notes" settings={notesEntry.settings as TextModelSettings}
                      update={(patch) => useProviderStore.getState().updateSettings(notesProvider, patch)} disabled={locked}
                      models={notesReadiness.state === 'ready' ? notesReadiness.models : []}
                      account={{ credentials: notesEntry.credentials, auth }} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
