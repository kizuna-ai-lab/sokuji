/** The timeline in words: what each lane, block and cut is, for its label and for the line under the timeline. */
import type { TFunction } from 'i18next';
import type { LegName } from '../../lib/conversation/types';
import type { LatencySetting } from '../../lib/run/types';
import { KIZUNA_POLISH } from '../../lib/textModel/kizunaPolish';
import type { Block, Cut, LaneId } from '../../lib/trial/timeline';
import { providerNameKey } from '../../providers/nameKey';

/** Seconds as the interface's language writes them: "1.5". */
export function seconds(ms: number, language: string, digits = 1): string {
  return new Intl.NumberFormat(language.replace('_', '-'), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.max(0, ms) / 1000);
}

/** The name a service has in the rest of the app. */
export const serviceName = (t: TFunction, id: string): string => (id === KIZUNA_POLISH ? 'Kizuna AI' : t(providerNameKey(id), id));

const LEVELS: readonly unknown[] = ['low', 'medium', 'high', 'auto'];

/** A setting's value with its unit, no more exact than it is: "0.4 s", "1.8×", "High". `polish`: the value names a service. */
export function valueName(t: TFunction, language: string, values: LatencySetting['values'], value: string | number | boolean, polish = false): string {
  if (polish) return value === '' ? t('common.off', 'Off') : serviceName(t, String(value));
  if (typeof value === 'boolean') return value ? t('common.on', 'On') : t('common.off', 'Off');
  if (typeof value === 'string') return LEVELS.includes(value.toLowerCase()) ? t(`settings.${value.toLowerCase()}`, value) : value;
  const number = (n: number) => new Intl.NumberFormat(language.replace('_', '-'), { maximumFractionDigits: 3 }).format(n);
  switch (values.kind === 'range' ? values.unit : '') {
    case 'ms': return t('trial.seconds', '{{n}} s', { n: number(value / 1000) });
    case 's': return t('trial.seconds', '{{n}} s', { n: number(value) });
    case 'x': return `${number(value)}×`;
    default: return number(value);
  }
}

export function laneName(t: TFunction, lane: LaneId | 'before', side: LegName): string {
  const mine = side === 'speaker';
  switch (lane) {
    case 'speech': return mine ? t('trial.lane.speechMine', 'You say') : t('trial.lane.speechTheirs', 'The other side says');
    case 'understand': return t('trial.lane.understand', 'Recognise and translate');
    case 'recognise': return t('trial.lane.recognise', 'Recognise');
    case 'translate': return t('trial.lane.translate', 'Translate');
    case 'service': return t('trial.lane.service', 'Translate and speak');
    case 'polish': return t('trial.lane.polish', 'Polish');
    case 'queue': return t('trial.lane.queue', 'Queue');
    case 'wait': return t('trial.lane.wait', 'Wait for more words');
    case 'voice': return t('trial.lane.voice', 'Make the voice');
    case 'heard': return mine ? t('trial.lane.heardMine', 'The other side hears') : t('trial.lane.heardTheirs', 'I hear');
    case 'shown': return t('trial.lane.shown', 'Translation shown');
    case 'source-text': return t('trial.lane.sourceText', 'Original arrives');
    case 'target-text': return t('trial.lane.targetText', 'Translation arrives');
    case 'before': return t('trial.lane.before', 'Last try');
  }
}

