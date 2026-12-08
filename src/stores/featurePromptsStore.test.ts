// The prompts' store: the flags it keeps, the launch's one slot, and failing closed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';

const settings = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    /** A service to answer instead of the Map's: the real one, for a test of what storage itself does. */
    real: null as unknown,
    getSetting: vi.fn(async (key: string, def: unknown, _o?: { strict?: boolean }) => (stored.has(key) ? stored.get(key) : def)),
    setSetting: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { success: true } as { success: boolean; error?: string };
    }),
  };
});
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => settings.real ?? { getSetting: settings.getSetting, setSetting: settings.setSetting } },
}));
vi.mock('../app/appTrack', () => ({ appTrack: vi.fn() }));
vi.mock('../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/environment')>()),
  isKizunaAIEnabled: () => true,
}));
vi.mock('../lib/prompts/mobileBeta', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prompts/mobileBeta')>()),
  mobileBetaOnce: vi.fn(async () => ['ios']),
}));

import { appTrack } from '../app/appTrack';
import { FEATURE_BATCH } from '../lib/prompts/batch';
import { SEEN_FLAGS, wants } from '../lib/prompts/coordinator';
import { testEnv } from '../lib/prompts/testing';
import { settleReports } from '../lib/diagnostics/report';
import useLogStore from './logStore';
import { SettingsService } from '../services/SettingsService';
import { PROMPT_KEYS, useFeaturePrompts } from './featurePromptsStore';

const initial = useFeaturePrompts.getState();
const state = () => useFeaturePrompts.getState();
const stored = (key: string) => settings.stored.get(key);
const reset = () => useFeaturePrompts.setState(initial, true);
const load = (o: { version: string; upgraded: boolean }) => state().load(o);

beforeEach(() => {
  settings.real = null;
  settings.stored.clear();
  settings.getSetting.mockClear();
  settings.setSetting.mockClear();
  vi.mocked(appTrack).mockClear();
  reset();
});

describe('the launch', () => {
  it('reads the ten keys', async () => {
    await load({ version: '0.53.0', upgraded: true });
    expect(Object.values(PROMPT_KEYS)).toHaveLength(10);
    expect(settings.getSetting.mock.calls.map(([key]) => key).sort()).toEqual(Object.values(PROMPT_KEYS).sort());
    // Strictly: a read that fails must not pass for "nothing seen".
    expect(settings.getSetting.mock.calls.every(([, , o]) => o?.strict === true)).toBe(true);
  });

  it('keeps a History visit made while the flags were still being read', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    settings.getSetting.mockImplementation(async (key: string, def: unknown) => {
      // The value as it was when asked, handed back only after the visit was made.
      const value = settings.stored.has(key) ? settings.stored.get(key) : def;
      await gate;
      return value;
    });
    const loading = load({ version: '0.53.0', upgraded: true });
    state().markHistoryVisited();
    release();
    await loading;
    settings.getSetting.mockImplementation(async (key: string, def: unknown) => (settings.stored.has(key) ? settings.stored.get(key) : def));
    expect(state().flags.historyVisited).toBe(true);
  });

  it('keeps the engine reminder closed while the flags were still being read', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    settings.getSetting.mockImplementation(async (key: string, def: unknown) => {
      const value = settings.stored.has(key) ? settings.stored.get(key) : def;
      await gate;
      return value;
    });
    const loading = load({ version: '0.53.0', upgraded: true });
    state().dismissLocalEngine();
    release();
    await loading;
    settings.getSetting.mockImplementation(async (key: string, def: unknown) => (settings.stored.has(key) ? settings.stored.get(key) : def));
    expect(state().flags.localEngineDismissed).toBe(true);
  });

  it('a fresh install stores its version and keeps the card for the next launch', async () => {
    await load({ version: '0.53.0', upgraded: false });
    expect(state().cardLaunch).toBe(false);
    expect(stored('prompts.firstSeenVersion')).toBe('0.53.0');
    reset();
    await load({ version: '0.53.0', upgraded: false });
    expect(state().cardLaunch).toBe(true);
  });

  it('an upgrader may see the card on this launch', async () => {
    await load({ version: '0.53.0', upgraded: true });
    expect(state().cardLaunch).toBe(true);
    expect(stored('prompts.firstSeenVersion')).toBe('0.53.0');
  });

  it('reads back what it stored', async () => {
    for (const [key, value] of Object.entries({
      'prompts.firstSeenVersion': '0.52.0', 'prompts.batchSeen': FEATURE_BATCH, 'prompts.liveNotesIdleDismissed': true,
      'prompts.savedRowCount': 3, 'prompts.savedRowDismissed': false, 'prompts.historyVisited': true, 'prompts.historyTipDismissed': true,
      'prompts.betaPlatformsDismissed': ['ios', 'windows'], 'prompts.recordHintDismissed': true, 'prompts.localEngineDismissed': true,
    })) settings.stored.set(key, value);
    await load({ version: '0.53.0', upgraded: false });
    expect(state().flags).toEqual({
      firstSeenVersion: '0.52.0', batchSeen: FEATURE_BATCH, liveNotesIdleDismissed: true, savedRowCount: 3, savedRowDismissed: false,
      historyVisited: true, historyTipDismissed: true, betaPlatformsDismissed: ['ios'], recordHintDismissed: true, localEngineDismissed: true,
    });
    expect(stored('prompts.firstSeenVersion')).toBe('0.52.0');
  });

  it('knows the open platforms once loaded', async () => {
    await load({ version: '0.53.0', upgraded: true });
    expect(state()).toMatchObject({ loaded: true, version: '0.53.0', platforms: ['ios'], platformsKnown: true });
  });
});

