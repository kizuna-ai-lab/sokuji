// "Session and audio": the mode once, the sentence, then the Line-up, Audio and Trial tabs (owner, 2026-12-08).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

const env = vi.hoisted(() => ({ locked: false, picker: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => true, isExtension: () => false, getEnvironment: () => 'electron',
}));
vi.mock('../../app/useRun', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/useRun')>()),
  useSessionLocked: () => env.locked,
}));
vi.mock('../../utils/supportsBaseSelect', () => ({ supportsBaseSelect: () => false }));
const props = vi.hoisted(() => ({} as Record<string, Record<string, unknown>>));
vi.mock('../providers/ProviderLanguages', () => ({
  ProviderLanguages: (p: Record<string, unknown>) => { props.languages = p; return <div id="languages-section" />; },
}));
vi.mock('../Settings/sections/SpeechSection', () => ({ SpeechSection: (p: Record<string, unknown>) => { props.turn = p; return <div id="turn-detection-section" />; } }));
vi.mock('./LocalVoices', () => ({ LocalVoices: () => <div id="local-voices-section" /> }));
vi.mock('../providers/ProviderOwnSettings', () => ({
  // Every anchor a provider's own options hold, so a target finds its element once its card is unfolded.
  ProviderEngine: ({ providerId }: { providerId?: string }) => (
    <div id="model-management-section" data-provider={providerId ?? ''}>
      <div id="model-asr-section" /><div id="model-translation-section" /><div id="model-tts-section" />
    </div>
  ),
  ProviderOwnSettings: ({ providerId }: { providerId?: string }) => (
    <div>
      <div id="system-instructions-section" /><div id="voice-settings-section" />
      {providerId === 'edge' && <div id="edge-voices-section" />}
    </div>
  ),
  ProviderTurnDetectionControls: () => <div id="turn-detection-tuning-section" />,
}));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED };
});
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: true, getToken: async () => null }) }));
vi.mock('./notesReadiness', () => ({ useNotesReadiness: () => ({ state: 'unknown' }) }));
vi.mock('../../lib/textModel/modelList', () => ({ textModelList: async () => ({ ok: true, ids: [] }) }));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: () => {} }) }));
vi.mock('../Settings/sections/AudioDeviceSection', () => ({
  default: (p: Record<string, unknown>) => { props.microphone = p; return <div id="microphone-section" data-tour="microphone-section" data-testid="microphone" />; },
}));
vi.mock('../Settings/sections/SpeechOutputSection', () => ({
  default: (p: Record<string, unknown>) => {
    props.speech = p;
    return (
      <div id="speech-section" data-tour="speech-section" data-testid="speech">
        <div id="speech-playback-section" /><div id="speech-other-hears-section" /><div id="speech-me-too-section" />
        <div id="speech-passthrough-section" /><div id="speech-i-hear-section" />
      </div>
    );
  },
}));
vi.mock('../Settings/sections/SystemAudioSection', () => ({
  default: (p: Record<string, unknown>) => {
    props.participant = p;
    return (
      <div id="participant-section" data-tour="participant-section" data-testid="participant">
        {env.picker && <div id="participant-source-section" />}
      </div>
    );
  },
}));

// The tab itself has tests of its own; here it is enough that it is the one shown, and what becomes of its try.
const abandon = vi.hoisted(() => vi.fn());
vi.mock('../Trial/TrialTab', () => ({ TrialTab: () => <div id="trial-section" /> }));
vi.mock('../../app/trial', () => ({ getAppTrial: () => ({ abandon }) }));

import { SettingsPage } from './SettingsPage';
import { occupiedBy } from '../../app/occupied.testing';
import type { Occupied } from '../../app/occupied';
import useSettingsStore from '../../stores/settingsStore';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useNativeModelStore } from '../../stores/nativeModelStore';

const local = { transcription: 'local_inference', translation: 'bing', speech: 'local_inference', summarisation: null };
const edge = { ...local, speech: 'edge' };
// A translation card that has options to unfold (Bing's has none).
const localTranslation = { ...local, translation: 'local_inference' };

