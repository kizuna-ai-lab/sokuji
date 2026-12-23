// The session page's "where the sound goes" drawing (mock v18; the owner chose it for wide windows, 2026-11-15): who
// hears what, one box per unit of the run plan, in colour scheme C (owner, 2026-12-08), every part a way in to its
// setting. It draws from props only; SessionFlow gathers them.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { SoundFlow, NOTES, SWITCH_NAME, NOTES_SWITCH, type FlowGroup, type SoundFlowProps } from './SoundFlow';
import type { SessionSwitch, SwitchId } from '../../SettingsPage/sessionSwitches';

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
/** Each box's names as drawn: one, or one per stage's part of a merged box. */
const names = (container: HTMLElement, side: 'mine' | 'theirs') => boxes(container, side).map((b) => [...b.querySelectorAll('text')].map((t) => t.textContent).join(' | '));
/** What a box shows: its names, without the hover tips of the ways in around them. */
const shown = (el: Element) => [...el.querySelectorAll('text')].map((t) => t.textContent).join('');
const box = (container: HTMLElement, text: string) => [...container.querySelectorAll('.sound-flow__box')].find((b) => shown(b) === text)!;
const boxIn = (container: HTMLElement, side: 'mine' | 'theirs', text: string) => boxes(container, side).find((b) => shown(b) === text)!;
/** The box of a side holding exactly these stages. */
const stagesIn = (container: HTMLElement, side: 'mine' | 'theirs', stages: string) => container.querySelector(`[data-side="${side}"] [data-flow-stages="${stages}"]`)!;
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
    for (const side of ['mine', 'theirs'] as const) expect(names(container, side).slice(1, 3), side).toEqual(['Transcribe | Translate', 'Speech']);
  });

  it('draws one box for a service that does all three', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} />);
    for (const side of ['mine', 'theirs'] as const) expect(names(container, side).slice(1, 2), side).toEqual(['Transcribe | Translate | Speech']);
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
    // The boxes of the row after the microphone, by name, for each way the stages are grouped.
    const expected: Array<[string, SoundFlowProps['groups'], string[]]> = [
      ['split', SPLIT, ['Transcribe | Translate', 'Speech']],
      ['apart', APART, ['Transcribe', 'Translate', 'Speech']],
      ['one', ONE, ['Transcribe | Translate | Speech']],
    ];
    for (const [name, groups, order] of expected) {
      const { container, unmount } = render(<SoundFlow {...ALL_ON} groups={groups} />);
      const row = names(container, 'mine');
      expect(row.slice(1, 1 + order.length), name).toEqual(order);
      const [, transcribe, ...rest] = boxes(container, 'mine');
      expect(x(transcribe)).toBe(128);
      for (const later of rest.slice(0, -1)) expect(x(transcribe)).toBeLessThan(x(later));
      const xs = boxes(container, 'mine').slice(1, -1).map(x);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
      unmount();
    }
  });

  it("names the service in each box's hover tip, and a merged box's whole name in each of its stages' tips", () => {
    render(<SoundFlow {...ALL_ON} onGo={() => {}} />);
    for (const name of ['Transcribe', 'Translate']) {
      const tip = screen.getAllByRole('button', { name: `Go to the “${name}” setting` })[0].querySelector('title')!;
      expect(tip.textContent).toContain(`Transcribe + translate · ${SERVICE}`);
    }
    const { container: picture } = render(<SoundFlow {...ALL_ON} />);
    expect(picture.querySelector('title')?.textContent).toContain(SERVICE);
  });

  it('draws a merged box with a divider per inner stage, each part on or off by itself', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} otherHears={false} />);
    const merged = stagesIn(container, 'mine', 'transcription translation speech');
    expect([...merged.querySelectorAll('.sound-flow__divider')].map((d) => d.getAttribute('x1'))).toEqual(['213', '323']);
    expect([...merged.querySelectorAll('.sound-flow__part')].map((p) => p.classList.contains('is-on'))).toEqual([true, true, false]);
    // The box as a whole is on while one of its parts is, and the line out of it follows the speech switch.
    expect(merged).toHaveClass('is-on');
    expect(leg(container, 'otherHears')).toHaveClass('is-off');
    expect(merged.querySelector('rect')!.getAttribute('x')).toBe('128');
    expect(merged.querySelector('rect')!.getAttribute('width')).toBe('288');
    const two = stagesIn(render(<SoundFlow {...ALL_ON} groups={SPLIT} />).container, 'mine', 'transcription translation');
    expect(two.querySelector('rect')!.getAttribute('width')).toBe('170');
    expect(two.querySelectorAll('.sound-flow__divider')).toHaveLength(1);
  });

  // A merged box drew one name across its parts, cut by its switches and dividers. Spec §6.6: each stage's
  // part is named by itself, where that stage's own box names it, on or off as the part is; positions never move.
  it("names each stage's part of a merged box by itself, where its own box would, on or off as that part is", () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} otherHears={false} />);
    const parts = [...stagesIn(container, 'mine', 'transcription translation speech').querySelectorAll('text')];
    expect(parts.map((t) => t.textContent)).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(parts.map((t) => t.classList.contains('is-on'))).toEqual([true, true, false]);
    const apart = render(<SoundFlow {...ALL_ON} groups={APART} />).container;
    const where = boxes(apart, 'mine').slice(1, 4).map((b) => b.querySelector('text')!.getAttribute('x'));
    expect(where).toEqual(['158', '268', '382']);
    expect(parts.map((t) => t.getAttribute('x'))).toEqual(where);
    const two = [...stagesIn(render(<SoundFlow {...ALL_ON} groups={SPLIT} />).container, 'theirs', 'transcription translation').querySelectorAll('text')];
    expect(two.map((t) => [t.textContent, t.getAttribute('x')])).toEqual([['Transcribe', '158'], ['Translate', '268']]);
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

  it('lights the playback device for "I hear it too" alone', () => {
    const { container: hears } = render(<SoundFlow {...ALL_ON} iHear={false} passthroughOn={false} />);
    expect(box(hears, 'My playback device')).toHaveClass('is-on');
    expect(box(hears, 'Virtual mic → the other side')).toHaveClass('is-on');
  });

  // The virtual microphone was lit by passthrough alone while no line into it ran. Passthrough plays only
  // under the translation the other side hears (`routesFor`), so the box follows exactly the lines that run into it.
  // While my side only transcribes, Passthrough stands alone (spec 2026-12-12 per-side Translate §6.7, owner).
  it('lights the virtual microphone only while a line into it runs', () => {
    const mic = (c: HTMLElement) => box(c, 'Virtual mic → the other side');
    // Transcription only: nothing is spoken; my voice passes by Passthrough's own switch, whatever the other side hears.
    for (const otherHears of [true, false]) {
      const only = render(<SoundFlow {...ALL_ON} groups={[g(['transcription'])]} otherHears={otherHears} passthroughOn />).container;
      expect(leg(only, 'otherHears')).toHaveClass('is-off');
      expect(leg(only, 'passthrough')).toHaveClass('is-on');
      expect(mic(only)).toHaveClass('is-on');
      const quiet = render(<SoundFlow {...ALL_ON} groups={[g(['transcription'])]} otherHears={otherHears} passthroughOn={false} />).container;
      expect(leg(quiet, 'passthrough')).toHaveClass('is-off');
      expect(mic(quiet)).toHaveClass('is-off');
    }
    // A mode that does not use my side passes nothing.
    const unused = render(<SoundFlow {...ALL_ON} mine={false} groups={[g(['transcription'])]} passthroughOn />).container;
    expect(leg(unused, 'passthrough')).toHaveClass('is-off');
    expect(mic(unused)).toHaveClass('is-off');
    // Text only, with passthrough (or push-to-translate's managed one) on: the same.
    const textOnly = render(<SoundFlow {...ALL_ON} otherHears={false} passthroughOn />).container;
    expect(leg(textOnly, 'otherHears')).toHaveClass('is-off');
    expect(leg(textOnly, 'passthrough')).toHaveClass('is-off');
    expect(mic(textOnly)).toHaveClass('is-off');
    // Translating, the other side hearing: on, passthrough or not.
    for (const passthroughOn of [true, false]) {
      const hears = render(<SoundFlow {...ALL_ON} passthroughOn={passthroughOn} />).container;
      expect(leg(hears, 'otherHears')).toHaveClass('is-on');
      expect(leg(hears, 'passthrough')).toHaveClass(passthroughOn ? 'is-on' : 'is-off');
      expect(mic(hears)).toHaveClass('is-on');
    }
  });

  it('draws a side the mode does not use off and dimmed, still clickable', () => {
    const onGo = vi.fn();
    const { container } = render(<SoundFlow {...ALL_ON} theirs={false} onGo={onGo} />);
    const side = container.querySelector('[data-side="theirs"]')!;
    expect(side).toHaveClass('is-unused');
    for (const b of side.querySelectorAll('.sound-flow__box')) expect(b).toHaveClass('is-off');
    for (const name of ['iHear', 'theirSpeech']) expect(container.querySelector(`[data-leg="${name}"]`)?.classList.contains('is-on') ?? false).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Go to the “Translate” setting' })[1]);
    expect(onGo).toHaveBeenLastCalledWith('lineup-translation-part');
  });

  // Spec §7.2: during the whole-system conflict the line says so, in the readable reason grey; with a stored "read" it is just off.
  it('says "not in effect yet" on the line of a translation that is wanted but blocked', () => {
    const { container } = render(<SoundFlow {...ALL_ON} iHear={false} conflict="blocked-wanted" />);
    expect(leg(container, 'iHear')).toHaveClass('is-off');
    // One label, in the reason grey: never broken over two lines.
    const label = [...leg(container, 'iHear').querySelectorAll('text')];
    expect(label.map((t) => t.textContent)).toEqual(['Translation I hear · not in effect yet']);
    expect(label[0]).toHaveClass('sound-flow__reason');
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

// Spec 2026-12-12 per-side Translate §6.1: each row draws its own side's plan. In a mixed session one row reads
// "Transcribe + translate" and the other "Transcribe", translate and speech off on the off row.
describe('SoundFlow — each row its own side\'s plan', () => {
  const MIXED = { mine: [g(['transcription'])], theirs: SPLIT };

  it("draws each row's boxes from its own groups, named with their service", () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={MIXED} />);
    expect(names(container, 'mine').slice(1, 4)).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(stagesIn(container, 'mine', 'transcription')).toHaveClass('is-on');
    expect(stagesIn(container, 'mine', 'translation')).toHaveClass('is-off');
    expect(stagesIn(container, 'mine', 'speech')).toHaveClass('is-off');
    expect(stagesIn(container, 'theirs', 'transcription translation')).toHaveClass('is-on');
    expect(stagesIn(container, 'theirs', 'speech')).toHaveClass('is-on');
    expect(stagesIn(container, 'mine', 'transcription').querySelector('title')!.textContent).toContain(`Transcribe · ${SERVICE}`);
    expect(stagesIn(container, 'theirs', 'transcription translation').querySelector('title')!.textContent).toContain(`Transcribe + translate · ${SERVICE}`);
  });

  it('speaks nothing from the off row: my side off, nothing of mine into the virtual microphone or my ears', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={MIXED} passthroughOn={false} />);
    expect(leg(container, 'mineTranslate')).toHaveClass('is-off');
    expect(leg(container, 'otherHears')).toHaveClass('is-off');
    expect(leg(container, 'meToo')).toHaveClass('is-off');
    expect(box(container, 'Virtual mic → the other side')).toHaveClass('is-off');
    // The other side still translates and is heard.
    expect(leg(container, 'iHear')).toHaveClass('is-on');
    expect(box(container, 'My playback device')).toHaveClass('is-on');
  });

  it('with my side off, draws my microphone into the virtual microphone by the Passthrough switch (§6.7)', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={MIXED} otherHears={false} passthroughOn />);
    expect(leg(container, 'passthrough')).toHaveClass('is-on');
    expect(box(container, 'Virtual mic → the other side')).toHaveClass('is-on');
  });

  it('the other side off: nothing into my playback device from their row', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={{ mine: SPLIT, theirs: [g(['transcription'])] }} meToo={false} />);
    expect(leg(container, 'iHear')).toHaveClass('is-off');
    expect(leg(container, 'theirTranslate')).toHaveClass('is-off');
    expect(box(container, 'My playback device')).toHaveClass('is-off');
    // My side is spoken as before, and I hear it too lights my playback device.
    expect(leg(container, 'otherHears')).toHaveClass('is-on');
    const { container: meToo } = render(<SoundFlow {...ALL_ON} groups={{ mine: SPLIT, theirs: [g(['transcription'])] }} />);
    expect(box(meToo, 'My playback device')).toHaveClass('is-on');
  });
});

