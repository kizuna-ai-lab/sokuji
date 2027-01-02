/** Traces of tries for tests, each with the shapes and the order of events its kind of service sends. No recorded speech: the sound is a tone. */
import { SAMPLE_RATE } from '../../contract/adapter';
import type { Press, Recording, Try } from '../types';
import answersByTurns from './answers-by-turns.json';
import polish from './polish.json';
import pushToTalk from './push-to-talk.json';
import separateStages from './separate-stages.json';
import serviceSpeaks from './service-speaks.json';
import sonioxCut from './soniox-cut.json';
import stream from './stream.json';
import textOnly from './text-only.json';
import voiceFails from './voice-fails.json';

const FIXTURES = {
  'soniox-cut': sonioxCut, 'separate-stages': separateStages, 'service-speaks': serviceSpeaks, stream, polish,
  'push-to-talk': pushToTalk, 'text-only': textOnly, 'voice-fails': voiceFails,
  // The times of a real try: the service writes a turn down just before, or as, the next sentence begins.
  'answers-by-turns': answersByTurns,
};
export type FixtureName = keyof typeof FIXTURES;

/** A recording with a tone from and to each pair of ms. */
export function recordingWith(speech: readonly (readonly number[])[], lengthMs: number, presses: readonly Press[] = []): Recording {
  const samples = (ms: number) => (ms * SAMPLE_RATE) / 1000;
  const pcm = new Int16Array(samples(lengthMs));
  for (const [from, to] of speech) for (let i = samples(from); i < samples(to); i++) pcm[i] = i % 40 < 20 ? 8000 : -8000;
  return { id: 1, side: 'speaker', pcm, presses, turnMode: presses.length > 0 ? 'push-to-talk' : 'auto', stamp: '' };
}

/** A fresh copy each time: a test may change it. */
export function fixture(name: FixtureName): { try: Try; recording: Recording } {
  const { speech, lengthMs, presses, try: t } = structuredClone(FIXTURES[name]);
  return { try: t as unknown as Try, recording: recordingWith(speech, lengthMs, presses) };
}
