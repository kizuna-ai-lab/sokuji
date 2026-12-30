import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { resolve } from 'node:path';
import { compile } from 'sass';
import type { AnyProvider, CredentialField } from '../../lib/provider/types';
import type { KeyResult } from '../../app/apiKeys';
import { CredentialForm } from './CredentialForm';

const siteAccess = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../lib/provider/siteAccess', () => ({ requestSiteAccess: siteAccess.request }));

// Every label resolves to its key, so the inputs are found by the i18n key their field names.
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});

const appId: CredentialField = { key: 'appId', labelKey: 'setup.credentials.appId', secret: false };
const token: CredentialField = { key: 'accessToken', labelKey: 'setup.credentials.accessToken', secret: true };
const apiKey: CredentialField = { key: 'apiKey', labelKey: 'setup.credentials.apiKey', secret: true };
const unknown = { state: 'unknown' } as const;
const ready = { state: 'ready', models: [] } as const;
const refused = { state: 'not-ready', reason: 'bad key' } as const;

/** A provider with these fields, whatever its settings. */
const takes = (...fields: CredentialField[]) => ({ credentials: { keys: fields.map((f) => f.key), fields: () => fields, read: () => ({}) } }) as unknown as AnyProvider;
/** One whose `mode` setting picks the fields. */
const chooses = {
  credentials: {
    keys: ['appId', 'accessToken', 'apiKey'],
    fields: (s: { mode: string }) => (s.mode === 'app' ? [appId, token] : [apiKey]),
    read: () => ({}),
    choice: { setting: 'mode', options: [{ value: 'app', labelKey: 'choice.app' }, { value: 'apiKey', labelKey: 'choice.apiKey' }] },
  },
} as unknown as AnyProvider;
const input = (label: string) => screen.getByLabelText(`setup.credentials.${label}`) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
const button = () => screen.getByTitle('simpleSettings.validate');
const press = async () => { await act(async () => { fireEvent.click(button()); }); };
const save = (result: KeyResult = 'done') => vi.fn(async () => result);

