// src/components/FeaturePrompts/MobileBetaDialog.tsx
//
// ⑤ The mobile beta's join dialog (spec 2026-12-01; desktop, the hosted service only): the join page's QR code, and one
// block of steps for each platform that is open. It opens from the card's beta row or the idle hint, hides under another
// dialog that opened by itself and during a session or a latency trial's try (still open, back at idle), and has no tester counts.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { appTrack } from '../../app/appTrack';
import { useSessionLocked } from '../../app/useRun';
import { describeCause, reportWarning } from '../../lib/diagnostics/report';
import { sortedPlatforms } from '../../lib/prompts/coordinator';
import { MOBILE_JOIN_PAGE } from '../../lib/prompts/mobileBeta';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { isElectron } from '../../utils/environment';
import QrCode from '../CaptionShare/QrCode';
import Modal from '../Modal/Modal';
import { platformsText } from './platformsText';
import './MobileBetaDialog.scss';

const MobileBetaDialog: React.FC = () => {
  const { t } = useTranslation();
  const open = useFeaturePrompts((s) => s.betaDialog);
  const facts = useFeaturePrompts((s) => s.facts);
  const closeBetaDialog = useFeaturePrompts((s) => s.closeBetaDialog);
  const markShown = useFeaturePrompts((s) => s.markShown);
  const busy = useSessionLocked();
  const [copied, setCopied] = useState(false);
  const drawn = isElectron() && open && facts !== null && facts.betaOffered && !busy && !facts.covered;

  useEffect(() => {
    if (drawn) markShown('mobile_beta');
  }, [drawn, markShown]);
  // A fresh opening starts with the copy button as new.
  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  if (!drawn) return null;
  const platforms = sortedPlatforms(facts.platforms);
  const close = () => {
    closeBetaDialog();
    appTrack('prompt_dismissed', { prompt: 'mobile_beta' });
  };
  const copy = () => {
    appTrack('prompt_clicked', { prompt: 'mobile_beta', action: 'copy_link' });
    navigator.clipboard.writeText(MOBILE_JOIN_PAGE).then(
      () => setCopied(true),
      (error: unknown) => reportWarning('FeaturePrompts', `Could not copy the mobile beta's join link: ${describeCause(error)}`, { cause: error, dedupeKey: 'prompts.betaCopy' }),
    );
  };

  return (
    <Modal isOpen onClose={close} title={t('prompts.beta.title', 'Sokuji on your phone (beta)')}>
      <div className="mobile-beta">
        <p>{t('prompts.beta.line', 'Scan with your phone to open the join page. Kizuna AI hosted service only; sign in with the same account.')}</p>
        <div className="mobile-beta__join">
          <QrCode value={MOBILE_JOIN_PAGE} size={160} label={t('prompts.beta.qr', 'QR code of the join page')} />
        </div>
        <ul className="mobile-beta__platforms">
          {platforms.includes('ios') && (
            <li className="mobile-beta__platform">
              <p className="mobile-beta__name">{platformsText(t, ['ios'])}</p>
              <p>{t('prompts.beta.iosSteps', '1. Install TestFlight from the App Store. 2. Open the invite link and follow the prompts.')}</p>
            </li>
          )}
          {platforms.includes('android') && (
            <li className="mobile-beta__platform">
              <p className="mobile-beta__name">{platformsText(t, ['android'])}</p>
              <p>{t('prompts.beta.androidSteps', "1. Join the testers' Google group. 2. Open the testing link, follow the page to become a tester, then install from Google Play.")}</p>
              <p className="mobile-beta__needs">{t('prompts.beta.androidNeeds', 'Needs a Google account')}</p>
            </li>
          )}
        </ul>
        <div className="mobile-beta__footer">
          <button type="button" className="mobile-beta__btn" onClick={copy}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? t('prompts.beta.copied', 'Copied') : t('prompts.beta.copy', 'Copy link')}
          </button>
          <button type="button" className="mobile-beta__btn" onClick={close}>{t('common.close', 'Close')}</button>
        </div>
      </div>
    </Modal>
  );
};

export default MobileBetaDialog;