// B-28: passthrough's volume is on the drawing whether it is on or off, as its row shows it.
describe('SoundFlow — passthrough volume (B-28)', () => {
  // Owner, 2026-12-23: between its line and the boxes below, a name does not say whose it is.
  it("writes every line's name above its own line", () => {
    const { container } = render(<SoundFlow {...ALL_ON} />);
    for (const [name, line] of [['passthrough', 14], ['otherHears', 51], ['iHear', 181], ['meToo', 90]] as const) {
      const y = Number(leg(container, name).querySelector('text')!.getAttribute('y'));
      expect(line - y, name).toBeGreaterThan(3);
      expect(line - y, name).toBeLessThan(10);
    }
  });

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
      'Transcribe', 'Transcribe', 'Translate', 'Translate', 'Speech', 'Speech',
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
    ['Transcribe', 'lineup-transcription-part'],
    ['Translate', 'lineup-translation-part'],
    ['Speech', 'lineup-speech-part'],
    ['Notes', 'lineup-notes'],
    ['Virtual mic → the other side', 'speech-other-hears'],
    ['My playback device', 'speech-playback'],
  ])('%s goes to %s', (name, target) => {
    const onGo = vi.fn();
    render(<SoundFlow {...ALL_ON} groups={APART} notes={{ on: true }} onGo={onGo} />);
    fireEvent.click(screen.getAllByRole('button', { name: goName(name) })[0]);
    expect(onGo).toHaveBeenLastCalledWith(target);
  });

  // Owner, 2026-12-09: the stages of a merged box are three ways in, each to its own stage, not one way in to the first.
  it.each([['split', SPLIT], ['one service', ONE]] as const)('a merged box (%s) takes each stage to its own setting', (_name, groups) => {
    const onGo = vi.fn();
    render(<SoundFlow {...ALL_ON} groups={groups} onGo={onGo} />);
    for (const [name, target] of [['Transcribe', 'lineup-transcription-part'], ['Translate', 'lineup-translation-part'], ['Speech', 'lineup-speech-part']]) {
      fireEvent.click(screen.getAllByRole('button', { name: goName(name) })[0]);
      expect(onGo).toHaveBeenLastCalledWith(target);
    }
  });

  // Owner, 2026-12-09: only a name is a way in, so the pointer over it changes only that name, never its whole box.
  it('makes only the names ways in, never a box', () => {
    for (const groups of [SPLIT, APART, ONE]) {
      const { unmount } = render(<SoundFlow {...ALL_ON} groups={groups} notes={{ on: true }} conflict="blocked" onGo={() => {}} />);
      for (const button of screen.getAllByRole('button')) {
        expect(button.querySelector('rect, path, line, polygon')).toBeNull();
        expect(button.querySelectorAll('text')).toHaveLength(1);
      }
      unmount();
    }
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

  // An image with focusable controls inside it hides them from a screen reader: with switches it is a group, as with a way in.
  it('is a group with its description when it holds switches but takes you nowhere', () => {
    const translateSpeaker: SessionSwitch = { id: 'translateSpeaker', on: true, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: vi.fn() };
    const { container } = render(<SoundFlow {...ALL_ON} switches={{ translateSpeaker }} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('role', 'group');
    expect(svg.getAttribute('aria-label')).toMatch(/^Where the sound goes/);
  });

  it('keeps its description when it can take you somewhere', () => {
    const { container } = render(<SoundFlow {...ALL_ON} onGo={() => {}} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('role', 'group');
    expect(svg.getAttribute('aria-label')).toMatch(/^Where the sound goes/);
  });
});

// Spec §6.6: every session switch sits on the line it controls; each is the same switch its row elsewhere shows.
describe('SoundFlow — the switches on the lines', () => {
  const sw = (id: SwitchId, over: Partial<SessionSwitch> = {}): SessionSwitch => ({
    id, on: true, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: vi.fn(), ...over,
  });
  const ALL: Record<SwitchId, SessionSwitch> = {
    translateSpeaker: sw('translateSpeaker'), translateParticipant: sw('translateParticipant'), otherHears: sw('otherHears'), reviewSpeech: sw('reviewSpeech'), iHear: sw('iHear'), meToo: sw('meToo'),
    passthrough: sw('passthrough'), liveNotes: sw('liveNotes'), notesAfter: sw('notesAfter'),
  };
  const at = (container: HTMLElement, id: string) =>
    [...container.querySelectorAll(`[data-switch="${id}"]`)].map((g) => g.getAttribute('transform'));

  it.each([
    ['translateSpeaker', [213, 51]], ['translateParticipant', [213, 181]], ['otherHears', [323, 51]], ['iHear', [323, 181]], ['meToo', [640, 116]], ['reviewSpeech', [450, 51]],
    ['passthrough', [260, 14]],
  ] as const)('draws %s on its line', (id, [px, py]) => {
    const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={ALL} />);
    expect(at(container, id)).toContain(`translate(${px} ${py})`);
  });

  // Owner, 2026-12-23: review is a step of its own on my way out. Speech held for it plays into neither the virtual
  // microphone nor my ears, so it stands before the "I hear it too" branch; off, the speech plays at once.
  describe('the review box', () => {
    const reviewBox = (c: HTMLElement) => c.querySelector('[data-box="review"]')!;
    const d = (c: HTMLElement, name: string) => leg(c, name).querySelector('path')!.getAttribute('d')!;

    it('stands between Speech and the "I hear it too" branch, the line broken at its edges', () => {
      const { container } = render(<SoundFlow {...ALL_ON} switches={ALL} />);
      const left = x(reviewBox(container));
      const right = left + Number(reviewBox(container).querySelector('rect')!.getAttribute('width'));
      expect(left).toBeGreaterThan(416);
      expect(Number(/^M([\d.]+)/.exec(d(container, 'meToo'))![1])).toBeGreaterThan(right);
      expect(d(container, 'otherHears')).toBe(`M416 51H${left}M${right} 51H553`);
      expect(reviewBox(container)).toHaveClass('is-on');
    });

    // Owner, 2026-12-23: above the box the line's name read as Passthrough's. The box it ends in says it and goes there.
    it("stands in the place of the line's name, which its end still gives a way to", () => {
      const onGo = vi.fn();
      const { container } = render(<SoundFlow {...ALL_ON} switches={ALL} onGo={onGo} />);
      expect(container.textContent).not.toContain('Translation the other side hears');
      fireEvent.click(screen.getByRole('button', { name: 'Go to the “Virtual mic → the other side” setting' }));
      expect(onGo).toHaveBeenLastCalledWith('speech-other-hears');
    });

    it('is off while review is off, and the line out stays lit', () => {
      const { container } = render(<SoundFlow {...ALL_ON} switches={{ ...ALL, reviewSpeech: sw('reviewSpeech', { on: false }) }} />);
      expect(reviewBox(container)).toHaveClass('is-off');
      expect(leg(container, 'otherHears')).toHaveClass('is-on');
      expect(leg(container, 'meToo')).toHaveClass('is-on');
    });

    it('is off while nothing of mine is spoken, whatever the choice kept', () => {
      const { container } = render(<SoundFlow {...ALL_ON} otherHears={false} switches={{ ...ALL, reviewSpeech: sw('reviewSpeech', { dim: true }) }} />);
      expect(reviewBox(container)).toHaveClass('is-off');
    });

    it('goes to its row by its full name', () => {
      const onGo = vi.fn();
      render(<SoundFlow {...ALL_ON} switches={ALL} onGo={onGo} />);
      fireEvent.click(screen.getByRole('button', { name: 'Go to the “Review before speaking” setting' }));
      expect(onGo).toHaveBeenLastCalledWith('speech-review');
    });

    it('is not drawn without its switch, and the line runs through', () => {
      const { container } = render(<SoundFlow {...ALL_ON} />);
      expect(reviewBox(container)).toBeNull();
      expect(d(container, 'otherHears')).toBe('M416 51H553');
    });
  });

  it('draws no switches when none are given', () => {
    const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} />);
    expect(container.querySelector('[data-switch]')).toBeNull();
  });

  it('draws a switch only where it is offered', () => {
    const { container } = render(<SoundFlow {...ALL_ON} switches={{ translateSpeaker: ALL.translateSpeaker }} />);
    expect([...container.querySelectorAll('[data-switch]')].map((g) => g.getAttribute('data-switch'))).toEqual(['translateSpeaker']);
  });

  it('names each switch and shows its state', () => {
    render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={{ ...ALL, iHear: sw('iHear', { on: false }) }} />);
    const names = screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label')).sort();
    expect(names).toEqual(['I hear', 'I hear it too', 'Live', 'After', 'Passthrough', 'Review before speaking', 'The other side hears', 'Translate what I say', 'Translate what the other side says'].sort());
    expect(screen.getByRole('switch', { name: 'I hear' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: 'Live' })).toHaveAttribute('aria-checked', 'true');
  });

  it('flips a switch by click, Space and Enter, without navigating', () => {
    const onGo = vi.fn();
    const meToo = sw('meToo');
    render(<SoundFlow {...ALL_ON} onGo={onGo} switches={{ meToo }} />);
    const el = screen.getByRole('switch', { name: 'I hear it too' });
    fireEvent.click(el);
    fireEvent.keyDown(el, { key: ' ' });
    fireEvent.keyDown(el, { key: 'Enter' });
    fireEvent.keyDown(el, { key: 'a' });
    expect(meToo.flip).toHaveBeenCalledTimes(3);
    expect(onGo).not.toHaveBeenCalled();
  });

  // Spec 2026-12-12 per-side Translate §6.1: two independent switches, each its own focusable switch, no mirror copy.
  it("draws each side's own Translate on its row, both focusable, each flipping only its side", () => {
    const translateSpeaker = sw('translateSpeaker');
    const translateParticipant = sw('translateParticipant', { on: false });
    const { container } = render(<SoundFlow {...ALL_ON} onGo={() => {}} switches={{ translateSpeaker, translateParticipant }} />);
    expect(at(container, 'translateSpeaker')).toEqual(['translate(213 51)']);
    expect(at(container, 'translateParticipant')).toEqual(['translate(213 181)']);
    const mine = container.querySelector('[data-switch="translateSpeaker"]')!;
    const theirs = container.querySelector('[data-switch="translateParticipant"]')!;
    for (const el of [mine, theirs]) {
      expect(el).toHaveAttribute('role', 'switch');
      expect(el).toHaveAttribute('tabindex', '0');
      expect(el).not.toHaveAttribute('aria-hidden');
    }
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    expect(mine).toHaveClass('is-on');
    expect(theirs).toHaveClass('is-off');
    fireEvent.click(theirs);
    expect(translateParticipant.flip).toHaveBeenCalledTimes(1);
    expect(translateSpeaker.flip).not.toHaveBeenCalled();
    fireEvent.keyDown(mine, { key: 'Enter' });
    expect(translateSpeaker.flip).toHaveBeenCalledTimes(1);
    expect(translateParticipant.flip).toHaveBeenCalledTimes(1);
  });

  it("keeps a side's Translate focusable on a row the mode does not use", () => {
    render(<SoundFlow {...ALL_ON} mine={false} switches={{ translateSpeaker: sw('translateSpeaker', { dim: true, reason: 'r' }), translateParticipant: sw('translateParticipant') }} />);
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });

  it("tells each Translate's own state in its tip", () => {
    const { container } = render(<SoundFlow {...ALL_ON} switches={{ translateSpeaker: sw('translateSpeaker'), translateParticipant: sw('translateParticipant', { on: false }) }} />);
    expect(container.querySelector('[data-switch="translateSpeaker"] title')!.textContent).toBe('Translate · on. Off means this side is only transcribed.');
    expect(container.querySelector('[data-switch="translateParticipant"] title')!.textContent).toBe('Translate · off: this side is only transcribed.');
  });

  // Turning Translate off splits a merged box (the Soniox unit now transcribes alone): the switch a keyboard user just
  // flipped stays the same node, so it keeps the focus.
  it('keeps the focused Translate switch, and its focus, when its merged box splits', () => {
    const focusable = (container: HTMLElement) => container.querySelector<SVGGElement>('[data-switch="translateSpeaker"][role="switch"]')!;
    const { container, rerender } = render(<SoundFlow {...ALL_ON} groups={SPLIT} switches={{ translateSpeaker: sw('translateSpeaker'), otherHears: sw('otherHears') }} />);
    const before = focusable(container);
    before.focus();
    expect(document.activeElement).toBe(before);
    rerender(<SoundFlow {...ALL_ON} groups={{ mine: [g(['transcription'])], theirs: SPLIT }} switches={{ translateSpeaker: sw('translateSpeaker', { on: false }), otherHears: sw('otherHears') }} />);
    expect(focusable(container)).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it('puts the switch on the divider inside a merged box', () => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={[g(['transcription', 'translation']), g(['speech'])]} switches={{ translateSpeaker: sw('translateSpeaker'), otherHears: sw('otherHears') }} />);
    const merged = stagesIn(container, 'mine', 'transcription translation');
    const rect = merged.querySelector('rect')!;
    const [tx] = at(container, 'translateSpeaker')[0]!.match(/[\d.]+/)!.map(Number);
    expect(tx).toBe(213);
    expect(tx).toBeGreaterThan(Number(rect.getAttribute('x')));
    expect(tx).toBeLessThan(Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')));
    expect(merged.querySelector('.sound-flow__divider')!.getAttribute('x1')).toBe('213');
    // The speech switch sits in the gap between the boxes.
    expect(at(container, 'otherHears')).toEqual(['translate(323 51)']);
  });

  it('draws a locked switch dimmed with a lock and its reason', () => {
    const reason = 'Fixed for this session; stop it to change.';
    const locked = sw('meToo', { disabled: true, reason, blocked: reason });
    const { container } = render(<SoundFlow {...ALL_ON} switches={{ meToo: locked }} />);
    const el = container.querySelector('[data-switch="meToo"]')!;
    expect(el).toHaveClass('is-locked');
    expect(el.querySelector('.sound-flow__lock')).not.toBeNull();
    expect(el.querySelector('title')!.textContent).toBe(reason);
    expect(el).toHaveAttribute('aria-disabled', 'true');
    const described = el.getAttribute('aria-describedby')!;
    expect(container.querySelector(`[id="${described}"]`)!.textContent).toBe(reason);
    fireEvent.click(el);
    fireEvent.keyDown(el, { key: 'Enter' });
    expect(locked.flip).not.toHaveBeenCalled();
  });

  it('draws a kept-but-idle choice dimmed, showing off, and takes no input (a dim switch shows what its row shows)', () => {
    const reason = 'This side only transcribes.';
    const dim = sw('otherHears', { on: true, dim: true, reason });
    const { container } = render(<SoundFlow {...ALL_ON} switches={{ otherHears: dim }} />);
    const el = container.querySelector('[data-switch="otherHears"]')!;
    expect(el).toHaveClass('is-dim');
    expect(el).not.toHaveClass('is-locked');
    expect(el.querySelector('.sound-flow__lock')).toBeNull();
    expect(el).toHaveClass('is-off');
    expect(el).toHaveAttribute('aria-checked', 'false');
    expect(el.querySelector('title')!.textContent).toBe(reason);
    fireEvent.click(el);
    fireEvent.keyDown(el, { key: ' ' });
    expect(dim.flip).not.toHaveBeenCalled();
  });

  it('a switch drawn over a box that takes you to a setting flips, and its click or key reaches nothing above the drawing', () => {
    const onGo = vi.fn();
    const outer = vi.fn();
    const translateSpeaker = sw('translateSpeaker');
    const translateParticipant = sw('translateParticipant');
    // A handler above the drawing stands for whatever takes a click or a key that reaches it: it must not.
    render(<div onClick={outer} onKeyDown={outer}><SoundFlow {...ALL_ON} groups={ONE} onGo={onGo} switches={{ translateSpeaker, translateParticipant }} /></div>);
    const first = document.querySelector('[data-switch="translateSpeaker"]')!;
    const second = document.querySelector('[data-switch="translateParticipant"]')!;
    fireEvent.click(first);
    fireEvent.click(second);
    fireEvent.keyDown(first, { key: ' ' });
    fireEvent.keyDown(first, { key: 'Enter' });
    expect(translateSpeaker.flip).toHaveBeenCalledTimes(3);
    expect(translateParticipant.flip).toHaveBeenCalledTimes(1);
    expect(onGo).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
    // The names in the box under it still go to their settings.
    const go = document.querySelector('[data-side="mine"] [data-flow-stages="transcription translation speech"] .sound-flow__go')!;
    fireEvent.click(go);
    expect(onGo).toHaveBeenCalledTimes(1);
  });
});

