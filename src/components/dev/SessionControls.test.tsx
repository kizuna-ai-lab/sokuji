import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { createStore } from 'zustand/vanilla';
import type { AppAudio } from '../../lib/audio/appAudio';
import type { Playback } from '../../lib/audio/playback';
import { ConversationSet } from '../../lib/session/conversationSet';
import type { Runner } from '../../lib/session/runner';
import type { RunState } from '../../lib/session/types';
import { useRoutingStore } from '../../stores/routingStore';
import { createGapCounter, GAP_MIN_SAMPLES } from './gapCounter';

const reportErrorSpy = vi.hoisted(() => vi.fn());
vi.mock('../../lib/diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/diagnostics/report')>();
  return { ...actual, reportError: reportErrorSpy };
});

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_key: string, def: unknown) => def,
      setSetting: async () => ({ success: true }),
    }),
  },
}));

import { SessionControls } from './SessionControls';

/** The page's Start, which asks the app's session and not the runner. */
const start = vi.fn();

function fakeRunner(initial: RunState = { phase: 'idle' }) {
  const state = createStore<RunState>(() => initial);
  const runner: Runner = {
    state,
    conversation: new ConversationSet(),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    settled: vi.fn(async () => {}),
    abandon: vi.fn(),
    press: vi.fn(),
    release: vi.fn(),
    speakerAudioInUse: vi.fn(() => false),
    sendText: vi.fn(),
    clear: vi.fn(),
  };
  return { runner, state };
}

describe('SessionControls', () => {
  it('starts from idle and stops while running', () => {
    const { runner, state } = fakeRunner();
    render(<SessionControls runner={runner} start={start} turnMode="auto" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(runner.start).not.toHaveBeenCalled();
    act(() => { state.setState({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } }, true); });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(runner.stop).toHaveBeenCalled();
  });

  it('holds a turn with the pointer, releasing on up, leave and cancel', () => {
    const { runner } = fakeRunner({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } });
    render(<SessionControls runner={runner} start={start} turnMode="push-to-talk" />);
    const hold = screen.getByRole('button', { name: 'Hold to talk' });
    fireEvent.pointerDown(hold);
    fireEvent.pointerUp(hold);
    fireEvent.pointerDown(hold);
    fireEvent.pointerLeave(hold);
    fireEvent.pointerDown(hold);
    fireEvent.pointerCancel(hold);
    expect(runner.press).toHaveBeenCalledTimes(3);
    expect(runner.release).toHaveBeenCalledTimes(3);
  });

  it('offers no hold button under automatic turns', () => {
    const { runner } = fakeRunner({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } });
    render(<SessionControls runner={runner} start={start} turnMode="auto" />);
    expect(screen.queryByRole('button', { name: 'Hold to talk' })).toBeNull();
  });

  it('sends typed text and clears', () => {
    const { runner } = fakeRunner({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } });
    render(<SessionControls runner={runner} start={start} turnMode="auto" />);
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(runner.sendText).toHaveBeenCalledWith('hello');
    expect(runner.clear).toHaveBeenCalled();
  });

  it('shows why the last run ended', () => {
    const { runner } = fakeRunner({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'not_ready', message: 'model not downloaded' } } });
    render(<SessionControls runner={runner} start={start} turnMode="auto" />);
    expect(screen.getByText(/model not downloaded/)).toBeInTheDocument();
  });
});

function fakeAudio(): AppAudio & { playback: Playback } {
  const queue = { position: () => null, pending: 0, subscribe: () => () => {} };
  const playback = {
    queues: { speaker: queue, participant: queue, replay: queue },
    audio: vi.fn(), held: vi.fn(), clear: vi.fn(), live: vi.fn(),
    replay: vi.fn(), stopReplay: vi.fn(),
    preview: vi.fn(async () => {}), stopPreview: vi.fn(),
    passthrough: vi.fn(),
    ttsTap: { read: () => new Float32Array(0) },
    meter: () => null,
    dispose: vi.fn(async () => {}),
  } as unknown as Playback;
  return { playback, testTone: vi.fn(async () => {}), earPreview: vi.fn(async () => {}) };
}

