import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The settings storage every store reads and writes: a map, and spies on the two writes. A read or a write of a key
// with a gate waits until the test opens it.
const { stored, readGates, writeGates, setSetting, setSettings } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  const readGates = new Map<string, Promise<void>>();
  const writeGates = new Map<string, Promise<void>>();
  type Result = { success: boolean; error?: string };
  return {
    stored,
    readGates,
    writeGates,
    setSetting: vi.fn(async (key: string, value: unknown): Promise<Result> => {
      await writeGates.get(key);
      stored.set(key, value);
      return { success: true };
    }),
    setSettings: vi.fn(async (entries: Readonly<Record<string, unknown>>): Promise<Result> => {
      for (const [key, value] of Object.entries(entries)) stored.set(key, value);
      return { success: true };
    }),
  };
});
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (key: string, def: unknown) => {
        await readGates.get(key);
        return stored.has(key) ? stored.get(key) : def;
      },
      setSetting,
      setSettings,
      removeSettings: async () => ({ success: true }),
    }),
  },
}));
// What the stores read again after a switch: stood in for, except in the round trip below, which runs the real one.
const reload = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('../../app/loadStores', async (importOriginal) => ({ ...(await importOriginal<object>()), reloadSessionStores: reload }));
// The device lists a re-read asks for, as audioStore.test.ts mocks them.
vi.mock('../../lib/audio/devices', () => ({
  listAudioDevices: vi.fn(async () => ({ inputs: [], outputs: [], complete: true })),
  listSystemAudioSources: vi.fn(async () => []),
}));

import { setAppTrack } from '../../app/appTrack';
import { resetReportThrottle, settleReports } from '../diagnostics/report';
import { PROVIDERS } from '../../providers/registry';
import { setVaultBackend } from '../../services/vault/backend';
import { memoryBackend } from '../../services/vault/memoryBackend';
import { setRef } from '../../stores/keyStore';
import type { KeyEntry } from '../keys/types';
import { persistSetting, settled } from '../../services/persistSetting';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import useLogStore from '../../stores/logStore';
import { useProviderStore } from '../../stores/providerStore';
import useSettingsStore from '../../stores/settingsStore';
import { presetKeys } from './keys';
import { editPresetValues, flushRecording, MAX_PRESETS, PRESETS_KEY, PRESETS_LOCK, RECORD_DEBOUNCE_MS, usePresetStore, type StoredPresets } from './store';

const presets = () => usePresetStore.getState();
const storedList = () => stored.get(PRESETS_KEY) as StoredPresets;
/** A preset as storage holds it. */
function presetOf(name: string) {
  const preset = storedList().presets.find((p) => p.name === name);
  if (!preset) throw new Error(`No preset "${name}" stored`);
  return preset;
}
const idOf = (name: string) => presetOf(name).id;
const listWrites = () => setSetting.mock.calls.filter(([key]) => key === PRESETS_KEY).length;
const panel = () => useLogStore.getState().allLogs.map((l) => `${l.type}:${l.message}`);
/** Holds the next reads (or writes) of `key` until the returned function is called. */
function hold(gates: Map<string, Promise<void>>, key: string): () => void {
  let open!: () => void;
  gates.set(key, new Promise<void>((resolve) => { open = resolve; }));
  return () => {
    gates.delete(key);
    open();
  };
}

/** Two presets, B made with nothing stored and A (current) with the mode on both. */
async function twoPresets(): Promise<void> {
  expect(await presets().create('B')).toBe('done');
  stored.set('audio.mode', 'both');
  expect(await presets().create('A')).toBe('done');
}

const track = vi.fn();
const audioBefore = useAudioStore.getState();
const settingsBefore = useSettingsStore.getState();
const lineUpBefore = useLineUpStore.getState();
const providersBefore = useProviderStore.getState();

beforeEach(async () => {
  stored.clear();
  // Back to the map-backed writes: a case's answer it did not use does not reach the next.
  setSetting.mockReset();
  setSettings.mockReset();
  reload.mockReset().mockResolvedValue(true);
  setAppTrack(track);
  useLineUpStore.setState({ locked: false });
  usePresetStore.setState({ loaded: false, current: null, presets: [], busy: false });
  await usePresetStore.getState().load();
  setSetting.mockClear();
  setSettings.mockClear();
  track.mockClear();
  useLogStore.getState().setEnabled(true);
  useLogStore.getState().clearLogs();
  resetReportThrottle();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  // Nothing heard in one case is recorded in the next.
  await settled();
  await flushRecording();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setAppTrack(() => {});
  useAudioStore.setState(audioBefore, true);
  useSettingsStore.setState(settingsBefore, true);
  useLineUpStore.setState(lineUpBefore, true);
  useProviderStore.setState(providersBefore, true);
  useLogStore.getState().clearLogs();
});

