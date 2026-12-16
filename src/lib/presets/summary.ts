/**
 * What a preset is shown as: its mode and language pair (spec 2026-12-15 §6). The pair is the line-up's intent, the two
 * `settings.common.*Language` keys a preset holds; the current preset's summary is the live one.
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { parseCode } from '../language/code';
import { pairDirection } from '../language/pairDirection';
import { useLanguageLabel } from '../language/useLanguageLabel';
import useAudioStore, { type AudioMode } from '../../stores/audioStore';
import { PAIR_KEYS, useProviderStore } from '../../stores/providerStore';

export interface PresetSummary {
  mode: AudioMode;
  source: string;
  target: string;
}

const MODES: readonly AudioMode[] = ['speaker', 'participant', 'both'];
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function summaryOf(values: Readonly<Record<string, unknown>>): PresetSummary {
  const mode = values['audio.mode'];
  return {
    mode: MODES.includes(mode as AudioMode) ? (mode as AudioMode) : 'speaker',
    source: text(values[PAIR_KEYS.source]),
    target: text(values[PAIR_KEYS.target]),
  };
}

/** The summary of the settings as they are now. */
export function useLiveSummary(): PresetSummary {
  const mode = useAudioStore((s) => s.mode);
  const source = useProviderStore((s) => s.intent?.source ?? '');
  const target = useProviderStore((s) => s.intent?.target ?? '');
  return { mode, source, target };
}

const ARROWS = { into: '→', from: '←', both: '⇄' } as const;

/** `"<mode> · <source> <arrow> <target>"`; a pair code names its two languages once, `<mode> · a ⇄ b`. */
export function useSummaryText(): (s: PresetSummary) => string {
  const { t } = useTranslation();
  const label = useLanguageLabel();
  return useCallback((s: PresetSummary) => {
    const mode = s.mode === 'participant' ? t('modePicker.modeParticipants', 'Other')
      : s.mode === 'both' ? t('modePicker.modeBoth', 'Both')
        : t('modePicker.modeYou', 'Me');
    const both = s.source === s.target ? parseCode(s.source) : null;
    let pair = '';
    if (both?.kind === 'pair') pair = `${label(both.a)} ${ARROWS.both} ${label(both.b)}`;
    else if (s.source === s.target) pair = s.source ? label(s.source) : '';
    else if (s.source && s.target) pair = `${label(s.source)} ${ARROWS[pairDirection(s.mode, false)]} ${label(s.target)}`;
    else pair = label(s.source || s.target);
    return pair ? `${mode} · ${pair}` : mode;
  }, [t, label]);
}
