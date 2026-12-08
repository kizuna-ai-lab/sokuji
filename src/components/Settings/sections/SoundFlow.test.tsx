// The session page's "where the sound goes" drawing (mock v18; the owner chose it for wide windows, 2026-11-15): who
// hears what, one box per unit of the run plan, in colour scheme C (owner, 2026-12-08), every part a way in to its
// setting. It draws from props only; SessionFlow gathers them.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { SoundFlow, type FlowGroup, type SoundFlowProps } from './SoundFlow';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, d?: string, o?: Record<string, string>) => (d ?? _k).replace(/\{\{(\w+)\}\}/g, (_m, n: string) => o?.[n] ?? '') }),
}));

afterEach(() => cleanup());

const SERVICE = 'KizunaAI (Soniox)';
const g = (stages: FlowGroup['stages']): FlowGroup => ({ stages, service: SERVICE });
const SPLIT = [g(['transcription', 'translation']), g(['speech'])];
const APART = [g(['transcription']), g(['translation']), g(['speech'])];
const ONE = [g(['transcription', 'translation', 'speech'])];

const ALL_ON: SoundFlowProps = {
  mine: true, theirs: true, micOn: true, theirInputOn: true, groups: SPLIT,
  otherHears: true, meToo: true, passthroughOn: true, passthroughPercent: 30, iHear: true, conflict: 'none',
};
const leg = (container: HTMLElement, name: string) => container.querySelector(`[data-leg="${name}"]`)!;
const boxes = (container: HTMLElement, side: 'mine' | 'theirs') => [...container.querySelectorAll(`[data-side="${side}"] .sound-flow__box`)];
const names = (container: HTMLElement, side: 'mine' | 'theirs') => boxes(container, side).map((b) => b.textContent!);
const box = (container: HTMLElement, text: string) => [...container.querySelectorAll('.sound-flow__box')].find((b) => b.textContent === text)!;
const boxIn = (container: HTMLElement, side: 'mine' | 'theirs', text: string) => boxes(container, side).find((b) => b.textContent === text)!;
const x = (el: Element) => Number(el.querySelector('rect')!.getAttribute('x'));

describe('SoundFlow', () => {
  it('draws both sides, each line lit while its switch is on', () => {
    const { container } = render(<SoundFlow {...ALL_ON} />);
    for (const name of ['otherHears', 'meToo', 'passthrough', 'iHear']) expect(leg(container, name)).toHaveClass('is-on');
    expect(container.textContent).toContain('Passthrough 30%');
    expect(container.querySelector('svg')).toHaveAttribute('role', 'img');
  });

  it('dashes a line whose switch is off', () => {
    const { container } = render(<SoundFlow {...ALL_ON} meToo={false} passthroughOn={false} iHear={false} />);
    expect(leg(container, 'meToo')).toHaveClass('is-off');
    expect(leg(container, 'passthrough')).toHaveClass('is-off');
    expect(leg(container, 'iHear')).toHaveClass('is-off');
    expect(leg(container, 'otherHears')).toHaveClass('is-on');
  });

  // Owner, 2026-11-15: translating and turning the translation into speech are two steps; with a side's speech switch
  // off the translation is still made, only no speech, so the line from one to the other is dashed.
  it('draws translating and making speech as two steps on each side, the line between them following the speech switch', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={APART} otherHears={false} />);
    for (const side of ['mine', 'theirs'] as const) expect(names(container, side).slice(1, 4), side).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(leg(container, 'mineSpeech')).toHaveClass('is-off');
    expect(leg(container, 'theirSpeech')).toHaveClass('is-on');
    const { container: off } = render(<SoundFlow {...ALL_ON} groups={APART} iHear={false} />);
    expect(leg(off, 'mineSpeech')).toHaveClass('is-on');
    expect(leg(off, 'theirSpeech')).toHaveClass('is-off');
  });

  it("greys the side the mode does not use", () => {
    const { container } = render(<SoundFlow {...ALL_ON} theirs={false} />);
    expect(container.querySelector('[data-side="theirs"]')).toHaveClass('is-unused');
    expect(container.querySelector('[data-side="mine"]')).not.toHaveClass('is-unused');
  });

  it('says what the drawing shows under it', () => {
    const { container } = render(<SoundFlow {...ALL_ON} />);
    expect(container.querySelector('figcaption')?.textContent).toMatch(/Lit lines are on now/);
  });
});

