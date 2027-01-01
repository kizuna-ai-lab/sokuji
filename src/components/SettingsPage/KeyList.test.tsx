import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { stored, env } = vi.hoisted(() => ({ stored: new Map<string, unknown>(), env: { extension: false } }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (k: string, def: unknown) => (stored.has(k) ? stored.get(k) : def),
      setSetting: async (k: string, v: unknown) => { stored.set(k, v); return { success: true }; },
      setSettings: async (all: Record<string, unknown>) => { for (const [k, v] of Object.entries(all)) stored.set(k, v); return { success: true }; },
      removeSettings: async (keys: string[]) => { for (const k of keys) stored.delete(k); return { success: true }; },
    }),
  },
}));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => !env.extension, isExtension: () => env.extension,
}));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED };
});
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: false, getToken: async () => null }) }));
vi.mock('../Auth/UserAccountInfo', () => ({ UserAccountInfo: () => <div /> }));
vi.mock('../../app/useRun', () => ({ useOccupyingRun: () => ({ phase: 'idle' }) }));
vi.mock('../providers/ManagedAccountRow', () => ({ ManagedAccountRow: () => <div /> }));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
vi.mock('../../contexts/UserProfileContext', () => ({ useOptionalUserProfile: () => ({ quota: null }) }));

import { keyRef, placeOf, type KeyEntry } from '../../lib/keys/types';
import { PRESETS_KEY, usePresetStore } from '../../lib/presets/store';
import { PROVIDERS } from '../../providers/registry';
import { setVaultBackend } from '../../services/vault/backend';
import { memoryBackend } from '../../services/vault/memoryBackend';
import { useKeyStore } from '../../stores/keyStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useModelStore } from '../../stores/modelStore';
import { useProviderStore } from '../../stores/providerStore';
import { AccountsCategory } from './AccountsCategory';
import { PresetChips } from './PresetChips';

const REF = 'settings.gemini.keyId';
const FREE = 'AIzaFREE000000000000x7Kp';
const PAID = 'AIzaPAID000000000000Q2dF';
const key = (id: string, apiKey: string): KeyEntry => ({ id, place: 'gemini', values: { apiKey }, with: {} });
const both = [key('k1', FREE), key('k2', PAID)];

let vault: ReturnType<typeof memoryBackend>;
let refresh: ReturnType<typeof vi.fn>;
async function open(keys: KeyEntry[], ref: string | undefined, presets: Array<[name: string, id?: string]> = [], locked = false) {
  vault = memoryBackend({ version: 1, migrated: { gemini: '' }, keys });
  setVaultBackend(vault);
  if (ref !== undefined) stored.set(REF, ref);
  const list = presets.map(([name, id]) => ({ id: name, name, values: id === undefined ? {} : { [REF]: id } }));
  stored.set(PRESETS_KEY, { version: 1, current: list[0]?.id ?? null, presets: list });
  usePresetStore.setState({ loaded: false, current: null, presets: [], busy: false });
  await usePresetStore.getState().load();
  await useProviderStore.getState().load(PROVIDERS.find((p) => p.id === 'gemini')!);
  const view = render(<AccountsCategory locked={locked} openedBy="provider:gemini" />);
  return view;
}
const row = () => screen.getByRole('group', { name: 'Google Gemini' });
const inRow = () => within(row());
const field = () => inRow().getByLabelText(/api ?key/i);
const used = () => useKeyStore.getState().refs.gemini;

beforeEach(() => {
  stored.clear();
  env.extension = false;
  runsOn('soniox');
  useModelStore.setState({ initialized: true } as never);
  refresh = vi.fn(async () => ({ state: 'ready', models: [] }));
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {}, refreshReadiness: refresh as never });
});
afterEach(() => cleanup());

