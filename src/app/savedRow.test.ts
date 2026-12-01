// ③ Saved to History: the row a session of a minute or more ends with, once History has kept its record.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./appTrack', () => ({ appTrack: vi.fn() }));
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({ getSetting: async (_key: string, def: unknown) => def, setSetting: async () => ({ success: true }) }),
  },
}));

import { appTrack } from './appTrack';
import { DEFAULT_FLAGS, SAVED_ROW_LIMIT, type PromptFlags } from '../lib/prompts/coordinator';
import type { HistoryRecord } from '../lib/history/types';
import { useFeaturePrompts } from '../stores/featurePromptsStore';
import { usePanelNotesStore } from '../stores/panelNotesStore';
import { savedRowWriter } from './savedRow';

const record = (o: Partial<HistoryRecord>) => ({ id: 'rec1', startedAt: 0, endedAt: 61_000, hasRecording: false, ...o });
/** A writer over a History that answers `answer` for the record, on screen while `shown` says so. */
const writer = (answer: unknown, shown = 'rec1') => {
  const getRecord = vi.fn(async () => answer);
  return { getRecord, write: savedRowWriter({ port: { getRecord } as never, shownRecord: () => shown }) };
};
const flags = (over: Partial<PromptFlags> = {}) => useFeaturePrompts.setState({ loaded: true, flags: { ...DEFAULT_FLAGS, ...over }, shown: new Set() });
const notes = () => usePanelNotesStore.getState().notes;
const last = () => notes()[notes().length - 1];
const count = () => useFeaturePrompts.getState().flags.savedRowCount;

beforeEach(() => {
  vi.mocked(appTrack).mockClear();
  usePanelNotesStore.setState({ notes: [] });
  flags();
});

describe('savedRowWriter', () => {
  it('writes the row after a minute or more, naming playback only when the audio was kept', async () => {
    await savedRowWriter({ port: { getRecord: async () => record({}) } as never, shownRecord: () => 'rec1' })('rec1');
    expect(last()).toMatchObject({ severity: 'info', code: 'saved_to_history', prompt: 'saved_to_history', action: { kind: 'open-history', recordId: 'rec1' } });
    await savedRowWriter({ port: { getRecord: async () => record({ hasRecording: true }) } as never, shownRecord: () => 'rec1' })('rec1');
    expect(last().code).toBe('saved_to_history_audio');
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'saved_to_history' });
    // Each showing is counted, and sent: two rows in one launch are two showings. The row stays: it is not transient.
    expect(count()).toBe(2);
    expect(vi.mocked(appTrack).mock.calls.filter(([e]) => e === 'prompt_shown')).toHaveLength(2);
    expect(notes().every((n) => n.lifetime === undefined)).toBe(true);
  });

  it('a session of exactly a minute is enough', async () => {
    await writer(record({ endedAt: 60_000 })).write('rec1');
    expect(notes().map((n) => n.code)).toEqual(['saved_to_history']);
  });

  it('writes nothing under a minute, after the fifth, once ended, or for a record no longer on screen', async () => {
    const cases: Array<[string, () => Promise<void>]> = [
      ['under a minute', () => writer(record({ endedAt: 59_000 })).write('rec1')],
      ['a record still open', () => writer(record({ endedAt: null })).write('rec1')],
      ['a record History does not have', () => writer(null).write('rec1')],
      ['a record no longer on screen', () => writer(record({}), 'rec2').write('rec1')],
    ];
    for (const [name, run] of cases) {
      await run();
      expect(notes(), name).toEqual([]);
      expect(count(), name).toBe(0);
    }
    expect(appTrack).not.toHaveBeenCalled();
  });

  it('asks History nothing once the row has shown five times or was ended', async () => {
    for (const over of [{ savedRowCount: SAVED_ROW_LIMIT }, { savedRowDismissed: true }]) {
      flags(over);
      const { getRecord, write } = writer(record({}));
      await write('rec1');
      expect(getRecord).not.toHaveBeenCalled();
      expect(notes()).toEqual([]);
      expect(useFeaturePrompts.getState().flags).toMatchObject(over);
    }
  });

  it('writes nothing before the prompts have read what was seen', async () => {
    useFeaturePrompts.setState({ loaded: false });
    await writer(record({})).write('rec1');
    expect(notes()).toEqual([]);
  });

  it('drops the row, uncounted, when Clear or the next start comes before the record is read', async () => {
    let answer!: (r: unknown) => void;
    const pending = savedRowWriter({ port: { getRecord: () => new Promise((r) => { answer = r; }) } as never, shownRecord: () => 'rec1' })('rec1');
    usePanelNotesStore.getState().clear();
    answer(record({})); await pending;
    expect(usePanelNotesStore.getState().notes).toEqual([]);
    expect(useFeaturePrompts.getState().flags.savedRowCount).toBe(0);
  });

  it('writes nothing and reports it when History cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await savedRowWriter({ port: { getRecord: async () => { throw new Error('disk gone'); } } as never, shownRecord: () => 'rec1' })('rec1');
      expect(notes()).toEqual([]);
      expect(count()).toBe(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk gone'), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });
});
