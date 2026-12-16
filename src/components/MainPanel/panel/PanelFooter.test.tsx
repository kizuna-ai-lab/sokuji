import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { PanelFooter, type PanelFooterProps } from './PanelFooter';
import { languageLabel } from '../../../lib/language/label';
import type { EarsLegendEntry } from '../useFaceToFace';
import type { RunState } from '../../../lib/session/types';
import type { ScreenContextChipProps } from './ScreenContextChip';

// react-i18next: return the key itself, so every assertion below is against
// the real key the component asks for, whether or not the markup happens to
// pass a default value too.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(() => {
  cleanup();
});

const SITES = ['basic', 'advanced'] as const;

const idleRun: RunState = { phase: 'idle' };

const baseProps = (site: 'basic' | 'advanced', over: Partial<PanelFooterProps> = {}): PanelFooterProps => ({
  site,
  run: idleRun,
  mode: 'speaker',
  missingDevice: null,
  canStart: true,
  holdToTalk: false,
  held: false,
  micMuted: false,
  pair: null,
  duration: null,
  onStart: vi.fn(),
  onStop: vi.fn(),
  onPress: vi.fn(),
  onRelease: vi.fn(),
  onModeSegment: vi.fn(),
  onLanguages: vi.fn(),
  ...over,
});

const actionButton = (container: HTMLElement) =>
  container.querySelector('[data-tour="main-action"]') as HTMLButtonElement;

describe('PanelFooter — tour anchor', () => {
  it.each(SITES)('%s: exactly one [data-tour="main-action"]', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site)} />);
    expect(container.querySelectorAll('[data-tour="main-action"]').length).toBe(1);
  });
});

describe('PanelFooter — idle / start gate', () => {
  it.each(SITES)('%s: idle shows Start and calls onStart', (site) => {
    const onStart = vi.fn();
    const { container } = render(<PanelFooter {...baseProps(site, { onStart })} />);
    const btn = actionButton(container);
    const label = site === 'basic' ? 'simplePanel.start' : 'mainPanel.startSession';
    expect(btn.textContent).toContain(label);
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it.each(SITES)('%s: canStart false disables Start and says nothing on the button — the status line says why', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { canStart: false })} />);
    const button = container.querySelector('[data-tour="main-action"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBeNull();
    expect(container.querySelector('.tooltip')).toBeNull();
  });
});

describe('PanelFooter — starting', () => {
  it.each(SITES)('%s: loading 1/3 shows a spinner and the progress label, stays enabled, cancels via onStop', (site) => {
    const onStop = vi.fn();
    const run: RunState = {
      phase: 'starting',
      participantSpeech: false,
      step: 'opening',
      loading: { leg: 'speaker', stage: 'asr', done: 1, total: 3 },
    };
    const { container } = render(<PanelFooter {...baseProps(site, { run, onStop })} />);
    const btn = actionButton(container);
    const spinnerClass = site === 'basic' ? '.spinning' : '.spinner';
    expect(btn.querySelector(spinnerClass)).toBeTruthy();
    const label = site === 'basic' ? 'simplePanel.initProgress' : 'mainPanel.initProgress';
    expect(btn.textContent).toContain(label);
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute('title')).toBe('mainPanel.clickToCancel');
  });

  it.each(SITES)('%s: waiting for the previous session keeps the label short and says why in the hover text', (site) => {
    const run: RunState = { phase: 'starting', participantSpeech: false, step: 'waiting' };
    const { container } = render(<PanelFooter {...baseProps(site, { run })} />);
    const btn = actionButton(container);
    const label = site === 'basic' ? 'simplePanel.waitingForPreviousSession' : 'mainPanel.waitingForPreviousSession';
    expect(btn.textContent).toContain(label);
    expect(btn.getAttribute('title')).toBe('mainPanel.waitingForPreviousSessionTitle');
  });
});

