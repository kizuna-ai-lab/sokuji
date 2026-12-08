import { useTranslation } from 'react-i18next';
import type { SettingsProps } from '../../lib/provider/types';
import { PalabraVoiceField } from './PalabraVoiceField';
import { DESIRED_QUEUE_RANGE, effectiveQueue, MAX_QUEUE_RANGE, maxQueueFloor, type PalabraSettings as S } from './settings';
import { SP, TR_TL } from '../../lib/lineup/types';
import { StagePart } from '../../components/providers/stageParts';
import { OnOffSwitch } from '../../components/providers/OnOffSwitch';

/** Each leg's voice as its run speaks it (`config.ts`): moved beside the voice library. */
export { PalabraVoiceSummary } from './PalabraVoiceSummary';

/**
 * Palabra AI's own settings (D18): the old UI's Palabra sections
 * (`ProviderSpecificSettings.tsx:1296-1463`) in their old order — the voice
 * (the voice library, `PalabraVoiceField`), speech processing, and the audio buffer. The
 * silence threshold is its `TurnDetection`; the pair is the generic
 * section's; the credentials and their mode the credential form's. The
 * buffer shows what a session asks for: the max slider's floor follows the
 * target, and a stored max not above it shows raised (ruling 10). The three
 * English-only tooltips are gone (ruling 10); no new locale key.
 */
export function PalabraSettingsView({ settings, update, disabled = false, participantSpeaks = false, pair, account, preview }: SettingsProps<S>) {
  const { t } = useTranslation();
  const queue = effectiveQueue(settings);
  const splitter = t('settings.sentenceSplitter', 'Sentence Splitter');
  const partials = t('settings.translatePartialTranscriptions', 'Translate Partial Transcriptions');
  const desired = t('settings.desiredQueueLevel', 'Target Audio Buffer');
  const max = t('settings.maxQueueLevel', 'Max Audio Buffer');
  return (
    <>
      <StagePart stages={SP}>
      <PalabraVoiceField
        settings={settings} update={update} disabled={disabled}
        pair={pair} account={account} participantSpeaks={participantSpeaks} preview={preview}
      />
      </StagePart>
      <StagePart stages={TR_TL}>
      <div className="settings-section">
        <h2>{t('settings.speechProcessing', 'Speech Processing')}</h2>
        {/* On/off as a switch, as on the General page (owner, 2026-12-09). */}
        <div className="setting-item">
          <div className="setting-label">
            <span>{splitter}</span>
          </div>
          <OnOffSwitch label={splitter} value={settings.sentenceSplitterEnabled} onChange={(sentenceSplitterEnabled) => update({ sentenceSplitterEnabled })} disabled={disabled} />
        </div>
        <div className="setting-item">
          <div className="setting-label">
            <span>{partials}</span>
          </div>
          <OnOffSwitch label={partials} value={settings.translatePartialTranscriptions} onChange={(translatePartialTranscriptions) => update({ translatePartialTranscriptions })} disabled={disabled} />
        </div>
      </div>
      </StagePart>
      <StagePart stages={SP}>
      <div className="settings-section">
        <h2>{t('settings.queueConfiguration', 'Audio Buffer Configuration')}</h2>
        <div className="setting-item">
          <div className="setting-label">
            <span>{desired}</span>
            <span className="setting-value">{(queue.desiredMs / 1000).toFixed(1)}s</span>
          </div>
          <input
            type="range" aria-label={desired}
            min={DESIRED_QUEUE_RANGE.min} max={DESIRED_QUEUE_RANGE.max} step={DESIRED_QUEUE_RANGE.step}
            value={queue.desiredMs}
            onChange={(e) => update({ desiredQueueLevelMs: parseInt(e.target.value, 10) })}
            className="slider" disabled={disabled}
          />
        </div>
        <div className="setting-item">
          <div className="setting-label">
            <span>{max}</span>
            <span className="setting-value">{(queue.maxMs / 1000).toFixed(1)}s</span>
          </div>
          <input
            type="range" aria-label={max}
            min={maxQueueFloor(queue.desiredMs)} max={MAX_QUEUE_RANGE.max} step={MAX_QUEUE_RANGE.step}
            value={queue.maxMs}
            onChange={(e) => update({ maxQueueLevelMs: parseInt(e.target.value, 10) })}
            className="slider" disabled={disabled}
          />
        </div>
      </div>
      </StagePart>
    </>
  );
}
