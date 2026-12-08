// src/components/FeaturePrompts/LocalEngineDialog.tsx
//
// The reminder that the WASM/WebGPU engine is no longer updated (owner, 2026-12-09; desktop): a dialog in the Try these
// features card's manner, the launch's first prompt while the line-up page's notice would show (the line-up has stages
// its switch would move). Show me opens Settings at that notice; Not now, × or the backdrop close it. Closed either
// way, it is ended for good. Like the idle hints it hides during a session and under another dialog that opened by
// itself, and is back at the next quiet moment; it is gone once nothing is left to move.
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { appTrack } from '../../app/appTrack';
import { showing } from '../../lib/prompts/coordinator';
import { providerNameKey } from '../../providers/nameKey';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import useSettingsStore from '../../stores/settingsStore';
import { isElectron } from '../../utils/environment';
import Modal from '../Modal/Modal';
import './LocalEngineDialog.scss';

const LocalEngineDialog: React.FC = () => {
  const { t } = useTranslation();
  const slot = useFeaturePrompts((s) => s.slot);
  const facts = useFeaturePrompts((s) => s.facts);
  const dismissLocalEngine = useFeaturePrompts((s) => s.dismissLocalEngine);
  const markShown = useFeaturePrompts((s) => s.markShown);
  const drawn = isElectron() && facts !== null && showing('local_engine', slot, facts);

  useEffect(() => {
    if (drawn) markShown('local_engine');
  }, [drawn, markShown]);

  if (!drawn) return null;
  const notNow = () => {
    dismissLocalEngine();
    appTrack('prompt_dismissed', { prompt: 'local_engine' });
  };
  const showMe = () => {
    appTrack('prompt_clicked', { prompt: 'local_engine', action: 'show_me' });
    dismissLocalEngine();
    useSettingsStore.getState().navigateToSettings('lineup-local-engine');
  };
  const old = t(providerNameKey('local_inference'), 'This device (WASM/WebGPU)');
  const native = t('providers.local_native.name', 'This device (Native)');

  return (
    <Modal isOpen onClose={notNow} title={t('prompts.localEngine.title', '{{old}} is no longer updated', { old })}>
      <div className="local-engine-prompt">
        <p>{t('prompts.localEngine.body', 'Your line-up uses it. {{native}} is faster and can use more recognition models.', { native })}</p>
        <div className="local-engine-prompt__footer">
          <button type="button" className="local-engine-prompt__btn" onClick={notNow}>{t('prompts.localEngine.notNow', 'Not now')}</button>
          <button type="button" className="local-engine-prompt__btn local-engine-prompt__btn--primary" onClick={showMe}>
            {t('prompts.localEngine.showMe', 'Show me')}
          </button>
        </div>
      </div>
    </Modal>
  );
};

export default LocalEngineDialog;