describe('PanelFooter — running / stopping', () => {
  it.each(SITES)('%s: running shows the Stop variant, calls onStop, active dot, duration', (site) => {
    const onStop = vi.fn();
    const run: RunState = { phase: 'running', participantSpeech: false, since: 0, legs: {} };
    const { container } = render(<PanelFooter {...baseProps(site, { run, onStop, duration: '00:05' })} />);
    const btn = actionButton(container);
    if (site === 'basic') {
      expect(btn.className).toContain('main-action-btn stop');
      expect(btn.textContent).toContain('simplePanel.stop');
    } else {
      expect(btn.className).toContain('session-button active');
      expect(btn.textContent).toContain('mainPanel.endSession');
    }
    fireEvent.click(btn);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.status-dot.active')).toBeTruthy();
    expect(container.querySelector('.session-duration')?.textContent).toBe('00:05');
  });

  it.each(SITES)('%s: stopping shows the same Stop variant, disabled, no active dot, no duration', (site) => {
    const run: RunState = { phase: 'stopping', participantSpeech: false };
    const { container } = render(<PanelFooter {...baseProps(site, { run, duration: '00:05' })} />);
    const btn = actionButton(container);
    if (site === 'basic') {
      expect(btn.className).toContain('main-action-btn stop');
    } else {
      expect(btn.className).toContain('session-button active');
    }
    expect(btn).toBeDisabled();
    expect(container.querySelector('.status-dot.active')).toBeNull();
    expect(container.querySelector('.session-duration')).toBeNull();
  });
});

describe('PanelFooter — reconnecting', () => {
  it.each(SITES)('%s: a reconnecting leg marks the dot; no label in the footer', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { run: { phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'reconnecting' } } })} />);
    expect(container.querySelector('.status-dot.reconnecting')).not.toBeNull();
    expect(container.querySelector('.reconnecting-label')).toBeNull();
  });
});

describe('PanelFooter — hold to talk', () => {
  it.each(SITES)('%s: holdToTalk shows the hold button, press/release call onPress/onRelease, held shows Release', (site) => {
    const onPress = vi.fn();
    const onRelease = vi.fn();
    const holdClass = site === 'basic' ? 'push-to-talk-btn' : 'push-to-talk-button';
    const { container, rerender } = render(
      <PanelFooter {...baseProps(site, { holdToTalk: true, onPress, onRelease })} />,
    );
    const btn = container.querySelector(`.${holdClass}`) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    fireEvent.mouseDown(btn);
    expect(onPress).toHaveBeenCalledTimes(1);
    fireEvent.mouseUp(btn);
    expect(onRelease).toHaveBeenCalledTimes(1);

    rerender(<PanelFooter {...baseProps(site, { holdToTalk: true, held: true, onPress, onRelease })} />);
    const heldLabel = site === 'basic' ? 'simplePanel.release' : 'mainPanel.release';
    expect(container.querySelector(`.${holdClass}`)?.textContent).toContain(heldLabel);
  });

  it('advanced: micMuted disables the hold button and shows inputDeviceOff', () => {
    const { container } = render(
      <PanelFooter {...baseProps('advanced', { holdToTalk: true, micMuted: true })} />,
    );
    const btn = container.querySelector('.push-to-talk-button') as HTMLButtonElement;
    expect(btn).toBeDisabled();
    expect(btn.textContent).toContain('mainPanel.inputDeviceOff');
  });
});

describe('PanelFooter — mode picker', () => {
  it.each(SITES)('%s: missingDevice warns the speaker segment', (site) => {
    render(<PanelFooter {...baseProps(site, { missingDevice: 'speaker' })} />);
    const speakerSegment = screen.getByRole('button', { name: 'modePicker.modeYou' });
    expect(speakerSegment.className).toContain('mode-picker__segment--warn');
  });

  it.each(SITES)('%s: a run that is not idle locks the picker', (site) => {
    const run: RunState = { phase: 'starting', participantSpeech: false, step: 'checking' };
    const { container } = render(<PanelFooter {...baseProps(site, { run })} />);
    expect(container.querySelector('.mode-picker')?.className).toContain('mode-picker--locked');
  });
});