/** What happened in a block, short: it starts the block's label. */
export function blockName(t: TFunction, { lane, part, original }: Pick<Block, 'lane' | 'part' | 'original'>, released: boolean): string {
  if (part === 'cut-wait') return released ? t('trial.block.releaseWait', 'Closing the sentence after you let go') : t('trial.block.cutWait', 'Waiting for the sentence to be over');
  if (part === 'before-voice') return t('trial.block.beforeVoice', 'Waiting for the voice to finish the sentence before');
  if (part === 'before-playing') return t('trial.block.beforePlaying', 'Waiting for the sentence before to be played');
  if (original) return t('trial.block.original', 'Your own voice, sent as it is');
  switch (lane) {
    case 'understand': return t('trial.block.understand', 'Recognising and translating');
    case 'recognise': return t('trial.block.recognise', 'Recognising');
    case 'translate': return t('trial.block.translate', 'Translating');
    case 'service': return t('trial.block.service', 'The service translates and makes the voice');
    case 'polish': return t('trial.block.polish', 'Polishing the translation');
    case 'wait': return t('trial.block.wait', 'Waiting for more words');
    case 'voice': return t('trial.block.voice', 'Making the voice');
    case 'heard': return t('trial.block.heard', 'Translated speech');
    case 'shown': return t('trial.block.shown', 'The translation on screen');
    case 'source-text': return t('trial.block.sourceText', 'Original text arrives');
    case 'target-text': return t('trial.block.targetText', 'Translated text arrives');
    default: return t('trial.block.queue', 'Waiting in the queue');
  }
}

/** Why a block is there, in one sentence; null where its name says it all. */
export function blockReason(t: TFunction, { lane, part }: Pick<Block, 'lane' | 'part'>, released: boolean, side: LegName): string | null {
  if (part === 'cut-wait') {
    if (released) return t('trial.why.releaseWait', 'You had let go, and the service took this long to close the sentence.');
    return side === 'speaker'
      ? t('trial.why.cutWaitMine', 'You had stopped, and the service was waiting to see whether you would go on.')
      : t('trial.why.cutWaitTheirs', 'They had stopped, and the service was waiting to see whether they would go on.');
  }
  if (part === 'before-voice') return t('trial.why.beforeVoice', 'The translation was there, and the voice was still busy with the one before.');
  if (part === 'before-playing') return t('trial.why.beforePlaying', 'The speech was ready, and the one before was still being played.');
  switch (lane) {
    case 'wait': return t('trial.why.wait', 'The translation was there, and the voice waited for more of it so that the speech does not break up.');
    case 'voice': return t('trial.why.voice', 'The voice needed this long to start speaking.');
    case 'service': return t('trial.why.service', 'The service does all of this by itself. What happens inside cannot be seen from here.');
    default: return null;
  }
}

/** A block of text that arrived is a moment, not a stretch. */
export const isMoment = ({ lane }: Pick<Block, 'lane'>): boolean => lane === 'source-text' || lane === 'target-text';

/** "Waiting for more words, 1.5 s, from 7.2 s". */
export function blockTitle(t: TFunction, language: string, block: Pick<Block, 'lane' | 'part' | 'original' | 'fromMs' | 'toMs'>, released: boolean): string {
  const name = blockName(t, block, released);
  const at = seconds(block.fromMs, language);
  return isMoment(block) || block.toMs === block.fromMs
    ? t('trial.momentTitle', '{{name}} at {{at}} s', { name, at })
    : t('trial.blockTitle', '{{name}}, {{long}} s, from {{at}} s', { name, at, long: seconds(block.toMs - block.fromMs, language) });
}

export function cutTitle(t: TFunction, language: string, { atMs, about, kind }: Pick<Cut, 'atMs' | 'about' | 'kind'>): string {
  const at = seconds(atMs, language);
  if (kind === 'release') return t('trial.cut.release', 'You let go here, at {{at}} s', { at });
  if (about) return t('trial.cut.about', 'The service cut about here, at {{at}} s', { at });
  return t('trial.cut.here', 'The service cut here, at {{at}} s', { at });
}

export function cutReason(t: TFunction, { about, kind, midSentence }: Pick<Cut, 'about' | 'kind' | 'midSentence'>, side: LegName): string {
  if (kind === 'release') return t('trial.why.release', 'Letting go ends the sentence.');
  const why = about
    ? t('trial.why.cutAbout', 'The service decided that a sentence ended, and does not say exactly where.')
    : t('trial.why.cut', 'The service decided that a sentence ended here.');
  if (!midSentence) return why;
  return `${why} ${side === 'speaker'
    ? t('trial.why.midSentenceMine', 'You may still have been in the middle of it, and then the translation is broken in two.')
    : t('trial.why.midSentenceTheirs', 'They may still have been in the middle of it, and then the translation is broken in two.')}`;
}