// Spec §6.2: one box per unit of the plan, as the session will run; the stages that no group runs stay as off boxes.
describe('SoundFlow — the boxes follow the plan', () => {
  it('draws one box per group: Transcribe + translate, then Speech', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={SPLIT} />);
    for (const side of ['mine', 'theirs'] as const) expect(names(container, side).slice(1, 3), side).toEqual(['Transcribe + translate', 'Speech']);
  });

  it('draws one box for a service that does all three', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} />);
    for (const side of ['mine', 'theirs'] as const) expect(names(container, side).slice(1, 2), side).toEqual(['Transcribe + translate + speech']);
    expect(boxes(container, 'mine')).toHaveLength(3);
  });

  it('draws Transcribe, Translate and Speech apart', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={APART} />);
    expect(names(container, 'mine').slice(1, 4)).toEqual(['Transcribe', 'Translate', 'Speech']);
  });

  it('draws the stages no group runs as off boxes, in their place', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={[g(['transcription'])]} />);
    for (const side of ['mine', 'theirs'] as const) {
      expect(names(container, side).slice(1, 4), side).toEqual(['Transcribe', 'Translate', 'Speech']);
      expect(boxIn(container, side, 'Transcribe')).toHaveClass('is-on');
      expect(boxIn(container, side, 'Translate')).toHaveClass('is-off');
      expect(boxIn(container, side, 'Speech')).toHaveClass('is-off');
    }
    // Translate is not running, so nothing flows into it or on to speech.
    expect(leg(container, 'mineTranslate')).toHaveClass('is-off');
    expect(leg(container, 'mineSpeech')).toHaveClass('is-off');
    expect(leg(container, 'otherHears')).toHaveClass('is-off');
  });

  it('keeps the box order when stages merge or split', () => {
    for (const groups of [SPLIT, APART, ONE]) {
      const { container, unmount } = render(<SoundFlow {...ALL_ON} groups={groups} />);
      const [, transcribe, ...rest] = boxes(container, 'mine');
      expect(x(transcribe)).toBe(128);
      for (const later of rest.slice(0, -1)) expect(x(transcribe)).toBeLessThan(x(later));
      const xs = boxes(container, 'mine').slice(1, -1).map(x);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
      unmount();
    }
  });

  it("names the service in each box's hover tip", () => {
    render(<SoundFlow {...ALL_ON} onGo={() => {}} />);
    const tip = screen.getAllByRole('button', { name: 'Go to the “Transcribe + translate” setting' })[0].querySelector('title')!;
    expect(tip.textContent).toContain(`Transcribe + translate · ${SERVICE}`);
    const { container: picture } = render(<SoundFlow {...ALL_ON} />);
    expect(picture.querySelector('title')?.textContent).toContain(SERVICE);
  });

  it('draws a merged box with a divider per inner stage, each part on or off by itself', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} otherHears={false} />);
    const merged = boxIn(container, 'mine', 'Transcribe + translate + speech');
    expect([...merged.querySelectorAll('.sound-flow__divider')].map((d) => d.getAttribute('x1'))).toEqual(['213', '323']);
    expect([...merged.querySelectorAll('.sound-flow__part')].map((p) => p.classList.contains('is-on'))).toEqual([true, true, false]);
    // The box as a whole is on while one of its parts is, and the line out of it follows the speech switch.
    expect(merged).toHaveClass('is-on');
    expect(leg(container, 'otherHears')).toHaveClass('is-off');
    expect(merged.querySelector('rect')!.getAttribute('x')).toBe('128');
    expect(merged.querySelector('rect')!.getAttribute('width')).toBe('288');
    const two = boxIn(render(<SoundFlow {...ALL_ON} groups={SPLIT} />).container, 'mine', 'Transcribe + translate');
    expect(two.querySelector('rect')!.getAttribute('width')).toBe('170');
    expect(two.querySelectorAll('.sound-flow__divider')).toHaveLength(1);
  });
});

