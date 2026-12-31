import { useContext } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { setRegionMeasure } from '../../lib/region/measure';
import type { RegionMedians } from '../../lib/region/probe';
import { useRegionLatencyStore } from '../../stores/regionLatencyStore';
import { VoicePreviewContext } from '../../components/providers/VoicePreviewContext';
import type { ProviderAccount, PreviewPort, SettingsProps } from '../../lib/provider/types';
import type { SonioxVoiceSectionProps } from '../../components/Settings/sections/SonioxVoiceSection';
import { SONIOX_DEFAULTS, type SonioxSettings } from './settings';
import { useLineUpStore } from '../../stores/lineUpStore';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string, fallback?: unknown, values?: Record<string, unknown>) => (typeof fallback !== 'string' ? key : values ? fallback.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(values[n])) : fallback) }) };
});

// Captured instead of rendered: floating-ui's Tooltip opens only on hover
// (SpeechSection.test.tsx:16-21's pattern).
const tooltipContents: unknown[] = [];
vi.mock('../../components/Tooltip/Tooltip', () => ({
  default: ({ content }: { content: unknown }) => {
    tooltipContents.push(content);
    return null;
  },
}));

const seenVoiceSection: SonioxVoiceSectionProps[] = [];
const seenPort: Array<PreviewPort | null> = [];
function Probe() {
  seenPort.push(useContext(VoicePreviewContext));
  return null;
}
vi.mock('../../components/Settings/sections/SonioxVoiceSection', () => ({
  default: (props: SonioxVoiceSectionProps) => {
    seenVoiceSection.push(props);
    return <Probe />;
  },
}));

const requestRegionChange = vi.hoisted(() => vi.fn(async (_r: unknown) => true));
vi.mock('../../lib/region/regionChange', () => ({ requestRegionChange }));
const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent }) }));

import { createSonioxSettingsView } from './SonioxSettings';

const account = (credentials: Record<string, string>): ProviderAccount => ({
  credentials,
  auth: { signedIn: false, getToken: async () => null },
});

const BYOK = createSonioxSettingsView({ providerId: 'soniox', managed: false, useVoiceSource: () => null });

const props = (patch: Partial<SettingsProps<SonioxSettings>> = {}): SettingsProps<SonioxSettings> => ({
  settings: SONIOX_DEFAULTS,
  update: vi.fn(),
  pair: { source: 'ja', target: 'en' },
  account: account({ apiKey: 'k' }),
  legs: ['speaker', 'participant'] as const,
  ...patch,
});

/** A section's own controls. */
const section = (id: string) => within(document.getElementById(id)!);
/** The shared-session switch, named for its setting. */
const sharedSwitch = () => section('soniox-settings-section').getByRole('switch', { name: 'Shared session in Both mode' });
const labelsSection = () => document.getElementById('soniox-speaker-labels-section');

beforeEach(() => {
  tooltipContents.length = 0;
  seenVoiceSection.length = 0;
  seenPort.length = 0;
});