describe('one key, nothing to choose between', () => {
  it('shows the plain form, and the key can be removed', async () => {
    await open([key('k1', FREE)], 'k1');
    expect(inRow().queryByRole('radio')).toBeNull();
    expect(field()).toHaveValue(FREE);
    fireEvent.click(inRow().getByRole('button', { name: 'Remove AIza…x7Kp' }));
    expect(vault.document.keys).toHaveLength(1);
    fireEvent.click(within(inRow().getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(vault.document.keys).toEqual([]));
    expect(row()).toHaveTextContent('Needs a key');
  });

  it('shows the plain form with no key, presets or not', async () => {
    await open([], undefined, [['Free']]);
    expect(inRow().queryByRole('radio')).toBeNull();
    expect(inRow().queryByText('Another key')).toBeNull();
    expect(field()).toHaveValue('');
  });
});

describe('several keys, or presets', () => {
  it('lists the keys as radios; choosing one uses it at once and checks it', async () => {
    await open(both, 'k1', [['Free', 'k1'], ['Meetings', 'k2']]);
    const [first, second] = inRow().getAllByRole('radio');
    expect(first).toBeChecked();
    expect(second).toHaveAccessibleName('AIza…Q2dF');
    fireEvent.click(second);
    expect(second).toBeChecked();
    expect(used()).toBe('k2');
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('adds another key beside those there are, and uses it', async () => {
    await open(both, 'k1', [['Free', 'k1']]);
    expect(inRow().getByText('Another key')).toBeInTheDocument();
    expect(field()).toHaveValue('');
    fireEvent.change(field(), { target: { value: 'AIzaTHIRD0000000000zzzz' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    await waitFor(() => expect(vault.document.keys).toHaveLength(3));
    await waitFor(() => expect(field()).toHaveValue(''));
    expect(inRow().getByRole('radio', { name: 'AIza…zzzz' })).toBeChecked();
  });

  it('names every preset before replacing, and all of them get the new key', async () => {
    await open(both, 'k1', [['a、b', 'k1'], ['c', 'k1'], ['d', 'k1'], ['Meetings', 'k2']]);
    fireEvent.click(inRow().getByRole('button', { name: 'Replace AIza…x7Kp' }));
    const panel = within(inRow().getByRole('group', { name: 'Replace AIza…x7Kp' }));
    expect(panel.getByText('These presets will use the new key:')).toBeInTheDocument();
    for (const name of ['a、b', 'c', 'd']) expect(panel.getByText(name)).toBeInTheDocument();
    expect(panel.queryByText('Meetings')).toBeNull();
    const input = panel.getByLabelText(/api ?key/i);
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'AIzaNEW00000000000009999' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(vault.document.keys[0]).toMatchObject({ id: 'k1', values: { apiKey: 'AIzaNEW00000000000009999' } }));
    await waitFor(() => expect(inRow().queryByRole('group', { name: /^Replace/ })).toBeNull());
    expect(refresh).toHaveBeenCalled();
  });

  it('checks nothing after a key not in use was replaced: the check is about the one in use', async () => {
    await open(both, 'k1', [['Free', 'k1']]);
    fireEvent.click(inRow().getByRole('button', { name: 'Replace AIza…Q2dF' }));
    const input = within(inRow().getByRole('group', { name: 'Replace AIza…Q2dF' })).getByLabelText(/api ?key/i);
    fireEvent.change(input, { target: { value: 'AIzaNEW00000000000009999' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(inRow().queryByRole('group', { name: /^Replace/ })).toBeNull());
    expect(refresh).not.toHaveBeenCalled();
  });

  it('names every preset before removing; Cancel removes nothing', async () => {
    await open(both, 'k1', [['Free', 'k1'], ['Talks', 'k1'], ['News', 'k1'], ['Meetings', 'k2']]);
    const opener = inRow().getByRole('button', { name: 'Remove AIza…x7Kp' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = () => within(inRow().getByRole('alertdialog', { name: 'Remove AIza…x7Kp' }));
    expect(dialog().getByText('These presets will need a key:')).toBeInTheDocument();
    for (const name of ['Free', 'Talks', 'News']) expect(dialog().getByText(name)).toBeInTheDocument();
    expect(dialog().queryByText(/other computers/)).toBeNull();
    expect(dialog().getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(inRow().queryByRole('alertdialog')).toBeNull();
    expect(inRow().getByRole('button', { name: 'Remove AIza…x7Kp' })).toHaveFocus();
    fireEvent.click(inRow().getByRole('button', { name: 'Remove AIza…x7Kp' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(vault.document.keys.map((k) => k.id)).toEqual(['k2']));
    // Never another in its place.
    expect(inRow().getByRole('radio')).not.toBeChecked();
    expect(row()).toHaveTextContent('Needs a key');
  });

  it("says in the extension that the key goes from the user's other computers too", async () => {
    env.extension = true;
    await open(both, 'k1');
    fireEvent.click(inRow().getByRole('button', { name: 'Remove AIza…x7Kp' }));
    expect(inRow().getByText('It is also removed from your other computers.')).toBeInTheDocument();
  });

  it('marks a key no preset uses, and not the one in use', async () => {
    await open(both, 'k1');
    expect(inRow().getAllByText('Not used')).toHaveLength(1);
    expect(inRow().getByRole('radio', { name: 'AIza…Q2dF' }).closest('.key-list__key')).toHaveTextContent('Not used');
  });

  it('says under the key in use what its check found, not under the others', async () => {
    await open(both, 'k1');
    act(() => useProviderStore.setState({ readiness: { gemini: { state: 'not-ready', code: 'auth', reason: 'HTTP 401' } } as never }));
    expect(inRow().getByRole('radio', { name: 'AIza…x7Kp' }).closest('.key-list__key')!.querySelector('.validation-message.error')).not.toBeNull();
    expect(row().querySelectorAll('.validation-message.error')).toHaveLength(1);
  });

  it('keeps typed text while the row is open, and stores nothing on leaving', async () => {
    const view = await open(both, 'k1');
    fireEvent.change(field(), { target: { value: 'AIzaTYPED' } });
    fireEvent.click(inRow().getAllByRole('radio')[1]);
    await waitFor(() => expect(used()).toBe('k2'));
    expect(field()).toHaveValue('AIzaTYPED');
    fireEvent.blur(field());
    view.unmount();
    expect(vault.document.keys).toHaveLength(2);
  });

  it('locks everything during a session and while a preset is applied', async () => {
    const view = await open(both, 'k1', [['Free', 'k1']], true);
    const controls = () => [...inRow().getAllByRole('radio'), field(), ...inRow().getAllByRole('button', { name: /^(Replace|Remove)/ })];
    for (const c of controls()) expect(c).toBeDisabled();
    view.rerender(<AccountsCategory locked={false} openedBy="provider:gemini" />);
    for (const c of controls()) expect(c).toBeEnabled();
    act(() => usePresetStore.setState({ busy: true }));
    for (const c of controls()) expect(c).toBeDisabled();
  });

  it('never renders a whole key', async () => {
    await open(both, 'k1', [['Free', 'k1']]);
    fireEvent.click(inRow().getByRole('button', { name: 'Replace AIza…x7Kp' }));
    for (const value of [FREE, PAID]) expect(document.body.innerHTML).not.toContain(value);
  });
});

// MOSS can be reached from the extension only with the user's leave to its sites, which Chrome asks for on a press.
describe('KeyList — a site that needs leave', () => {
  const request = vi.fn();
  afterEach(() => { vi.unstubAllGlobals(); request.mockReset(); });

  it('asks when a saved key is chosen, and again from the key in use while leave is missing', async () => {
    env.extension = true;
    vi.stubGlobal('chrome', { permissions: { request, contains: async () => false } });
    request.mockResolvedValue(false);
    const moss = (id: string, apiKey: string): KeyEntry => ({ id, place: 'moss', values: { apiKey }, with: {} });
    setVaultBackend(memoryBackend({ version: 1, migrated: { moss: '' }, keys: [moss('m1', 'sk-FIRST00000000x7Kp'), moss('m2', 'sk-SECOND0000000Q2dF')] }));
    stored.set('settings.moss.keyId', 'm1');
    await useProviderStore.getState().load(PROVIDERS.find((p) => p.id === 'moss')!);
    render(<AccountsCategory locked={false} openedBy="provider:moss" />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    fireEvent.click(radios[1]);
    // In the press itself, before the key is taken.
    expect(request).toHaveBeenCalledWith({ origins: ['https://api.moss.cn/*', 'https://img.mosi.cn/*'] });
    expect(useKeyStore.getState().refs.moss).toBe('m1');
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(useKeyStore.getState().refs.moss).toBe('m2');

    act(() => useProviderStore.setState({ readiness: { moss: { state: 'not-ready', code: 'site_access', params: { provider: 'MOSS' }, reason: 'no leave' } } } as never));
    fireEvent.click(within(screen.getByRole('radiogroup')).getByRole('button', { name: 'Validate' }));
    expect(request).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  });
});

it('keeps the setup guide link beside the mask of the key in use', async () => {
  await open(both, 'k2');
  const state = row().querySelector('.accounts-row__state') as HTMLElement;
  expect(state).toHaveTextContent('AIza…Q2dF');
  expect(within(state).getByRole('link', { name: 'Setup guide' })).toBeInTheDocument();
});

it("shows a Soniox key's region, and an address stays when only the key is replaced", async () => {
  vault = memoryBackend({ version: 1, migrated: {}, keys: [
    { id: 's1', place: 'soniox', values: { apiKeyJp: 'soniox-japan-key-0001' }, with: { region: 'jp' } },
    { id: 's2', place: 'soniox', values: { apiKey: 'soniox-states-key-0002' }, with: { region: 'us' } },
    { id: 'c1', place: 'openaiCompatible', values: { baseUrl: 'https://one.example/v1', apiKey: 'compatible-key-0000001' }, with: {} },
  ] });
  const compatible = PROVIDERS.find((p) => p.id === 'openai_compatible')!;
  vault.document.keys[2].place = placeOf(compatible);
  setVaultBackend(vault);
  stored.set('settings.soniox.keyId', 's2');
  stored.set(keyRef(placeOf(compatible)), 'c1');
  usePresetStore.setState({ loaded: true, current: null, presets: [{ id: 'p', name: 'P', values: {} }], busy: false });
  for (const id of ['soniox', 'openai_compatible']) await useProviderStore.getState().load(PROVIDERS.find((p) => p.id === id)!);
  render(<AccountsCategory locked={false} openedBy="provider:soniox" />);
  const soniox = within(screen.getByRole('group', { name: 'Soniox' }));
  expect(soniox.getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['soni…0001日本 (Japan)', 'soni…0002United States']);
  const service = screen.getByRole('group', { name: 'OpenAI-Compatible Service' });
  fireEvent.click(within(service).getByRole('button', { name: 'View' }));
  fireEvent.click(within(service).getByRole('button', { name: /^Replace/ }));
  const panel = within(within(service).getByRole('group', { name: /^Replace/ }));
  expect(panel.getByRole('textbox', { name: 'Address' })).toHaveValue('https://one.example/v1');
  expect(panel.getByLabelText('API key (optional)')).toHaveValue('');
});

it('a moved Soniox key kept with no region is replaced in the region of its field when Soniox cannot be asked', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  vault = memoryBackend({ version: 1, migrated: {}, keys: [
    { id: 's1', place: 'soniox', values: { apiKeyEu: 'soniox-europe-key-0001' }, with: {} },
    { id: 's2', place: 'soniox', values: { apiKeyJp: 'soniox-japan-key-0002' }, with: { region: 'jp' } },
  ] });
  setVaultBackend(vault);
  stored.set('settings.soniox.keyId', 's2');
  stored.set('settings.soniox.region', 'jp');
  usePresetStore.setState({ loaded: true, current: null, presets: [], busy: false });
  await useProviderStore.getState().load(PROVIDERS.find((x) => x.id === 'soniox')!);
  render(<AccountsCategory locked={false} openedBy="provider:soniox" />);
  const soniox = within(screen.getByRole('group', { name: 'Soniox' }));
  fireEvent.click(soniox.getByRole('button', { name: 'Replace soni…0001' }));
  const panel = within(soniox.getByRole('group', { name: /^Replace/ }));
  fireEvent.change(panel.getByLabelText('API key'), { target: { value: 'soniox-new-key-0003' } });
  fireEvent.click(panel.getByRole('button', { name: 'Save and find its region' }));
  await waitFor(() => expect(vault.document.keys[0]).toMatchObject({ values: { apiKeyEu: 'soniox-new-key-0003' }, with: { region: 'eu' } }));
  vi.unstubAllGlobals();
});

it("offers the key's region when another was chosen on its own, and the switch brings it", async () => {
  vault = memoryBackend({ version: 1, migrated: {}, keys: [{ id: 's1', place: 'soniox', values: { apiKey: 'soniox-states-key-0002' }, with: { region: 'us' } }] });
  setVaultBackend(vault);
  stored.set('settings.soniox.keyId', 's1');
  usePresetStore.setState({ loaded: true, current: null, presets: [{ id: 'p', name: 'P', values: {} }], busy: false });
  const p = PROVIDERS.find((x) => x.id === 'soniox')!;
  await useProviderStore.getState().load(p);
  render(<AccountsCategory locked={false} openedBy="provider:soniox" />);
  const soniox = within(screen.getByRole('group', { name: 'Soniox' }));
  expect(soniox.queryByRole('button', { name: /^Switch to/ })).toBeNull();
  act(() => useProviderStore.getState().updateSettings(p, { region: 'eu' }));
  fireEvent.click(soniox.getByRole('button', { name: 'Switch to United States' }));
  await waitFor(() => expect(useProviderStore.getState().entries.soniox.settings).toMatchObject({ region: 'us' }));
  expect(soniox.queryByRole('button', { name: /^Switch to/ })).toBeNull();
});

it('keeps the key of a service whose address alone is replaced, and shows which it is', async () => {
  const p = PROVIDERS.find((x) => x.id === 'openai_compatible')!;
  vault = memoryBackend({ version: 1, migrated: {}, keys: [{ id: 'c1', place: placeOf(p), values: { baseUrl: 'https://one.example/v1', apiKey: 'compatible-key-0000001' }, with: {} }] });
  setVaultBackend(vault);
  stored.set(keyRef(placeOf(p)), 'c1');
  usePresetStore.setState({ loaded: true, current: null, presets: [{ id: 'p', name: 'P', values: {} }], busy: false });
  await useProviderStore.getState().load(p);
  render(<AccountsCategory locked={false} openedBy="provider:openai_compatible" />);
  const service = screen.getByRole('group', { name: 'OpenAI-Compatible Service' });
  fireEvent.click(within(service).getByRole('button', { name: /^Replace/ }));
  const panel = within(within(service).getByRole('group', { name: /^Replace/ }));
  expect(panel.getByLabelText('API key (optional)')).toHaveAttribute('placeholder', 'comp…0001');
  expect(panel.getByRole('button', { name: 'Validate' })).toBeDisabled();
  const address = panel.getByRole('textbox', { name: 'Address' });
  fireEvent.change(address, { target: { value: 'https://two.example/v1' } });
  fireEvent.keyDown(address, { key: 'Enter' });
  await waitFor(() => expect(vault.document.keys[0].values).toEqual({ baseUrl: 'https://two.example/v1', apiKey: 'compatible-key-0000001' }));
});

describe('PresetChips', () => {
  it('shows two chips, then +2 with every name in its accessible name', () => {
    render(<PresetChips names={['a、b', 'c', 'd', 'e']} max={2} />);
    expect(screen.getByText('a、b')).toBeInTheDocument();
    expect(screen.queryByText('d')).toBeNull();
    expect(screen.getByLabelText('a、b, c, d, e')).toHaveTextContent('+2');
  });
  it('shows all without a limit, and no count when all fit', () => {
    const { container, rerender } = render(<PresetChips names={['a', 'b', 'c']} />);
    expect(container).toHaveTextContent('abc');
    rerender(<PresetChips names={['a', 'b']} max={2} />);
    expect(container).toHaveTextContent(/^ab$/);
  });
});
