import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

const { stored, setSetting } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    setSetting: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { success: true };
    }),
  };
});
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def),
      setSetting,
    }),
  },
}));
// ProviderPicker now sends `provider_switched` and ProviderLanguages sends
// `language_changed`: unmocked, `useAnalytics` drags in `shared/index.tsx`'s
// real bootstrap (`ReactDOM.createRoot(document.getElementById('root'))`),
// which throws outside a real host page.
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
// The build offers the fake alone, as the panel is given it: the plan the language pair reads is the fake's.
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  const { fakeProvider } = await import('../../providers/fake/provider');
  return { ...actual, presentProviders: () => [fakeProvider] };
});

import { fakeProvider } from '../../providers/fake/provider';
import type { FakeSettings } from '../../providers/fake/settings';
import type { SettingsProps } from '../../lib/provider/types';
import { useProviderStore } from '../../stores/providerStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { ProviderPanel } from './ProviderPanel';
import { useKeyStore } from '../../stores/keyStore';

const noAuth = { signedIn: false, getToken: async () => null };

beforeEach(() => {
  stored.clear();
  setSetting.mockClear();
  // The panel is the development preview's, which always runs a provider: the fake, unless a case says otherwise.
  useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: 'fake', locked: false });
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
});

describe('ProviderPanel', () => {
  it("loads the provider and shows its language pair and its own settings", async () => {
    stored.set('settings.fake.script', 'long');
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    expect(await screen.findByLabelText('Script')).toHaveValue('long');
    expect(screen.getByLabelText('settings.sourceLanguage')).toHaveValue('auto');
    expect(screen.getByLabelText('settings.targetLanguage')).toHaveValue('en');
    expect(screen.getByLabelText('simpleSettings.provider')).toHaveValue('fake');
  });

  it("saves the provider's own settings where they persist today", async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Refuse to build' }));
    await waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.fake.buildRefused', true));
  });

  it('shows a credential field when the settings ask for one, and saves what is typed on Enter', async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Require an API key' }));
    fireEvent.change(await screen.findByLabelText('setup.credentials.apiKey'), { target: { value: 'k1' } });
    fireEvent.keyDown(screen.getByLabelText('setup.credentials.apiKey'), { key: 'Enter' });
    await waitFor(() => expect((useKeyStore.getState().document.keys).map((k) => [k.place, k.values.apiKey])).toEqual([['fake', 'k1']]));
  });

  it('runs the check and marks the credentials valid', async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Require an API key' }));
    fireEvent.change(await screen.findByLabelText('setup.credentials.apiKey'), { target: { value: 'k1' } });
    fireEvent.click(screen.getByTitle('simpleSettings.validate'));
    await waitFor(() => expect(screen.getByLabelText('setup.credentials.apiKey')).toHaveClass('valid'));
  });

  it("shows the check's reason when the provider is not ready", async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Check reports not ready' }));
    fireEvent.click(screen.getByTitle('simpleSettings.validate'));
    expect(await screen.findByText('The fake reports not ready (fault knob).')).toHaveClass('validation-message', 'error');
  });

  it('saves a new language pair', async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.change(await screen.findByLabelText('settings.sourceLanguage'), { target: { value: 'ja' } });
    await waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.common.sourceLanguage', 'ja'));
  });

  it('draws nothing when no provider is offered', () => {
    const { container } = render(<ProviderPanel providers={[]} auth={noAuth} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the provider the store has chosen, and records a new choice there', async () => {
    const other = { ...fakeProvider, id: 'fake2', settings: { ...fakeProvider.settings, key: 'fake2' } };
    runsOn('fake2');
    render(<ProviderPanel providers={[fakeProvider, other]} auth={noAuth} />);
    expect(await screen.findByLabelText('simpleSettings.provider')).toHaveValue('fake2');
    fireEvent.change(screen.getByLabelText('simpleSettings.provider'), { target: { value: 'fake' } });
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'fake' });
    expect(await screen.findByLabelText('simpleSettings.provider')).toHaveValue('fake');
  });

  it('before anything has loaded, the picker shows the first offered provider, runs nothing, and the other pieces show nothing', async () => {
    runsOn(null);
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    expect(await screen.findByLabelText('simpleSettings.provider')).toHaveValue('fake');
    await waitFor(() => expect(useProviderStore.getState().entries.fake).toBeDefined());
    expect(screen.queryByLabelText('Script')).toBeNull();
    expect(screen.queryByLabelText('settings.sourceLanguage')).toBeNull();
    expect(useLineUpStore.getState().unstoredProvider).toBeNull();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it("persists a person's pick under settings.common.provider, and nothing at its own mount", async () => {
    const second = { ...fakeProvider, id: 'second', settings: { ...fakeProvider.settings, key: 'second' } };
    render(<ProviderPanel providers={[fakeProvider, second]} auth={noAuth} />);
    await screen.findByLabelText('Script');
    expect(setSetting).not.toHaveBeenCalledWith('settings.common.provider', expect.anything());

    fireEvent.change(screen.getByLabelText('simpleSettings.provider'), { target: { value: 'second' } });
    await waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.common.provider', 'second'));
  });

  it('locks every control while disabled', async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} disabled />);
    expect(await screen.findByLabelText('Script')).toBeDisabled();
    expect(screen.getByLabelText('simpleSettings.provider')).toBeDisabled();
    expect(screen.getByLabelText('settings.sourceLanguage')).toBeDisabled();
    expect(screen.getByTitle('simpleSettings.validate')).toBeDisabled();
  });

  it("renders a provider's Engine below its Settings, with the same settings", async () => {
    const Engine = ({ settings }: SettingsProps<FakeSettings>) => (
      <div data-testid="engine-marker">{settings.script}</div>
    );
    const withEngine = { ...fakeProvider, Engine };
    render(<ProviderPanel providers={[withEngine]} auth={noAuth} />);
    const settingsHeading = await screen.findByText('Fake provider');
    const engineMarker = screen.getByTestId('engine-marker');
    expect(engineMarker).toHaveTextContent('exchange');
    // "below": the Engine node comes after the Settings node in document order.
    expect(settingsHeading.compareDocumentPosition(engineMarker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("hands the provider's Settings and Engine one update function across the panel's re-renders", async () => {
    const seen: Array<SettingsProps<FakeSettings>['update']> = [];
    const Inner = fakeProvider.Settings;
    const Settings = (props: SettingsProps<FakeSettings>) => { seen.push(props.update); return <Inner {...props} />; };
    const Engine = ({ update }: SettingsProps<FakeSettings>) => { seen.push(update); return null; };
    render(<ProviderPanel providers={[{ ...fakeProvider, Settings, Engine }]} auth={noAuth} />);
    await screen.findByLabelText('Script');
    const before = seen.length;
    act(() => { useProviderStore.setState((st) => ({ readiness: { ...st.readiness, fake: { state: 'checking' } } })); });
    expect(seen.length).toBeGreaterThan(before); // the panel did re-render
    expect(new Set(seen).size).toBe(1);
  });

  it('draws no Engine when the provider offers none', async () => {
    render(<ProviderPanel providers={[fakeProvider]} auth={noAuth} />);
    await screen.findByLabelText('Script');
    expect(screen.queryByTestId('engine-marker')).toBeNull();
  });

  it('offers no Validate button for a local provider: it checks itself', async () => {
    const local = { ...fakeProvider, kind: 'local' as const };
    render(<ProviderPanel providers={[local]} auth={noAuth} />);
    await screen.findByLabelText('Script');
    expect(screen.queryByTitle('simpleSettings.validate')).toBeNull();
  });
});