describe('the preset store', () => {
  it('create snapshots every preset key, defaults where nothing is stored, and changes no setting', async () => {
    stored.set('audio.mode', 'both');
    expect(await presets().create('  Meeting ')).toBe('done');
    const [p] = presets().presets;
    expect(p.name).toBe('Meeting');
    expect(p.values['audio.mode']).toBe('both');
    expect(p.values['audio.isMonitorMuted']).toBe(true); // never stored: the default
    // No key was ever chosen: which one the preset uses stays open, and is not "none".
    expect(Object.keys(p.values).sort()).toEqual(presetKeys().map((k) => k.key).filter((k) => !k.endsWith('.keyId')).sort());
    expect(presets().current).toBe(p.id);
    expect(storedList()).toEqual({ version: 1, current: p.id, presets: [p] });
    expect(setSetting.mock.calls.map(([k]) => k)).toEqual([PRESETS_KEY]);
    expect(setSettings).not.toHaveBeenCalled();
    // Counts only: never a name or a value.
    expect(track).toHaveBeenCalledWith('session_preset_created', { preset_count: 1 });
  });

  it('refuses an empty name, a 41-character name and a 21st preset', async () => {
    expect(await presets().create('   ')).toBe('invalid');
    expect(await presets().create('x'.repeat(41))).toBe('invalid');
    expect(setSetting).not.toHaveBeenCalled();
    for (let i = 1; i <= MAX_PRESETS; i++) expect(await presets().create(`P${i}`)).toBe('done');
    setSetting.mockClear();
    expect(await presets().create('One more')).toBe('full');
    expect(setSetting).not.toHaveBeenCalled();
    expect(presets().presets).toHaveLength(MAX_PRESETS);
    expect(storedList().presets).toHaveLength(MAX_PRESETS);
    expect(presets().current).toBe(idOf(`P${MAX_PRESETS}`));
  });

  it('reads and changes the list under one lock shared by every open copy, where the Web Locks API exists', async () => {
    const held: string[] = [];
    let inside = 0;
    const request = vi.fn(async (name: string, task: () => Promise<unknown>) => {
      held.push(name);
      inside++;
      try {
        return await task();
      } finally {
        inside--;
      }
    });
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    try {
      // The list is written while the lock is held: another copy's change waits for it.
      setSetting.mockImplementation(async (key: string, value: unknown) => {
        if (key === PRESETS_KEY) expect(inside).toBe(1);
        stored.set(key, value);
        return { success: true };
      });
      expect(await presets().create('Meeting')).toBe('done');
      expect(await presets().rename(idOf('Meeting'), 'Interview')).toBe('done');
      expect(held.length).toBeGreaterThanOrEqual(2);
      expect(new Set(held)).toEqual(new Set([PRESETS_LOCK]));
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
  });

  it('never writes over a stored list it cannot read (another version, a damaged preset)', async () => {
    for (const unreadable of [
      { version: 2, current: 'x', presets: [{ id: 'x', name: 'Later', values: {}, extra: 1 }] },
      { version: 1, current: null, presets: [{ id: 'p1', name: 'Fine', values: {} }, { id: 'p2', name: 'Damaged' }] },
    ]) {
      stored.set(PRESETS_KEY, unreadable);
      setSetting.mockClear();
      expect(await presets().create('Meeting')).toBe('failed');
      expect(setSetting).not.toHaveBeenCalled();
      expect(stored.get(PRESETS_KEY)).toEqual(unreadable);
    }
  });

  it('renames by name only, and refuses a bad name or a preset that is gone', async () => {
    await twoPresets();
    const before = presetOf('B');
    expect(await presets().rename(before.id, ' Interview ')).toBe('done');
    expect(presetOf('Interview')).toEqual({ ...before, name: 'Interview' });
    expect(presets().presets.map((p) => p.name)).toEqual(['Interview', 'A']);
    expect(presets().current).toBe(idOf('A'));
    setSetting.mockClear();
    expect(await presets().rename(before.id, ' ')).toBe('invalid');
    expect(await presets().rename('gone', 'Gone')).toBe('missing');
    expect(setSetting).not.toHaveBeenCalled();
    expect(setSettings).not.toHaveBeenCalled();
  });

  it('records a preset key written while a preset is current, after the debounce', async () => {
    vi.useFakeTimers();
    await presets().create('Meeting');
    const writes = listWrites();
    await persistSetting('audio.otherSide', 'beside');
    await vi.advanceTimersByTimeAsync(RECORD_DEBOUNCE_MS - 1);
    expect(listWrites()).toBe(writes);
    expect(presetOf('Meeting').values['audio.otherSide']).toBe('meeting');
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(listWrites()).toBe(writes + 1));
    await flushRecording();
    expect(presetOf('Meeting').values['audio.otherSide']).toBe('beside');
    expect(presets().presets[0].values['audio.otherSide']).toBe('beside');
    expect(listWrites()).toBe(writes + 1);
  });

  it('keeps what a failed list write did not record for the next recording, without undoing a value heard since', async () => {
    await presets().create('Meeting');
    let listFails = true;
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      await writeGates.get(key);
      if (key === PRESETS_KEY && listFails) return { success: false, error: 'disk' };
      stored.set(key, value);
      return { success: true };
    });
    await persistSetting('audio.mode', 'both');
    await persistSetting('settings.common.fixedSpeed', 1.2);
    const open = hold(writeGates, PRESETS_KEY);
    const failed = flushRecording();
    // Heard while the list write that fails is under way: newer than the value that write carried.
    await persistSetting('settings.common.fixedSpeed', 1.5);
    open();
    await failed;
    expect(presetOf('Meeting').values).toMatchObject({ 'audio.mode': 'speaker', 'settings.common.fixedSpeed': 1 });

    listFails = false;
    await flushRecording();
    expect(presetOf('Meeting').values).toMatchObject({ 'audio.mode': 'both', 'settings.common.fixedSpeed': 1.5 });
  });

  it('a failed recording does not bring back a value a newer recording carries', async () => {
    await presets().create('Meeting');
    let first = true;
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      await writeGates.get(key);
      if (key === PRESETS_KEY && first) { first = false; return { success: false, error: 'disk' }; }
      stored.set(key, value);
      return { success: true };
    });
    await persistSetting('audio.mode', 'both');
    const gate = hold(writeGates, PRESETS_KEY);
    const failed = flushRecording(); // carries 'both', and its write waits at the gate
    await persistSetting('audio.mode', 'speaker'); // heard after, while the first is under way
    const newer = flushRecording(); // carries 'speaker', after the first
    gate();
    expect(await failed).toBe(false);
    expect(await newer).toBe(true);
    expect(presetOf('Meeting').values['audio.mode']).toBe('speaker');
    await flushRecording();
    expect(presetOf('Meeting').values['audio.mode']).toBe('speaker');
  });

  it('a switch does not go on, and leaves the old preset current, when a heard change cannot be recorded', async () => {
    await presets().create('B');
    stored.set('audio.mode', 'both');
    await presets().create('A');
    await persistSetting('audio.otherSide', 'beside'); // heard under A
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      if (key === PRESETS_KEY) return { success: false, error: 'disk' };
      stored.set(key, value);
      return { success: true };
    });
    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('failed');
    expect(presets().current).toBe(idOf('A'));
    expect(storedList().current).toBe(idOf('A'));
    expect(stored.get('audio.mode')).toBe('both');
    expect(presets().busy).toBe(false);
    // What could not be recorded is kept, and recorded once a write lands.
    setSetting.mockReset();
    await flushRecording();
    expect(presetOf('A').values['audio.otherSide']).toBe('beside');
  });

  it('records nothing for a key that is not a preset key, a value the preset holds, or with no preset current', async () => {
    await twoPresets();
    const writes = listWrites();
    await persistSetting('settings.common.theme', 'dark');
    await persistSetting('audio.otherSide', 'meeting'); // what A holds already
    await flushRecording();
    expect(listWrites()).toBe(writes);

    expect(await presets().remove(idOf('A'))).toBe('done');
    const kept = presetOf('B');
    await persistSetting('audio.otherSide', 'beside');
    await flushRecording();
    expect(presetOf('B')).toEqual(kept);
    expect(listWrites()).toBe(writes + 1); // the delete
  });

  it('switching writes only what differs, then reads the stores again', async () => {
    await twoPresets();
    const b = idOf('B');
    setSetting.mockClear();

    expect(await presets().switchTo(b, 'footer')).toBe('done');

    expect(setSettings).toHaveBeenCalledTimes(1);
    expect(setSettings).toHaveBeenCalledWith({ 'audio.mode': 'speaker' });
    expect(reload).toHaveBeenCalledTimes(1);
    // B is made current first, then its values are written, then the stores read them.
    expect(setSetting.mock.calls).toEqual([[PRESETS_KEY, expect.objectContaining({ current: b })]]);
    expect(setSetting.mock.invocationCallOrder[0]).toBeLessThan(setSettings.mock.invocationCallOrder[0]);
    expect(setSettings.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
    expect(stored.get('audio.mode')).toBe('speaker');
    expect(presets().current).toBe(b);
    expect(storedList().current).toBe(b);
    expect(track).toHaveBeenCalledWith('session_preset_switched', { preset_count: 2, surface: 'footer' });

    // The batch's own write is heard with B current and equals what B holds: nothing more is written.
    await flushRecording();
    expect(setSetting).toHaveBeenCalledTimes(1);
  });

  it('switching is refused during a session and writes nothing', async () => {
    await twoPresets();
    setSetting.mockClear();
    useLineUpStore.setState({ locked: true });

    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('locked');

    expect(setSetting).not.toHaveBeenCalled();
    expect(setSettings).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(presets()).toMatchObject({ current: idOf('A'), busy: false });
    expect(track).not.toHaveBeenCalledWith('session_preset_switched', expect.anything());
  });

  it('switching to a preset that is not in the list answers missing and writes nothing', async () => {
    await twoPresets();
    setSetting.mockClear();

    expect(await presets().switchTo('gone', 'settings')).toBe('missing');

    // Deleted by another open copy: refused once the list is read again.
    const b = idOf('B');
    stored.set(PRESETS_KEY, { ...storedList(), presets: storedList().presets.filter((p) => p.id !== b) });
    expect(await presets().switchTo(b, 'settings')).toBe('missing');

    expect(setSetting).not.toHaveBeenCalled();
    expect(setSettings).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(presets()).toMatchObject({ current: idOf('A'), busy: false });
  });

  it('a failed batch answers failed, files one warning, and keeps the preset current', async () => {
    await twoPresets();
    setSettings.mockResolvedValueOnce({ success: false, error: 'QUOTA_BYTES quota exceeded' });

    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('failed');
    await settleReports();

    expect(panel()).toEqual(['warning:[Settings] Could not save 1 settings: QUOTA_BYTES quota exceeded']);
    expect(presets().current).toBe(idOf('B'));
    expect(storedList().current).toBe(idOf('B'));
    expect(presets().busy).toBe(false);
  });

  it('deleting the current preset leaves the settings and makes none current', async () => {
    await twoPresets();
    setSetting.mockClear();

    expect(await presets().remove(idOf('A'))).toBe('done');

    expect(presets().current).toBeNull();
    expect(storedList()).toEqual({ version: 1, current: null, presets: [expect.objectContaining({ name: 'B' })] });
    expect(presets().presets.map((p) => p.name)).toEqual(['B']);
    expect(stored.get('audio.mode')).toBe('both');
    expect(setSetting.mock.calls.map(([k]) => k)).toEqual([PRESETS_KEY]);
    expect(setSettings).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(await presets().remove('gone')).toBe('missing');
  });

  it('deleting another preset keeps the current one', async () => {
    await twoPresets();
    expect(await presets().remove(idOf('B'))).toBe('done');
    expect(presets().current).toBe(idOf('A'));
    expect(storedList().current).toBe(idOf('A'));
  });

  it("a write by another open copy survives this copy's recording", async () => {
    await presets().create('A');
    const a = idOf('A');
    // Another copy renames A, adds B and switches to it there.
    const b = { id: 'b-there', name: 'B', values: { 'audio.otherSide': 'meeting' } };
    stored.set(PRESETS_KEY, { version: 1, current: b.id, presets: [{ ...presetOf('A'), name: 'A (renamed there)' }, b] });

    await persistSetting('audio.otherSide', 'beside');
    await flushRecording();

    expect(storedList()).toEqual({
      version: 1,
      current: b.id,
      presets: [{ id: a, name: 'A (renamed there)', values: expect.objectContaining({ 'audio.otherSide': 'beside' }) }, b],
    });
    // This copy still records into its own current preset.
    expect(presets().current).toBe(a);
    expect(presets().presets.map((p) => p.name)).toEqual(['A (renamed there)', 'B']);

    // An action of this copy keeps them too.
    expect(await presets().create('C')).toBe('done');
    expect(storedList().presets.map((p) => p.name)).toEqual(['A (renamed there)', 'B', 'C']);
  });

  it('reads a stored list that is not one this version wrote as empty, and does not write over it on load', async () => {
    const newer = { version: 2, current: 'x', presets: [{ id: 'x', name: 'From a newer version', values: {}, colour: 'red' }] };
    stored.set(PRESETS_KEY, newer);
    usePresetStore.setState({ loaded: false });

    await presets().load();

    expect(presets()).toMatchObject({ loaded: true, current: null, presets: [] });
    expect(setSetting).not.toHaveBeenCalled();
    expect(stored.get(PRESETS_KEY)).toBe(newer);
  });

  it('a write heard while the list is still loading is recorded into the preset loaded as current', async () => {
    await presets().create('A');
    usePresetStore.setState({ loaded: false, current: null, presets: [] });
    const open = hold(readGates, PRESETS_KEY);
    const loading = presets().load();

    await persistSetting('audio.otherSide', 'beside');
    open();
    await loading;
    await flushRecording();

    expect(presets().current).toBe(idOf('A'));
    expect(presetOf('A').values['audio.otherSide']).toBe('beside');
  });

  it('a value written just before a switch is recorded into the old preset and lands before the new values', async () => {
    await presets().create('B'); // fixedSpeed 1, the default
    await presets().create('A'); // current
    const open = hold(writeGates, 'settings.common.fixedSpeed');
    let switching: Promise<unknown> | undefined;
    try {
      const speed = useSettingsStore.getState().setFixedSpeed(1.5);
      switching = presets().switchTo(idOf('B'), 'settings');
      await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.common.fixedSpeed', 1.5));
      // The switch waits for the held write: nothing of B is written yet.
      expect(setSettings).not.toHaveBeenCalled();
      expect(storedList().current).toBe(idOf('A'));
      open();
      expect(await switching).toBe('done');
      await speed;
    } finally {
      open();
      await switching;
    }

    expect(presetOf('A').values['settings.common.fixedSpeed']).toBe(1.5);
    expect(presetOf('B').values['settings.common.fixedSpeed']).toBe(1);
    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ 'settings.common.fixedSpeed': 1 }));
    expect(stored.get('settings.common.fixedSpeed')).toBe(1);
  });

  it('applies the target preset when a setting is edited while the list is being made current', async () => {
    await twoPresets();
    const gate = hold(writeGates, PRESETS_KEY);
    const switching = presets().switchTo(idOf('B'), 'settings');
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith(PRESETS_KEY, expect.anything()));
    await persistSetting('audio.otherSide', 'beside'); // edited while the list write waits
    gate();
    expect(await switching).toBe('done');
    expect(stored.get('audio.otherSide')).toBe(presetOf('B').values['audio.otherSide']);
    expect(stored.get('audio.otherSide')).toBe('meeting');
    await flushRecording();
    expect(presetOf('A').values['audio.otherSide']).toBe('beside');
  });

  it('a write heard while the switch makes the new preset current is recorded into the old one, and the new one keeps its own', async () => {
    await twoPresets();
    const [a, b] = [idOf('A'), idOf('B')];
    setSetting.mockClear();
    const open = hold(readGates, PRESETS_KEY);
    let switching: Promise<unknown> | undefined;
    try {
      switching = presets().switchTo(b, 'settings');
      // No write under way: the switch is soon reading the list to make B current, held there.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(presets()).toMatchObject({ busy: true, current: a });
      expect(setSetting).not.toHaveBeenCalledWith(PRESETS_KEY, expect.anything());
      await persistSetting('audio.otherSide', 'beside'); // heard with A still current
    } finally {
      open();
    }
    expect(await switching).toBe('done');
    // B's own value is written over it, heard with B current.
    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ 'audio.otherSide': 'meeting' }));
    await flushRecording();

    expect(storedList().presets.find((p) => p.id === a)!.values['audio.otherSide']).toBe('beside');
    expect(storedList().presets.find((p) => p.id === b)!.values['audio.otherSide']).toBe('meeting');
    expect(stored.get('audio.otherSide')).toBe('meeting');
  });

  it('a write heard with no preset current is not recorded later into a new one', async () => {
    await persistSetting('audio.otherSide', 'beside'); // heard with none current: dropped
    stored.set('audio.otherSide', 'meeting'); // another copy writes it back
    await presets().create('A');
    await flushRecording();
    expect(presetOf('A').values['audio.otherSide']).toBe('meeting');
  });

  it("the snapshot holds a provider's migrated value, not the default", async () => {
    stored.set('settings.common.systemInstructions', 'Be brief'); // openai never stored its own
    await presets().create('A');
    expect(presetOf('A').values['settings.openai.systemInstructions']).toBe('Be brief');
  });

  it('answers failed when the stores could not all be read again', async () => {
    await twoPresets();
    reload.mockResolvedValueOnce(false);

    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('failed');

    expect(presets().current).toBe(idOf('B'));
    expect(storedList().current).toBe(idOf('B'));
    expect(presets().busy).toBe(false);
  });

  it('is busy for the whole switch and not after', async () => {
    await twoPresets();
    const seen: boolean[] = [];
    setSettings.mockImplementationOnce(async (entries) => {
      seen.push(presets().busy);
      for (const [key, value] of Object.entries(entries)) stored.set(key, value);
      return { success: true };
    });
    reload.mockImplementationOnce(async () => {
      seen.push(presets().busy);
      return true;
    });

    const switching = presets().switchTo(idOf('B'), 'settings');
    expect(presets().busy).toBe(true); // before the first await
    // A second switch while one is under way is refused, and leaves the first one's busy alone.
    expect(await presets().switchTo(idOf('A'), 'settings')).toBe('locked');
    expect(presets().busy).toBe(true);
    expect(await switching).toBe('done');

    expect(seen).toEqual([true, true]);
    expect(presets().busy).toBe(false);
    reload.mockResolvedValueOnce(false);
    expect(await presets().switchTo(idOf('A'), 'settings')).toBe('failed');
    expect(presets().busy).toBe(false);
  });
});