// The ten Audio targets of the targets table (Task 5), and the Line-up ones; each names the element it highlights.
const audioTargets: Array<[string, string]> = [
  ['microphone', 'microphone-section'], ['speech', 'speech-section'], ['participant', 'participant-section'],
  ['system-audio', 'participant-section'], ['speech-other-hears', 'speech-other-hears-section'],
  ['speech-me-too', 'speech-me-too-section'], ['speech-passthrough', 'speech-passthrough-section'],
  ['speech-i-hear', 'speech-i-hear-section'], ['participant-source', 'participant-source-section'],
  ['speech-playback', 'speech-playback-section'],
];
const lineupTargets: Array<[string, string, typeof local?]> = [
  ['turn-detection', 'turn-detection-section'], ['turn-detection-tuning', 'turn-detection-tuning-section'],
  ['system-instructions', 'system-instructions-section', localTranslation], ['voice-settings', 'voice-settings-section'],
  ['model-management', 'model-management-section'], ['model-asr', 'model-asr-section'],
  ['model-translation', 'model-translation-section', localTranslation], ['model-tts', 'model-tts-section'],
  ['edge-voices', 'edge-voices-section', edge], ['local-voices', 'local-voices-section'],
  ['lineup', 'lineup-section'], ['provider-options', 'provider-options-section'],
  ['lineup-translation', 'lineup-translation-section'], ['lineup-speech', 'lineup-speech-section'],
  ['lineup-notes', 'lineup-notes-section'], ['lineup-transcription', 'lineup-transcription-section'],
  // The drawing's ways in to one stage: a card of its own here, where the stage has no part in a shared card.
  ['lineup-transcription-part', 'lineup-transcription-section'], ['lineup-translation-part', 'lineup-translation-section'],
  ['lineup-speech-part', 'lineup-speech-section'],
];

const tab = (name: string) => screen.getByRole('tab', { name });
const go = (target: string) => { act(() => { useSettingsStore.getState().navigateToSettings(target); }); };
const settle = () => act(() => { vi.advanceTimersByTime(200); });

beforeEach(() => {
  vi.useFakeTimers();
  env.locked = false; env.picker = true;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
  runsOn('local_inference');
  useProviderStore.setState({ entries: {}, readiness: {} });
  useLineUpStore.setState({ lineUp: local, stored: true, locked: false });
  useSettingsStore.setState({ settingsNavigationTarget: null, textOnly: false });
  useAudioStore.setState({ mode: 'speaker' });
  for (const k of Object.keys(props)) delete props[k];
  abandon.mockClear();
  occupiedBy(null);
});
afterEach(() => { cleanup(); occupiedBy(null); vi.useRealTimers(); });

const open = () => {
  render(<SettingsPage onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /^Session and audio/ }));
};