// The "I hear it too" name sat under its own switch's line-breaking rect (x 558-590 at y 106-126).
describe('SoundFlow — the "I hear it too" label clears its switch', () => {
  beforeEach(() => {
    // jsdom measures no text: every name is taken at more than any room, so it is squeezed to its room's width.
    Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', { configurable: true, value: () => 10_000 });
  });
  afterEach(() => {
    delete (SVGElement.prototype as { getComputedTextLength?: unknown }).getComputedTextLength;
  });

  // The switch stands on the line's way down, right of the label's middle: the label clears it by height.
  it("keeps the label above the switch's rect, and its widest span right of the review box", () => {
    const meToo: SessionSwitch = { id: 'meToo', on: true, disabled: true, dim: false, reason: 'r', blocked: 'r', row: { greyed: null, title: null }, flip: vi.fn() };
    const { container } = render(<SoundFlow {...ALL_ON} switches={{ meToo }} />);
    const label = container.querySelector('[data-leg="meToo"] text')!;
    const sw = container.querySelector('[data-switch="meToo"]')!;
    const switchY = Number(/translate\([\d.]+ ([\d.]+)/.exec(sw.getAttribute('transform')!)![1]);
    // The rect that breaks the line under the switch reaches above the switch by this much.
    const top = switchY + Number(sw.querySelector('rect')!.getAttribute('y'));
    expect(label.textContent).toBe('I hear it too');
    // Squeezed to its room, the name is `textLength` wide around its centre.
    const width = Number(label.getAttribute('textLength'));
    expect(width).toBeGreaterThan(0);
    expect(Number(label.getAttribute('y')) + 3).toBeLessThanOrEqual(top);
    expect(Number(label.getAttribute('x')) - width / 2).toBeGreaterThan(532);
  });
});

// These guard against: names drawn under switches, a reason broken over two lines, the warning mark on its box's name, a
// lock cut off at the drawing's top. jsdom measures no text, so every name is taken at its widest: the room the fit
// rule squeezes it into. A name's height is taken as 9 units above its baseline and 3 below.
describe('SoundFlow — nothing drawn over a switch or another name, nothing cut off', () => {
  beforeEach(() => {
    Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', { configurable: true, value: () => 10_000 });
  });
  afterEach(() => {
    delete (SVGElement.prototype as { getComputedTextLength?: unknown }).getComputedTextLength;
  });

  interface Area { what: string; x0: number; x1: number; y0: number; y1: number }
  const sw = (id: SwitchId, over: Partial<SessionSwitch> = {}): SessionSwitch => ({
    id, on: true, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: vi.fn(), ...over,
  });
  const IDS: SwitchId[] = ['translateSpeaker', 'translateParticipant', 'otherHears', 'reviewSpeech', 'iHear', 'meToo', 'passthrough', 'liveNotes', 'notesAfter'];
  const all = (over: Partial<SessionSwitch> = {}) => Object.fromEntries(IDS.map((id) => [id, sw(id, over)])) as Record<SwitchId, SessionSwitch>;
  /** Where an element sits: its own coordinates moved by every `translate` around it. */
  const shift = (el: Element) => {
    let dx = 0;
    let dy = 0;
    for (let n: Element | null = el; n; n = n.parentElement) {
      const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(n.getAttribute('transform') ?? '');
      if (m) { dx += Number(m[1]); dy += Number(m[2]); }
    }
    return [dx, dy];
  };
  const textArea = (el: Element): Area => {
    const [dx, dy] = shift(el);
    const x = Number(el.getAttribute('x')) + dx;
    const y = Number(el.getAttribute('y')) + dy;
    const w = Number(el.getAttribute('textLength') ?? el.getAttribute('font-size') ?? NaN);
    const anchor = el.getAttribute('text-anchor') ?? 'start';
    const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    return { what: el.textContent!, x0, x1: x0 + w, y0: y - 9, y1: y + 3 };
  };
  const rectArea = (what: string, el: Element): Area => {
    const [dx, dy] = shift(el);
    const x0 = Number(el.getAttribute('x')) + dx;
    const y0 = Number(el.getAttribute('y')) + dy;
    return { what, x0, x1: x0 + Number(el.getAttribute('width')), y0, y1: y0 + Number(el.getAttribute('height')) };
  };
  /** A lock glyph: its shackle rises 4 units over its body, 7 wide and 5 high. */
  const lockArea = (what: string, el: Element): Area => {
    const [dx, dy] = shift(el);
    return { what, x0: dx - 3.5, x1: dx + 3.5, y0: dy - 4, y1: dy + 5 };
  };
  const meet = (a: Area, b: Area) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const show = (a: Area) => `${a.what} [${a.x0}, ${a.x1}] × [${a.y0}, ${a.y1}]`;
  const areas = (container: HTMLElement) => {
    const texts = [...container.querySelectorAll('svg text')].map(textArea);
    const switches = [...container.querySelectorAll('[data-switch]')].map((g) => rectArea(`switch ${g.getAttribute('data-switch')}`, g.querySelector('.sound-flow__switch-bg, .sound-flow__switch-hit')!));
    const locks = [...container.querySelectorAll('[data-switch] .sound-flow__lock')].map((l) => lockArea(`lock of ${l.closest('[data-switch]')!.getAttribute('data-switch')}`, l));
    return { texts, switches, locks };
  };
  const clashes = (container: HTMLElement) => {
    const { texts, switches, locks } = areas(container);
    const found: string[] = [];
    for (const t of texts) if (!Number.isFinite(t.x1 - t.x0)) found.push(`${t.what}: no width`);
    texts.forEach((a, i) => texts.slice(i + 1).forEach((b) => { if (meet(a, b)) found.push(`${show(a)} meets ${show(b)}`); }));
    for (const t of texts) for (const s of [...switches, ...locks]) if (meet(t, s)) found.push(`${show(t)} meets ${show(s)}`);
    for (const a of [...texts, ...switches, ...locks]) {
      if (a.x0 < 0 || a.x1 > 720 || a.y0 < 0 || a.y1 > 206) found.push(`${show(a)} leaves the drawing`);
    }
    return found;
  };

  it.each([
    ['one service for transcribing and translating', SPLIT],
    ['one service for all three', ONE],
    ['three services', APART],
  ] as const)('%s, every switch on', (_name, groups) => {
    const { container } = render(<SoundFlow {...ALL_ON} groups={groups} notes={{ on: true }} switches={all()} />);
    expect(clashes(container)).toEqual([]);
  });

  it('every switch locked, the whole-system conflict with "hear" kept', () => {
    const locked = all({ disabled: true, reason: 'r', blocked: 'r' });
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} iHear={false} conflict="blocked-wanted" notes={{ on: false }} switches={locked} />);
    expect(container.querySelectorAll('.sound-flow__lock')).toHaveLength(9);
    expect(clashes(container)).toEqual([]);
  });

  it('keeps the conflict\'s one label on the output line, between the speech box and the playback device', () => {
    const { container } = render(<SoundFlow {...ALL_ON} iHear={false} conflict="blocked-wanted" />);
    const [label] = [...leg(container, 'iHear').querySelectorAll('text')].map(textArea);
    expect(label.x0).toBeGreaterThanOrEqual(416);
    expect(label.x1).toBeLessThanOrEqual(560);
  });

  it("gives the warning mark and the other side's name room inside the amber box", () => {
    const { container } = render(<SoundFlow {...ALL_ON} conflict="blocked" />);
    const mark = textArea(container.querySelector('.sound-flow__warn')!);
    const name = textArea(box(container, "The other side's voice").querySelector('text')!);
    // Smaller than the names, at a size the drawing states rather than the page's.
    const size = Number(container.querySelector('.sound-flow__warn')!.getAttribute('font-size') ?? NaN);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual(10);
    expect(name.x0 - mark.x1).toBeGreaterThanOrEqual(3);
    expect(mark.x0).toBeGreaterThanOrEqual(6 + 3);
    expect(name.x1).toBeLessThanOrEqual(102 - 3);
  });

  it('gives the warning mark, the amber box and its name the reason on hover', () => {
    const reason = 'All system sound is being captured: these playback options are off, so the translation is not translated again.';
    const goName = (name: string) => `Go to the “${name}” setting`;
    const { container } = render(<SoundFlow {...ALL_ON} conflict="blocked" onGo={() => {}} />);
    const mark = container.querySelector('.sound-flow__warn')!;
    expect(mark.closest('.sound-flow__warn-tip')!.querySelector('title')!.textContent).toBe(reason);
    expect(box(container, "The other side's voice").querySelector(':scope > title')!.textContent).toBe(reason);
    const name = screen.getByRole('button', { name: goName("The other side's voice") });
    expect(name.querySelector('title')!.textContent).toBe(`${reason}\n${goName("The other side's voice")}`);
  });

  it('adds "not in effect yet" to that reason when hearing is wanted but blocked', () => {
    const { container } = render(<SoundFlow {...ALL_ON} iHear={false} conflict="blocked-wanted" />);
    const mark = container.querySelector('.sound-flow__warn')!;
    expect(mark.closest('.sound-flow__warn-tip')!.querySelector('title')!.textContent).toBe(
      'All system sound is being captured: these playback options are off, so the translation is not translated again. Translation I hear · not in effect yet',
    );
  });

  // Owner, 2026-12-09: the mark stood by the box's edge, far from a short name centred in the room right of it.
  it.each([
    ['a short name', 40],
    ['a name that fills its room', 74],
  ])('keeps the warning mark beside %s, the two centred in the amber box', (_what, nameWidth) => {
    Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', {
      configurable: true,
      value(this: SVGTextElement) { return this.classList.contains('sound-flow__warn') ? 10 : nameWidth; },
    });
    const { container } = render(<SoundFlow {...ALL_ON} conflict="blocked" />);
    const markEl = container.querySelector('.sound-flow__warn')!;
    const nameEl = box(container, "The other side's voice").querySelector('text:not(.sound-flow__warn)')!;
    expect(markEl.getAttribute('text-anchor') ?? 'start').toBe('start');
    expect(nameEl.getAttribute('text-anchor')).toBe('middle');
    const mark = { x0: Number(markEl.getAttribute('x')), x1: Number(markEl.getAttribute('x')) + 10 };
    const name = { x0: Number(nameEl.getAttribute('x')) - nameWidth / 2, x1: Number(nameEl.getAttribute('x')) + nameWidth / 2 };
    expect(name.x0 - mark.x1).toBeCloseTo(4, 5);
    expect(mark.x0 - 6).toBeCloseTo(102 - name.x1, 5);
  });

  // A switch inside a filled box has no line under it to break, so a page-coloured rect there shows as a patch on the tint.
  describe('where a line runs under a switch, and where none does', () => {
    const paints = (container: HTMLElement, id: SwitchId) => [...container.querySelectorAll(`[data-switch="${id}"]`)].map((g) => g.querySelector('.sound-flow__switch-bg') !== null);

    it('draws no page-coloured rect for the switches inside a merged box or the notes box', () => {
      const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} notes={{ on: true }} switches={all()} />);
      for (const id of ['translateSpeaker', 'translateParticipant', 'otherHears', 'iHear', 'liveNotes', 'notesAfter'] as const) expect(paints(container, id), id).not.toContain(true);
    });

    it('keeps the rect for the switches on a line, in the gaps between boxes and on the legs', () => {
      const { container } = render(<SoundFlow {...ALL_ON} groups={APART} notes={{ on: true }} switches={all()} />);
      for (const id of ['translateSpeaker', 'translateParticipant', 'otherHears', 'iHear', 'meToo', 'passthrough'] as const) expect(paints(container, id), id).not.toContain(false);
    });

    it('splits the choice per switch: Translate in the box, the speech switch in the gap', () => {
      const { container } = render(<SoundFlow {...ALL_ON} groups={SPLIT} switches={all()} />);
      expect(paints(container, 'translateSpeaker')).toEqual([false]);
      expect(paints(container, 'translateParticipant')).toEqual([false]);
      expect(paints(container, 'otherHears')).toEqual([true]);
      expect(paints(container, 'iHear')).toEqual([true]);
    });

    it('still catches a click on a switch inside a box', () => {
      const flip = sw('translateSpeaker');
      const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} switches={{ translateSpeaker: flip }} />);
      expect(container.querySelector('[data-switch="translateSpeaker"] .sound-flow__switch-hit')).not.toBeNull();
    });

    it('breaks the dashed divider under a switch drawn on it, and leaves it whole where no switch is', () => {
      const { container, rerender } = render(<SoundFlow {...ALL_ON} groups={SPLIT} switches={all()} />);
      const dividers = (side: 'mine' | 'theirs') => [...stagesIn(container, side, 'transcription translation').querySelectorAll('.sound-flow__divider')];
      expect(dividers('mine')).toHaveLength(2);
      rerender(<SoundFlow {...ALL_ON} groups={SPLIT} />);
      expect(dividers('mine')).toHaveLength(1);
    });
  });

  // The lock sits where the knob would be, on the switch's own row, so inside a box of 28 or 34 units it stays clear of
  // the box's top and bottom strokes (owner, 2026-12-08).
  describe('a locked switch inside a box', () => {
    const locked = () => all({ disabled: true, reason: 'r', blocked: 'r' });
    const lockOf = (container: HTMLElement, id: SwitchId) => [...container.querySelectorAll(`[data-switch="${id}"] .sound-flow__lock`)].map((l) => lockArea(id, l));

    it('keeps its lock fully inside the merged box, clear of its top and bottom strokes', () => {
      const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} switches={locked()} />);
      const locks = (['translateSpeaker', 'translateParticipant', 'otherHears', 'iHear'] as const).flatMap((id) => lockOf(container, id));
      expect(locks).toHaveLength(4);
      for (const l of locks) {
        const side = l.y0 < 100 ? 'mine' : 'theirs';
        const rect = stagesIn(container, side, 'transcription translation speech').querySelector('rect')!;
        const top = Number(rect.getAttribute('y'));
        const left = Number(rect.getAttribute('x'));
        expect(l.y0, `${l.what} ${side} top`).toBeGreaterThan(top);
        expect(l.y1, `${l.what} ${side} bottom`).toBeLessThan(top + Number(rect.getAttribute('height')));
        expect(l.x0).toBeGreaterThan(left);
        expect(l.x1).toBeLessThan(left + Number(rect.getAttribute('width')));
      }
    });

    it('keeps the notes box switches\' locks inside the box on every side', () => {
      const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={locked()} />);
      for (const id of ['liveNotes', 'notesAfter'] as const) {
        const [l] = lockOf(container, id);
        expect(l.y0, `${id} top`).toBeGreaterThan(NOTES.y);
        expect(l.y1, `${id} bottom`).toBeLessThan(NOTES.y + NOTES.h);
        expect(l.x1, `${id} right`).toBeLessThan(NOTES.x + NOTES.w);
      }
    });

    it('covers the lock with the switch\'s pointer area, so its hover tip reaches the lock', () => {
      const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} notes={{ on: true }} switches={locked()} />);
      for (const id of ['translateSpeaker', 'otherHears', 'liveNotes', 'notesAfter'] as const) {
        const g = container.querySelector(`[data-switch="${id}"]`)!;
        const hit = rectArea(id, g.querySelector('.sound-flow__switch-hit')!);
        const lock = lockArea(id, g.querySelector('.sound-flow__lock')!);
        expect(hit.x1, id).toBeGreaterThanOrEqual(lock.x1);
      }
    });
  });

  // A locked switch shows its lock in place of its knob, so the lock is on the switch's row and touches no line, arrow or
  // box stroke (owner, 2026-12-08): the gaps between stage boxes have no room beside the pill.
  describe('a locked switch shows its lock in place of its knob', () => {
    const lockedAll = () => all({ disabled: true, reason: 'r', blocked: 'r' });
    const withOn = (on: boolean) => Object.fromEntries(IDS.map((id) => [id, sw(id, { on, disabled: true, reason: 'r', blocked: 'r' })])) as Record<SwitchId, SessionSwitch>;

    it.each([
      ['one service for transcribing and translating', SPLIT],
      ['one service for all three', ONE],
      ['three services', APART],
    ] as const)('%s', (_name, groups) => {
      for (const on of [true, false]) {
        const { container, unmount } = render(<SoundFlow {...ALL_ON} groups={groups} notes={{ on: true }} switches={withOn(on)} />);
        const seen = new Set<string>();
        for (const g of container.querySelectorAll('[data-switch]')) {
          const id = g.getAttribute('data-switch')!;
          const what = `${id} (${on ? 'on' : 'off'})`;
          const lock = g.querySelector('.sound-flow__lock');
          expect(lock, what).not.toBeNull();
          seen.add(id);
          expect(g.querySelector('.sound-flow__switch-knob'), `${what} knob`).toBeNull();
          const track = rectArea(what, g.querySelector('.sound-flow__switch-track')!);
          const l = lockArea(what, lock!);
          expect(l.x0 - track.x0, `${what} left`).toBeGreaterThanOrEqual(1);
          expect(track.x1 - l.x1, `${what} right`).toBeGreaterThanOrEqual(1);
          expect(l.y0 - track.y0, `${what} top`).toBeGreaterThanOrEqual(1);
          expect(track.y1 - l.y1, `${what} bottom`).toBeGreaterThanOrEqual(1);
          const [gx] = shift(g);
          const [lx] = shift(lock!);
          expect(lx - gx, `${what} knob place`).toBe(on ? 6 : -6);
        }
        expect([...seen].sort()).toEqual([...IDS].sort());
        unmount();
      }
    });

    it('draws an unlocked switch with its knob and no lock', () => {
      const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={all()} />);
      for (const g of container.querySelectorAll('[data-switch]')) {
        expect(g.querySelector('.sound-flow__switch-knob'), g.getAttribute('data-switch')!).not.toBeNull();
        expect(g.querySelector('.sound-flow__lock')).toBeNull();
      }
    });

    it('gives a locked and an unlocked switch the same pointer area', () => {
      const widths = (switches: Record<SwitchId, SessionSwitch>) => {
        const { container, unmount } = render(<SoundFlow {...ALL_ON} groups={ONE} notes={{ on: true }} switches={switches} />);
        const w = (sel: string) => [...container.querySelectorAll(sel)].map((r) => r.getAttribute('width'));
        const out = { line: w('.sound-flow__switch-bg'), box: w('.sound-flow__switch-hit') };
        unmount();
        return out;
      };
      const open = widths(all());
      const shut = widths(lockedAll());
      expect(open.line.length).toBeGreaterThan(0);
      expect(open.box.length).toBeGreaterThan(0);
      expect(new Set([...open.line, ...open.box, ...shut.line, ...shut.box])).toEqual(new Set(['32']));
    });

    // A dim or locked switch fades only its pill. The rect under it, which breaks the line the switch sits on, stays
    // opaque, so the line never shows through the pill or its lock (owner, 2026-12-08). The fade itself is the
    // stylesheet's (soundFlowSwitchFade.styles.test.ts).
    it.each([
      ['locked', { disabled: true, reason: 'r', blocked: 'r' }],
      ['dim', { on: true, dim: true, reason: 'r' }],
    ] as const)('keeps the rect under a %s switch out of the pill that fades', (_name, over) => {
      const { container } = render(<SoundFlow {...ALL_ON} groups={APART} notes={{ on: true }} switches={all(over)} />);
      const seen = new Set<string>();
      for (const g of container.querySelectorAll('[data-switch]')) {
        const id = g.getAttribute('data-switch')!;
        seen.add(id);
        const pill = g.querySelector(':scope > .sound-flow__switch-pill');
        expect(pill, id).not.toBeNull();
        for (const part of ['.sound-flow__switch-ring', '.sound-flow__switch-track', '.sound-flow__lock, .sound-flow__switch-knob']) {
          expect(pill!.querySelector(part), `${id} ${part}`).not.toBeNull();
        }
        expect(g.querySelector(':scope > .sound-flow__switch-bg, :scope > .sound-flow__switch-hit'), `${id} rect`).not.toBeNull();
        expect(pill!.querySelector('.sound-flow__switch-bg, .sound-flow__switch-hit'), `${id} rect in pill`).toBeNull();
      }
      expect([...seen].sort()).toEqual([...IDS].sort());
      // A name beside a switch fades with it.
      for (const id of ['liveNotes', 'notesAfter']) {
        expect(container.querySelector(`[data-switch="${id}"] > .sound-flow__switch-pill text`), id).not.toBeNull();
      }
    });
  });

  it('writes Live and After beside their switches inside the notes box', () => {
    const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={all()} />);
    for (const [id, name] of [['liveNotes', 'Live'], ['notesAfter', 'After']] as const) {
      const text = container.querySelector(`[data-switch="${id}"] text`)!;
      expect(text.textContent).toBe(name);
      expect(text).toHaveAttribute('aria-hidden', 'true');
      const a = textArea(text);
      expect(a.x0).toBeGreaterThanOrEqual(NOTES.x);
      expect(a.x1).toBeLessThanOrEqual(NOTES.x + NOTES.w);
      const pill = rectArea(id, container.querySelector(`[data-switch="${id}"] .sound-flow__switch-track`)!);
      // Right of its switch, as each stage name is right of the switch before it on the rows (owner, 2026-12-09).
      expect(a.x0).toBeGreaterThanOrEqual(pill.x1);
      expect(pill.x0).toBeGreaterThanOrEqual(NOTES.x + 3);
    }
    // Clicking a switch's name flips it, as a label does.
    const live = sw('liveNotes');
    render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={{ liveNotes: live }} />);
    fireEvent.click(document.querySelectorAll('[data-switch="liveNotes"] text')[1]);
    expect(live.flip).toHaveBeenCalledTimes(1);
  });
});