// Spec §6.5, second table: when each part is on; only the other side's voice is ever amber.
describe('SoundFlow — parts on, off and needing a fix (colour scheme C)', () => {
  it('marks parts on, off and needing a fix with their classes', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={APART} />);
    for (const name of ['My microphone', "The other side's voice", 'Transcribe', 'Translate', 'Speech', 'Virtual mic → the other side', 'My playback device']) {
      expect(box(container, name), name).toHaveClass('is-on');
    }

    const off = render(<SoundFlow {...ALL_ON} groups={APART} micOn={false} theirInputOn={false} otherHears={false} iHear={false} meToo={false} passthroughOn={false} />).container;
    expect(box(off, 'My microphone')).toHaveClass('is-off');
    expect(box(off, "The other side's voice")).toHaveClass('is-off');
    expect(boxIn(off, 'mine', 'Speech')).toHaveClass('is-off');
    expect(boxIn(off, 'theirs', 'Speech')).toHaveClass('is-off');
    expect(boxIn(off, 'mine', 'Translate')).toHaveClass('is-on');
    expect(box(off, 'Virtual mic → the other side')).toHaveClass('is-off');
    expect(box(off, 'My playback device')).toHaveClass('is-off');

    const blocked = render(<SoundFlow {...ALL_ON} conflict="blocked" />).container;
    expect(box(blocked, "The other side's voice")).toHaveClass('is-warn');
    expect(blocked.querySelectorAll('.is-warn')).toHaveLength(1);
    expect(blocked.textContent).toContain('⚠');
  });

  it('lights the virtual microphone for passthrough alone, and the playback device for "I hear it too" alone', () => {
    const { container } = render(<SoundFlow {...ALL_ON} otherHears={false} iHear={false} meToo passthroughOn />);
    expect(box(container, 'Virtual mic → the other side')).toHaveClass('is-on');
    expect(box(container, 'My playback device')).toHaveClass('is-off');
    const { container: hears } = render(<SoundFlow {...ALL_ON} iHear={false} passthroughOn={false} />);
    expect(box(hears, 'My playback device')).toHaveClass('is-on');
    expect(box(hears, 'Virtual mic → the other side')).toHaveClass('is-on');
  });

  it('draws a side the mode does not use off and dimmed, still clickable', () => {
    const onGo = vi.fn();
    const { container } = render(<SoundFlow {...ALL_ON} theirs={false} onGo={onGo} />);
    const side = container.querySelector('[data-side="theirs"]')!;
    expect(side).toHaveClass('is-unused');
    for (const b of side.querySelectorAll('.sound-flow__box')) expect(b).toHaveClass('is-off');
    for (const name of ['iHear', 'theirSpeech']) expect(container.querySelector(`[data-leg="${name}"]`)?.classList.contains('is-on') ?? false).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Go to the “Transcribe + translate” setting' })[1]);
    expect(onGo).toHaveBeenLastCalledWith('lineup-transcription');
  });

  // Spec §7.2: during the whole-system conflict the line says so, in the readable reason grey; with a stored "read" it is just off.
  it('says "not in effect yet" on the line of a translation that is wanted but blocked', () => {
    const { container } = render(<SoundFlow {...ALL_ON} iHear={false} conflict="blocked-wanted" />);
    expect(leg(container, 'iHear')).toHaveClass('is-off');
    expect(leg(container, 'iHear').textContent).toMatch(/Translation I hear.*· not in effect yet/);
    expect(leg(container, 'iHear').querySelector('.sound-flow__reason')?.textContent).toContain('not in effect yet');
    expect(render(<SoundFlow {...ALL_ON} iHear={false} conflict="blocked" />).container.textContent).not.toContain('not in effect yet');
  });
});

// Spec §6.3.
describe('SoundFlow — the notes box', () => {
  it('draws the notes box only when asked, on while notes are switched on, fed from both transcribe boxes', () => {
    expect(render(<SoundFlow {...ALL_ON} />).container.textContent).not.toContain('Notes');
    cleanup();
    const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} />);
    expect(box(container, 'Notes')).toHaveClass('is-on');
    expect(leg(container, 'notesMine')).toHaveClass('is-on');
    expect(leg(container, 'notesTheirs')).toHaveClass('is-on');
    expect(container.querySelectorAll('[data-leg^="notes"]')).toHaveLength(2);
    const off = render(<SoundFlow {...ALL_ON} notes={{ on: false }} />).container;
    expect(box(off, 'Notes')).toHaveClass('is-off');
    expect(leg(off, 'notesMine')).toHaveClass('is-off');
  });

  it("lights a feed line only while its side is used", () => {
    const { container } = render(<SoundFlow {...ALL_ON} theirs={false} notes={{ on: true }} />);
    expect(leg(container, 'notesMine')).toHaveClass('is-on');
    expect(leg(container, 'notesTheirs')).toHaveClass('is-off');
    expect(box(container, 'Notes')).toHaveClass('is-on');
  });
});

// B-28: passthrough's volume is on the drawing whether it is on or off, as its row shows it.
describe('SoundFlow — passthrough volume (B-28)', () => {
  it('names passthrough with its volume while it is off too', () => {
    const { container } = render(<SoundFlow {...ALL_ON} passthroughOn={false} passthroughPercent={25} />);
    expect(leg(container, 'passthrough')).toHaveClass('is-off');
    expect(container.textContent).toContain('Passthrough 25%');
  });
});

