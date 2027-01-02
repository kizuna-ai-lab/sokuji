// src/components/SettingsPage/SessionTabs.tsx
//
// The tabs under the session's sentence (owner, 2026-12-08): the line-up of services, the audio, and the latency trial. The look is the
// Models page's tabs; the keys are TabBar's.
import { useTranslation } from 'react-i18next';
import { useTabKeys } from '../Settings/shared/useTabKeys';
import type { SessionTab } from './categories';

const TABS: ReadonlyArray<{ id: SessionTab; key: string; fallback: string }> = [
  { id: 'lineup', key: 'settingsPage.lineup.title', fallback: 'Line-up' },
  { id: 'audio', key: 'settingsPage.categories.audio', fallback: 'Audio' },
  { id: 'trial', key: 'trial.title', fallback: 'Trial' },
];

export function SessionTabs({ tab, onTab }: { tab: SessionTab; onTab(tab: SessionTab): void }) {
  const { t } = useTranslation();
  const keys = useTabKeys(TABS.length, (i) => onTab(TABS[i].id));

  return (
    <div className="models-tabs session-tabs" role="tablist">
      {TABS.map((item, index) => {
        const on = item.id === tab;
        return (
          <button key={item.id} type="button" role="tab" id={`session-tab-${item.id}`} aria-selected={on} aria-controls="session-panel"
            ref={keys.ref(index)} tabIndex={on ? 0 : -1}
            className={`models-tabs__tab${on ? ' models-tabs__tab--on' : ''}`}
            onClick={() => onTab(item.id)} onKeyDown={(e) => keys.onKeyDown(e, index)}>
            <span className="models-tabs__name">{t(item.key, item.fallback)}</span>
          </button>
        );
      })}
    </div>
  );
}