describe('CredentialForm', () => {
  it('draws one input per field, masking secrets', () => {
    render(<CredentialForm provider={takes(appId, token)} settings={{}} saved={{ appId: 'a1' }} readiness={unknown} onSave={save()} onCheck={vi.fn()} />);
    expect([input('appId').type, input('appId').value]).toEqual(['text', 'a1']);
    expect([input('accessToken').type, input('accessToken').value]).toEqual(['password', '']);
  });

  it('typing stores nothing; the button beside the last field stores what is shown, once, and then checks it', async () => {
    const onSave = save();
    const onCheck = vi.fn();
    render(<CredentialForm provider={takes(appId, token)} settings={{}} saved={{ appId: 'a1' }} readiness={unknown} onSave={onSave} onCheck={onCheck} />);
    const groups = document.querySelectorAll('.api-key-input-group');
    expect(groups[0].querySelector('.validate-button')).toBeNull();
    expect(groups[1].querySelector('.validate-button')).toBeDisabled();
    type('accessToken', 't1');
    expect(onSave).not.toHaveBeenCalled();
    await press();
    expect(onSave.mock.calls).toEqual([[{ values: { appId: 'a1', accessToken: 't1' } }]]);
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it('Enter stores as the button does, and not while a field is empty or an input method is composing', async () => {
    const onSave = save();
    render(<CredentialForm provider={takes(token)} settings={{}} saved={{}} readiness={unknown} onSave={onSave} onCheck={vi.fn()} />);
    fireEvent.keyDown(input('accessToken'), { key: 'Enter' });
    type('accessToken', 't1');
    fireEvent.keyDown(input('accessToken'), { key: 'Enter', isComposing: true });
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(input('accessToken'), { key: 'Enter' }); });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('with nothing changed only checks', async () => {
    const onSave = save();
    const onCheck = vi.fn();
    render(<CredentialForm provider={takes(token)} settings={{}} saved={{ accessToken: 't1' }} readiness={unknown} onSave={onSave} onCheck={onCheck} />);
    await press();
    expect(onSave).not.toHaveBeenCalled();
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it.each(['locked', 'declined', 'failed'] as const)('keeps what was typed, and checks nothing, when it was not stored (%s)', async (result) => {
    const onCheck = vi.fn();
    render(<CredentialForm provider={takes(token)} settings={{}} saved={{}} readiness={unknown} onSave={save(result)} onCheck={onCheck} />);
    type('accessToken', 't1');
    await press();
    expect(input('accessToken').value).toBe('t1');
    expect(onCheck).not.toHaveBeenCalled();
  });

  it('stores again, and only then checks, when what was not stored is shown as the saved key', async () => {
    const onCheck = vi.fn();
    const onSave = vi.fn<() => Promise<KeyResult>>().mockResolvedValueOnce('failed').mockResolvedValueOnce('locked').mockResolvedValue('done');
    const form = (saved: Record<string, string>) => <CredentialForm provider={takes(token)} settings={{}} saved={saved} readiness={unknown} onSave={onSave} onCheck={onCheck} />;
    const { rerender } = render(form({}));
    type('accessToken', 't1');
    await press();
    rerender(form({ accessToken: 't1' }));
    // Refused, as a preset was being applied: still not stored.
    await press();
    expect(onCheck).not.toHaveBeenCalled();
    await press();
    expect(onSave).toHaveBeenCalledTimes(3);
    expect(onCheck).toHaveBeenCalledTimes(1);
    await press();
    expect(onSave).toHaveBeenCalledTimes(3);
  });

  it('is empty again once stored, where it stands for another key', async () => {
    render(<CredentialForm provider={takes(token)} settings={{}} saved={{}} readiness={ready} onSave={save()} onCheck={vi.fn()} />);
    type('accessToken', 't1');
    await press();
    expect(input('accessToken').value).toBe('');
  });

  it('follows the saved key until something is typed', () => {
    const form = (saved: Record<string, string>) => <CredentialForm provider={takes(token)} settings={{}} saved={saved} readiness={unknown} onSave={save()} onCheck={vi.fn()} />;
    const { rerender } = render(form({ accessToken: 't1' }));
    rerender(form({ accessToken: 't2' }));
    expect(input('accessToken').value).toBe('t2');
    type('accessToken', 'typed');
    rerender(form({ accessToken: 't3' }));
    expect(input('accessToken').value).toBe('typed');
  });

  it('offers the check alone when the provider has no fields', async () => {
    const onCheck = vi.fn();
    render(<CredentialForm provider={takes()} settings={{}} saved={{}} readiness={unknown} onSave={save()} onCheck={onCheck} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    await press();
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it('disables the check while it runs', () => {
    render(<CredentialForm provider={takes()} settings={{}} saved={{}} readiness={{ state: 'checking' }} onSave={save()} onCheck={vi.fn()} />);
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('marks the saved key valid when ready, and invalid with the reason when not; what is typed over it is neither', () => {
    const form = (readiness: typeof ready | typeof refused) => <CredentialForm provider={takes(token)} settings={{}} saved={{ accessToken: 't1' }} readiness={readiness} onSave={save()} onCheck={vi.fn()} />;
    const { rerender } = render(form(ready));
    expect(input('accessToken')).toHaveClass('api-key-input', 'valid');
    rerender(form(refused));
    expect(input('accessToken')).toHaveClass('api-key-input', 'invalid');
    expect(screen.getByText('bad key')).toHaveClass('validation-message', 'error');
    type('accessToken', 't2');
    expect(input('accessToken')).not.toHaveClass('invalid');
    expect(screen.queryByText('bad key')).toBeNull();
  });

  it('draws no check button without onCheck and without fields: a local provider checks itself', () => {
    render(<CredentialForm provider={takes()} settings={{}} saved={{}} readiness={unknown} onSave={save()} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('.api-key-input-group')).toBeNull();
  });

  it('shows a coded not-ready reason in its words', () => {
    render(<CredentialForm provider={takes()} settings={{}} saved={{}} readiness={{ state: 'not-ready', reason: 'diagnostic', code: 'local_models_missing' }} onSave={save()} />);
    expect(screen.getByText('notices.local_models_missing')).toHaveClass('validation-message', 'error');
  });
});

describe('CredentialForm — a credential choice (F4; Stage 2 Volcengine AST2, ruling 1)', () => {
  it('draws the options above the fields, the chosen one pressed; another shows its fields and is stored with the key, not before', async () => {
    const onSave = save();
    const { container } = render(<CredentialForm provider={chooses} settings={{ mode: 'app' }} saved={{ appId: 'a1', apiKey: 'k0' }} readiness={unknown} onSave={onSave} onCheck={vi.fn()} />);
    const group = container.querySelector('.credential-choice-group')!;
    const buttons = [...group.querySelectorAll('.segmented-control .segmented-option')] as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(['choice.app', 'choice.apiKey']);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    // The control comes first, the fields after it, inside the same group.
    expect(group.firstElementChild?.className).toBe('segmented-control');
    expect(group.contains(input('appId'))).toBe(true);
    fireEvent.click(buttons[1]);
    expect(input('apiKey').value).toBe('k0');
    expect(screen.queryByLabelText('setup.credentials.appId')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
    type('apiKey', 'k1');
    await press();
    expect(onSave.mock.calls).toEqual([[{ values: { apiKey: 'k1' }, with: { mode: 'apiKey' } }]]);
  });

  it('stores the choice alone too, when its fields are filled already', async () => {
    const onSave = save();
    render(<CredentialForm provider={chooses} settings={{ mode: 'app' }} saved={{ apiKey: 'k0' }} readiness={unknown} onSave={onSave} onCheck={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'choice.apiKey' }));
    await press();
    expect(onSave.mock.calls).toEqual([[{ values: { apiKey: 'k0' }, with: { mode: 'apiKey' } }]]);
  });

  it('locks the options while disabled, and draws no group without a choice', () => {
    const { container, rerender } = render(<CredentialForm provider={chooses} settings={{ mode: 'app' }} saved={{}} readiness={unknown} onSave={save()} disabled />);
    for (const b of container.querySelectorAll('.segmented-option')) expect(b).toBeDisabled();
    rerender(<CredentialForm provider={takes(apiKey)} settings={{}} saved={{}} readiness={unknown} onSave={save()} />);
    expect(container.querySelector('.credential-choice-group')).toBeNull();
  });

  const cautious = { credentials: { ...takes(appId, token).credentials, caution: (v: Record<string, string>) => (v.accessToken ? 'setup.credentials.keyInClear' : null) } } as unknown as AnyProvider;

  it('announces a caution about what is typed: a polite live region kept in place while empty, and the description of every field', () => {
    render(<CredentialForm provider={cautious} settings={{}} saved={{ appId: 'a1' }} readiness={unknown} onSave={save()} onCheck={vi.fn()} />);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();
    expect(input('appId')).not.toHaveAttribute('aria-describedby');
    // Typing the key brings the caution: the same region, now holding it, so a screen reader hears it.
    type('accessToken', 't1');
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('setup.credentials.keyInClear');
    expect(region.querySelector('.validation-message.caution')).not.toBeNull();
    for (const label of ['appId', 'accessToken']) expect(input(label)).toHaveAccessibleDescription('setup.credentials.keyInClear');
    // It disables nothing.
    expect(button()).toBeEnabled();
  });

  it('lays out no box for the empty caution region, so an empty region adds no gap (compiled Settings.scss)', () => {
    const { css } = compile(resolve(__dirname, '../Settings/Settings.scss'));
    expect(css).toMatch(/\.credential-caution \{[^}]*display: contents;/);
  });

  it("is styled as Palabra's group: a column, and the segmented control's active fill (compiled Settings.scss)", () => {
    const { css } = compile(resolve(__dirname, '../Settings/Settings.scss'));
    expect(css).toMatch(/\.credential-choice-group \{[^}]*flex-direction: column;/);
    expect(css).toMatch(/\.credential-choice-group \.segmented-control \.segmented-option\.active \{[^}]*background:/);
  });
});

// A provider the extension can reach only with the user's leave to its site (`Provider.sites`): Chrome asks on the
// press itself, so the question comes before anything is awaited.
describe('CredentialForm — a site that needs leave', () => {
  const sites = ['https://api.example.com/*'];
  const withSites = { ...takes(apiKey), sites } as AnyProvider;
  afterEach(() => { siteAccess.request.mockReset(); });

  it('asks in the press itself, then stores and checks, whatever the answer', async () => {
    for (const answer of [async () => true, async () => false, async () => { throw new Error('no gesture'); }]) {
      siteAccess.request.mockImplementation(answer);
      const onSave = save();
      const onCheck = vi.fn();
      const { unmount } = render(<CredentialForm provider={withSites} settings={{}} saved={{}} readiness={unknown} onSave={onSave} onCheck={onCheck} />);
      type('apiKey', 'k');
      fireEvent.click(button());
      expect(siteAccess.request).toHaveBeenLastCalledWith(sites);
      expect(onSave).not.toHaveBeenCalled();
      await act(async () => {});
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onCheck).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it('asks again when a saved key is checked again, and never for a provider without sites', async () => {
    siteAccess.request.mockResolvedValue(true);
    const { unmount } = render(<CredentialForm provider={withSites} settings={{}} saved={{ apiKey: 'k' }} readiness={refused} onSave={save()} onCheck={vi.fn()} />);
    await press();
    expect(siteAccess.request).toHaveBeenCalledTimes(1);
    unmount();
    render(<CredentialForm provider={takes(apiKey)} settings={{}} saved={{ apiKey: 'k' }} readiness={refused} onSave={save()} onCheck={vi.fn()} />);
    await press();
    expect(siteAccess.request).toHaveBeenCalledTimes(1);
  });
});
