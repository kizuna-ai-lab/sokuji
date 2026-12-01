// Who can use live notes, importing a recording and the mobile beta.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => ({ ...(await importOriginal<typeof import('../diagnostics/report')>()), reportWarning: warn }));
const kizuna = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../utils/environment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/environment')>();
  return { ...actual, isKizunaAIEnabled: () => kizuna.enabled };
});
import { registerAuth } from '../../app/currentAuth';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { useWordList } from '../words/list';
import { TEXT_MODEL_DEFAULTS } from '../textModel/unit';
import { betaOffered, hasImportedRecord, importAccess, liveNotesAccess } from './access';

const lineUp = (o: Record<string, unknown>) => ({ transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, ...o });
const signedOut = () => registerAuth(() => ({ signedIn: false, loaded: true, userId: null, getToken: async () => null }) as never);
const sonioxEntry = (credentials: Record<string, string>) => ({ soniox: { settings: { region: 'us' }, credentials, pair: { source: 'en', target: 'ja' } } });

beforeEach(() => {
  kizuna.enabled = true;
  warn.mockClear();
  useWordList.setState({ entries: [], background: '', loaded: true });
});
afterEach(() => registerAuth(() => undefined));

describe('who can use live notes', () => {
  it('is ready with a usable service, sign-in for Kizuna AI signed out, none otherwise', async () => {
    useLineUpStore.setState({ lineUp: lineUp({ summarisation: 'openai' }), stored: true } as never);
    useProviderStore.setState({ entries: { openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey: 'sk-x' }, pair: { source: 'en', target: 'ja' } } } } as never);
    expect(await liveNotesAccess()).toBe('ready');
    useProviderStore.setState({ entries: { openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey: '' }, pair: { source: 'en', target: 'ja' } } } } as never);
    expect(await liveNotesAccess()).toBe('none');
    signedOut();
    useLineUpStore.setState({ lineUp: lineUp({ summarisation: 'kizunaai_openai' }), stored: true } as never);
    expect(await liveNotesAccess()).toBe('sign-in');
    kizuna.enabled = false;
    expect(await liveNotesAccess()).toBe('none');
  });
});

describe('who can import a recording', () => {
  it('is ready with Soniox and a key; otherwise says what is missing', async () => {
    useLineUpStore.setState({ lineUp: lineUp({}), stored: true } as never);
    useProviderStore.setState({ entries: sonioxEntry({ apiKey: 'sk-us' }) } as never);
    expect(await importAccess()).toEqual({ ready: true });
    useProviderStore.setState({ entries: sonioxEntry({}) } as never);
    expect(await importAccess()).toEqual({ ready: false, missing: 'no-key' });
    useLineUpStore.setState({ lineUp: lineUp({ transcription: 'openai' }) } as never);
    expect(await importAccess()).toEqual({ ready: false, missing: 'no-file-service' });
  });

  it('is sign-in for Kizuna AI’s Soniox signed out, and unchecked when the lookup throws', async () => {
    useLineUpStore.setState({ lineUp: lineUp({ transcription: 'kizunaai_soniox' }), stored: true } as never);
    useProviderStore.setState({ entries: { kizunaai_soniox: { settings: { region: 'jp' }, credentials: {}, pair: { source: 'en', target: 'ja' } } } } as never);
    signedOut();
    expect(await importAccess()).toEqual({ ready: false, missing: 'sign-in' });
    useProviderStore.setState({ entries: {}, load: async () => {} } as never);
    expect(await importAccess()).toEqual({ ready: false, missing: 'unchecked' });
    expect(warn).toHaveBeenCalledWith('Prompts', expect.any(String), expect.objectContaining({ dedupeKey: 'prompts:import-access' }));
  });
});

describe('an imported record', () => {
  it('is found among the newest 200', async () => {
    const port = { listRecords: vi.fn(async () => [{ mode: 'both' }, { mode: 'import' }]) };
    expect(await hasImportedRecord(port as never)).toBe(true);
    expect(port.listRecords).toHaveBeenCalledWith({ limit: 200 });
    expect(await hasImportedRecord({ listRecords: async () => [{ mode: 'both' }] } as never)).toBe(false);
    expect(await hasImportedRecord({ listRecords: async () => { throw new Error('x'); } } as never)).toBe(false);
    expect(warn).toHaveBeenCalledWith('Prompts', expect.any(String), expect.objectContaining({ dedupeKey: 'prompts:imported-record' }));
  });
});

describe('the mobile beta', () => {
  it('is offered only on Kizuna AI’s hosted transcription in a Kizuna AI build', () => {
    expect(betaOffered('kizunaai_soniox')).toBe(true);
    expect(betaOffered('soniox')).toBe(false);
    expect(betaOffered(null)).toBe(false);
    kizuna.enabled = false;
    expect(betaOffered('kizunaai_soniox')).toBe(false);
  });
});
