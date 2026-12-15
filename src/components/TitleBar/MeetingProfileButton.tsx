// src/components/TitleBar/MeetingProfileButton.tsx
//
// Quick named glossary & session background profile switcher in the TitleBar.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Check, SlidersHorizontal } from 'lucide-react';
import {
  useFloating,
  autoUpdate,
  offset,
  flip,
  shift,
  useClick,
  useDismiss,
  useRole,
  useInteractions,
  FloatingPortal,
  FloatingFocusManager,
} from '@floating-ui/react';
import { profileDisplayName, useWordList } from '../../lib/words/list';
import { useSessionLocked } from '../../app/useRun';
import { useNavigateToSettings } from '../../stores/settingsStore';
import './MeetingProfileButton.scss';

const MeetingProfileButton: React.FC = () => {
  const { t } = useTranslation();
  const profiles = useWordList((s) => s.profiles);
  const activeProfileId = useWordList((s) => s.activeProfileId);
  const entries = useWordList((s) => s.entries);
  const background = useWordList((s) => s.background);
  const loaded = useWordList((s) => s.loaded);
  const locked = useSessionLocked();
  const navigateToSettings = useNavigateToSettings();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!loaded) void useWordList.getState().load().catch(() => {});
  }, [loaded]);

  const active = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];

  const floating = useFloating({
    open,
    onOpenChange: setOpen,
    placement: 'bottom-end',
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  });

  const interactions = useInteractions([
    useClick(floating.context),
    useDismiss(floating.context),
    useRole(floating.context, { role: 'dialog' }),
  ]);

  const handleSelect = async (id: string) => {
    if (locked || id === activeProfileId) return;
    await useWordList.getState().selectProfile(id);
    setOpen(false);
  };

  const handleManage = () => {
    setOpen(false);
    navigateToSettings('words');
  };

  const handleListboxKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const options = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)'),
    );
    if (options.length === 0) return;
    e.preventDefault();
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number;
    if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = options.length - 1;
    } else if (e.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
    } else {
      nextIndex = currentIndex < 0 ? options.length - 1 : (currentIndex - 1 + options.length) % options.length;
    }
    options[nextIndex]?.focus();
  };

  const defaultName = t('settingsPage.wordList.profile.defaultName', 'Default');
  const activeLabel = active ? profileDisplayName(active, defaultName) : defaultName;
  const activeCount = entries.length;
  const activeBackground = background.trim();
  const buttonTitle = t('settingsPage.wordList.profile.switcherTitle', 'Glossary profile: {{name}} ({{count}})', {
    name: activeLabel,
    count: activeCount,
  });
  const buttonAria = t('settingsPage.wordList.profile.switcherAria', 'Glossary profile: {{name}}', {
    name: activeLabel,
  });
  const popoverTitle = t('settingsPage.wordList.profile.popoverTitle', 'Glossary profiles');

  return (
    <>
      <button
        type="button"
        ref={floating.refs.setReference}
        {...interactions.getReferenceProps()}
        className={`title-bar__action meeting-profile-btn${open ? ' is-active' : ''}`}
        title={buttonTitle}
        aria-label={buttonAria}
      >
        <BookOpen size={14} aria-hidden="true" />
        <span className="title-bar__action-label meeting-profile-btn__label">{activeLabel}</span>
      </button>

      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={floating.context} modal={false} initialFocus={0} returnFocus={true}>
            <div
              ref={floating.refs.setFloating}
              style={floating.floatingStyles}
              className="meeting-profile-popover"
              aria-label={popoverTitle}
              {...interactions.getFloatingProps()}
            >
              <div className="meeting-profile-popover__header">
                <span>{popoverTitle}</span>
                {locked && (
                  <span className="meeting-profile-popover__lock">
                    {t('settingsPage.wordList.profile.locked', 'Locked in session')}
                  </span>
                )}
              </div>

              <div
                className="meeting-profile-popover__list"
                role="listbox"
                aria-label={popoverTitle}
                onKeyDown={handleListboxKeyDown}
              >
                {profiles.map((p) => {
                  const isSelected = p.id === activeProfileId;
                  const count = isSelected ? activeCount : p.entries.length;
                  const hasBg = (isSelected ? activeBackground : p.background.trim()).length > 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={locked && !isSelected}
                      className={`meeting-profile-popover__item${isSelected ? ' is-selected' : ''}`}
                      onClick={() => void handleSelect(p.id)}
                    >
                      <span className="meeting-profile-popover__item-main">
                        <span className="meeting-profile-popover__item-name">{profileDisplayName(p, defaultName)}</span>
                        <span className="meeting-profile-popover__item-meta">
                          {t('settingsPage.wordList.profile.termCount', {
                            count,
                            defaultValue: count === 1 ? '{{count}} term' : '{{count}} terms',
                          })}
                          {hasBg ? ` · ${t('settingsPage.wordList.profile.hasBackground', 'background')}` : ''}
                        </span>
                      </span>
                      {isSelected && <Check size={14} className="meeting-profile-popover__check" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>

              {activeBackground && (
                <div className="meeting-profile-popover__preview">
                  {activeBackground}
                </div>
              )}

              <div className="meeting-profile-popover__footer">
                <button type="button" className="meeting-profile-popover__manage" onClick={handleManage}>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>{t('settingsPage.wordList.profile.manage', 'Manage glossaries…')}</span>
                </button>
              </div>
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
};

export default MeetingProfileButton;