describe('createSonioxSettingsView', () => {
  it('the region select asks for the change through the region path and never writes the region itself', () => {
    const update = vi.fn();
    render(<BYOK {...props({ update })} />);
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'in' } });
    expect(requestRegionChange).toHaveBeenCalledWith({ providerId: 'soniox', to: 'in', origin: 'select', auth: expect.anything(), track: expect.any(Function) });
    expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ region: expect.anything() }));
  });

  it("hands the region path the analytics tracker, so following a pending hint from the select is reported", () => {
    trackEvent.mockReset();
    requestRegionChange.mockClear();
    render(<BYOK {...props()} />);
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'jp' } });
    const { track } = requestRegionChange.mock.calls[0][0] as { track: (e: unknown) => void };
    const event = { provider: 'kizunaai_soniox', medians: {}, current: 'us', recommended: 'jp', outcome: 'switched', chosen: 'jp' };
    track(event);
    expect(trackEvent).toHaveBeenCalledWith('region_recommendation', event);
  });

  it('lists the regions, and locks the select while a run is on', () => {
    const update = vi.fn();
    const { rerender } = render(<BYOK {...props({ update })} />);
    const select = screen.getByLabelText('Region') as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.textContent);
    expect(options).toEqual(['United States — measuring…', 'European Union — measuring…', '日本 (Japan) — measuring…', 'India — measuring…']);
    expect(select.disabled).toBe(false);

    rerender(<BYOK {...props({ update, disabled: true })} />);
    expect(screen.getByLabelText('Region')).toBeDisabled();
  });

  describe('latency in the region select', () => {
    const optionTexts = () => Array.from((screen.getByLabelText('Region') as HTMLSelectElement).options).map((o) => o.textContent);

    it('options read measuring… until the result, then the milliseconds or unreachable', async () => {
      let done!: (m: RegionMedians) => void;
      setRegionMeasure(() => new Promise((r) => { done = r; }));
      render(<BYOK {...props()} />);
      expect(optionTexts()).toEqual(['United States — measuring…', 'European Union — measuring…', '日本 (Japan) — measuring…', 'India — measuring…']);
      await act(async () => done({ us: 177, eu: 237, jp: 13, in: null }));
      expect(optionTexts()).toEqual(['United States — 177 ms', 'European Union — 237 ms', '日本 (Japan) — 13 ms', 'India — unreachable']);
    });

    it('reopening within 10 minutes reuses the numbers', async () => {
      const measure = vi.fn(async (): Promise<RegionMedians | null> => ({ us: 1, eu: 2, jp: 3, in: 4 }));
      setRegionMeasure(measure);
      const first = render(<BYOK {...props()} />);
      await act(async () => {});
      first.unmount();
      render(<BYOK {...props()} />);
      expect(measure).toHaveBeenCalledTimes(1);
      expect(optionTexts()[0]).toBe('United States — 1 ms');
    });

    it('measures nothing during a session and keeps the last numbers', () => {
      const measure = vi.fn(async (): Promise<RegionMedians | null> => null);
      setRegionMeasure(measure);
      act(() => useRegionLatencyStore.getState().fill('soniox', { us: 5, eu: 6, jp: 7, in: 8 }, Date.now() - 700_000));
      render(<BYOK {...props({ disabled: true })} />);
      expect(measure).not.toHaveBeenCalled();
      expect(optionTexts()).toEqual(['United States — 5 ms', 'European Union — 6 ms', '日本 (Japan) — 7 ms', 'India — 8 ms']);
    });

    it('never writes the recommendation record nor opens the hint', async () => {
      setRegionMeasure(async () => ({ us: 1, eu: 2, jp: 3, in: 4 }));
      const before = Object.keys(localStorage).filter((k) => k.startsWith('regionRecommendation.'));
      render(<BYOK {...props()} />);
      await act(async () => {});
      expect(Object.keys(localStorage).filter((k) => k.startsWith('regionRecommendation.'))).toEqual(before);
      expect(before).toEqual([]);
    });
  });

  it('has no speech speed slider of its own: the speed is the app\'s playback speed', () => {
    render(<BYOK {...props()} />);
    expect(screen.queryByLabelText('Speech Speed')).toBeNull();
  });

  it('has no vocabulary or background of its own: they are the app\'s word list now', () => {
    render(<BYOK {...props()} />);
    expect(screen.queryByLabelText('Terms')).toBeNull();
    expect(screen.queryByLabelText('Preferred Translations')).toBeNull();
    expect(screen.queryByLabelText('Session Background')).toBeNull();
  });

  it('the shared-session switch writes the choice, and is locked outside Both mode or while a run is on', () => {
    const update = vi.fn();
    const { rerender } = render(<BYOK {...props({ update })} />);
    expect(sharedSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(sharedSwitch()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(sharedSwitch());
    expect(update).toHaveBeenCalledWith({ bothModeSharedSession: true });
    rerender(<BYOK {...props({ update, settings: { ...SONIOX_DEFAULTS, bothModeSharedSession: true } })} />);
    expect(sharedSwitch()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(sharedSwitch());
    expect(update).toHaveBeenCalledWith({ bothModeSharedSession: false });

    update.mockClear();
    rerender(<BYOK {...props({ update, legs: ['speaker'] })} />);
    expect(sharedSwitch()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sharedSwitch());

    rerender(<BYOK {...props({ update, disabled: true })} />);
    expect(sharedSwitch()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sharedSwitch());
    expect(update).not.toHaveBeenCalled();
  });

  describe('the wait before speaking', () => {
    const slider = () => section('soniox-speech-wait-section').getByRole('slider', { name: 'Wait before speaking' }) as HTMLInputElement;

    it('is a slider from 0.2 to 2 s that says its value and writes milliseconds', () => {
      const update = vi.fn();
      render(<BYOK {...props({ update })} />);
      expect([slider().min, slider().max, slider().step, slider().value]).toEqual(['200', '2000', '100', '400']);
      expect(document.getElementById('soniox-speech-wait-section')!.querySelector('.setting-value')!.textContent).toBe('0.4 s');
      fireEvent.change(slider(), { target: { value: '700' } });
      expect(update).toHaveBeenCalledWith({ speechWaitMs: 700 });
    });

    it('locks during a run', () => {
      render(<BYOK {...props({ disabled: true })} />);
      expect(slider()).toBeDisabled();
    });
  });

  describe('sentence splitting under a held key', () => {
    const NAME = 'Split sentences automatically while the key is held';
    const held = () => section('soniox-held-endpoints-section').getByRole('switch', { name: NAME });

    it('is off, and a click turns it on', () => {
      const update = vi.fn();
      render(<BYOK {...props({ update, legs: ['speaker'] })} />);
      expect(held()).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(held());
      expect(update).toHaveBeenCalledWith({ endpointsWhileHeld: true });
    });

    it.each([['shared Both', { settings: { ...SONIOX_DEFAULTS, bothModeSharedSession: true } }], ['face-to-face', { faceToFace: true }]])('%s: on and locked, with the reason written out', (_name, patch) => {
      const update = vi.fn();
      render(<BYOK {...props({ update, ...patch })} />);
      expect(held()).toHaveAttribute('aria-checked', 'true');
      expect(held()).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(held());
      expect(update).not.toHaveBeenCalled();
      expect(document.getElementById('soniox-held-endpoints-section')!.textContent).toContain('always on');
    });

    it('split Both, and one side with the shared session chosen, leave it to the user', () => {
      const first = render(<BYOK {...props()} />);
      expect(held()).toHaveAttribute('aria-disabled', 'false');
      first.unmount();
      render(<BYOK {...props({ legs: ['speaker'], settings: { ...SONIOX_DEFAULTS, bothModeSharedSession: true } })} />);
      expect(held()).toHaveAttribute('aria-disabled', 'false');
      expect(held()).toHaveAttribute('aria-checked', 'false');
    });
  });

  it.each([
    ['translates one side only', { transcriptionOnly: false, translateBySide: { speaker: true, participant: false } }, true, 'false'],
    ['translates neither side', { transcriptionOnly: true }, true, 'true'],
    ['is not stored, so both sides translate', { transcriptionOnly: false, translateBySide: { speaker: true, participant: false } }, false, 'true'],
  ])('shared Both whose line-up %s: the held-key switch is locked only when one socket runs', (_name, sides, stored, locked) => {
    const lineUp = { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, ...sides };
    useLineUpStore.setState({ lineUp, stored });
    try {
      render(<BYOK {...props({ settings: { ...SONIOX_DEFAULTS, bothModeSharedSession: true } })} />);
      const held = section('soniox-held-endpoints-section').getByRole('switch', { name: 'Split sentences automatically while the key is held' });
      expect(held).toHaveAttribute('aria-disabled', locked);
      expect(held).toHaveAttribute('aria-checked', locked);
    } finally {
      useLineUpStore.setState({ lineUp: null, stored: false });
    }
  });

  it('transcribing for another service\'s translation, the shared-session choice is not drawn, and agent text reads as in split Both', () => {
    const stages = { transcription: 'soniox', translation: 'bing', speech: 'soniox', summarisation: null };
    useLineUpStore.setState({ lineUp: stages, stored: true });
    try {
      const { unmount } = render(<BYOK {...props({ settings: { ...SONIOX_DEFAULTS, agentText: true, bothModeSharedSession: true } })} />);
      expect(document.getElementById('soniox-settings-section')).toBeNull();
      expect(screen.queryByText('Shared session in Both mode')).toBeNull();
      // Both, each direction on a session of its own: the setting shows off and locked, as in split Both.
      const agent = section('soniox-agent-text-section').getByRole('switch', { name: 'Use the read-aloud text to improve recognition' });
      expect(agent).toHaveAttribute('aria-disabled', 'true');
      expect(agent).toHaveAttribute('aria-checked', 'false');
      unmount();
      // The other Soniox is not the one this view is of: it draws the choice as before.
      useLineUpStore.setState({ lineUp: { ...stages, transcription: 'kizunaai_soniox' }, stored: true });
      render(<BYOK {...props()} />);
      expect(document.getElementById('soniox-settings-section')).not.toBeNull();
    } finally {
      useLineUpStore.setState({ lineUp: null, stored: false });
    }
  });

  const SHARED_HELP = 'Both mode can run on one shared Soniox session or a separate session per direction.\n\nEnabled: a single session translates both sides with automatic speaker separation — lower cost and latency.\n\nDisabled: a separate session per direction — more reliable when both people talk at once, but about twice the cost.\n\nOnly affects Both mode.';
  const MANAGED_COST = 'Kizuna AI supports both. Disabled runs two sessions at once — about twice the cost per minute, so your session allowance runs out in about half the time and a higher balance is needed to start.';
  const mentionsCost = (c: unknown) => typeof c === 'string' && c.includes('Kizuna AI supports both.');

  it('an own key reads the own-key region tooltip, and the shared-session help without the managed cost note', () => {
    render(<BYOK {...props()} />);
    expect(tooltipContents).toContain(
      'Soniox runs a separate deployment per region, and each one is a separate Soniox project with its own API key. Your audio is processed in the region you pick. Applies from the next session.'
    );
    expect(tooltipContents).toContain(SHARED_HELP);
    expect(tooltipContents.some(mentionsCost)).toBe(false);
    expect(screen.queryByText(/Kizuna AI supports both\./)).toBeNull();
  });

  it("a managed view reads the managed region tooltip and states the cost of split in the shared-session help, not as a block of its own (Plan B's seam)", () => {
    const Managed = createSonioxSettingsView({ providerId: 'kizunaai_soniox', managed: true, useVoiceSource: () => null });
    render(<Managed {...props()} />);
    expect(tooltipContents).toContain(
      'Soniox runs a separate deployment per region. Your audio is processed in the region you pick. Applies from the next session.'
    );
    expect(tooltipContents).toContain(`${SHARED_HELP}\n\n${MANAGED_COST}`);
    expect(tooltipContents).not.toContain(SHARED_HELP);
    expect(screen.queryByText(/Kizuna AI supports both\./)).toBeNull();
  });

  it("hands the voice library the host's preview route", () => {
    const port: PreviewPort = { play: vi.fn(), stop: vi.fn() };
    const { rerender } = render(<BYOK {...props({ preview: port })} />);
    expect(seenPort[seenPort.length - 1]).toBe(port);
    rerender(<BYOK {...props()} />);
    expect(seenPort[seenPort.length - 1]).toBeNull();
  });
});

describe('SonioxSettings, face-to-face', () => {
  it("hands the voice library the other party's voice only when the participant speaks, read in the pair's source; no section of its own", () => {
    const update = vi.fn();
    const { rerender, container } = render(<BYOK {...props({ update })} />);
    expect(seenVoiceSection[seenVoiceSection.length - 1].participant).toBeUndefined();
    rerender(<BYOK {...props({ update, participantSpeaks: true })} />);
    const p = seenVoiceSection[seenVoiceSection.length - 1].participant!;
    expect(p).toMatchObject({ voice: 'Grace', language: 'ja' });
    p.onSelect('Kenji');
    expect(update).toHaveBeenCalledWith({ participantVoice: 'Kenji' });
    expect(container.querySelectorAll('select')).toHaveLength(1); // the region's
  });

  it('locks the shared-session switch in face-to-face and says why', () => {
    render(<BYOK {...props({ faceToFace: true, legs: ['speaker', 'participant'] })} />);
    expect(sharedSwitch()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/Face-to-face always uses one shared session/)).toBeInTheDocument();
  });

  it('shows the forced value in face-to-face, not the stored one', () => {
    render(<BYOK {...props({ faceToFace: true, settings: { ...SONIOX_DEFAULTS, bothModeSharedSession: false } })} />);
    expect(sharedSwitch()).toHaveAttribute('aria-checked', 'true');
  });
});