describe('the session and audio page', () => {
  it('shows the mode once, the sentence, then the Line-up tab', () => {
    open();
    const modes = screen.getAllByRole('group', { name: 'Translation mode' });
    expect(modes).toHaveLength(1);
    const sentence = document.getElementById('languages-section')!;
    const tabs = screen.getByRole('tablist');
    expect(modes[0].compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sentence.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tab('Line-up')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'false');
    // Only the active panel is mounted.
    expect(document.getElementById('lineup-section')).not.toBeNull();
    expect(screen.queryByTestId('microphone')).toBeNull();
    expect(tabs.compareDocumentPosition(document.getElementById('lineup-section')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('switches tabs by click and by arrow keys', () => {
    open();
    fireEvent.click(tab('Audio'));
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('microphone')).toBeTruthy();
    expect(document.getElementById('lineup-section')).toBeNull();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'session-tab-audio');
    fireEvent.click(tab('Line-up'));
    expect(tab('Line-up')).toHaveAttribute('aria-selected', 'true');
    tab('Line-up').focus();
    fireEvent.keyDown(tab('Line-up'), { key: 'ArrowRight' });
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(tab('Audio'));
    fireEvent.keyDown(tab('Audio'), { key: 'Home' });
    expect(tab('Line-up')).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tab('Line-up'), { key: 'End' });
    expect(tab('Trial')).toHaveAttribute('aria-selected', 'true');
  });

  it('the third tab opens by click, arrow keys and the trial target', () => {
    open();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Line-up', 'Audio', 'Trial']);
    fireEvent.click(tab('Trial'));
    expect(document.getElementById('trial-section')).not.toBeNull();
    fireEvent.click(tab('Audio'));
    fireEvent.keyDown(tab('Audio'), { key: 'ArrowRight' });
    expect(tab('Trial')).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(tab('Trial'));
    fireEvent.click(tab('Line-up'));
    go('trial');
    settle();
    expect(tab('Trial')).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById('trial-section')).toHaveClass('highlight');
  });

  describe('a try that runs', () => {
    const during = (what: Occupied) => occupiedBy(what);
    const leave = () => { fireEvent.click(screen.getByRole('button', { name: /^Appearance|^Display/ })); };
    // The question is asked a moment later, in a microtask.
    const later = () => act(async () => {});

    it('switching tabs keeps a try running and leaving the category stops it', async () => {
      open();
      during('trial');
      fireEvent.click(tab('Trial'));
      fireEvent.click(tab('Audio'));
      await later();
      expect(abandon).not.toHaveBeenCalled();
      leave();
      await later();
      expect(abandon).toHaveBeenCalledTimes(1);
    });

    it('closing the settings stops it', async () => {
      open();
      during('trial');
      cleanup();
      await later();
      expect(abandon).toHaveBeenCalledTimes(1);
    });

    it('a session goes on when the category is left', async () => {
      open();
      during('session');
      leave();
      await later();
      expect(abandon).not.toHaveBeenCalled();
    });

    it('a window that gets narrower than the two columns stops nothing', async () => {
      open();
      during('trial');
      act(() => {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
        window.dispatchEvent(new Event('resize'));
      });
      await later();
      expect(screen.getByTestId('settings-page')).toHaveClass('settings-page--narrow');
      expect(screen.getByRole('tablist')).toBeTruthy();
      expect(abandon).not.toHaveBeenCalled();
    });

    it('a category on screen that nobody picked, and the tab open in it, outlive a narrower window', async () => {
      render(<SettingsPage onClose={vi.fn()} />);
      during('trial');
      fireEvent.click(tab('Trial'));
      const body = document.getElementById('trial-section');
      act(() => {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
        window.dispatchEvent(new Event('resize'));
      });
      await later();
      expect(tab('Trial')).toHaveAttribute('aria-selected', 'true');
      expect(document.getElementById('trial-section')).toBe(body);
      expect(abandon).not.toHaveBeenCalled();
    });

    it('what is locked is said to be locked by the trial', () => {
      env.locked = true;
      during('trial');
      open();
      expect(screen.getByText('Mode is locked while a trial runs.')).toBeTruthy();
      expect(screen.getByRole('button', { name: /^Session and audio/ })).toHaveTextContent('Partly locked while a trial runs');
      expect(document.body.textContent).not.toMatch(/(during a|this) session/);
    });

    it('the line about what is locked names the trial, and the session while one runs', () => {
      env.locked = true;
      during('trial');
      open();
      expect(screen.getByText(/^A trial is running\./)).toBeTruthy();
      act(() => during('session'));
      expect(screen.getByText(/^A session is running\./)).toBeTruthy();
    });
  });

  it('names the tabs in Chinese 会话组成 and 音频', async () => {
    const { changeLanguageWithLoad } = await import('../../locales');
    await changeLanguageWithLoad('zh_CN');
    try {
      open2();
      expect(screen.getAllByRole('tab').slice(0, 2).map((t) => t.textContent)).toEqual(['会话组成', '音频']);
    } finally {
      await changeLanguageWithLoad('en');
    }
    function open2() {
      render(<SettingsPage onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /^会话与音频/ }));
    }
  });

  it.each(audioTargets)('navigating to %s shows the Audio tab and highlights its element', (target, id) => {
    render(<SettingsPage onClose={vi.fn()} />);
    go(target);
    settle();
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById(id)).toHaveClass('highlight');
  });

  it.each(lineupTargets)('navigating to %s shows the Line-up tab and highlights its element', (target, id, lineUp) => {
    if (lineUp) useLineUpStore.setState({ lineUp, stored: true });
    render(<SettingsPage onClose={vi.fn()} />);
    // Start from the Audio tab: the target must bring the Line-up tab back.
    go('microphone');
    settle();
    act(() => { vi.advanceTimersByTime(3100); });
    go(target);
    settle();
    expect(tab('Line-up')).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById(id)).toHaveClass('highlight');
  });

  // The launch reminder about the WASM/WebGPU engine leads to the line-up's notice (owner, 2026-12-09); with nothing
  // left to move there is no notice, and the transcription card is lit instead.
  it('navigating to the notice about the engine no longer updated highlights it, else the transcription card', () => {
    useNativeModelStore.setState({ bundleStatus: 'absent', catalog: {} });
    try {
      useLineUpStore.setState({ lineUp: edge, stored: true });
      const { unmount } = render(<SettingsPage onClose={vi.fn()} />);
      go('lineup-local-engine');
      settle();
      expect(tab('Line-up')).toHaveAttribute('aria-selected', 'true');
      expect(document.getElementById('lineup-local-engine-section')).toHaveClass('highlight');
      act(() => { vi.advanceTimersByTime(3100); });
      unmount();
      useLineUpStore.setState({ lineUp: { ...edge, transcription: 'local_native' }, stored: true });
      render(<SettingsPage onClose={vi.fn()} />);
      go('lineup-local-engine');
      settle();
      expect(document.getElementById('lineup-local-engine-section')).toBeNull();
      expect(document.getElementById('lineup-transcription-section')).toHaveClass('highlight');
    } finally {
      useNativeModelStore.setState({ bundleStatus: 'unknown' });
    }
  });

  it('the same target sent twice brings its tab both times, though the first is still pending', () => {
    render(<SettingsPage onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Session and audio/ }));
    go('microphone');
    settle();
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
    // The highlight of the first has not run out: the user goes back to the Line-up tab, then the same target is sent.
    fireEvent.click(tab('Line-up'));
    expect(tab('Line-up')).toHaveAttribute('aria-selected', 'true');
    go('microphone');
    settle();
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
  });

  it('a target on top keeps the tab the user chose', () => {
    open();
    fireEvent.click(tab('Audio'));
    go('languages');
    settle();
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById('languages-section')).toHaveClass('highlight');
  });

  it("the tour's microphone, monitor and participant steps find their anchors", () => {
    render(<SettingsPage onClose={vi.fn()} />);
    for (const [target, anchor] of [['microphone', 'microphone-section'], ['speech', 'speech-section'], ['participant', 'participant-section']]) {
      go(target);
      settle();
      expect(document.querySelector(`[data-tour="${anchor}"]`), target).not.toBeNull();
      act(() => { vi.advanceTimersByTime(3100); });
    }
  });

  describe('the source list is read again when the Audio tab is shown', () => {
    const reads = () => {
      const read = vi.fn(async () => {});
      useAudioStore.setState({ readParticipantSources: read } as never);
      return read;
    };

    it('reads once per switch to the Audio tab, not on every render', () => {
      const read = reads();
      open();
      expect(read).not.toHaveBeenCalled();
      fireEvent.click(tab('Audio'));
      expect(read).toHaveBeenCalledTimes(1);
      act(() => { useAudioStore.setState({ mode: 'both' }); });
      expect(read).toHaveBeenCalledTimes(1);
      fireEvent.click(tab('Line-up'));
      fireEvent.click(tab('Audio'));
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('reads once for a participant-source jump from the Line-up tab', () => {
      const read = reads();
      open();
      go('participant-source');
      settle();
      expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('reads for a participant-source jump that lands while the Audio tab is already shown', () => {
      const read = reads();
      open();
      fireEvent.click(tab('Audio'));
      go('participant-source');
      settle();
      expect(read).toHaveBeenCalledTimes(2);
    });
  });

  it("participant-source lands on the other side's section where there is no source picker", () => {
    env.picker = false;
    render(<SettingsPage onClose={vi.fn()} />);
    go('participant-source');
    settle();
    expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById('participant-section')).toHaveClass('highlight');
  });

  describe('the sentence\'s reasons', () => {
    const SYSTEM = { deviceId: 'default', label: 'Entire system' };
    const receive = () => props.languages.receive as { mine: { blocked: string | null; go?: { label: string; onGo(): void } }; onOpenAudio(side: string): void };
    beforeEach(() => {
      useAudioStore.setState({ mode: 'both', selectedParticipantSource: SYSTEM, participantCaptureWidened: false, participantSources: [SYSTEM] } as never);
    });

    it('with the whole system captured, the reason\'s button goes to the other side\'s source', () => {
      open();
      expect(receive().mine.blocked).toBeTruthy();
      expect(receive().mine.go?.label).toBe("Change the other side's audio");
      act(() => { receive().mine.go!.onGo(); });
      settle();
      expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
      expect(document.getElementById('participant-source-section')).toHaveClass('highlight');
    });

    it('other reasons keep "Audio settings" and today\'s target', () => {
      useAudioStore.setState({ selectedParticipantSource: { deviceId: 'app:pid:7', label: 'Zoom' } } as never);
      open();
      expect(receive().mine.go).toBeUndefined();
      act(() => { receive().onOpenAudio('mine'); });
      settle();
      expect(document.getElementById('speech-i-hear-section')).toHaveClass('highlight');
    });

    it('during a session the reason is "Fixed for this session" and has no source button', () => {
      env.locked = true;
      open();
      expect(receive().mine.blocked).toBe('Fixed for this session; stop it to change.');
      expect(receive().mine.go).toBeUndefined();
    });
  });

  it('lineup-translation lands on the shared Transcription and Translation card', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true });
    runsOn('soniox');
    render(<SettingsPage onClose={vi.fn()} />);
    go('lineup-translation');
    settle();
    const card = document.getElementById('lineup-transcription-section')!;
    expect(card.dataset.stages).toBe('transcription translation');
    expect(card).toHaveClass('highlight');
  });

  // Owner, 2026-12-09: the drawing's "Translate" in a merged box goes to the translation, not to the card's top.
  it.each(['transcription', 'translation'])("the drawing's %s lands on that stage's part of the shared card", (stage) => {
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true });
    runsOn('soniox');
    render(<SettingsPage onClose={vi.fn()} />);
    go(`lineup-${stage}-part`);
    settle();
    const card = document.getElementById('lineup-transcription-section')!;
    const part = document.getElementById(`lineup-${stage}-part-section`)!;
    expect(card.contains(part)).toBe(true);
    expect(part).toHaveClass('highlight');
    expect(card).not.toHaveClass('highlight');
  });

  it('says "Partly locked during a session" in the sidebar, locks the Line-up tab and the mode, and leaves the Audio tab as partly locked as before', () => {
    env.locked = true;
    open();
    expect(screen.getByRole('button', { name: /^Session and audio/ }).querySelector('small')?.textContent?.trim()).toBe('Partly locked during a session');
    expect(screen.getByRole('button', { name: 'Other' })).toBeDisabled();
    expect(props.languages).toMatchObject({ disabled: true });
    expect(props.turn).toMatchObject({ locked: true });
    expect(screen.getByRole('combobox', { name: 'Speech' })).toBeDisabled();
    fireEvent.click(tab('Audio'));
    // "Me" mode: the microphone stays changeable, the other side's audio is not in use.
    expect(props.microphone).toMatchObject({ isSessionActive: true, isLocked: false });
    expect(props.speech).toMatchObject({ isSessionActive: true });
    expect(props.participant).toMatchObject({ isSessionActive: true, isLocked: true });
  });
});
