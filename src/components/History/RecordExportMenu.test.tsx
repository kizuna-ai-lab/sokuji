// A record's export from the transcript the page shows: a file transcript has no conversation behind it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { changeLanguageWithLoad } from '../../locales';
import RecordExportMenu from './RecordExportMenu';
import type { HistoryNotes, HistoryRecord, HistoryTranscriptRow as HistoryTranscript } from '../../lib/history/types';
import type { RecordRow } from '../../lib/history/recordView';
import type { Leg, Segment } from '../../lib/conversation/types';
import { registerReleasedCatalog } from '../../lib/lineup/catalog.testing';

registerReleasedCatalog();

afterEach(() => cleanup());

const START = new Date(2026, 0, 15, 9, 0, 0).getTime();
const file: HistoryTranscript = { id: 2, origin: { service: 'soniox', kind: 'file' }, textKind: 'original', createdAt: START + 60_000, sentences: 2 };
const record = {
  id: 'import-1', startedAt: START, endedAt: START + 60_000, state: 'closed', mode: 'import', myLanguage: 'en', targetLanguage: 'en', title: 'Team sync',
  titleByUser: false, binnedAt: null, sentences: 2, hasRecording: true, notesVersions: 0, notesState: null, notesComplete: false, audioBytes: 10,
  services: { provider: 'soniox', models: { transcription: 'stt-async-v6' } }, appVersion: '1', textBytes: 1, legs: [], notes: [], tracks: [], transcripts: [file],
} as unknown as HistoryRecord;
const rows: RecordRow[] = [{
  segmentId: 'file-participant:1', leg: 'participant', side: 'other', speaker: '1', speakerLabel: 'Speaker 1', sideKnown: false, startMs: 5000, endMs: 9000,
  timeKind: 'given', sentences: [{ n: 1, text: 'Welcome.' }, { n: 2, text: 'Let us start.' }], translation: null, originalTranslation: null,
}];