describe('the slot', () => {
  it('opens the card when the slot is taken, and closing it stores the batch (and a beta row’s platforms)', async () => {
    await load({ version: '0.53.0', upgraded: true });
    act(() => state().evaluate(testEnv({ betaOffered: true })));
    expect(state()).toMatchObject({ slot: 'try_features', card: 'proactive' });
    state().closeCard();
    expect(state().card).toBeNull();
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(stored('prompts.betaPlatformsDismissed')).toEqual(['ios']);
    expect(state().slot).toBe('try_features');
  });

  it('closing a card without a beta row stores no platforms', async () => {
    await load({ version: '0.53.0', upgraded: true });
    act(() => state().evaluate(testEnv()));
    state().closeCard();
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(settings.stored.has('prompts.betaPlatformsDismissed')).toBe(false);
  });

  it('closing with no card open marks nothing seen', async () => {
    await load({ version: '0.53.0', upgraded: false });
    act(() => state().evaluate(testEnv()));
    expect(state().card).toBeNull();
    state().closeCard();
    expect(state().flags.batchSeen).toBeNull();
    expect(settings.stored.has('prompts.batchSeen')).toBe(false);
  });

  it('a card closed once the host is gone (the subtitle takeover) still stores its batch', async () => {
    await load({ version: '0.53.0', upgraded: true });
    act(() => state().evaluate(testEnv()));
    act(() => state().evaluate(testEnv({ ready: false })));
    expect(state()).toMatchObject({ card: 'proactive', facts: null });
    state().closeCard();
    expect(state().card).toBeNull();
    expect(state().flags.batchSeen).toBe(FEATURE_BATCH);
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
  });

  it('a card that listed a beta row, closed once the host is gone, still stores the platforms', async () => {
    await load({ version: '0.53.0', upgraded: true });
    act(() => state().evaluate(testEnv({ betaOffered: true })));
    expect(state()).toMatchObject({ card: 'proactive' });
    act(() => state().evaluate(testEnv({ betaOffered: true, ready: false })));
    expect(state().facts).toBeNull();
    state().closeCard();
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(stored('prompts.betaPlatformsDismissed')).toEqual(['ios']);
    expect(state().flags.betaPlatformsDismissed).toEqual(['ios']);
  });

  it('takes nothing before it is loaded or before the host says ready', async () => {
    state().evaluate(testEnv());
    expect(state()).toMatchObject({ slot: null, facts: null });
    state().evaluate(testEnv({ ready: false }));
    await load({ version: '0.53.0', upgraded: true });
    expect(state()).toMatchObject({ slot: null, facts: null });
    state().evaluate(testEnv());
    expect(state().slot).toBe('try_features');
  });

  it('waits for a quiet moment, then keeps the slot for the launch', async () => {
    await load({ version: '0.53.0', upgraded: true });
    state().evaluate(testEnv({ idle: false }));
    expect(state()).toMatchObject({ slot: null, card: null });
    state().evaluate(testEnv());
    expect(state()).toMatchObject({ slot: 'try_features', card: 'proactive' });
    state().closeCard();
    state().evaluate(testEnv());
    expect(state()).toMatchObject({ slot: 'try_features', card: null });
  });

  it('reopens the card on request, without taking the slot', async () => {
    await load({ version: '0.53.0', upgraded: true });
    state().reopenCard();
    expect(state()).toMatchObject({ card: 'reopened', slot: null });
    state().closeCard();
    expect(state().card).toBeNull();
  });

  it('opens and closes the beta dialog', () => {
    state().openBetaDialog();
    expect(state().betaDialog).toBe(true);
    state().closeBetaDialog();
    expect(state().betaDialog).toBe(false);
  });

  it('counts ③ up to five and ends it when used; ③ and ⑦ never take the slot', async () => {
    await load({ version: '0.53.0', upgraded: true });
    expect([1, 2, 3, 4, 5, 6].map(() => state().takeSavedRow())).toEqual([true, true, true, true, true, false]);
    expect(stored('prompts.savedRowCount')).toBe(5);
    state().dismissRecordHint();
    expect(state().slot).toBeNull();
    expect(stored('prompts.recordHintDismissed')).toBe(true);
    reset();
    await load({ version: '0.53.0', upgraded: true });
    state().endSavedRow();
    expect(stored('prompts.savedRowDismissed')).toBe(true);
    expect(state().takeSavedRow()).toBe(false);
  });

  it('gives no saved row before it is loaded', () => {
    expect(state().takeSavedRow()).toBe(false);
  });

  it('stores each prompt’s end', async () => {
    await load({ version: '0.53.0', upgraded: true });
    state().dismissLiveNotesIdle();
    state().markHistoryVisited();
    state().dismissHistoryTip();
    state().dismissBetaHint(['ios', 'android']);
    state().dismissLocalEngine();
    expect(state().flags).toMatchObject({ liveNotesIdleDismissed: true, historyVisited: true, historyTipDismissed: true, betaPlatformsDismissed: ['android', 'ios'], localEngineDismissed: true });
    expect([...settings.stored.entries()].filter(([key]) => key !== 'prompts.firstSeenVersion')).toEqual([
      ['prompts.liveNotesIdleDismissed', true], ['prompts.historyVisited', true], ['prompts.historyTipDismissed', true], ['prompts.betaPlatformsDismissed', ['android', 'ios']],
      ['prompts.localEngineDismissed', true],
    ]);
  });

  it('sends prompt_shown once per launch per prompt', () => {
    state().markShown('history_dot');
    state().markShown('history_dot');
    expect(appTrack).toHaveBeenCalledTimes(1);
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'history_dot' });
    state().markShown('live_notes_idle');
    expect(appTrack).toHaveBeenCalledTimes(2);
  });
});

