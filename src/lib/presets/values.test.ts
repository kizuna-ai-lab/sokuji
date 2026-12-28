import { describe, expect, it, vi } from 'vitest';

// A provider's values come from what its own load reads: stood in for here, to count the reads.
const readStoredSettings = vi.hoisted(() => vi.fn(async (p: { id: string }) => ({ voice: `${p.id} voice`, speed: 1.2 }) as Record<string, unknown>));
vi.mock('../../stores/providerStore', async (importOriginal) => ({ ...(await importOriginal<object>()), readStoredSettings }));

import type { AnyProvider } from '../provider/types';
import type { PresetKey } from './keys';
import { changedValues, cleanName, parseStoredPresets, readValues, sameValue } from './values';

describe('readValues', () => {
  const tts = { id: 'tts' } as AnyProvider;
  const keys: readonly PresetKey[] = [
    { key: 'audio.mode', fallback: 'speaker' },
    { key: 'audio.otherSide', fallback: 'meeting' },
    { key: 'settings.tts.voice', fallback: '', owner: { provider: tts, field: 'voice' } },
    { key: 'settings.tts.speed', fallback: 1, owner: { provider: tts, field: 'speed' } },
  ];

  it("answers a fixed key's stored value or its fallback, and a provider key the field its provider reads", async () => {
    const getSetting = vi.fn(async (key: string, def: unknown) => (key === 'audio.mode' ? 'both' : def));
    readStoredSettings.mockClear();

    expect(await readValues(keys, { getSetting } as never)).toEqual({
      'audio.mode': 'both',
      'audio.otherSide': 'meeting',
      'settings.tts.voice': 'tts voice',
      'settings.tts.speed': 1.2,
    });
    // Each fixed key read with its fallback; the provider read once, and its keys not read on their own.
    expect(getSetting.mock.calls.map(([key, def]) => [key, def])).toEqual([['audio.mode', 'speaker'], ['audio.otherSide', 'meeting']]);
    expect(readStoredSettings).toHaveBeenCalledTimes(1);
    expect(readStoredSettings).toHaveBeenCalledWith(tts, { strict: true });
  });

  // A fallback standing in for a value storage could not read would be saved in a new preset, or taken for the value
  // in effect by a switch, which then leaves out a write it needs.
  it('rejects when a fixed key or a provider could not be read, rather than answering a fallback', async () => {
    const getSetting = vi.fn(async (key: string, def: unknown, options?: { strict?: boolean }) => {
      if (key === 'audio.otherSide' && options?.strict) throw new Error('disk');
      return def;
    });
    await expect(readValues(keys, { getSetting } as never)).rejects.toThrow('disk');

    readStoredSettings.mockRejectedValueOnce(new Error('provider disk'));
    await expect(readValues(keys, { getSetting: async (_k: string, def: unknown) => def } as never)).rejects.toThrow('provider disk');
  });
});

describe('sameValue', () => {
  it('compares primitives by value', () => {
    expect(sameValue('a', 'a')).toBe(true);
    expect(sameValue(1, 1)).toBe(true);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue(1, '1')).toBe(false);
    expect(sameValue(null, undefined)).toBe(false);
    expect(sameValue(false, 0)).toBe(false);
  });

  it('ignores the order of object keys', () => {
    expect(sameValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameValue({ a: 1, b: 2 }, { a: 1 })).toBe(false);
  });

  it('compares arrays in order', () => {
    expect(sameValue([1, 2], [1, 2])).toBe(true);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue([1], [1, 1])).toBe(false);
    expect(sameValue([], {})).toBe(false);
  });

  it('compares nested values', () => {
    const a = { version: 1, entries: [{ written: 'Sokuji', heardAs: 'so kuji' }], stages: { speech: null } };
    const b = { stages: { speech: null }, entries: [{ heardAs: 'so kuji', written: 'Sokuji' }], version: 1 };
    expect(sameValue(a, b)).toBe(true);
    expect(sameValue(a, { ...b, entries: [{ written: 'Sokuji' }] })).toBe(false);
  });
});

