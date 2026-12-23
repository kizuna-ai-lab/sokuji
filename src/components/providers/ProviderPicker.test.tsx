import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

const { stored, setSetting, trackEvent } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    setSetting: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { success: true };
    }),
    trackEvent: vi.fn(),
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
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
const mockResolve = vi.fn();
vi.mock('../../stores/modelStore', () => ({
  useModelStore: { getState: () => ({ resolve: mockResolve }) },
  useModelStatuses: () => ({}),
}));

// The port's rich/plain option split (ProviderSection.tsx's richSelect) reads
// this same detector — stubbed per-test the way ProviderSection.select.test.tsx
// does, so both branches are exercised deterministically regardless of what
// jsdom's real CSS.supports reports.
const baseSelectSupported = vi.hoisted(() => ({ value: false }));
vi.mock('../../utils/supportsBaseSelect', () => ({
  supportsBaseSelect: () => baseSelectSupported.value,
}));

// The vendor credit renders through <Trans>, which reads the real i18next
// singleton directly (context or getI18n()) rather than the useTranslation()
// hook mocked above ('providers.poweredBy').
import '../../locales';

import { fakeProvider } from '../../providers/fake/provider';
import { localInferenceProvider } from '../../providers/localInference/provider';
import type { EngineSummaryProps, Readiness } from '../../lib/provider/types';
import type { FakeSettings } from '../../providers/fake/settings';
import { useProviderStore } from '../../stores/providerStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { ProviderPicker } from './ProviderPicker';
import { registerReleasedCatalog } from '../../lib/lineup/catalog.testing';

registerReleasedCatalog();

const noAuth = { signedIn: false, getToken: async () => null };

beforeEach(() => {
  stored.clear();
  setSetting.mockClear();
  trackEvent.mockClear();
  runsOn(null);
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
  localStorage.clear();
  baseSelectSupported.value = false;
});