describe('failing closed', () => {
  it('ends a prompt for this launch when its write fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await load({ version: '0.53.0', upgraded: true });
    state().evaluate(testEnv());
    settings.setSetting.mockResolvedValueOnce({ success: false, error: 'quota' });
    expect(wants('live_notes_idle', state().facts!)).toBe(true);
    state().dismissLiveNotesIdle();
    expect(wants('live_notes_idle', state().facts!)).toBe(false);
    expect(settings.stored.has('prompts.liveNotesIdleDismissed')).toBe(false);
    await settleReports();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not save prompts.liveNotesIdleDismissed: quota'));
    warn.mockRestore();
  });

  it('shows nothing when a read fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    useLogStore.getState().setEnabled(true);
    settings.getSetting.mockImplementation(async (key: string, def: unknown) => {
      if (key === 'prompts.historyVisited') throw new Error('storage gone');
      return settings.stored.has(key) ? settings.stored.get(key) : def;
    });
    try {
      await load({ version: '0.53.0', upgraded: true });
    } finally {
      settings.getSetting.mockImplementation(async (key: string, def: unknown) => (settings.stored.has(key) ? settings.stored.get(key) : def));
    }
    expect(state()).toMatchObject({ loaded: true, flags: SEEN_FLAGS, cardLaunch: false, platforms: [], platformsKnown: true });
    act(() => state().evaluate(testEnv({ betaOffered: true })));
    expect(state().facts).not.toBeNull();
    expect(state()).toMatchObject({ slot: null, card: null });
    expect(state().takeSavedRow()).toBe(false);
    expect(settings.stored.size).toBe(0);
    await settleReports();
    expect(useLogStore.getState().allLogs.some((l) => l.type === 'warning' && l.message.includes('storage gone'))).toBe(true);
    useLogStore.getState().setEnabled(false);
    warn.mockRestore();
  });

  it('shows nothing when the desktop’s storage cannot be read (the real settings service)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    localStorage.clear();
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError: storage is disabled');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    settings.real = new SettingsService();
    try {
      await load({ version: '0.53.0', upgraded: true });
    } finally {
      getItem.mockRestore();
    }
    expect(state()).toMatchObject({ loaded: true, flags: SEEN_FLAGS, cardLaunch: false });
    act(() => state().evaluate(testEnv({ betaOffered: true })));
    expect(state()).toMatchObject({ slot: null, card: null });
    expect(setItem).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('storage is disabled'), expect.any(Error));
    for (const spy of [warn, info, setItem]) spy.mockRestore();
  });
});