describe('SessionControls — playback', () => {
  it('plays the test tone', () => {
    const { runner } = fakeRunner();
    const audio = fakeAudio();
    render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test tone' }));
    expect(audio.testTone).toHaveBeenCalled();
  });

  it('reports when the test tone does not play, instead of an unhandled rejection', async () => {
    reportErrorSpy.mockClear();
    const { runner } = fakeRunner();
    const audio = fakeAudio();
    audio.testTone = vi.fn(async () => { throw new Error('rate out of range'); });
    render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Test tone' }));
      await Promise.resolve();
    });
    expect(reportErrorSpy).toHaveBeenCalledWith(
      'SessionControls',
      'The test tone did not play: rate out of range',
      expect.objectContaining({ cause: expect.any(Error) }),
    );
  });

  it('switches whether the meeting hears the translation', () => {
    useRoutingStore.setState({ meeting: true });
    const { runner } = fakeRunner();
    render(<SessionControls runner={runner} start={start} turnMode="auto" audio={fakeAudio()} />);
    fireEvent.click(screen.getByLabelText('Meeting hears the translation'));
    expect(useRoutingStore.getState().meeting).toBe(false);
  });

  it('shows the clips it heard and the loudest sample the tap heard', () => {
    vi.useFakeTimers();
    try {
      const { runner } = fakeRunner();
      const audio = fakeAudio();
      const playing = { position: () => ({ key: 'speaker:2:0', t: 10 }), pending: 1, subscribe: () => () => {} };
      Object.assign(audio.playback.queues, { speaker: playing });
      Object.assign(audio.playback, { ttsTap: { read: () => Float32Array.of(0.25, -0.5) } });
      render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} />);
      act(() => { vi.advanceTimersByTime(100); });
      expect(document.querySelector('[data-probe="playback"]')?.textContent).toBe('heard: speaker:2:0 · tap peak: 0.500 · bus peak: 0.000 · gaps: 0 (0 ms) at -');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a nonzero gap count and its timing, from the real gap counter (not a mock of its output)', () => {
    vi.useFakeTimers();
    try {
      const { runner } = fakeRunner();
      const audio = fakeAudio();
      // A run of GAP_MIN_SAMPLES silent samples between two runs of speech: the
      // same shape gapCounter.test.ts proves is exactly one gap, gapMs 0.5, at 0.1.
      const samples = new Float32Array(2400 + GAP_MIN_SAMPLES + 100);
      samples.fill(0.3, 0, 2400);
      samples.fill(0.3, 2400 + GAP_MIN_SAMPLES);
      Object.assign(audio.playback, { ttsTap: { read: () => samples } });
      // The reference counter is the same real, unmocked createGapCounter the
      // component uses internally, fed the exact same samples: this asserts
      // against its real output, not a hand-picked or mocked GapCount.
      const reference = createGapCounter();
      reference.push(samples);
      const expected = reference.read();
      render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} />);
      act(() => { vi.advanceTimersByTime(100); });
      expect(expected.gaps).toBe(1);
      expect(document.querySelector('[data-probe="playback"]')?.textContent).toBe(
        `heard: - · tap peak: 0.300 · bus peak: 0.000 · gaps: ${expected.gaps} (${Math.round(expected.gapMs)} ms) at ${expected.at.map((s) => s.toFixed(1)).join(',') || '-'}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the peak the me-outlet bus meter reads', () => {
    vi.useFakeTimers();
    try {
      const { runner } = fakeRunner();
      const audio = fakeAudio();
      Object.assign(audio.playback, { meter: (bus: string) => (bus === 'me' ? { read: () => Float32Array.of(0.1, 0.4) } : null) });
      render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} />);
      act(() => { vi.advanceTimersByTime(100); });
      expect(document.querySelector('[data-probe="playback"]')?.textContent).toBe('heard: - · tap peak: 0.000 · bus peak: 0.400 · gaps: 0 (0 ms) at -');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the bus peak once the bus goes quiet on a later tick', () => {
    vi.useFakeTimers();
    try {
      const { runner } = fakeRunner();
      const audio = fakeAudio();
      let busLevel = Float32Array.of(0.6);
      Object.assign(audio.playback, { meter: (bus: string) => (bus === 'me' ? { read: () => busLevel } : null) });
      render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} />);
      act(() => { vi.advanceTimersByTime(100); });
      // The bus has gone quiet: the analyser now reads zeros, as it does once
      // the clip has ended and the graph is resting.
      busLevel = new Float32Array(1);
      act(() => { vi.advanceTimersByTime(100); });
      expect(document.querySelector('[data-probe="playback"]')?.textContent).toBe('heard: - · tap peak: 0.000 · bus peak: 0.600 · gaps: 0 (0 ms) at -');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows what the capture delivered, when it is watched', () => {
    vi.useFakeTimers();
    try {
      const { runner } = fakeRunner();
      render(<SessionControls runner={runner} start={start} turnMode="auto" audio={fakeAudio()} capture={() => ({ chunks: 3, peak: 0.25 })} />);
      act(() => { vi.advanceTimersByTime(100); });
      expect(document.querySelector('[data-probe="playback"]')?.textContent).toBe('heard: - · tap peak: 0.000 · bus peak: 0.000 · gaps: 0 (0 ms) at - · captured: 3 · mic peak: 0.250');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps what it heard when the capture reader is a new function on the next render', () => {
    vi.useFakeTimers();
    try {
      const { runner } = fakeRunner();
      const audio = fakeAudio();
      const playing = { position: () => ({ key: 'speaker:2:0', t: 10 }), pending: 1, subscribe: () => () => {} };
      Object.assign(audio.playback.queues, { speaker: playing });
      const { rerender } = render(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} capture={() => ({ chunks: 1, peak: 0.1 })} />);
      act(() => { vi.advanceTimersByTime(100); });
      Object.assign(audio.playback.queues, { speaker: { position: () => null, pending: 0, subscribe: () => () => {} } });
      rerender(<SessionControls runner={runner} start={start} turnMode="auto" audio={audio} capture={() => ({ chunks: 2, peak: 0.1 })} />);
      act(() => { vi.advanceTimersByTime(100); });
      expect(document.querySelector('[data-probe="playback"]')?.textContent).toBe('heard: speaker:2:0 · tap peak: 0.000 · bus peak: 0.000 · gaps: 0 (0 ms) at - · captured: 2 · mic peak: 0.100');
    } finally {
      vi.useRealTimers();
    }
  });
});
