import type { TurnDetectionSettings } from '../turn/turnDetectionSettings';
import { SPEED_OFF, type PlaybackSpeed } from '../audio/speed/setting';
import type { LanguagePair, SessionWords, SharedSettings } from '../run/types';

/**
 * What every builder may read beyond its own settings, resolved once per
 * run: the segmentation pauses, which direction is the participant's, and
 * the display segmentation. The participant's direction is the pair's
 * reverse as the provider states it (`reversedPair`; Stage 2 Palabra,
 * ruling 9), null when the pair has none. The system instructions are each
 * provider's own setting (Stage 2 Gemini, ruling 4;
 * `src/lib/provider/instructions.ts`).
 */
export function buildSharedSettings(
  participant: LanguagePair | null,
  pauses: SharedSettings['pauses'],
  segmentation: SharedSettings['segmentation'],
  faceToFace = false,
  words?: SessionWords,
  turnDetection?: TurnDetectionSettings,
  speed: PlaybackSpeed = SPEED_OFF,
  webgpuHallucinationFilter = true,
): Omit<SharedSettings, 'models'> {
  const hasWords = !!words && (words.entries.length > 0 || words.background.trim() !== '');
  return {
    pauses,
    segmentation,
    speed,
    reversed: (direction) => participant !== null && direction.source === participant.source && direction.target === participant.target,
    ...(faceToFace ? { faceToFace: true } : {}),
    ...(hasWords ? { words } : {}),
    ...(turnDetection ? { turnDetection } : {}),
    ...(webgpuHallucinationFilter === false ? { webgpuHallucinationFilter: false } : {}),
  };
}
