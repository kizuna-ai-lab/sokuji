// The way to the Trial tab stands beside every setting a hint may name, and beside no others.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { AnyProvider, ProviderAccount, SettingsProps } from '../../lib/provider/types';
import { PROVIDERS } from '../../providers/registry';
import { SONIOX_DEFAULTS } from '../../providers/soniox/settings';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import SpeechOutputSection from '../Settings/sections/SpeechOutputSection';
import { OptimizeSpeech } from '../SettingsPage/OptimizeSpeech';
import { TrialLink } from './TrialLink';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) },
}));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  // The text models that polish are offered on the desktop only.
  getEnvironment: () => 'electron', isElectron: () => true, isExtension: () => false,
}));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: () => {} }) }));
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: false, loaded: true, getToken: async () => null }) }));
// Not what is asked about here, and they read a voice library.
vi.mock('../Settings/sections/SonioxVoiceSection', () => ({ default: () => null }));

const link = () => screen.queryByRole('button', { name: /^Trial/ });
const account = { auth: { signedIn: false, getToken: async () => null }, credentials: {} } as unknown as ProviderAccount;

beforeEach(() => { cleanup(); useSettingsStore.setState({ settingsNavigationTarget: null }); });

it('the link beside a setting opens the tab', () => {
  render(<TrialLink />);
  fireEvent.click(link()!);
  expect(useSettingsStore.getState().settingsNavigationTarget).toBe('trial');
});

/** The targets of the settings a hint may name, under `settings`. */
const targetsOf = (provider: AnyProvider, settings: unknown): Set<string> =>
  new Set(provider.units.flatMap((unit) => unit.capabilities(settings as never).latencySettings ?? []).filter((s) => s.suggest).map((s) => s.target));

type Props = SettingsProps<unknown>;
const defaults = (p: AnyProvider) => p.settings.defaults as Record<string, unknown>;
const cases: Array<[string, AnyProvider, Record<string, unknown>]> = PROVIDERS.flatMap((p): Array<[string, AnyProvider, Record<string, unknown>]> => [
  [p.id, p, defaults(p)],
  ...(p.id === 'gemini' ? [[`${p.id}, a Live model`, p, { ...defaults(p), model: 'gemini-3.1-flash-live-preview' }] as [string, AnyProvider, Record<string, unknown>]] : []),
]);

describe('each provider has the link where its settings that decide the delay are', () => {
  it.each(cases)('%s', (_name, provider, settings) => {
    const targets = targetsOf(provider, settings);
    const props = { settings, update: () => {}, disabled: false, account, pair: { source: 'en', target: 'ja' } } as unknown as Props;
    const Controls = provider.TurnDetection?.Controls;
    if (Controls) {
      render(createElement(Controls as ComponentType<Props>, props));
      // The local engines' sliders are turn detection's own, which every try of theirs is tuned by.
      const shared = provider.kind === 'local' && document.querySelector('.settings-section') !== null;
      expect(link() !== null).toBe(targets.has('turn-detection-tuning') || shared);
      cleanup();
    }
    if (targets.has('voice-settings')) {
      render(createElement(provider.Settings as ComponentType<Props>, props));
      expect(link()).not.toBeNull();
    }
    // A setting that lands anywhere else would need a link there.
    for (const target of targets) expect(['turn-detection-tuning', 'voice-settings']).toContain(target);
  });
});

describe('the shared settings', () => {
  const pick = () => {
    runsOn('soniox');
    useProviderStore.setState({ entries: { soniox: { settings: SONIOX_DEFAULTS, credentials: {}, pair: { source: 'ja', target: 'en' } } } } as never);
  };

  it('the speed of the translated speech has it', () => {
    pick();
    render(<SpeechOutputSection isSessionActive={false} />);
    expect(within(document.getElementById('speech-speed-section')!).getByRole('button', { name: /^Trial/ })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Trial/ })).toHaveLength(1);
  });

  it('polish has it once it is added', () => {
    pick();
    useSettingsStore.setState({ optimizeSpeechProvider: '' });
    render(<OptimizeSpeech locked={false} />);
    expect(link()).toBeNull();
    act(() => { useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text' }); });
    expect(link()).not.toBeNull();
  });
});
