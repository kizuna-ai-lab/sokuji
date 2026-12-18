import { describe, it, expect } from 'vitest';
import { createVirtualClock } from '../contract/clock';
import { Conversation } from '../conversation/Conversation';
import { ConversationSet, transcribedOnly } from './conversationSet';

const make = (leg: 'speaker' | 'participant', session: string) =>
  new Conversation({ leg, session, languages: { source: 'en', target: 'ja' }, clock: createVirtualClock() });

describe('ConversationSet', () => {
  it("lists the run's legs speaker first, and keeps the same array until a leg changes", () => {
    const set = new ConversationSet();
    const speaker = make('speaker', 'r1');
    set.replace(new Map([['participant', make('participant', 'r1')], ['speaker', speaker]]));
    const first = set.snapshot();
    expect(first.map((l) => l.leg)).toEqual(['speaker', 'participant']);
    expect(set.snapshot()).toBe(first);
    speaker.apply({ kind: 'segmentOpened', payload: { ref: 1, side: 'source' } });
    expect(set.snapshot()).not.toBe(first);
  });

  it('tells subscribers about a leg change and about a new run', () => {
    const set = new ConversationSet();
    let heard = 0;
    set.subscribe(() => { heard++; });
    const speaker = make('speaker', 'r1');
    set.replace(new Map([['speaker', speaker]]));
    speaker.apply({ kind: 'segmentOpened', payload: { ref: 1, side: 'source' } });
    set.replace(new Map([['speaker', make('speaker', 'r2')]]));
    speaker.apply({ kind: 'segmentOpened', payload: { ref: 2, side: 'source' } });
    expect(heard).toBe(3);
    expect(set.snapshot()[0].session).toBe('r2');
  });

  it('says why the conversation emptied: restart on a new run, clear on clear()', () => {
    const set = new ConversationSet();
    const heard: string[] = [];
    const off = set.onReset((reason) => heard.push(reason));
    set.replace(new Map([['speaker', make('speaker', 'r1')]]));
    set.clear();
    set.replace(new Map([['speaker', make('speaker', 'r2')]]));
    off();
    set.clear();
    expect(heard).toEqual(['restart', 'clear', 'restart']);
  });

  it('a reset listener that throws does not keep a later one from hearing it', () => {
    const set = new ConversationSet();
    set.onReset(() => { throw new Error('buggy'); });
    const heard: string[] = [];
    set.onReset((reason) => heard.push(reason));
    set.clear();
    expect(heard).toEqual(['clear']);
  });

  it('a subscriber that throws does not keep a later subscriber from hearing a change (F2)', () => {
    const set = new ConversationSet();
    set.subscribe(() => { throw new Error('buggy surface'); });
    let heard = 0;
    set.subscribe(() => { heard++; });
    const speaker = make('speaker', 'r1');
    set.replace(new Map([['speaker', speaker]]));
    speaker.apply({ kind: 'segmentOpened', payload: { ref: 1, side: 'source' } });
    set.replace(new Map([['speaker', make('speaker', 'r2')]]));
    expect(heard).toBe(3);
  });

  it('clears every leg', () => {
    const set = new ConversationSet();
    const speaker = make('speaker', 'r1');
    set.replace(new Map([['speaker', speaker]]));
    speaker.apply({ kind: 'segmentOpened', payload: { ref: 1, side: 'source' } });
    speaker.apply({ kind: 'segmentClosed', payload: { ref: 1 } });
    set.clear();
    expect(set.snapshot()[0].segments).toEqual([]);
  });

  it("keeps the run's provider and models with the conversation, through a clear, until the next replace", () => {
    const set = new ConversationSet();
    expect(set.info).toBeNull();
    set.replace(new Map(), { provider: 'fake', stages: { transcription: 'fake', translation: 'fake', speech: 'fake' }, models: { asrModel: 'a' }, startedAt: 0 });
    set.clear();
    expect(set.info).toEqual({ provider: 'fake', stages: { transcription: 'fake', translation: 'fake', speech: 'fake' }, models: { asrModel: 'a' }, startedAt: 0 });
    set.replace(new Map(), { provider: 'other', stages: { transcription: 'other', translation: 'other', speech: 'other' }, models: {}, startedAt: 0 });
    expect(set.info?.provider).toBe('other');
  });

  it("forgets the last run's info when legs are replaced without any", () => {
    const set = new ConversationSet();
    set.replace(new Map(), { provider: 'fake', stages: { transcription: 'fake', translation: 'fake', speech: 'fake' }, models: {}, startedAt: 0 });
    set.replace(new Map());
    expect(set.info).toBeNull();
  });
});

describe('transcribedOnly per side (spec 2026-12-12 per-side Translate §8)', () => {
  const full = { transcription: 'soniox', translation: 'soniox', speech: 'soniox' } as const;
  const alone = { transcription: 'soniox', translation: null, speech: null } as const;

  it('no run: nothing was only transcribed', () => {
    expect(transcribedOnly(null)).toBe(false);
    expect(transcribedOnly(null, 'speaker')).toBe(false);
  });

  it('a run that only transcribed: every side, asked or not', () => {
    expect(transcribedOnly({ stages: alone })).toBe(true);
    expect(transcribedOnly({ stages: alone }, 'speaker')).toBe(true);
    expect(transcribedOnly({ stages: alone }, 'participant')).toBe(true);
  });

  it('a mixed run: the side it names, and the run as a whole is not', () => {
    const info = { stages: full, transcribedOnlySides: ['speaker'] as const };
    expect(transcribedOnly(info)).toBe(false);
    expect(transcribedOnly(info, 'speaker')).toBe(true);
    expect(transcribedOnly(info, 'participant')).toBe(false);
  });

  it('a run that translated both sides (an older record names no sides): none', () => {
    expect(transcribedOnly({ stages: full }, 'speaker')).toBe(false);
    expect(transcribedOnly({ stages: full }, 'participant')).toBe(false);
  });
});