// B-27 and spec §6.4: a part of the drawing that has a setting takes you to it — by mouse or keyboard, whatever the
// setting's state — and changes nothing itself.
describe('SoundFlow — going to a setting (B-27)', () => {
  const GO = {
    microphone: 'My microphone',
    participant: "The other side's voice",
    'speech-other-hears': 'Translation the other side hears',
    'speech-me-too': 'I hear it too',
    'speech-passthrough': 'Passthrough',
    'speech-i-hear': 'Translation I hear',
  } as const;
  const goName = (name: string) => `Go to the “${name}” setting`;

  it('offers each part that has a setting, named for where it goes', () => {
    render(<SoundFlow {...ALL_ON} notes={{ on: true }} onGo={() => {}} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label')).sort()).toEqual([
      ...Object.values(GO), 'Virtual mic → the other side', 'My playback device', 'Notes',
      'Transcribe + translate', 'Transcribe + translate', 'Speech', 'Speech',
    ].map(goName).sort());
    for (const button of buttons) {
      expect(button).toHaveAttribute('tabindex', '0');
      // The tip on hover says where it goes.
      expect(button.querySelector('title')?.textContent).toContain(button.getAttribute('aria-label'));
    }
  });

  it('goes there on a click, on Enter and on Space', () => {
    const onGo = vi.fn();
    render(<SoundFlow {...ALL_ON} onGo={onGo} />);
    for (const [target, name] of Object.entries(GO)) {
      fireEvent.click(screen.getByRole('button', { name: goName(name) }));
      expect(onGo).toHaveBeenLastCalledWith(target);
    }
    fireEvent.keyDown(screen.getByRole('button', { name: goName(GO['speech-me-too']) }), { key: 'Enter' });
    expect(onGo).toHaveBeenLastCalledWith('speech-me-too');
    fireEvent.keyDown(screen.getByRole('button', { name: goName(GO.participant) }), { key: ' ' });
    expect(onGo).toHaveBeenLastCalledWith('participant');
    fireEvent.keyDown(screen.getByRole('button', { name: goName(GO.microphone) }), { key: 'a' });
    expect(onGo).toHaveBeenCalledTimes(Object.keys(GO).length + 2);
  });

  it.each([
    ['Transcribe', 'lineup-transcription'],
    ['Translate', 'lineup-translation'],
    ['Speech', 'lineup-speech'],
    ['Notes', 'lineup-notes'],
    ['Virtual mic → the other side', 'speech-other-hears'],
    ['My playback device', 'speech-playback'],
  ])('%s goes to %s', (name, target) => {
    const onGo = vi.fn();
    render(<SoundFlow {...ALL_ON} groups={APART} notes={{ on: true }} onGo={onGo} />);
    fireEvent.click(screen.getAllByRole('button', { name: goName(name) })[0]);
    expect(onGo).toHaveBeenLastCalledWith(target);
  });

  it("a merged box goes to its first stage's card", () => {
    const onGo = vi.fn();
    const { rerender } = render(<SoundFlow {...ALL_ON} groups={SPLIT} onGo={onGo} />);
    fireEvent.click(screen.getAllByRole('button', { name: goName('Transcribe + translate') })[0]);
    expect(onGo).toHaveBeenLastCalledWith('lineup-transcription');
    rerender(<SoundFlow {...ALL_ON} groups={ONE} onGo={onGo} />);
    fireEvent.click(screen.getAllByRole('button', { name: goName('Transcribe + translate + speech') })[1]);
    expect(onGo).toHaveBeenLastCalledWith('lineup-transcription');
  });

  it("the other side's voice goes to the source list while it is marked amber", () => {
    const onGo = vi.fn();
    render(<SoundFlow {...ALL_ON} conflict="blocked" onGo={onGo} />);
    fireEvent.click(screen.getByRole('button', { name: goName(GO.participant) }));
    expect(onGo).toHaveBeenLastCalledWith('participant-source');
  });

  it('goes to a setting that is off, or on a side the mode does not use', () => {
    const onGo = vi.fn();
    render(<SoundFlow {...ALL_ON} theirs={false} iHear={false} passthroughOn={false} onGo={onGo} />);
    fireEvent.click(screen.getByRole('button', { name: goName(GO['speech-i-hear']) }));
    expect(onGo).toHaveBeenLastCalledWith('speech-i-hear');
    fireEvent.click(screen.getByRole('button', { name: goName(GO['speech-passthrough']) }));
    expect(onGo).toHaveBeenLastCalledWith('speech-passthrough');
  });

  it('offers no way to passthrough without a virtual microphone, where it has no row', () => {
    render(<SoundFlow {...ALL_ON} virtualBus={false} onGo={() => {}} />);
    expect(screen.queryByRole('button', { name: goName(GO['speech-passthrough']) })).toBeNull();
  });

  it('is a picture only when nothing takes it anywhere', () => {
    const { container } = render(<SoundFlow {...ALL_ON} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.querySelector('svg')).toHaveAttribute('role', 'img');
  });

  it('keeps its description when it can take you somewhere', () => {
    const { container } = render(<SoundFlow {...ALL_ON} onGo={() => {}} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('role', 'group');
    expect(svg.getAttribute('aria-label')).toMatch(/^Where the sound goes/);
  });
});
