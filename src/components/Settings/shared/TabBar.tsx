import React from 'react';
import { useTranslation } from 'react-i18next';
import type { LucideIcon } from 'lucide-react';
import { useTabKeys } from './useTabKeys';
import './TabBar.scss';

export interface Tab {
  id: string;
  labelKey: string;
  fallback: string;
  icon?: LucideIcon;
}

interface TabBarProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (id: string) => void;
}

const TabBar: React.FC<TabBarProps> = ({ tabs, activeTab, onTabChange }) => {
  const { t } = useTranslation();
  const keys = useTabKeys(tabs.length, (i) => onTabChange(tabs[i].id));

  return (
    <div className="tab-bar" role="tablist">
      {tabs.map((tab, index) => {
        const isActive = tab.id === activeTab;
        const Icon = tab.icon;

        return (
          <button
            key={tab.id}
            ref={keys.ref(index)}
            role="tab"
            aria-selected={isActive}
            aria-controls={`tabpanel-${tab.id}`}
            id={`tab-${tab.id}`}
            tabIndex={isActive ? 0 : -1}
            className={`tab-bar__tab${isActive ? ' tab-bar__tab--active' : ''}`}
            onClick={() => onTabChange(tab.id)}
            onKeyDown={(e) => keys.onKeyDown(e, index)}
          >
            {Icon && <Icon size={14} />}
            <span>{t(tab.labelKey, tab.fallback)}</span>
          </button>
        );
      })}
    </div>
  );
};

export default TabBar;