// Review Focus 1: a preset that recorded a default (never stored when it was made), after one where it was changed.
describe('the round trip, with the real stores', () => {
  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('../../app/loadStores')>('../../app/loadStores');
    reload.mockImplementation(actual.reloadSessionStores);
    useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null, locked: false });
    useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
  });

  it("switching back and forth shows each preset's values, defaults included", async () => {
    await presets().create('B'); // nothing stored: B holds passthrough false, noise 'enhanced'
    await presets().create('A'); // A is current
    useAudioStore.getState().toggleRealVoicePassthrough(); // recorded into A: true
    useAudioStore.getState().setNoiseSuppressionMode('off');
    await flushRecording();

    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('done');
    expect(useAudioStore.getState().isRealVoicePassthroughEnabled).toBe(false);
    expect(useAudioStore.getState().noiseSuppressionMode).toBe('enhanced');
    expect(presetOf('A').values).toMatchObject({ 'audio.isRealVoicePassthroughEnabled': true, 'audio.noiseSuppressionMode': 'off' });

    expect(await presets().switchTo(idOf('A'), 'settings')).toBe('done');
    expect(useAudioStore.getState().isRealVoicePassthroughEnabled).toBe(true);
    expect(useAudioStore.getState().noiseSuppressionMode).toBe('off');
    expect(presetOf('B').values).toMatchObject({ 'audio.isRealVoicePassthroughEnabled': false, 'audio.noiseSuppressionMode': 'enhanced' });
  });

  it("brings back polishing's service, model, reasoning and instructions, apart from the translation's with the same service", async () => {
    const openai = PROVIDERS.find((p) => p.id === 'openai_text')!;
    const typed = (name: string) => ({ listed: '', typed: name });
    const level = (l: string) => ({ level: l, typed: '' });
    const polishing = () => {
      const { optimizeSpeechProvider, optimizeSpeechPrompt, reviewSpeech } = useSettingsStore.getState();
      return { optimizeSpeechProvider, optimizeSpeechPrompt, reviewSpeech, ...(useProviderStore.getState().entries.openai_text.settings as object) };
    };
    const set = async (provider: string, prompt: string, review: boolean, settings: Record<string, unknown>) => {
      const s = useSettingsStore.getState();
      await s.setOptimizeSpeechProvider(provider);
      await s.setOptimizeSpeechPrompt(prompt);
      await s.setReviewSpeech(review);
      useProviderStore.getState().updateSettings(openai, settings);
      await useProviderStore.getState().flush(openai);
      await flushRecording();
    };
    const a = { translationModel: typed('gpt-a'), translationReasoning: level('low'), optimizeModel: typed('gpt-a-polish'), optimizeReasoning: level('high') };
    const b = { translationModel: typed('gpt-b'), translationReasoning: level('medium'), optimizeModel: typed('gpt-b-polish'), optimizeReasoning: level('low') };
    const wantA = { optimizeSpeechProvider: 'openai_text', optimizeSpeechPrompt: 'Keep it short.', reviewSpeech: true, ...a };
    const wantB = { optimizeSpeechProvider: 'gemini_text', optimizeSpeechPrompt: 'Be formal.', reviewSpeech: false, ...b };

    await useProviderStore.getState().load(openai);
    await set('openai_text', 'Keep it short.', true, a);
    expect(await presets().create('A')).toBe('done');
    expect(await presets().create('B')).toBe('done'); // B is current: what follows is recorded into it
    await set('gemini_text', 'Be formal.', false, b);
    expect(polishing()).toMatchObject(wantB);

    expect(await presets().switchTo(idOf('A'), 'settings')).toBe('done');
    expect(polishing()).toMatchObject(wantA);
    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('done');
    expect(polishing()).toMatchObject(wantB);
  });
});

