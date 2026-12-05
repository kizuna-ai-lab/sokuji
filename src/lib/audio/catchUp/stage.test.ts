import { describe, it, expect } from 'vitest';
import { createVirtualClock } from '../../contract/clock';
import type { LegName } from '../../conversation/types';
import { ClipQueue, type AudioTimeline } from '../clipQueue';
import type { ClipKey } from '../playback';
import { CatchUpStage } from './stage';

const RATE = 24000;
const ms = (n: number) => Math.round((n * RATE) / 1000);
const tone = (n: number) => new Int16Array(ms(n)).fill(6000);
const cat = (...parts: Int16Array[]) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

function setup(enabled = () => true) {
  const played: Array<{ voice: LegName; pcm: Int16Array }> = [];
  const mk = (voice: LegName) => {
    const timeline: AudioTimeline = { now: () => 0, play: (pcm) => { played.push({ voice, pcm }); return () => {}; } };
    return new ClipQueue<ClipKey>(timeline);
  };
  const queues = { speaker: mk('speaker'), participant: mk('participant') };
  const stage = new CatchUpStage(queues, { enabled }, createVirtualClock(0));
  return { stage, queues, played };
}

describe('CatchUpStage — direct path', () => {
  it('enqueues the very same pcm when disabled', () => {
    const { stage, played } = setup(() => false);
    const clip = cat(new Int16Array(ms(600)), tone(100));
    stage.push('speaker', 'speaker:1:0', clip);
    expect(played[0].pcm).toBe(clip);
  });

  it('trims when enabled, under the clip\'s own key and on its voice\'s queue', () => {
    const { stage, queues, played } = setup();
    stage.push('participant', 'speaker:1:0', cat(new Int16Array(ms(600)), tone(100)));
    expect(played).toHaveLength(1);
    expect(played[0].voice).toBe('participant');
    expect(played[0].pcm.length).toBeLessThan(ms(300));
    expect(queues.participant.pending).toBe(1);
  });

  it('enqueues nothing for a clip trimmed to empty and reports nothing held', () => {
    const { stage, played } = setup();
    stage.push('speaker', 'speaker:1:0', new Int16Array(0));
    expect(played).toHaveLength(0);
    expect(stage.holding('speaker')).toBe(0);
  });

  it('clear() resets the trimmer so the next run starts fresh', () => {
    const { stage, queues, played } = setup();
    stage.push('speaker', 'speaker:1:0', cat(tone(100), new Int16Array(ms(300))));
    stage.push('speaker', 'speaker:1:1', cat(new Int16Array(ms(300)), tone(100)));
    const carried = played[1].pcm.length;
    stage.clear();
    queues.speaker.clear();
    stage.push('speaker', 'speaker:2:0', cat(new Int16Array(ms(300)), tone(100)));
    expect(played[2].pcm.length).toBeLessThan(carried);
  });
});
