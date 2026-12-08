// src/components/SettingsPage/SessionTabs.tsx
//
// The two tabs under the session's sentence (owner, 2026-12-08): the line-up of services, and the audio. The look is the
// Models page's tabs; the keys are TabBar's.
import { useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionTab } from './categories';

const TABS: ReadonlyArray<{ id: SessionTab; key: string; fallback: string }> = [
  { id: 'lineup', key: 'settingsPage.lineup.title', fallback: 'Line-up' },
  { id: 'audio', key: 'settingsPage.categories.audio', fallback: 'Audio' },
];

export function SessionTabs({ tab, onTab }: { tab: SessionTab; onTab(tab: SessionTab): void }) {
  const { t } = useTranslation();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (e: KeyboardEvent, index: number) => {
    let next: number;
    switch (e.key) {
      case 'ArrowRight': next = (index + 1) % TABS.length; break;
      case 'ArrowLeft': next = (index - 1 + TABS.length) % TABS.length; break;
      case 'Home': next = 0; break;
      case 'End': next = TABS.length - 1; break;
      default: return;
    }
    e.preventDefault();
    refs.current[next]?.focus();
    onTab(TABS[next].id);
  };

  return (
    <div className="models-tabs session-tabs" role="tablist">
      {TABS.map((item, index) => {
        const on = item.id === tab;
        return (
          <button key={item.id} type="button" role="tab" id={`session-tab-${item.id}`} aria-selected={on} aria-controls="session-panel"
            ref={(el) => { refs.current[index] = el; }} tabIndex={on ? 0 : -1}
            className={`models-tabs__tab${on ? ' models-tabs__tab--on' : ''}`}
            onClick={() => onTab(item.id)} onKeyDown={(e) => onKeyDown(e, index)}>
            <span className="models-tabs__name">{t(item.key, item.fallback)}</span>
          </button>
        );
      })}
    </div>
  );
}
