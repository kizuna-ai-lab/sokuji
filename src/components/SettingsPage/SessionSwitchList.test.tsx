// The switch list (spec §6.7, owner 2026-12-08): where the drawing is not drawn, the same switches as a short list,
// in three groups, with the states, locks and reasons of the drawing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, within, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, d?: string, o?: Record<string, string>) => (d ?? _k).replace(/\{\{(\w+)\}\}/g, (_m, n: string) => o?.[n] ?? '') }),
}));
const f2f = vi.hoisted(() => ({ me: 'en' as string | null, other: 'ja' as string | null }));
vi.mock('../MainPanel/useFaceToFace', () => ({ useFaceToFace: () => ({ me: f2f.me, other: f2f.other }) }));
vi.mock('../../lib/language', () => ({ useLanguageLabel: () => (code: string) => ({ en: 'English', ja: 'Japanese' } as Record<string, string>)[code] ?? code }));

import { SessionSwitchList } from './SessionSwitchList';
import type { SessionSwitch, SwitchId } from './sessionSwitches';

afterEach(() => cleanup());

const sw = (id: SwitchId, over: Partial<SessionSwitch> = {}): SessionSwitch => ({
  id, on: true, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: vi.fn(), ...over,
});
const make = (ids: SwitchId[], over: Partial<Record<SwitchId, Partial<SessionSwitch>>> = {}) =>
  Object.fromEntries(ids.map((id) => [id, sw(id, over[id])])) as Partial<Record<SwitchId, SessionSwitch>>;
const ALL: SwitchId[] = ['translateSpeaker', 'translateParticipant', 'otherHears', 'reviewSpeech', 'iHear', 'meToo', 'passthrough', 'liveNotes', 'notesAfter'];
const group = (name: string) => within(screen.getByRole('group', { name }));
const names = (name: string) => group(name).getAllByRole('switch').map((s) => s.textContent);

describe('SessionSwitchList', () => {
  // Spec 2026-12-12 per-side Translate §6.2: no "Both sides" group; each side's Translate switch leads its own group.
  it('lists the switches in three groups, each side led by its own Translate switch', () => {
    render(<SessionSwitchList switches={make(ALL)} faceToFace={false} />);
    expect(screen.queryByRole('group', { name: 'Both sides' })).toBeNull();
    expect(names('What I say')).toEqual(['Translate', 'The other side hears', 'Review before speaking', 'I hear it too', 'Passthrough']);
    expect(group('What I say').getByText('Off = transcribe only')).toBeInTheDocument();
    expect(names('What the other side says')).toEqual(['Translate', 'I hear']);
    expect(group('What the other side says').getByText('Off = transcribe only')).toBeInTheDocument();
    expect(names('Notes')).toEqual(['Live', 'After']);
  });

  it("flips each side's Translate switch alone", () => {
    const switches = make(ALL);
    render(<SessionSwitchList switches={switches} faceToFace={false} />);
    fireEvent.click(group('What the other side says').getByRole('switch', { name: 'Translate' }));
    expect(switches.translateParticipant!.flip).toHaveBeenCalledTimes(1);
    expect(switches.translateSpeaker!.flip).not.toHaveBeenCalled();
  });

  it('leaves out a group with nothing in it (no notes outside Electron)', () => {
    render(<SessionSwitchList switches={make(['translateSpeaker', 'translateParticipant', 'otherHears', 'iHear', 'meToo'])} faceToFace={false} />);
    expect(screen.queryByRole('group', { name: 'Notes' })).toBeNull();
    expect(names('What I say')).toEqual(['Translate', 'The other side hears', 'I hear it too']);
  });

  it('leaves out I hear it too and Passthrough face to face, and names the speech items as their rows do', () => {
    render(<SessionSwitchList switches={make(['translateSpeaker', 'translateParticipant', 'otherHears', 'iHear'])} faceToFace />);
    expect(names('What I say')).toEqual(['Translate', 'Japanese translation plays on']);
    expect(names('What the other side says')).toEqual(['Translate', 'English translation plays on']);
    expect(screen.queryByRole('switch', { name: /hear it too|Passthrough/ })).toBeNull();
  });

  it('flips the same settings as the drawing', () => {
    const switches = make(ALL);
    render(<SessionSwitchList switches={switches} faceToFace={false} />);
    for (const s of screen.getAllByRole('switch')) fireEvent.click(s);
    for (const id of ALL) expect(switches[id]!.flip, id).toHaveBeenCalledTimes(1);
  });

  it('shows what each switch shows, and a locked one with its reason, taking no input', () => {
    const reason = 'Fixed for this session; stop it to change.';
    const switches = make(['translateSpeaker', 'meToo'], { translateSpeaker: { on: false }, meToo: { disabled: true, reason, blocked: reason } });
    render(<SessionSwitchList switches={switches} faceToFace={false} />);
    expect(screen.getByRole('switch', { name: 'Translate' })).toHaveAttribute('aria-checked', 'false');
    const locked = screen.getByRole('switch', { name: 'I hear it too' });
    expect(locked).toHaveAttribute('aria-checked', 'true');
    expect(locked).toHaveAttribute('aria-disabled', 'true');
    expect(locked.closest('[title]')).toHaveAttribute('title', reason);
    expect(document.getElementById(locked.getAttribute('aria-describedby')!)!.textContent).toBe(reason);
    fireEvent.click(locked);
    expect(switches.meToo!.flip).not.toHaveBeenCalled();
  });

  // The anti-goal of §4: a switch on the list that shows or allows what its row does not. A greyed row shows off.
  it('shows a dim switch off and takes no input', () => {
    const reason = 'This side only transcribes.';
    const switches = make(['otherHears'], { otherHears: { on: true, dim: true, reason } });
    render(<SessionSwitchList switches={switches} faceToFace={false} />);
    const el = screen.getByRole('switch', { name: 'The other side hears' });
    expect(el).toHaveAttribute('aria-checked', 'false');
    expect(el).toHaveAttribute('aria-disabled', 'true');
    expect(el.closest('[title]')).toHaveAttribute('title', reason);
    fireEvent.click(el);
    fireEvent.keyDown(el, { key: 'Enter' });
    expect(switches.otherHears!.flip).not.toHaveBeenCalled();
  });
});