describe('a preset made before polishing existed', () => {
  it('does not polish when switched to, whatever the one before did, until it is added there', async () => {
    const actual = await vi.importActual<typeof import('../../app/loadStores')>('../../app/loadStores');
    reload.mockImplementation(actual.reloadSessionStores);
    const provider = () => useSettingsStore.getState().optimizeSpeechProvider;
    stored.set(PRESETS_KEY, { version: 1, current: 'new', presets: [
      { id: 'old', name: 'old', values: { 'audio.mode': 'both' } },
      { id: 'new', name: 'new', values: { 'settings.common.optimizeSpeechProvider': 'openai_text' } },
    ] });
    usePresetStore.setState({ loaded: false });
    await presets().load();
    await useSettingsStore.getState().setOptimizeSpeechProvider('openai_text');

    expect(await presets().switchTo('old', 'settings')).toBe('done');
    expect(provider()).toBe('');
    expect(await presets().switchTo('new', 'settings')).toBe('done');
    expect(provider()).toBe('openai_text');

    expect(await presets().switchTo('old', 'settings')).toBe('done');
    await useSettingsStore.getState().setOptimizeSpeechProvider('gemini_text');
    expect(await presets().switchTo('new', 'settings')).toBe('done');
    expect(await presets().switchTo('old', 'settings')).toBe('done');
    expect(provider()).toBe('gemini_text');
  });
});