describe('SonioxSettings, speaker labels', () => {
  it('the speaker-labels switch shows the stored choice, writes it, and is locked while a run is on', () => {
    const update = vi.fn();
    const labels = () => section('soniox-speaker-labels-section').getByRole('switch', { name: 'Speaker labels' });
    const { rerender } = render(<BYOK {...props({ update })} />);
    expect(labels()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(labels());
    expect(update).toHaveBeenCalledWith({ speakerLabels: false });
    rerender(<BYOK {...props({ update, settings: { ...SONIOX_DEFAULTS, speakerLabels: false } })} />);
    expect(labels()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(labels());
    expect(update).toHaveBeenCalledWith({ speakerLabels: true });

    update.mockClear();
    rerender(<BYOK {...props({ update, settings: { ...SONIOX_DEFAULTS, speakerLabels: false }, disabled: true })} />);
    expect(labels()).toHaveAttribute('aria-checked', 'false');
    expect(labels()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(labels());
    expect(update).not.toHaveBeenCalled();
  });

  it("is shown only where the other side's people are heard: Others and Both, never my leg alone or face-to-face", () => {
    const { rerender } = render(<BYOK {...props({ legs: ['participant'] })} />);
    expect(labelsSection()).not.toBeNull();
    rerender(<BYOK {...props()} />);
    expect(labelsSection()).not.toBeNull();
    rerender(<BYOK {...props({ legs: ['speaker'] })} />);
    expect(labelsSection()).toBeNull();
    rerender(<BYOK {...props({ faceToFace: true })} />);
    expect(labelsSection()).toBeNull();
    rerender(<BYOK {...props({ legs: undefined })} />);
    expect(labelsSection()).toBeNull();
  });
});

// Spec 2026-11-05 §4.4: Soniox's own setting, in the view own-key and managed share, each flavour with its own stored value.
describe.each([
  ['own key', BYOK],
  ['managed', createSonioxSettingsView({ providerId: 'kizunaai_soniox', managed: true, useVoiceSource: () => null })],
] as const)('SonioxSettings, use the read-aloud text to improve recognition (%s)', (_flavour, View) => {
  const HELP = 'Tells the recognition service what is about to be read aloud, so it recognizes replies better and leaves the read-aloud out of the transcript if your speakers reach the microphone. When speech plays on this computer, this adds a small charge.';
  const SPLIT_BOTH = 'Off in two-way mode with separate sessions: there it did not keep the read-aloud out of recognition and made it harder to recognize someone talking over it. Your setting is kept.';
  const rowOf = () => section('soniox-agent-text-section');
  const agent = () => rowOf().getByRole('switch', { name: 'Use the read-aloud text to improve recognition' });
  /** The switch's wrapper, which carries its title (ToggleSwitch). */
  const control = () => document.querySelector('#soniox-agent-text-section .toggle-switch-component')!;
  const withSettings = (patch: Partial<SonioxSettings>) => ({ ...SONIOX_DEFAULTS, ...patch });

  it('sits directly below the shared-session choice, under its own heading', () => {
    render(<View {...props()} />);
    expect(document.getElementById('soniox-settings-section')!.nextElementSibling?.id).toBe('soniox-agent-text-section');
    expect(rowOf().getByRole('heading', { name: 'Use the read-aloud text to improve recognition' })).toBeInTheDocument();
  });

  it('in shared Both: shows the stored value, writes it, says what it is for and that it adds a small charge, with no reason', () => {
    const update = vi.fn();
    const { rerender } = render(<View {...props({ update, settings: withSettings({ bothModeSharedSession: true }) })} />);
    expect(agent()).toHaveAttribute('aria-checked', 'true');
    expect(agent()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(agent());
    expect(update).toHaveBeenCalledWith({ agentText: false });
    expect(tooltipContents).toContain(HELP);
    expect(tooltipContents).not.toContain(`${HELP}\n${SPLIT_BOTH}`);
    expect(control().getAttribute('title')).toBeNull();

    rerender(<View {...props({ update, settings: withSettings({ bothModeSharedSession: true, agentText: false }) })} />);
    expect(agent()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(agent());
    expect(update).toHaveBeenCalledWith({ agentText: true });
  });

  it('in face-to-face: live, whatever the shared-session choice says', () => {
    const update = vi.fn();
    render(<View {...props({ update, faceToFace: true, settings: withSettings({ bothModeSharedSession: false }) })} />);
    expect(agent()).toHaveAttribute('aria-checked', 'true');
    expect(agent()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(agent());
    expect(update).toHaveBeenCalledWith({ agentText: false });
    expect(control().getAttribute('title')).toBeNull();
  });

  it('outside Both: live, whatever the shared-session choice says', () => {
    for (const legs of [['speaker'], ['participant'], undefined] as const) {
      const update = vi.fn();
      const { unmount } = render(<View {...props({ update, legs, settings: withSettings({ bothModeSharedSession: false }) })} />);
      expect(agent(), String(legs)).toHaveAttribute('aria-checked', 'true');
      expect(agent(), String(legs)).toHaveAttribute('aria-disabled', 'false');
      fireEvent.click(agent());
      expect(update, String(legs)).toHaveBeenCalledWith({ agentText: false });
      expect(control().getAttribute('title'), String(legs)).toBeNull();
      unmount();
    }
  });

  it('in split Both: shows off, greyed and not changeable, says why in its help and its title, and keeps the stored value', () => {
    const update = vi.fn();
    render(<View {...props({ update, settings: withSettings({ bothModeSharedSession: false, agentText: true }) })} />);
    expect(agent()).toHaveAttribute('aria-checked', 'false');
    expect(agent()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(agent());
    expect(update).not.toHaveBeenCalled();
    expect(control().getAttribute('title')).toBe(SPLIT_BOTH);
    expect(tooltipContents).toContain(`${HELP}\n${SPLIT_BOTH}`);
  });

  it('is disabled while the other Soniox settings are, still showing the stored value', () => {
    const update = vi.fn();
    render(<View {...props({ update, disabled: true, settings: withSettings({ bothModeSharedSession: true, agentText: true }) })} />);
    expect(agent()).toHaveAttribute('aria-checked', 'true');
    expect(agent()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(agent());
    expect(update).not.toHaveBeenCalled();
    expect(control().getAttribute('title')).toBeNull();
  });
});
