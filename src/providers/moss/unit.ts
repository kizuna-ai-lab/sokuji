/** MOSS's voice as a unit that only speaks: it reads the translations of whichever unit makes them. */
import { SP } from '../../lib/lineup/types';
import { sameStages } from '../../lib/plan/types';
import type { UnitDefinition } from '../../lib/run/types';
import { mossLanguage } from './languages';
import type { MossCredentials, MossSettings } from './settings';
import { startMossSpeech, type MossSpeechConfig, type MossSpeechDeps } from './speech';

export function createMossSpeechUnit(deps: MossSpeechDeps = {}): UnitDefinition<MossSettings, MossCredentials, MossSpeechConfig> {
  return {
    id: 'speech',
    occupies: (_s, want) => (sameStages(SP, want) ? SP : null),
    capabilities: () => ({
      // Whether a leg is read aloud is the user's switch to say, as it is for every service that only speaks.
      speech: 'optional',
      turns: ['auto', 'manual'],
      boundaries: 'silence',
      textInput: false,
      faceToFace: true,
      participantSpeech: true,
      speaks: (language) => mossLanguage(language) !== null,
    }),
    build: (context, s) => (context.speech ? { model: s.model, voices: s.voices } : { off: true }),
    describe: (c) => (c.off ? {} : { ttsModel: c.model }),
    startSpeech: (request, events) => startMossSpeech(request, events, deps),
  };
}

export const mossSpeechUnit = createMossSpeechUnit();