describe('the key a preset uses', () => {
  const REF = 'settings.gemini.keyId';
  const key = (id: string, value: string, place = 'gemini', bound: Record<string, unknown> = {}): KeyEntry => ({ id, place, values: { apiKey: value }, with: bound });
  const provider = (id: string) => PROVIDERS.find((p) => p.id === id)!;
  const entry = (id: string) => useProviderStore.getState().entries[id];
  /** A launch on this vault: nothing in memory. */
  const launch = (keys: KeyEntry[], migrated: Record<string, string> = {}) => {
    const vault = memoryBackend({ version: 1, migrated, keys });
    setVaultBackend(vault);
    useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
    usePresetStore.setState({ loaded: false, current: null, presets: [], busy: false });
    return vault;
  };
  const store = (presets: Array<{ id: string; values: Record<string, unknown> }>, current: string | null) =>
    stored.set(PRESETS_KEY, { version: 1, current, presets: presets.map((p) => ({ name: p.id, ...p })) });

  beforeEach(async () => {
    const real = (await vi.importActual<typeof import('../../app/loadStores')>('../../app/loadStores')).reloadSessionStores;
    reload.mockImplementation(real);
  });

  it('is recorded, and switched with the preset for every service of its place', async () => {
    launch([key('one', 'k1'), key('two', 'k2')]);
    stored.set(REF, 'one');
    await presets().load();
    for (const id of ['gemini', 'gemini_text']) await useProviderStore.getState().load(provider(id));
    await presets().create('B');
    await presets().create('A');
    await setRef('gemini', 'two');
    expect(entry('gemini').credentials.apiKey).toBe('k2');
    expect(await presets().switchTo(idOf('B'), 'settings')).toBe('done');
    expect(presetOf('A').values[REF]).toBe('two');
    expect(entry('gemini').credentials.apiKey).toBe('k1');
    expect(entry('gemini_text').credentials.apiKey).toBe('k1');
    expect(JSON.stringify(storedList())).not.toMatch(/k1|k2/);
  });

  it('and its region change in one step', async () => {
    const soniox = (id: string, field: string, region: string): KeyEntry => ({ id, place: 'soniox', values: { [field]: id }, with: { region } });
    launch([soniox('us-key', 'apiKey', 'us'), soniox('eu-key', 'apiKeyEu', 'eu')]);
    stored.set('settings.soniox.keyId', 'us-key');
    store([{ id: 'eu', values: { 'settings.soniox.keyId': 'eu-key', 'settings.soniox.region': 'eu' } }, { id: 'us', values: {} }], 'us');
    await presets().load();
    await useProviderStore.getState().load(provider('soniox'));
    const seen: string[] = [];
    const stop = useProviderStore.subscribe((s) => { const e = s.entries.soniox; seen.push(`${(e.settings as { region: string }).region}:${e.credentials.apiKey}${e.credentials.apiKeyEu}`); });
    expect(await presets().switchTo('eu', 'settings')).toBe('done');
    stop();
    // Never the one with the other's.
    expect([...new Set(seen)]).toEqual(['us:us-key', 'eu:eu-key']);
  });

  it('is the migrated one, with its region, in presets made before; one that names a key or none stays', async () => {
    launch([{ id: 'm', place: 'soniox', values: { apiKeyEu: 'x' }, with: { region: 'eu' } }], { soniox: 'm' });
    store([{ id: 'old', values: {} }, { id: 'none', values: { 'settings.soniox.keyId': '' } }, { id: 'own', values: { 'settings.soniox.keyId': 'gone' } }], null);
    await presets().load();
    expect(presetOf('old').values).toEqual({ 'settings.soniox.keyId': 'm', 'settings.soniox.region': 'eu' });
    expect(presetOf('none').values).toEqual({ 'settings.soniox.keyId': '' });
    expect(presetOf('own').values).toEqual({ 'settings.soniox.keyId': 'gone' });
    const writes = listWrites();
    usePresetStore.setState({ loaded: false });
    await presets().load();
    expect(listWrites()).toBe(writes);
  });

  it('with no region stored goes with the default one', async () => {
    launch([{ id: 'm', place: 'soniox', values: { apiKey: 'x' }, with: {} }], { soniox: 'm' });
    store([{ id: 'old', values: {} }], null);
    await presets().load();
    expect(presetOf('old').values['settings.soniox.region']).toBe('us');
  });

  it('is awaited by nobody: the presets are there while the system has not answered', async () => {
    launch([]);
    setVaultBackend({ ...memoryBackend(), read: () => new Promise<never>(() => {}) });
    store([{ id: 'old', values: {} }], 'old');
    void presets().load();
    await vi.waitFor(() => expect(presets().loaded).toBe(true));
    expect(presets().current).toBe('old');
    expect(await presets().create('new')).toBe('done');
  });

  it('that was removed is no key, never another', async () => {
    launch([key('one', 'k1')]);
    stored.set(REF, 'one');
    store([{ id: 'a', values: {} }, { id: 'b', values: { [REF]: 'gone' } }], 'a');
    await presets().load();
    await useProviderStore.getState().load(provider('gemini'));
    await presets().switchTo('b', 'settings');
    expect(entry('gemini').credentials.apiKey).toBe('');
  });

  it('several presets are changed at once, over what was heard just before', async () => {
    launch([]);
    store([{ id: 'a', values: { x: 1 } }, { id: 'b', values: {} }], 'a');
    await presets().load();
    void persistSetting('audio.mode', 'both');
    expect(await editPresetValues((values) => ({ ...values, [REF]: 'n' }))).toBe('done');
    expect(presetOf('a').values).toEqual({ x: 1, 'audio.mode': 'both', [REF]: 'n' });
    expect(presetOf('b').values).toEqual({ [REF]: 'n' });
    const writes = listWrites();
    await editPresetValues((values) => ({ ...values }));
    expect(listWrites()).toBe(writes);
  });
});