describe('PanelFooter — language pair', () => {
  it.each(SITES)('%s: reads the pair by name and calls onLanguages', (site) => {
    const onLanguages = vi.fn();
    const { container } = render(
      <PanelFooter {...baseProps(site, { pair: { source: 'ja', target: 'en' }, onLanguages })} />,
    );
    const el = container.querySelector('.language-pair') as HTMLElement;
    expect([...el.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual([languageLabel('ja', 'en'), languageLabel('en', 'en')]);
    fireEvent.click(el);
    expect(onLanguages).toHaveBeenCalledTimes(1);
  });

  // Owner, 2026-11-18: the languages stay where they are (mine first, as the pair is chosen); the arrow says which way
  // the session translates. "Other" translates the other side into mine; "Both" and face to face, each way.
  it.each(SITES)('%s: points the arrow the way the mode translates, mine always first', (site) => {
    const ja = languageLabel('ja', 'en');
    const zh = languageLabel('zh', 'en');
    const shown = (over: Partial<PanelFooterProps>) => {
      const { container } = render(<PanelFooter {...baseProps(site, { pair: { source: 'ja', target: 'zh' }, ...over })} />);
      const el = container.querySelector('.language-pair') as HTMLElement;
      const icon = [...(el.querySelector('svg.language-pair-text__arrow')?.classList ?? [])].find((c) => c.startsWith('lucide-'));
      const result = { names: [...el.querySelectorAll('bdi')].map((b) => b.textContent), icon, said: el.querySelector('svg')?.getAttribute('aria-label') };
      cleanup();
      return result;
    };
    expect(shown({ mode: 'speaker' })).toEqual({ names: [ja, zh], icon: 'lucide-arrow-right', said: 'common.translatedInto' });
    expect(shown({ mode: 'participant' })).toEqual({ names: [ja, zh], icon: 'lucide-arrow-left', said: 'common.translatedFrom' });
    expect(shown({ mode: 'both' })).toEqual({ names: [ja, zh], icon: 'lucide-arrow-right-left', said: 'common.translatedBothWays' });
    expect(shown({ mode: 'both', faceToFace: true })).toEqual({ names: [ja, zh], icon: 'lucide-arrow-right-left', said: 'common.translatedBothWays' });
  });

  // Owner, 2026-11-19: the arrow is drawn (LanguagePairText), not taken from a font that lacks it; mine stays first in a
  // right-to-left script (review, 2026-11-18).
  it.each(SITES)('%s: draws the arrow between the names, laid out left to right', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { pair: { source: 'ja', target: 'zh' }, mode: 'participant' })} />);
    const pair = container.querySelector('.language-pair .language-pair-text') as HTMLElement;
    expect(pair).toHaveAttribute('dir', 'ltr');
    expect([...pair.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual([languageLabel('ja', 'en'), languageLabel('zh', 'en')]);
  });

  // Review: the two languages of a bidirectional pair are named with the drawn arrow too, not the font's ⇄.
  it.each(SITES)('%s: a bidirectional pair (source === target) is named once, its two languages each way', (site) => {
    const { container } = render(
      <PanelFooter {...baseProps(site, { pair: { source: 'zh+en', target: 'zh+en' } })} />,
    );
    const el = container.querySelector('.language-pair') as HTMLElement;
    expect([...el.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual([languageLabel('zh', 'en'), languageLabel('en', 'en')]);
    expect(el.querySelector('svg')).toHaveClass('lucide-arrow-right-left');
    expect(el.querySelector('svg')).toHaveAttribute('aria-label', 'common.translatedBothWays');
    expect(el.textContent).not.toMatch(/⇄/);
  });

  it("advanced: a bidirectional pair's title says it is translated both ways, whatever the mode", () => {
    const { container } = render(
      <PanelFooter {...baseProps('advanced', { pair: { source: 'zh+en', target: 'zh+en' }, mode: 'speaker' })} />,
    );
    const title = container.querySelector('.language-pair')?.getAttribute('title') ?? '';
    expect(title).toContain(`${languageLabel('zh', 'en')} common.translatedBothWays ${languageLabel('en', 'en')}`);
  });

  it.each(SITES)('%s: one language on both ends is named once, without an arrow', (site) => {
    const { container } = render(
      <PanelFooter {...baseProps(site, { pair: { source: 'en', target: 'en' } })} />,
    );
    const el = container.querySelector('.language-pair') as HTMLElement;
    expect(el.textContent).toBe(languageLabel('en', 'en'));
    expect(el.querySelector('svg')).toBeNull();
  });
});

describe('PanelFooter — test tone', () => {
  it('advanced: testTone toggles and shows stopDebug while playing', () => {
    const toggle = vi.fn();
    const { container } = render(
      <PanelFooter {...baseProps('advanced', { testTone: { playing: true, toggle } })} />,
    );
    const btn = container.querySelector('.debug-button') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain('mainPanel.stopDebug');
    fireEvent.click(btn);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('basic never shows the debug button, even with testTone set', () => {
    const { container } = render(
      <PanelFooter {...baseProps('basic', { testTone: { playing: true, toggle: vi.fn() } })} />,
    );
    expect(container.querySelector('.debug-button')).toBeNull();
  });
});

describe("PanelFooter — the lease's countdown", () => {
  it.each(SITES)('%s: shows the countdown beside the duration while a leased run runs', (site) => {
    const run: RunState = {
      phase: 'running',
      participantSpeech: false,
      since: 0,
      legs: { speaker: 'live' },
      budget: { totalMs: 60_000, endsAt: Date.now() + 30_000 },
    };
    const { container } = render(<PanelFooter {...baseProps(site, { run, duration: '00:30' })} />);
    const metadata = container.querySelector('.footer-metadata');
    expect(metadata?.querySelectorAll('.session-remaining-time').length).toBe(1);
  });

  it.each(SITES)('%s: none without a budget, or while idle', (site) => {
    const runWithoutBudget: RunState = { phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } };
    const { container } = render(<PanelFooter {...baseProps(site, { run: runWithoutBudget, duration: '00:30' })} />);
    expect(container.querySelector('.session-remaining-time')).toBeNull();

    cleanup();
    const { container: idleContainer } = render(<PanelFooter {...baseProps(site, { run: idleRun })} />);
    expect(idleContainer.querySelector('.session-remaining-time')).toBeNull();
  });
});

describe('PanelFooter — waveforms', () => {
  it('advanced renders waveforms.input and .output; basic renders neither', () => {
    const waveforms = {
      input: <div data-testid="wf-input" />,
      output: <div data-testid="wf-output" />,
    };
    const { container } = render(<PanelFooter {...baseProps('advanced', { waveforms })} />);
    expect(container.querySelector('[data-testid="wf-input"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="wf-output"]')).toBeTruthy();

    cleanup();
    const { container: basicContainer } = render(<PanelFooter {...baseProps('basic', { waveforms })} />);
    expect(basicContainer.querySelector('[data-testid="wf-input"]')).toBeNull();
    expect(basicContainer.querySelector('[data-testid="wf-output"]')).toBeNull();
  });
});

describe('PanelFooter — the ears legend', () => {
  it.each(SITES)('%s: names each ear and its listener in face-to-face, and nothing otherwise', (site) => {
    const { container, rerender } = render(<PanelFooter {...baseProps(site, { mode: 'both', ears: [{ who: 'me', lang: 'ja', ear: 'left', device: 'AirPods Pro' }, { who: 'other', lang: 'en', ear: 'right', device: 'AirPods Pro' }] })} />);
    const legend = container.querySelector('.ears-legend');
    expect(legend?.textContent).toContain('faceToFace.legendMe');
    expect(legend?.textContent).toContain('faceToFace.legendOther');
    expect(legend?.querySelector('.ears-legend__ear--me b')?.getAttribute('aria-hidden')).toBe('true');
    rerender(<PanelFooter {...baseProps(site, { mode: 'both', ears: null })} />);
    expect(container.querySelector('.ears-legend')).toBeNull();
  });

  // Kizuna Soniox today: the participant's leg is silent, so my ear plays nothing.
  it.each(SITES)('%s: leaves out an ear nothing plays in', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears: [{ who: 'other', lang: 'en', ear: 'right', device: 'AirPods Pro' }] })} />);
    const ears = [...container.querySelectorAll('.ears-legend .ears-legend__ear')];
    expect(ears).toHaveLength(1);
    expect(ears[0].classList.contains('ears-legend__ear--other')).toBe(true);
    expect(ears[0].querySelector('.ears-legend__ear-name')?.textContent).toBe('faceToFace.rightEar');
    expect(container.querySelector('.ears-legend')?.textContent).not.toContain('faceToFace.legendMe');
  });

  it.each(SITES)('%s: is a strip of its own directly above the control footer, never inside it', (site) => {
    const { container, rerender } = render(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears: [{ who: 'me', lang: 'ja', ear: 'left', device: 'AirPods Pro' }, { who: 'other', lang: 'en', ear: 'right', device: 'AirPods Pro' }] })} />);
    const strip = container.querySelector('.ears-legend');
    expect(strip).not.toBeNull();
    expect(strip!.closest('.control-footer')).toBeNull();
    expect(strip!.nextElementSibling?.matches(`.control-footer.${site}`)).toBe(true);
    rerender(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears: null })} />);
    expect(container.querySelector('.ears-legend')).toBeNull();
    expect(container.firstElementChild?.matches(`.control-footer.${site}`)).toBe(true);
  });

  it.each(SITES)('%s: names the headphones of each entry, and nothing when none is known', (site) => {
    const ears: EarsLegendEntry[] = [{ who: 'me', lang: 'ja', ear: 'left', device: 'AirPods Pro' }, { who: 'other', lang: 'en', ear: 'right', device: 'AirPods Pro' }];
    const { container, rerender } = render(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears })} />);
    const devices = [...container.querySelectorAll('.ears-legend__ear .ears-legend__device')];
    expect(devices.map((d) => d.textContent)).toEqual(['AirPods Pro', 'AirPods Pro']);
    rerender(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears: ears.map((e) => ({ ...e, device: null })) })} />);
    expect(container.querySelector('.ears-legend__device')).toBeNull();
  });

  it.each(SITES)('%s: a centred entry has no ring letter and no ear name', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears: [{ who: 'me', lang: 'ja', device: null }] })} />);
    expect(container.querySelector('.ears-legend__ear')).not.toBeNull();
    expect(container.querySelector('.ears-legend b')).toBeNull();
    expect(container.querySelector('.ears-legend__ear-name')).toBeNull();
  });

  it.each(SITES)('%s: the tag follows the legend', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { mode: 'both', faceToFace: true, ears: null })} />);
    expect(container.querySelector('.mode-picker__tag')).not.toBeNull();
  });
});

