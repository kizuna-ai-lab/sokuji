// The tour's settings steps against the real page: each step's target opens the tab that holds its anchor, and the
// element the tour points at is on screen there. Nothing of the page's sections is stubbed, since a stand-in could
// carry the anchor the real section lost.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

const env = vi.hoisted(() => ({ locked: false }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => true, isExtension: () => false, getEnvironment: () => 'electron',
}));
vi.mock('../../app/useRun', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/useRun')>()),
  useSessionLocked: () => env.locked,
}));
vi.mock('../../utils/supportsBaseSelect', () => ({ supportsBaseSelect: () => false }));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: () => {} }) }));
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: true, getToken: async () => null }) }));

import { SettingsPage } from '../SettingsPage/SettingsPage';
import { BASICS_STEPS } from './steps';
import { targetToCategory } from '../SettingsPage/categories';
import useSettingsStore from '../../stores/settingsStore';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';

const settingsSteps = BASICS_STEPS.filter((s) => s.settingsTarget);
const local = { transcription: 'local_inference', translation: 'bing', speech: 'local_inference', summarisation: null };

beforeEach(() => {
  vi.useFakeTimers();
  env.locked = false;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
  runsOn('local_inference');
  useLineUpStore.setState({ lineUp: local, stored: true, locked: false });
  useAudioStore.setState({ mode: 'both' });
  useSettingsStore.setState({ settingsNavigationTarget: null, textOnly: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the tour on the real settings page', () => {
  it.each(settingsSteps.map((s) => [s.id, s] as const))('the %s step lands on the tab and the element it points at', (_id, step) => {
    render(<SettingsPage onClose={vi.fn()} />);
    act(() => { useSettingsStore.getState().navigateToSettings(step.settingsTarget!); });
    act(() => { vi.advanceTimersByTime(200); });
    const { category, tab } = targetToCategory(step.settingsTarget!);
    if (category === 'lineup') {
      expect(screen.getByRole('tab', { name: tab === 'audio' ? 'Audio' : 'Line-up' })).toHaveAttribute('aria-selected', 'true');
    }
    const anchor = document.querySelector(`[data-tour="${step.anchor}"]`);
    expect(anchor, step.id).not.toBeNull();
    // On the session page the anchor is in the panel of the tab the step opened, not in the one behind it.
    if (category === 'lineup') expect(anchor!.closest('#session-panel'), step.id).not.toBeNull();
  });
});
