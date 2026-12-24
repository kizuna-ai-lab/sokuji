import { identityWire } from '../../lib/language/wire';
import type { Provider } from '../../lib/provider/types';
import type { NativeDevice } from '../../lib/local-inference/native/nativeCatalog';
import type { Selections } from '../../lib/local-inference/selection/types';
import { getLocalInferenceLanguages, getLocalInferenceTargetLanguages } from '../../lib/local-inference/modelManifest';

/**
 * Local Native's `S`: the old slice's fields under their old names, so each
 * saved value is read under the same `settings.localNative.<field>` key, as
 * it is (#578 ruling 7). The pair and the turn mode are global now and left
 * out; `participantSystemPrompt` is LocalInference's rule for the reverse
 * direction, new here.
 */
export interface LocalNativeSettings {
  /** Per-direction model choices, keyed `src→tgt`. '' in any stage means auto; `variant` pins a quant. */
  selections: Selections;
  /** `builtin:<name>`, `custom:<id>`, or '' for the per-language default. One value for every TTS model. */
  ttsVoice: string;
  asrDevice: NativeDevice;
  translationDevice: NativeDevice;
  ttsDevice: NativeDevice;
  /** true = Simple (default), false = Advanced. */
  useTemplateMode: boolean;
  /** Advanced-mode speaker prompt (default ''). */
  systemPrompt: string;
  /** Advanced-mode prompt for the reverse direction (default '', empty = the speaker's). */
  participantSystemPrompt: string;
  /** Re-run the offline recognizer during speech so text appears sooner (default on; streaming models ignore it). */
  liveText: boolean;
  /** Leave fillers, repetitions and false starts out of the transcript (default off; only a model whose catalog entry says `cleanTranscript` acts on it). */
  removeFillers: boolean;
  /** Number the people of the other side, once two are heard (default on; it does nothing until its model is downloaded). */
  speakerLabelsOther: boolean;
  /** Number the people of the user's own side, for several at one microphone (default off). */
  speakerLabelsMine: boolean;
}

export const LOCAL_NATIVE_DEFAULTS: LocalNativeSettings = {
  selections: {},
  ttsVoice: '',
  asrDevice: 'auto',
  translationDevice: 'auto',
  ttsDevice: 'auto',
  useTemplateMode: true,
  systemPrompt: '',
  participantSystemPrompt: '',
  liveText: true,
  removeFillers: false,
  speakerLabelsOther: true,
  speakerLabelsMine: false,
};

const DEVICES: readonly NativeDevice[] = ['auto', 'cpu', 'gpu'];
/** A stored compute device as this version reads it: 'cuda' was 'gpu' before its rename; anything else unknown is Auto. */
const deviceOf = (v: unknown): NativeDevice =>
  v === 'cuda' ? 'gpu' : DEVICES.includes(v as NativeDevice) ? (v as NativeDevice) : 'auto';

/**
 * What was stored, as this version's settings: each field as it is, but a compute device an earlier build wrote
 * that this one does not know (the slot's device badge and the engine read only auto, cpu and gpu).
 */
export function migrateLocalNativeSettings(stored: Readonly<Record<string, unknown>>): LocalNativeSettings {
  const s = stored as unknown as LocalNativeSettings;
  return {
    ...s, asrDevice: deviceOf(s.asrDevice), translationDevice: deviceOf(s.translationDevice), ttsDevice: deviceOf(s.ttsDevice),
    liveText: s.liveText !== false, removeFillers: s.removeFillers === true,
    speakerLabelsOther: s.speakerLabelsOther !== false, speakerLabelsMine: s.speakerLabelsMine === true,
  };
}

/**
 * The old descriptor's list (`getLocalInferenceLanguages`): the languages a
 * speech-recognition model and a speech-synthesis model both support. The
 * target list leaves out the chosen source. Never `AUTO`. `initial` matches
 * the old slice's defaults (`ja` → `en`).
 */
export const localNativeLanguages: Provider<LocalNativeSettings, never, never>['languages'] = {
  sources: () => getLocalInferenceLanguages(),
  targets: (source) => getLocalInferenceTargetLanguages(source),
  initial: () => ({ source: 'ja', target: 'en' }),
  // Each sidecar engine turns the app code into its model's own form.
  wire: identityWire(),
};
