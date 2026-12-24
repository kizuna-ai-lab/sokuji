import { useEffect } from 'react';
import { CheckCircle, Download, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import SettingRow from '../../components/Settings/shared/SettingRow';
import { formatMemMb, speakerCard } from '../../lib/local-inference/native/nativeCatalog';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import '../../components/Settings/shared/ModelCard.scss';
import './SpeakerLabels.scss';
import { speakersBlocked, type SpeakersBlocked } from './config';
import type { LocalNativeSettings as S } from './settings';

/**
 * Speaker labels: a switch for each side, and the model both need, downloaded only when asked for. A side whose
 * recognizer or machine cannot have them is greyed with the reason. Nothing is drawn before the engine has said what
 * this machine can run.
 */
export function SpeakerLabels({ settings, update, disabled = false, source, target }: {
  settings: S; update(patch: Partial<S>): void; disabled?: boolean; source: string; target: string;
}) {
  const { t } = useTranslation();
  const catalog = useNativeModelStore((s) => s.catalog);
  const card = speakerCard(catalog);
  const id = card?.id ?? '';
  const status = useNativeModelStore((s) => s.statuses[id]);
  const progress = useNativeModelStore((s) => s.progress[id]);
  const error = useNativeModelStore((s) => s.errors[id]);
  // The recognizer of each side follows what is downloaded, and what is picked.
  useNativeModelStore((s) => s.statuses);
  const { refresh, download, cancelDownload, deleteModel, resolve } = useNativeModelStore.getState();
  useEffect(() => { if (id) void refresh([id]); }, [id, refresh]);
  if (!card) return null;

  const why: Record<SpeakersBlocked, string> = {
    gpu: t('providers.local_native.speakerLabels.needsGpu', 'This computer cannot number speakers: it needs a GPU.'),
    asr_device: t('providers.local_native.speakerLabels.asrOnCpu', 'On this computer, speakers can be numbered only while speech recognition is not set to run on the CPU.'),
    streaming: t('providers.local_native.speakerLabels.streaming', 'The recognition model of this side writes as it listens, and cannot number speakers. Choose another one to use this.'),
  };
  const blocked = (from: string, to: string): string | undefined => {
    const reason = speakersBlocked(card, settings.asrDevice, catalog[resolve(from, to, settings.selections).asr?.modelId ?? '']);
    return reason === null ? undefined : why[reason];
  };
  const theirs = blocked(target, source);
  const mine = blocked(source, target);
  // Only one side at a time on the CPU, and the switches ask for both (`labelsSpeakers` picks the other side).
  const oneSide = card.device === 'cpu' && !theirs && !mine && settings.speakerLabelsOther && settings.speakerLabelsMine;
  const percent = progress?.total ? Math.floor((progress.downloaded / progress.total) * 100) : 0;
  const size = formatMemMb(Math.round((card.sizeBytes ?? 0) / 1_048_576));

  return (
    <div className="settings-section speaker-labels" id="local-native-speaker-labels">
      <h2>{t('settings.sonioxSpeakerLabels', 'Speaker labels')}</h2>
      <SettingRow
        label={t('providers.local_native.speakerLabels.other', "The other side's people")}
        tooltip={t('settings.sonioxSpeakerLabelsTooltip', "Numbers the other side's people — Speaker 1, Speaker 2… — once more than one voice is heard.\n\nIt can mistake one person for several. Disabled: no numbers are shown.\n\nApplies from the next session.")}
        greyed={theirs}
        switch={{ checked: settings.speakerLabelsOther, onChange: () => update({ speakerLabelsOther: !settings.speakerLabelsOther }), disabled }}
      />
      <SettingRow
        label={t('providers.local_native.speakerLabels.mine', 'The people on my side')}
        tooltip={t('providers.local_native.speakerLabels.mineHelp', 'Turn this on when several people share one microphone.\n\nIf the other side is heard from a loudspeaker, its echo can be numbered as another person.\n\nApplies from the next session.')}
        greyed={mine}
        switch={{ checked: settings.speakerLabelsMine, onChange: () => update({ speakerLabelsMine: !settings.speakerLabelsMine }), disabled }}
      />
      {theirs && <p className="speaker-labels__why">{theirs}</p>}
      {mine && mine !== theirs && <p className="speaker-labels__why">{mine}</p>}
      {oneSide && (
        <p className="speaker-labels__why">
          {t('providers.local_native.speakerLabels.oneSide', "This computer can number only one side at a time. When both sides are in a session, it numbers the other side's people.")}
        </p>
      )}
      {card.device && (
        <div className="speaker-labels__model">
          <span className="speaker-labels__need">{t('providers.local_native.speakerLabels.model', 'Needs a model of its own ({{size}})', { size })}</span>
          {status === 'downloading' ? (
            <span className="speaker-labels__state">
              <progress max={100} value={percent} aria-label={t('settings.sonioxSpeakerLabels', 'Speaker labels')} />
              <span>{percent}%</span>
              <button type="button" className="model-card__btn model-card__btn--cancel" onClick={() => void cancelDownload(id)}
                title={t('models.cancel', 'Cancel')} aria-label={t('models.cancel', 'Cancel')}><X size={12} /></button>
            </span>
          ) : status === 'ready' ? (
            <span className="speaker-labels__state">
              <CheckCircle size={14} />
              <span>{t('models.downloaded', 'Downloaded')}</span>
              <button type="button" className="model-card__btn model-card__btn--delete" onClick={() => void deleteModel(id)} disabled={disabled}
                title={t('models.delete', 'Delete')} aria-label={t('models.delete', 'Delete')}><Trash2 size={12} /></button>
            </span>
          ) : (
            <button type="button" className="model-card__btn model-card__btn--download" onClick={() => void download(id)} disabled={disabled}>
              <Download size={14} /><span>{t('models.download', 'Download')}</span>
            </button>
          )}
        </div>
      )}
      {error && status !== 'downloading' && <p className="speaker-labels__error" role="alert">{error}</p>}
    </div>
  );
}