describe('changedValues', () => {
  const keys = [{ key: 'a', fallback: 0 }, { key: 'b', fallback: 0 }, { key: 'c', fallback: 0 }] as const satisfies readonly PresetKey[];

  it('answers the entries whose value differs from the one in effect', () => {
    expect(changedValues({ a: 1, b: { x: 1, y: 2 } }, { a: 2, b: { y: 2, x: 1 } }, keys)).toEqual({ a: 1 });
  });

  it('writes a default too: a value equal to nothing in effect still differs', () => {
    expect(changedValues({ a: null }, { a: 'x' }, keys)).toEqual({ a: null });
  });

  it('leaves out a key the preset never saw, so it keeps its current value', () => {
    expect(changedValues({ a: 1 }, { a: 2, b: 3 }, keys)).toEqual({ a: 1 });
  });

  it('turns off what must not carry over into a preset that never saw it, and leaves it alone where it is held', () => {
    const own = [...keys, { key: 'off', fallback: '', offWhenAbsent: true as const }];
    expect(changedValues({ a: 1 }, { a: 1, b: 3, off: 'on' }, own)).toEqual({ off: '' });
    expect(changedValues({ a: 1 }, { a: 1, off: '' }, own)).toEqual({});
    expect(changedValues({ off: 'mine' }, { off: 'on' }, own)).toEqual({ off: 'mine' });
  });

  it('ignores a key that is not a preset key', () => {
    expect(changedValues({ a: 1, gone: 'old' }, { a: 2, gone: 'new' }, keys)).toEqual({ a: 1 });
  });
});

describe('parseStoredPresets', () => {
  const preset = { id: 'p1', name: 'Meeting', values: { 'audio.mode': 'both' } };
  const empty = { version: 1, current: null, presets: [] };

  it('reads a list this version wrote', () => {
    expect(parseStoredPresets({ version: 1, current: 'p1', presets: [preset] })).toEqual({ version: 1, current: 'p1', presets: [preset] });
  });

  it('answers the empty list for nothing stored', () => {
    for (const raw of [null, undefined]) expect(parseStoredPresets(raw)).toEqual(empty);
  });

  it('answers null (unreadable) for anything else stored, so it is never written over', () => {
    for (const raw of ['', 'presets', 42, [], { presets: [preset] }]) expect(parseStoredPresets(raw)).toBeNull();
  });

  it('answers null for another version', () => {
    expect(parseStoredPresets({ version: 2, current: 'p1', presets: [preset] })).toBeNull();
  });

  it('answers null when any preset is not one this version wrote', () => {
    for (const bad of [{ ...preset, id: 7 }, { ...preset, name: null }, { ...preset, values: 'x' }, { ...preset, values: [] }, { id: 'p2', name: 'B' }, null]) {
      expect(parseStoredPresets({ version: 1, current: null, presets: [preset, bad] })).toBeNull();
    }
    expect(parseStoredPresets({ version: 1, current: null, presets: 'none' })).toBeNull();
  });

  it('answers no current preset for a current naming none', () => {
    expect(parseStoredPresets({ version: 1, current: 'gone', presets: [preset] })?.current).toBeNull();
    expect(parseStoredPresets({ version: 1, current: 3, presets: [preset] })?.current).toBeNull();
    expect(parseStoredPresets({ version: 1, presets: [preset] })).toEqual({ version: 1, current: null, presets: [preset] });
  });
});

describe('cleanName', () => {
  it('trims the name', () => {
    expect(cleanName('  Meeting ')).toBe('Meeting');
  });

  it('refuses an empty name', () => {
    expect(cleanName('')).toBeNull();
    expect(cleanName('   ')).toBeNull();
  });

  it('takes 40 characters and refuses 41', () => {
    expect(cleanName('x'.repeat(40))).toBe('x'.repeat(40));
    expect(cleanName(` ${'x'.repeat(40)} `)).toBe('x'.repeat(40));
    expect(cleanName('x'.repeat(41))).toBeNull();
  });
});
