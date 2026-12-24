/**
 * The speaker-label model: who spoke when, beside a recognition model and never in its place, so it is not an ASR card
 * and no language picks it. One card; the app offers it with the speaker-label switches.
 */
import { asrModelCard, deployment, license, type ModelBase } from './types';

export const SPEAKER_MODEL_ID = 'nemotron-3-diarization';

const FILE = 'handy-computer/Nemotron-3-Diarization-gguf/Nemotron-3-Diarization-Q8_0.gguf';
const BYTES = 108_664_384;
const AT = { estBytes: BYTES, revision: 'dfb4385f5adcd8a108821404b787dbf3835b4590' };

const CARD: ModelBase = asrModelCard(
  SPEAKER_MODEL_ID,
  'Nemotron 3 Diarization',
  ['multi'],
  ['gpu-vulkan', 'gpu-metal', 'cpu'].map((tier) => deployment('native_diar', tier, 'q8_0', FILE, 2, AT)),
  {
    recommended: true, sizeBytes: BYTES, graphFamily: 'nemotron3_diar',
    // Permissive: whoever downloads it takes it from its publisher, licence and notice beside it.
    license: license({
      spdx: 'OpenMDW-1.1', name: 'OpenMDW License Agreement 1.1', url: 'https://openmdw.ai/license/1-1/',
      nonCommercial: false, requiresConsent: false, sourceRepo: 'nvidia/Nemotron-3-Diarization', attribution: 'NVIDIA',
    }),
  },
);

export const speakerModel = (id: string = SPEAKER_MODEL_ID): ModelBase | null => (id === SPEAKER_MODEL_ID ? CARD : null);
