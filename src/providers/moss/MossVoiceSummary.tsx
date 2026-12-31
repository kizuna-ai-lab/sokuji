import type { VoiceSummaryProps } from '../../lib/provider/types';
import { mossVoiceFor, type MossSettings } from './settings';

/** The voice a spoken leg reads in, by its own name; nothing without a pair to know the language from. */
export function MossVoiceSummary({ settings, pair, leg }: VoiceSummaryProps<MossSettings>) {
  return pair ? <>{mossVoiceFor(settings.voices, leg === 'speaker' ? pair.target : pair.source).name}</> : null;
}