describe('PanelFooter — the screen context chip', () => {
  const chip: ScreenContextChipProps = {
    name: 'Slides', kind: 'window', status: 'live', sentCount: 1, lastSentAt: 0, now: 0, thumbnail: null, iconOnly: false, onChooseAgain: vi.fn(),
  };
  const waveforms = { input: <div data-testid="wf-input" />, output: <div data-testid="wf-output" /> };

  it.each(SITES)('%s: renders the chip from screenContext, icon-only in basic, after the mode picker or the input strips', (site) => {
    const { container } = render(<PanelFooter {...baseProps(site, { screenContext: chip, waveforms })} />);
    const el = container.querySelector('.control-footer .screen-context-chip') as HTMLElement;
    expect(el).not.toBeNull();
    // The name only where there is room for it; the label names it everywhere.
    expect(el.textContent?.includes('Slides')).toBe(site === 'advanced');
    expect(el.classList.contains('screen-context-chip--icon-only')).toBe(site === 'basic');
    const before = site === 'basic' ? container.querySelector('.mode-picker') : container.querySelector('[data-testid="wf-input"]');
    expect(before?.nextElementSibling).toBe(el);
  });

  it.each(SITES)('%s: nothing without the prop, or with null', (site) => {
    const { container, rerender } = render(<PanelFooter {...baseProps(site)} />);
    expect(container.querySelector('.screen-context-chip')).toBeNull();
    rerender(<PanelFooter {...baseProps(site, { screenContext: null })} />);
    expect(container.querySelector('.screen-context-chip')).toBeNull();
  });

  it.each(SITES)('%s: while the chosen area is checked before the start, Start shows its spinner and is off', (site) => {
    const onStart = vi.fn();
    const { container } = render(<PanelFooter {...baseProps(site, { preparing: true, onStart })} />);
    const btn = actionButton(container);
    expect(btn.querySelector(site === 'basic' ? '.spinning' : '.spinner')).toBeTruthy();
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toBeNull();
    fireEvent.click(btn);
    expect(onStart).not.toHaveBeenCalled();
  });
});