describe("a record's export", () => {
  it('copies and saves a file transcript from its own rows, with no conversation behind it', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(<RecordExportMenu record={record} legs={[]} rows={rows} transcript={file} />);
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    const copy = screen.getByRole('menuitem', { name: 'Copy the conversation' }) as HTMLButtonElement;
    expect(copy.disabled).toBe(false);
    await act(async () => { fireEvent.click(copy); });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Speaker 1\n  Welcome. Let us start.'));
  });

  // Owner, 2026-11-18: a saved file says both when its session started and when the file was saved, each under its
  // own name; the file's name stays the session's start.
  it('says when the session started and when the file was saved, and names the file for the start', async () => {
    const EXPORTED = new Date(2026, 1, 3, 18, 30, 0).getTime();
    const { createObjectURL, revokeObjectURL } = URL;
    vi.spyOn(Date, 'now').mockReturnValue(EXPORTED);
    let made: Blob | null = null;
    URL.createObjectURL = ((blob: Blob) => { made = blob; return 'blob:saved'; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    const saved: { name: string; blob: Blob }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, blob: made! }); });
    try {
      render(<RecordExportMenu record={record} legs={[]} rows={rows} transcript={file} />);
      for (const name of ['Save the conversation (.txt)', 'Save the conversation (.json)']) {
        fireEvent.click(screen.getByRole('button', { name: /Export/ }));
        fireEvent.click(screen.getByRole('menuitem', { name }));
      }
      expect(saved.map((s) => s.name)).toEqual(['sokuji-conversation-20260115-090000.txt', 'sokuji-conversation-20260115-090000.json']);
      const read = (blob: Blob) => new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blob); });
      const [txt, json] = await Promise.all(saved.map((s) => read(s.blob)));
      expect(txt.split('\n').slice(1, 3)).toEqual(['Session started: 2026-01-15 09:00:00', 'Exported: 2026-02-03 18:30:00']);
      expect(JSON.parse(json)).toMatchObject({ sessionStartedAt: new Date(START).toISOString(), exportedAt: new Date(EXPORTED).toISOString() });
    } finally {
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
      vi.restoreAllMocks();
    }
  });

  // A record names the provider of each stage; its export prints what it printed before it did (ruling 26).
  it('saves the same bytes for a record that names its stages as for the same record without them', async () => {
    const live: HistoryTranscript = { id: 1, origin: { service: 'local_inference', kind: 'live' }, textKind: 'original', createdAt: START, sentences: 1 };
    const seg = (over: Partial<Segment>): Segment => ({ id: 'x', ref: 1, side: 'source', text: '', final: true, openedAt: START + 5000, marks: [], speech: [], ...over });
    const legs: Leg[] = [{
      leg: 'speaker', session: 'run-1', languages: { source: 'en', target: 'ja' }, notices: [],
      segments: [seg({ id: 'run-1:speaker:1', text: 'Hello.' }), seg({ id: 'run-1:speaker:2', side: 'translation', text: 'こんにちは。' })],
    }];
    const without = {
      ...record, id: 'run-1', mode: 'speaker', transcripts: [live],
      services: { provider: 'local_inference', models: { asrModel: 'a', translationModel: 't' } },
    } as unknown as HistoryRecord;
    const named = { ...without, services: { ...without.services, stages: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference' } } };
    const { createObjectURL, revokeObjectURL } = URL;
    vi.spyOn(Date, 'now').mockReturnValue(START + 120_000);
    let made: Blob | null = null;
    URL.createObjectURL = ((blob: Blob) => { made = blob; return 'blob:saved'; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    const saved: Blob[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { saved.push(made!); });
    const read = (blob: Blob) => new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blob); });
    const files = async (r: HistoryRecord) => {
      saved.length = 0;
      // A live transcript is exported from its rows, as a file transcript is.
      render(<RecordExportMenu record={r} legs={legs} rows={rows} transcript={live} />);
      for (const name of ['Save the conversation (.txt)', 'Save the conversation (.json)']) {
        fireEvent.click(screen.getByRole('button', { name: /Export/ }));
        fireEvent.click(screen.getByRole('menuitem', { name }));
      }
      cleanup();
      return Promise.all(saved.map(read));
    };
    try {
      const before = await files(without);
      expect(before).toHaveLength(2);
      expect(before[0]).toContain('Provider: local_inference');
      expect(await files(named)).toEqual(before);
      // This device with Bing and Edge is a session on three services: its file says who served each stage.
      const free = { ...without, services: { ...without.services, stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge' } } } as unknown as HistoryRecord;
      const [freeText, freeJson] = await files(free);
      expect(freeText).toContain('Provider: transcription=local_inference, translation=bing, speech=edge\n');
      expect(JSON.parse(freeJson)).toMatchObject({ provider: 'local_inference', stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge' } });
      // A record of a session on two services: its file says who served each stage; the provider stays the one
      // that transcribed.
      const mixed = { ...without, services: { ...without.services, provider: 'soniox', stages: { transcription: 'soniox', translation: 'soniox', speech: 'edge' } } } as unknown as HistoryRecord;
      const [text, json] = await files(mixed);
      expect(text).toContain('Provider: transcription=soniox, translation=soniox, speech=edge\n');
      expect(JSON.parse(json)).toMatchObject({ provider: 'soniox', stages: { transcription: 'soniox', translation: 'soniox', speech: 'edge' } });
      // A mixed session (spec 2026-12-12 per-side Translate §8): the record's side that was only transcribed reaches
      // the JSON; an older record names none.
      const perSide = { ...without, services: { ...without.services, transcribedOnlySides: ['speaker'] } } as unknown as HistoryRecord;
      const [, perSideJson] = await files(perSide);
      expect(JSON.parse(perSideJson)).toMatchObject({ transcribedOnlySides: ['speaker'] });
      expect(before[1]).not.toContain('transcribedOnlySides');
      // Own-key Soniox read by Kizuna AI's Soniox voice: two services, though both are Soniox's engine.
      const hostedVoice = { ...without, services: { ...without.services, provider: 'soniox', stages: { transcription: 'soniox', translation: 'soniox', speech: 'kizunaai_soniox' } } } as unknown as HistoryRecord;
      const [hostedText, hostedJson] = await files(hostedVoice);
      expect(hostedText).toContain('Provider: transcription=soniox, translation=soniox, speech=kizunaai_soniox\n');
      expect(JSON.parse(hostedJson)).toMatchObject({ provider: 'soniox', stages: { transcription: 'soniox', translation: 'soniox', speech: 'kizunaai_soniox' } });
      // Soniox transcribed, Bing translated, Edge spoke: Bing and Edge run on this device, which is another host
      // than Soniox, so the file names the three.
      const apart = { ...without, services: { ...without.services, provider: 'soniox', stages: { transcription: 'soniox', translation: 'bing', speech: 'edge' } } } as unknown as HistoryRecord;
      const [apartText, apartJson] = await files(apart);
      expect(apartText).toContain('Provider: transcription=soniox, translation=bing, speech=edge\n');
      expect(JSON.parse(apartJson)).toMatchObject({ provider: 'soniox', stages: { transcription: 'soniox', translation: 'bing', speech: 'edge' } });
    } finally {
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
      vi.restoreAllMocks();
    }
  });

  // Spec 2026-12-12 per-side Translate §8: a session that translated one side straight from its speech (its transcript
  // is cut from the translation) and only transcribed the other cuts that side from its original. Its choice of lines is
  // read as an original transcript's; the translating side's as before.
  it("reads a side that was only transcribed as its original in a transcript cut from the translation", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    const live: HistoryTranscript = { id: 1, origin: { service: 'local_inference', kind: 'live' }, textKind: 'translation', createdAt: START, sentences: 2 };
    const mixed = {
      ...record, id: 'run-1', mode: 'both', transcripts: [live],
      services: { provider: 'local_inference', models: { asrModel: 'a', translationModel: 't' }, transcribedOnlySides: ['participant'] },
    } as unknown as HistoryRecord;
    const cut: RecordRow[] = [
      { segmentId: 'run-1:speaker:1', leg: 'speaker', side: 'mine', speaker: 'me', speakerLabel: 'Me', sideKnown: true, startMs: 1000, endMs: 2000,
        timeKind: 'given', sentences: [{ n: 1, text: 'こんにちは。' }], translation: null, originalTranslation: null },
      { segmentId: 'run-1:participant:1', leg: 'participant', side: 'other', speaker: 'p', speakerLabel: 'Other', sideKnown: true, startMs: 3000, endMs: 4000,
        timeKind: 'given', sentences: [{ n: 2, text: 'Bonjour.' }], translation: null, originalTranslation: null },
    ];
    render(<RecordExportMenu record={mixed} legs={[]} rows={cut} transcript={live} />);
    const copied = async (...unchecked: RegExp[]) => {
      fireEvent.click(screen.getByRole('button', { name: /Export/ }));
      for (const name of unchecked) fireEvent.click(screen.getByRole('menuitemcheckbox', { name }));
      const copy = screen.getByRole('menuitem', { name: 'Copy the conversation' }) as HTMLButtonElement;
      if (copy.disabled) return null;
      writeText.mockClear();
      await act(async () => { fireEvent.click(copy); });
      return (writeText.mock.calls[0] as unknown as [string])[0];
    };
    // The other side's original alone: its sentences, which are its original; my side's translation stays.
    const sourceOnly = await copied(/Other.*Trans/);
    expect(sourceOnly).toContain('Bonjour.');
    expect(sourceOnly).toContain('こんにちは。');
    // My side's original alone has nothing: my side's sentences are its translation, as before.
    const mineSource = await copied(/Other.*Src/, /Me.*Trans/);
    expect(mineSource).toBeNull();
  });

  // Owner, 2026-11-17: the conversation's items say they are the conversation, as the subtitles' and the notes' do;
  // and copying comes before saving, the notes' too.
  it('names what each item copies or saves, copying first', () => {
    render(<RecordExportMenu record={record} legs={[]} rows={rows} transcript={file} />);
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    const names = screen.getAllByRole('menuitem').map((m) => m.textContent);
    expect(names.slice(0, 3)).toEqual(['Copy the conversation', 'Save the conversation (.txt)', 'Save the conversation (.json)']);
    const notes = names.filter((n) => /notes/.test(n ?? ''));
    expect(notes).toEqual(['Copy notes', 'Save notes (.md)', 'Save notes (.txt)']);
  });

  // The items stand in one order, each says what it is in the interface's language, and an item for
  // something the record does not have (notes, a recording) stays in its place, unavailable.
  describe('its items', () => {
    const notes = {
      id: 7, recordId: record.id, transcriptId: 2, writtenBy: { kind: 'sokuji', promptVersion: 1, model: 'm' }, language: 'en', createdAt: START,
      state: 'complete', failure: null, requestIds: [],
      body: { title: 'Team sync', overview: { text: 'Plans.', format: 'plain' }, topics: [], points: [], names: [] },
    } as unknown as HistoryNotes;
    const withRecording = { ...record, tracks: [{ source: 'participant', file: 'participant.opus', format: 'ogg-opus', durationMs: 60_000, bytes: 10, offsetMs: 0, goneAt: null }] } as unknown as HistoryRecord;
    const items = () => screen.getAllByRole('menuitem') as HTMLButtonElement[];
    const open = (r: HistoryRecord, n: HistoryNotes | null) => {
      render(<RecordExportMenu record={r} legs={[]} rows={rows} transcript={file} notes={n} />);
      fireEvent.click(screen.getByRole('button', { name: /Export|导出/ }));
    };
    afterEach(async () => { await changeLanguageWithLoad('en'); });

    it('stand in one order, the record\'s notes and recording among them', () => {
      open(withRecording, notes);
      expect(items().map((m) => m.textContent)).toEqual([
        'Copy the conversation', 'Save the conversation (.txt)', 'Save the conversation (.json)',
        'Save subtitles (.srt)', 'Save subtitles (.vtt)',
        'Copy notes', 'Save notes (.md)', 'Save notes (.txt)', 'Save the recording (.opus)',
      ]);
      expect(items().every((m) => !m.disabled)).toBe(true);
    });

    it('keep their place but are unavailable for notes or a recording the record does not have', () => {
      open(record, null);
      const byName = (name: string) => items().find((m) => m.textContent === name)!;
      for (const name of ['Copy notes', 'Save notes (.md)', 'Save notes (.txt)', 'Save the recording (.opus)']) expect(byName(name).disabled, name).toBe(true);
      expect(byName('Copy the conversation').disabled).toBe(false);
    });

    it('say what they are in the interface\'s language, with no English left in them', async () => {
      await act(async () => { await changeLanguageWithLoad('zh_CN'); });
      open(withRecording, notes);
      for (const name of items().map((m) => m.textContent ?? '')) {
        expect(name.replace(/\.(txt|json|md|opus|srt|vtt)/g, ''), name).not.toMatch(/[A-Za-z]/);
      }
    });
  });
});