describe('ProviderPicker', () => {
  it('switches providers: loads the new one, runs it, persists the pick and tracks it', async () => {
    stored.set('settings.second.script', 'long');
    const second = { ...fakeProvider, id: 'second', settings: { ...fakeProvider.settings, key: 'second' } };
    render(<ProviderPicker providers={[fakeProvider, second]} auth={noAuth} />);
    await screen.findByTitle('simpleSettings.validate');

    fireEvent.change(screen.getByLabelText('simpleSettings.provider'), { target: { value: 'second' } });

    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'second' });
    await waitFor(() => expect(useProviderStore.getState().entries.second).toBeDefined());
    expect(useProviderStore.getState().entries.second?.settings).toMatchObject({ script: 'long' });
    await waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.common.provider', 'second'));
    expect(trackEvent).toHaveBeenCalledWith('provider_switched', { from_provider: 'fake', to_provider: 'second', during_session: false });
    expect(trackEvent).not.toHaveBeenCalledWith('settings_modified', expect.anything());
  });

  it('before anything has loaded, shows the first offered provider and runs nothing (a load, not a pick)', async () => {
    render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} />);
    await screen.findByTitle('simpleSettings.validate');
    expect(screen.getByLabelText('simpleSettings.provider')).toHaveValue('fake');
    expect(useLineUpStore.getState().unstoredProvider).toBeNull();
    expect(setSetting).not.toHaveBeenCalledWith('settings.common.provider', expect.anything());
  });

  it("reads LocalInference's option under its id, the old enum's spelling", async () => {
    render(<ProviderPicker providers={[localInferenceProvider]} auth={noAuth} />);
    expect(await screen.findByRole('option', { name: 'providers.local_inference.name' })).toBeTruthy();
  });

  it("draws a provider's credential choice; the other option's fields show, and it is stored with the key (F4)", async () => {
    const choosy = {
      ...fakeProvider,
      id: 'choosy',
      settings: { key: 'choosy', defaults: { ...fakeProvider.settings.defaults, mode: 'key' } },
      credentials: {
        keys: ['apiKey', 'appId'],
        boundSettings: ['mode'],
        fields: (s: { mode: string }) => (s.mode === 'app' ? [{ key: 'appId', labelKey: 'setup.credentials.appId', secret: false }] : [{ key: 'apiKey', labelKey: 'setup.credentials.apiKey', secret: true }]),
        read: () => ({}),
        choice: { setting: 'mode', options: [{ value: 'key', labelKey: 'choice.key' }, { value: 'app', labelKey: 'choice.app' }] },
      },
    } as unknown as typeof fakeProvider;
    render(<ProviderPicker providers={[choosy]} auth={noAuth} />);
    await screen.findByLabelText('setup.credentials.apiKey');
    expect(screen.getByRole('button', { name: 'choice.key' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'choice.app' }));

    const appId = await screen.findByLabelText('setup.credentials.appId');
    expect(screen.queryByLabelText('setup.credentials.apiKey')).toBeNull();
    expect((useProviderStore.getState().entries.choosy?.settings as { mode: string }).mode).toBe('key');
    fireEvent.change(appId, { target: { value: 'app-1' } });
    fireEvent.click(screen.getByTitle('simpleSettings.validate'));
    await waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.choosy.mode', 'app'));
  });

  it('disables the select and the credential inputs', async () => {
    stored.set('settings.fake.requireKey', true);
    render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} disabled />);
    expect(screen.getByLabelText('simpleSettings.provider')).toBeDisabled();
    expect(await screen.findByLabelText('setup.credentials.apiKey')).toBeDisabled();
  });

  // Review Minor 3: today's ProviderSection.tsx:590-611 had a help tooltip in
  // the heading (same keys and link as its own languages heading's, restored
  // by group check 1's LanguagePairSection); ProviderPicker's had none.
  it('the heading holds a help tooltip trigger (parity with ProviderSection.tsx)', async () => {
    const { container } = render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} />);
    await screen.findByTitle('simpleSettings.validate');
    expect(container.querySelector('h3 .tooltip-trigger')).toBeTruthy();
  });

  it("shows a provider's EngineSummary, with the store's legs and openSlot passed through", async () => {
    const seen: EngineSummaryProps<FakeSettings>[] = [];
    const EngineSummary = (props: EngineSummaryProps<FakeSettings>) => { seen.push(props); return <div data-testid="engine-summary" />; };
    const openSlot = vi.fn();
    useProviderStore.setState({ legs: ['speaker', 'participant'], speech: { textOnly: false, participantSpeech: true } });
    render(<ProviderPicker providers={[{ ...fakeProvider, EngineSummary }]} auth={noAuth} openSlot={openSlot} />);
    await screen.findByTestId('engine-summary');
    const props = seen[seen.length - 1];
    expect(props?.legs).toEqual(['speaker', 'participant']);
    expect(props?.openSlot).toBe(openSlot);
    expect(props?.participantSpeaks).toBe(true);
    expect(seen[0].models).toEqual([]);
  });

  it('shows no EngineSummary without openSlot', async () => {
    const EngineSummary = () => <div data-testid="engine-summary" />;
    render(<ProviderPicker providers={[{ ...fakeProvider, EngineSummary }]} auth={noAuth} />);
    await screen.findByTitle('simpleSettings.validate');
    expect(screen.queryByTestId('engine-summary')).toBeNull();
  });

  it('shows no EngineSummary for a provider that offers none', async () => {
    render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} openSlot={vi.fn()} />);
    await screen.findByTitle('simpleSettings.validate');
    expect(screen.queryByTestId('engine-summary')).toBeNull();
  });

  it('shows the readiness reason in words for a local provider, with no Validate button', async () => {
    render(<ProviderPicker providers={[localInferenceProvider]} auth={noAuth} />);
    act(() => {
      useProviderStore.setState((st) => ({
        readiness: { ...st.readiness, local_inference: { state: 'not-ready', reason: 'x', code: 'local_models_missing' } },
      }));
    });
    expect(await screen.findByText('notices.local_models_missing')).toHaveClass('validation-message', 'error');
    expect(screen.queryByTitle('simpleSettings.validate')).toBeNull();
  });

  it("Validate tracks api_key_validated, with the provider's stored spelling and whether it passed", async () => {
    const { unmount } = render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.click(await screen.findByTitle('simpleSettings.validate'));
    await waitFor(() => expect(trackEvent).toHaveBeenCalledWith('api_key_validated', { provider: 'fake', success: true }));
    unmount();

    trackEvent.mockClear();
    runsOn(null);
    useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
    stored.set('settings.fake.checkFails', true);
    render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} />);
    fireEvent.click(await screen.findByTitle('simpleSettings.validate'));
    await waitFor(() => expect(trackEvent).toHaveBeenCalledWith('api_key_validated', { provider: 'fake', success: false }));
  });

  // Their own ids, below: the store keeps a ready answer per provider id at
  // module scope, and the fake's default settings already have one from the
  // case above, which would answer these without calling their `check`.
  it("Validate tracks a refusal's code as error_type", async () => {
    const refusing = {
      ...fakeProvider, id: 'refusing', settings: { ...fakeProvider.settings, key: 'refusing' },
      check: async () => ({ ok: false as const, reason: 'x', code: 'invalid_key' }),
    };
    render(<ProviderPicker providers={[refusing]} auth={noAuth} />);
    fireEvent.click(await screen.findByTitle('simpleSettings.validate'));
    await waitFor(() => expect(trackEvent).toHaveBeenCalledWith('api_key_validated', { provider: 'refusing', success: false, error_type: 'invalid_key' }));
  });

  it('Validate tracks nothing for a check that found nothing out: it was superseded', async () => {
    let answer!: (result: { ok: true }) => void;
    const superseded = {
      ...fakeProvider, id: 'superseded', settings: { ...fakeProvider.settings, key: 'superseded' },
      check: () => new Promise<{ ok: true }>((resolve) => { answer = resolve; }),
    };
    render(<ProviderPicker providers={[superseded]} auth={noAuth} />);
    fireEvent.click(await screen.findByTitle('simpleSettings.validate'));
    await waitFor(() => expect(useProviderStore.getState().readiness.superseded).toEqual({ state: 'checking' }));
    // An edit meanwhile: the answer this press gets back is unknown.
    act(() => { useProviderStore.getState().forgetReadiness(superseded); });
    await act(async () => {
      answer({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(trackEvent).not.toHaveBeenCalledWith('api_key_validated', expect.anything());
  });

  it('Validate tracks nothing for a check a newer one superseded while that one still runs: the press answers checking', async () => {
    const answers: Array<(result: { ok: true }) => void> = [];
    const overtaken = {
      ...fakeProvider, id: 'overtaken', settings: { ...fakeProvider.settings, key: 'overtaken' },
      check: () => new Promise<{ ok: true }>((resolve) => { answers.push(resolve); }),
    };
    // The store's refreshReadiness, with the answer each call got back.
    const realRefresh = useProviderStore.getState().refreshReadiness;
    const got: Array<Promise<Readiness>> = [];
    useProviderStore.setState({ refreshReadiness: (...args) => { const answer = realRefresh(...args); got.push(answer); return answer; } });
    try {
      render(<ProviderPicker providers={[overtaken]} auth={noAuth} />);
      fireEvent.click(await screen.findByTitle('simpleSettings.validate'));
      await waitFor(() => expect(answers).toHaveLength(1));
      // A newer check (the readiness driver's, or a start's) begins while the press's still runs.
      act(() => { void useProviderStore.getState().refreshReadiness(overtaken, noAuth); });
      expect(answers).toHaveLength(2);
      await act(async () => {
        answers[0]({ ok: true });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await expect(got[0]).resolves.toEqual({ state: 'checking' });
      expect(trackEvent).not.toHaveBeenCalledWith('api_key_validated', expect.anything());
      await act(async () => {
        answers[1]({ ok: true });
        await got[1];
      });
    } finally {
      useProviderStore.setState({ refreshReadiness: realRefresh });
    }
  });

  it('offers no Validate button for a managed provider: its readiness follows the sign-in', async () => {
    const managed = { ...fakeProvider, id: 'managed-probe', kind: 'managed' as const, settings: { ...fakeProvider.settings, key: 'managedProbe' } };
    render(<ProviderPicker providers={[managed]} auth={noAuth} />);
    await waitFor(() => expect(useProviderStore.getState().entries['managed-probe']).toBeDefined());
    expect(screen.queryByTitle('simpleSettings.validate')).toBeNull();
  });

  it("draws a managed provider's account row, not a credential form", async () => {
    const managed = { ...fakeProvider, id: 'managed-probe', kind: 'managed' as const, settings: { ...fakeProvider.settings, key: 'managedProbe' } };
    const { unmount } = render(<ProviderPicker providers={[managed]} auth={noAuth} />);
    await waitFor(() => expect(useProviderStore.getState().entries['managed-probe']).toBeDefined());
    expect(document.querySelector('.api-key-warning')).not.toBeNull();
    expect(screen.queryByLabelText('setup.credentials.apiKey')).toBeNull();
    unmount();

    runsOn(null);
    useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
    render(<ProviderPicker providers={[managed]} auth={{ ...noAuth, signedIn: true }} />);
    expect(await screen.findByText('simpleSettings.autoAuthenticated')).toBeInTheDocument();
  });

  describe('the recommended provider', () => {
    it('recommends the first managed provider — rich option', async () => {
      baseSelectSupported.value = true;
      const managedA = { ...fakeProvider, id: 'managed-a', kind: 'managed' as const, settings: { ...fakeProvider.settings, key: 'managedA' } };
      const managedB = { ...fakeProvider, id: 'managed-b', kind: 'managed' as const, settings: { ...fakeProvider.settings, key: 'managedB' } };
      render(<ProviderPicker providers={[fakeProvider, managedA, managedB]} auth={noAuth} />);
      await screen.findByLabelText('simpleSettings.provider');

      expect(document.querySelectorAll('.provider-select em.provider-recommended')).toHaveLength(1);
      const managedAOption = document.querySelector('.provider-select option[value="managed-a"]');
      const tag = managedAOption?.querySelector('em.provider-recommended');
      expect(tag).not.toBeNull();
      expect(tag?.textContent).toBe('simpleSettings.recommended');
    });

    it('recommends it in text on the extension floor', async () => {
      baseSelectSupported.value = false;
      const managedA = { ...fakeProvider, id: 'managed-a', kind: 'managed' as const, settings: { ...fakeProvider.settings, key: 'managedA' } };
      const managedB = { ...fakeProvider, id: 'managed-b', kind: 'managed' as const, settings: { ...fakeProvider.settings, key: 'managedB' } };
      render(<ProviderPicker providers={[fakeProvider, managedA, managedB]} auth={noAuth} />);
      await screen.findByLabelText('simpleSettings.provider');

      expect(document.querySelector('.provider-select option[value="managed-a"]')?.textContent).toBe('simpleSettings.recommendedOption');
      expect(document.querySelector('.provider-select option[value="fake"]')?.textContent).toBe('providers.fake.name');
      // A hosted provider carries its engine in text: the two hosted providers share one name (owner, 2026-11-15).
      expect(document.querySelector('.provider-select option[value="managed-b"]')?.textContent).toBe('providers.managed-b.name (Sokuji)');
    });

    it('recommends nothing when no managed provider is offered', async () => {
      render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} />);
      await screen.findByLabelText('simpleSettings.provider');

      expect(document.querySelectorAll('.provider-select .provider-recommended')).toHaveLength(0);
      expect(document.querySelector('.provider-select option[value="fake"]')?.textContent).toBe('providers.fake.name');
    });
  });

  describe('the setup guide link (parity with ProviderSection.tsx)', () => {
    it('shows the link for a provider with guideUrl', async () => {
      const guided = { ...fakeProvider, guideUrl: 'https://example.com/guide' };
      render(<ProviderPicker providers={[guided]} auth={noAuth} />);
      const link = await screen.findByRole('link', { name: /simpleSettings\.setupGuide/ });
      expect(link).toHaveAttribute('href', 'https://example.com/guide');
    });

    it('shows no link for a provider without guideUrl', async () => {
      render(<ProviderPicker providers={[fakeProvider]} auth={noAuth} />);
      await screen.findByTitle('simpleSettings.validate');
      expect(screen.queryByRole('link', { name: /simpleSettings\.setupGuide/ })).toBeNull();
    });

    it('dismissing hides the link and writes the dismissed-tutorials key with the stored spelling', async () => {
      const guided = { ...fakeProvider, guideUrl: 'https://example.com/guide' };
      render(<ProviderPicker providers={[guided]} auth={noAuth} />);
      await screen.findByRole('link', { name: /simpleSettings\.setupGuide/ });
      fireEvent.click(screen.getByTitle('common.dismiss'));
      expect(screen.queryByRole('link', { name: /simpleSettings\.setupGuide/ })).toBeNull();
      expect(JSON.parse(localStorage.getItem('sokuji-dismissed-tutorials') ?? '[]')).toEqual(['fake']);
    });

    it('shows no link for an already-dismissed provider (seeded key)', async () => {
      localStorage.setItem('sokuji-dismissed-tutorials', JSON.stringify(['fake']));
      const guided = { ...fakeProvider, guideUrl: 'https://example.com/guide' };
      render(<ProviderPicker providers={[guided]} auth={noAuth} />);
      await screen.findByTitle('simpleSettings.validate');
      expect(screen.queryByRole('link', { name: /simpleSettings\.setupGuide/ })).toBeNull();
    });

    it("stores LocalInference's dismissal under the old enum's spelling", async () => {
      const guided = { ...localInferenceProvider, guideUrl: 'https://example.com/guide' };
      render(<ProviderPicker providers={[guided]} auth={noAuth} />);
      await screen.findByRole('link', { name: /simpleSettings\.setupGuide/ });
      fireEvent.click(screen.getByTitle('common.dismiss'));
      expect(JSON.parse(localStorage.getItem('sokuji-dismissed-tutorials') ?? '[]')).toEqual(['local_inference']);
    });
  });

  // Today's ProviderSection.tsx keeps its rich option markup (icon, name +
  // engine credit, description) — plan 1e-3b-2 ruling 2's "plain <select>" was
  // reversed by the owner (follow-up B). ProviderSection.select.test.tsx pins
  // the same split on the port's original.
  describe('rich provider options (base-select supported)', () => {
    it('holds the icon, the name, the vendor credit (when the definition has one) and the description', async () => {
      baseSelectSupported.value = true;
      render(<ProviderPicker providers={[localInferenceProvider, fakeProvider]} auth={noAuth} />);
      await screen.findByLabelText('simpleSettings.provider');

      // LocalInference: icon + name + description, no engine credit — it has
      // no `vendor` (no third-party engine to credit).
      const localOption = document.querySelector('.provider-select option[value="local_inference"]');
      expect(localOption?.querySelector('.provider-select__icon')?.firstElementChild).not.toBeNull();
      expect(localOption?.querySelector('.provider-select__name')?.textContent).toBe('providers.local_inference.name');
      expect(localOption?.querySelector('.provider-select__description')?.textContent).toBe('providers.local_inference.description');
      // No vendor: the local provider's own note takes the credit's place (owner, 2026-11-15).
      expect(localOption?.querySelector('.powered-by')?.textContent).toBe('providers.local_inference.note');

      // The fake provider declares vendor: 'Sokuji' — the credit renders
      // beside its name.
      const fakeOption = document.querySelector('.provider-select option[value="fake"]');
      expect(fakeOption?.querySelector('.provider-select__icon')?.firstElementChild).not.toBeNull();
      expect(fakeOption?.querySelector('.powered-by-vendor')?.textContent).toBe('Sokuji');

      // The closed control mirrors the selected option (today's <selectedcontent>).
      expect(document.querySelector('.provider-select selectedcontent')).not.toBeNull();
    });
  });

  describe('plain provider options (base-select unsupported)', () => {
    it('renders text-only options, no child elements — the extension floor (Chrome 116) flattens them', async () => {
      baseSelectSupported.value = false;
      render(<ProviderPicker providers={[localInferenceProvider, fakeProvider]} auth={noAuth} />);
      await screen.findByLabelText('simpleSettings.provider');

      const localOption = document.querySelector('.provider-select option[value="local_inference"]');
      expect(localOption?.querySelector('span')).toBeNull();
      expect(localOption?.textContent).toBe('providers.local_inference.name');

      const fakeOption = document.querySelector('.provider-select option[value="fake"]');
      expect(fakeOption?.querySelector('span')).toBeNull();
      expect(fakeOption?.textContent).toBe('providers.fake.name');

      expect(document.querySelector('.provider-select selectedcontent')).toBeNull();
    });
  });
});