// The notes box lines up with the rows above and below it (owner, 2026-12-09): the same left and right edges, its name
// under "Transcribe", Live under "Translate" and After under "Speech". Each switch sits just left of its own name, so
// each reads as one pair with it (owner, 2026-12-09), placed by the name's measured width; where nothing is measured
// (jsdom), by its room. Widths are estimated at the drawing's 11.5 units: a CJK character is 1 em, any other 0.55 em.
// Longest in the locales: Notes "Muistiinpanot" (fi) 82.2; Live "リアルタイム" (ja) 69.0; After "Sesudahnya" (id) 63.2.
describe('SoundFlow — the notes box lines up with the rows', () => {
  const sw = (id: SwitchId): SessionSwitch => ({ id, on: true, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: vi.fn() });
  const ALL_SWITCHES = { translateSpeaker: sw('translateSpeaker'), translateParticipant: sw('translateParticipant'), otherHears: sw('otherHears'), reviewSpeech: sw('reviewSpeech'), iHear: sw('iHear'), liveNotes: sw('liveNotes'), notesAfter: sw('notesAfter') };
  const centre = (el: Element) => Number(/translate\(([\d.]+)/.exec(el.getAttribute('transform')!)![1]);
  /** A text's x in the drawing's coordinates: a switch's name is drawn in its switch's. */
  const textX = (el: Element) => Number(el.getAttribute('x')) + (el.closest('[data-switch]') ? centre(el.closest('[data-switch]')!) : 0);
  /** Where a switch's name is the widest its room allows, its switch: just left of that room. */
  const widestAt = (name: { x: number; max: number }) => name.x - name.max / 2 - NOTES_SWITCH.gap - NOTES_SWITCH.pillHalf;
  afterEach(() => {
    delete (SVGElement.prototype as { getComputedTextLength?: unknown }).getComputedTextLength;
  });

  it('has the left and right edges of the stage boxes above and below it, and keeps its top and height', () => {
    for (const groups of [SPLIT, APART, ONE]) {
      const { container, unmount } = render(<SoundFlow {...ALL_ON} groups={groups} notes={{ on: true }} />);
      const rect = container.querySelector('[data-box="notes"] rect')!;
      const edges = (el: Element) => [Number(el.getAttribute('x')), Number(el.getAttribute('x')) + Number(el.getAttribute('width'))];
      const [left, right] = edges(rect);
      for (const side of ['mine', 'theirs'] as const) {
        const rects = [...container.querySelectorAll(`[data-side="${side}"] [data-flow-stages] > rect`)].map(edges);
        expect(left, side).toBe(Math.min(...rects.map((r) => r[0])));
        expect(right, side).toBe(Math.max(...rects.map((r) => r[1])));
      }
      unmount();
    }
    expect([NOTES.y, NOTES.h]).toEqual([102, 28]);
  });

  it.each([
    ['short names', { Notes: 23, Live: 23, After: 23 }],
    ['names that fill their rooms', { Notes: 52, Live: 70, After: 58 }],
  ])('writes each name under the stage name above it, its switch just left of it, with %s', (_what, widths) => {
    Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', {
      configurable: true,
      value(this: SVGTextElement) { return (widths as Record<string, number>)[this.textContent ?? ''] ?? 10_000; },
    });
    const { container } = render(<SoundFlow {...ALL_ON} groups={ONE} notes={{ on: true }} switches={ALL_SWITCHES} />);
    const rowName = (name: string) => textX([...container.querySelectorAll('[data-side="mine"] text')].find((t) => t.textContent === name)!);
    const notesText = (name: string) => textX([...container.querySelectorAll('text')].find((t) => t.textContent === name && t.closest('[data-side]') === null)!);
    expect(notesText('Notes')).toBe(rowName('Transcribe'));
    expect(notesText('Live')).toBe(rowName('Translate'));
    expect(notesText('After')).toBe(rowName('Speech'));
    const pill = (id: string) => [centre(container.querySelector(`[data-switch="${id}"]`)!) - NOTES_SWITCH.pillHalf, centre(container.querySelector(`[data-switch="${id}"]`)!) + NOTES_SWITCH.pillHalf];
    const name = (n: 'Notes' | 'Live' | 'After') => [notesText(n) - widths[n] / 2, notesText(n) + widths[n] / 2];
    for (const [id, own, before] of [['liveNotes', 'Live', 'Notes'], ['notesAfter', 'After', 'Live']] as const) {
      // Beside its own name; three times as far, at least, from the name before it.
      expect(name(own)[0] - pill(id)[1], id).toBeCloseTo(NOTES_SWITCH.gap, 5);
      expect(pill(id)[0] - name(before)[1], id).toBeGreaterThanOrEqual(3 * NOTES_SWITCH.gap);
    }
  });

  it("keeps each name's room inside the box and clear of the switches' pointer areas (x -16 .. +16), at its widest", () => {
    const room = (name: { x: number; max: number }) => [name.x - name.max / 2, name.x + name.max / 2];
    const notes = room({ x: NOTES.labelX, max: NOTES.labelMax });
    const live = room(SWITCH_NAME.live);
    const after = room(SWITCH_NAME.after);
    expect(notes[0]).toBeGreaterThanOrEqual(NOTES.x + 4);
    expect(widestAt(SWITCH_NAME.live) - 16).toBeGreaterThanOrEqual(notes[1] + 4);
    expect(live[0]).toBeGreaterThanOrEqual(widestAt(SWITCH_NAME.live) + NOTES_SWITCH.pillHalf);
    expect(widestAt(SWITCH_NAME.after) - 16).toBeGreaterThanOrEqual(live[1] + 4);
    expect(after[1]).toBeLessThanOrEqual(NOTES.x + NOTES.w - 4);
  });

  // Lined up, the box is narrower than the 2026-12-08 one: Live keeps room for its longest name; Notes and After squeeze
  // a few long names (Notes in fi, sv, ta, fa, ar; After in id, fil, ar, fa), as any name is squeezed to its room.
  it('gives each name as much room as the lined-up box allows', () => {
    expect(SWITCH_NAME.live.max).toBeGreaterThanOrEqual(70);
    expect(SWITCH_NAME.after.max).toBeGreaterThanOrEqual(58);
    expect(NOTES.labelMax).toBeGreaterThanOrEqual(52);
  });

  it('puts each switch left of its name\'s widest room where nothing is measured, inside the box', () => {
    const { container } = render(<SoundFlow {...ALL_ON} notes={{ on: true }} switches={{ liveNotes: sw('liveNotes'), notesAfter: sw('notesAfter') }} />);
    expect(container.querySelector('[data-switch="liveNotes"]')).toHaveAttribute('transform', `translate(${widestAt(SWITCH_NAME.live)} ${NOTES.y + NOTES.h / 2})`);
    expect(container.querySelector('[data-switch="notesAfter"]')).toHaveAttribute('transform', `translate(${widestAt(SWITCH_NAME.after)} ${NOTES.y + NOTES.h / 2})`);
  });
});
