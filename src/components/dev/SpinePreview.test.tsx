import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../lib/auth/hooks', () => ({
  useAuth: () => ({ isSignedIn: false, getToken: async () => null }),
}));
vi.mock('../../lib/analytics', () => ({
  useAnalytics: () => ({ trackEvent: vi.fn() }),
}));
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_key: string, def: unknown) => def,
      setSetting: async () => ({ success: true }),
    }),
  },
}));
// Fix round 1: the load effect also calls `refreshDevices()` (as `Home.tsx`
// does), which reaches this. A stub with no devices keeps that call harmless
// and deterministic — no real device enumeration.
vi.mock('../../lib/audio/devices', () => ({
  listAudioDevices: async () => ({ inputs: [], outputs: [] }),
  listSystemAudioSources: async () => [],
}));
vi.mock('../../lib/audio/appCapture', () => ({
  createAppCapture: () => ({
    openSource: async () => { throw new Error('no capture in tests'); },
    echo: { attach: () => () => {}, onNotice: () => {}, setDiagnostics: () => {} },
    levels: {
      speaker: { push() {}, read: () => new Float32Array(32), reset() {} },
      participant: { push() {}, read: () => new Float32Array(32), reset() {} },
    },
  }),
}));
// The page's runner is the real one; this only watches its `start()` — the
// post-start signal `&punctuation=1`'s test needs.
const runnerStart = vi.hoisted(() => vi.fn());
vi.mock('../../lib/session/runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/session/runner')>();
  return {
    ...actual,
    createRunner: (deps: Parameters<typeof actual.createRunner>[0]) => {
      const runner = actual.createRunner(deps);
      return { ...runner, start: (method?: Parameters<typeof runner.start>[0]) => { runnerStart(); return runner.start(method); } };
    },
  };
});
vi.mock('../../lib/audio/appAudio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/audio/appAudio')>()),
  getAppAudio: async () => {
    const queue = { position: () => null, pending: 0, subscribe: () => () => {} };
    return {
      playback: {
        queues: { speaker: queue, participant: queue, replay: queue },
        audio: () => {}, held: () => {}, clear: () => {}, live: () => {},
        replay: () => {}, stopReplay: () => {}, preview: async () => {}, stopPreview: () => {},
        passthrough: () => {}, onVoiceIdle: () => () => {}, ttsTap: { read: () => new Float32Array(0) }, dispose: async () => {},
        meter: () => null,
      },
      testTone: async () => {},
    };
  },
}));

import { SpinePreview } from './SpinePreview';
import { getAppSession } from '../../app/session';
import useAudioStore from '../../stores/audioStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useSegmentationStore } from '../../stores/segmentationStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';

describe('SpinePreview', () => {
  // `&panel=1` draws the main panel's full footer, whose strips paint one frame on mount; no canvas is real here.
  let getContext: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
  afterEach(() => { getContext.mockRestore(); });

  // The preview's conversation draws the resolved colours, so it carries
  // their tone as MainPanel's does (spec 2026-10-22 §3).
  it('the conversation carries the tone of the background it draws', async () => {
    const { container } = render(<SpinePreview />);
    await waitFor(() => expect(container.querySelector('.conversation-display')?.getAttribute('data-tone')).toBe('dark'));
  });

  it('shows the providers this build offers, starting with the fake', async () => {
    render(<SpinePreview />);
    expect(await screen.findByLabelText('Script')).toBeInTheDocument();
  });

  // Task 12: `&signedin=1` hands the session a signed-in stand-in with no
  // network, so a managed provider (the leased fake) can start in the
  // preview without a real sign-in.
  it('&signedin=1 hands the session a signed-in stand-in', async () => {
    const before = window.location.href;
    const spy = vi.spyOn(getAppSession(), 'setBridges');
    window.history.replaceState(null, '', '/?preview=spine&signedin=1');
    try {
      render(<SpinePreview />);
      await waitFor(() => expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ auth: expect.objectContaining({ signedIn: true, userId: 'preview' }) }),
      ));
    } finally {
      spy.mockRestore();
      window.history.replaceState(null, '', before);
    }
  });

  // Task 12: `&script=` targets whichever fake is selected, not always `fake`.
  it('&script= applies to the leased fake when it is the one selected', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&provider=fake_leased&script=cjk');
    try {
      render(<SpinePreview />);
      await waitFor(() => expect(useProviderStore.getState().entries.fake_leased?.settings).toMatchObject({ script: 'cjk' }));
    } finally {
      window.history.replaceState(null, '', before);
    }
  });

  it('shows no seals until the runner hands the preview a seal frame', async () => {
    const { container } = render(<SpinePreview />);
    await waitFor(() => expect(container.querySelector('[data-probe="seals"]')).not.toBeNull());
    expect(container.querySelector('[data-probe="seals"]')?.textContent).toBe('-');
  });

  // Plan 1e-2 ruling 10: LocalInference is first in the registry now, so
  // ProviderPanel's own mount effect (a child of this page, so it runs
  // first) would otherwise leave `localInference` selected — this page's
  // probes must still land on the fake.
  it('opens on the fake even when localInference was left selected', async () => {
    runsOn('local_inference');
    render(<SpinePreview />);
    expect(await screen.findByLabelText('Script')).toBeInTheDocument();
  });

  // Task 9: `&provider=<id>` picks a provider on load instead of the fake —
  // the exception the mount effect carves out of ruling 10's default.
  it('selects the provider named by &provider= instead of the fake', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&provider=local_inference');
    try {
      render(<SpinePreview />);
      // This page's i18n mock returns the raw key (no fallback), unlike
      // LocalInferenceSettings.test.tsx's own mock — the translation prompt
      // control's heading is `t('settings.localTranslationPrompt', 'Translation Prompt')`.
      expect(await screen.findByText('settings.localTranslationPrompt')).toBeInTheDocument();
      expect(screen.queryByLabelText('Script')).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, '', before);
    }
  });

  it('offers the test tone once the playback has loaded', async () => {
    render(<SpinePreview />);
    expect(await screen.findByRole('button', { name: 'Test tone' })).toBeInTheDocument();
  });

  it("draws the conversation list's empty state before a session", async () => {
    const { container } = render(<SpinePreview />);
    await waitFor(() => expect(container.querySelector('.conversation-display .empty-state')).not.toBeNull());
  });

  it('draws the subtitle view on the page with &subtitle=1', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&subtitle=1');
    // The electron surface's SubtitleBar renders ChildWindowPopover, which
    // calls window.open on mount; jsdom has no window.open, and without this
    // stub it prints "Error: Not implemented: window.open" (harmless, but
    // noise the component already handles a null return for).
    const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      const { container } = render(<SpinePreview />);
      await waitFor(() => expect(container.querySelector('.spine-subtitle .subtitle-app')).not.toBeNull());
    } finally {
      window.history.replaceState(null, '', before);
      windowOpen.mockRestore();
    }
  });

  // Task 12, plan 1e-3b-1: `&panel=1` draws the new main panel on the app's
  // session, in a box of its own (MainPanel.test.tsx covers the panel).
  it('draws the new main panel on the page with &panel=1', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&panel=1');
    try {
      const { container } = render(<SpinePreview />);
      await waitFor(() => expect(container.querySelector('.spine-panel [data-tour="main-action"]')).not.toBeNull());
    } finally {
      window.history.replaceState(null, '', before);
    }
  });

  // Fix round 1 (task-13 review, controller's group check): the panel's own
  // Start enables as soon as the stores and the provider's entry have
  // loaded, which can race ahead of the URL's `&script=`/`&turn=` — a probe
  // that clicks at once would then run the fake's default script instead.
  // `<MainPanel />` now waits on `urlApplied` too, so it is absent right
  // after render (before the stores' load promise has had a microtask to
  // resolve) and present once `waitFor` lets it settle.
  it('draws the panel only once the URL settings have applied, not before', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&panel=1');
    try {
      const { container } = render(<SpinePreview />);
      expect(container.querySelector('.spine-panel [data-tour="main-action"]')).toBeNull();
      await waitFor(() => expect(container.querySelector('.spine-panel [data-tour="main-action"]')).not.toBeNull());
    } finally {
      window.history.replaceState(null, '', before);
    }
  });

  it('draws no main panel without &panel=1', async () => {
    const { container } = render(<SpinePreview />);
    await screen.findByLabelText('Script');
    expect(container.querySelector('.spine-panel')).toBeNull();
  });

  // Task 9, plan 1e-3a: the fake source is the page's default, and it does
  // not need a chosen microphone (1e-3 ruling 5 exempts it).
  it('runs the fake source without asking for a microphone', async () => {
    render(<SpinePreview />);
    await screen.findByLabelText('Script');
    const session = getAppSession().subtitle.get();
    expect(session.canStart).toBe(true);
    expect(session.idle.kind === 'unready' ? session.idle.code : undefined).not.toBe('no_microphone');
  });

  // Task 9: the page is a thin shell over the app's own session — its Start
  // button drives `getAppSession().runner`, not a runner of the page's own.
  it("is the app's session: the page's Start drives the root's runner", async () => {
    render(<SpinePreview />);
    await screen.findByLabelText('Script');
    expect(getAppSession().runner.state.getState()).toEqual({ phase: 'idle' });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    // The fake is this page's default and needs no microphone (1e-3 ruling
    // 5's exemption), so a click here proves a run, not just a refusal
    // (final review M8): the root's runner reaches `running`.
    await waitFor(() => expect(getAppSession().runner.state.getState().phase).toBe('running'));
    await act(() => getAppSession().runner.stop());
    await getAppSession().runner.settled();
  });

  it('does not start over a try of the latency trial, by hand or from the URL, and starts from the URL once the app is free', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&autostart=1');
    const { occupancy, runner } = getAppSession();
    const holds = vi.spyOn(occupancy, 'get').mockReturnValue('trial');
    occupancy.recheck();
    runnerStart.mockClear();
    try {
      render(<SpinePreview />);
      await screen.findByRole('button', { name: 'Test tone' });
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(runnerStart).not.toHaveBeenCalled();
      holds.mockRestore();
      act(() => occupancy.recheck());
      await waitFor(() => expect(runner.state.getState().phase).toBe('running'));
      expect(runnerStart).toHaveBeenCalledTimes(1);
      await act(() => runner.stop());
      await runner.settled();
      expect(runnerStart).toHaveBeenCalledTimes(1);
    } finally {
      holds.mockRestore();
      occupancy.recheck();
      window.history.replaceState(null, '', before);
    }
  });

  // Task 7, plan 1e-3b-1: `&subtitle=1` now mounts SubtitleTakeover, a thin
  // shell over the root session (SubtitleTakeover.test.tsx covers its wiring
  // in isolation) — its own Start action must still drive the root's runner.
  it("the takeover's own Start drives the root runner", async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&subtitle=1');
    const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      const { container } = render(<SpinePreview />);
      await screen.findByLabelText('Script');
      const subtitle = container.querySelector('.spine-subtitle') as HTMLElement;
      // This file's own i18n mock (above) returns the raw key, no fallback.
      fireEvent.click(within(subtitle).getByRole('button', { name: 'subtitle.idle.start' }));
      await waitFor(() => expect(getAppSession().runner.state.getState().phase).not.toBe('idle'));
      await act(() => getAppSession().runner.stop());
      await getAppSession().runner.settled();
    } finally {
      window.history.replaceState(null, '', before);
      windowOpen.mockRestore();
    }
  });

  // Task 13, plan 1e-3b-1: the stored-settings URL parameters (`&script=`,
  // `&turn=`, `&autosave=`, `&monitor=`, …) apply once the stores have
  // loaded, whether or not `&autostart=1` is present — the panel's probe
  // starts by clicking, so it needs them applied before it does (ruling 19).
  // This file's `ServiceFactory` mock answers every stored setting with its
  // default ('auto' for the turn mode), so the stores' load would reset the
  // turn mode had the URL been applied before it finished: the final
  // 'push-to-talk' below proves the load happens first.
  it('applies the stored-settings URL parameters once the stores have loaded, without autostart', async () => {
    const before = window.location.href;
    const prevAutoSave = useSettingsStore.getState().autoSaveOnStop;
    const prevTurnMode = useTurnModeStore.getState().turnMode;
    const prevMonitorMuted = useAudioStore.getState().isMonitorMuted;
    const prevMode = useAudioStore.getState().mode;
    window.history.replaceState(null, '', '/?preview=spine&script=cjk&autosave=1&turn=push-to-talk&monitor=1&mode=both');
    runnerStart.mockClear();
    try {
      render(<SpinePreview />);
      await waitFor(() => {
        expect(useProviderStore.getState().entries.fake?.settings).toMatchObject({ script: 'cjk' });
        expect(useSettingsStore.getState().autoSaveOnStop).toBe(true);
        expect(useTurnModeStore.getState().turnMode).toBe('push-to-talk');
        expect(useAudioStore.getState().isMonitorMuted).toBe(false);
        expect(useAudioStore.getState().mode).toBe('both');
      });
      // No `&autostart=1`: the settings apply, but nothing starts.
      expect(runnerStart).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', before);
      useSettingsStore.setState({ autoSaveOnStop: prevAutoSave });
      useTurnModeStore.setState({ turnMode: prevTurnMode });
      useAudioStore.setState({ isMonitorMuted: prevMonitorMuted, mode: prevMode });
    }
  });

  // `&settings=1` draws the app's one settings page in place of ProviderPanel
  // (its fake `Script` select), the global turn mode's section included.
  it('with &settings=1, draws the settings page in place of ProviderPanel', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&settings=1');
    try {
      const { container } = render(<SpinePreview />);
      await waitFor(() => expect(container.querySelector('#turn-detection-section')).not.toBeNull());
      expect(container.querySelector('[data-testid="settings-page"]')).not.toBeNull();
      expect(screen.queryByLabelText('Script')).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, '', before);
    }
  });

  // `&signedin=1` also reaches the settings page through `AuthStandIn`, so
  // its Kizuna AI account reads signed in, with no network for Kizuna Soniox.
  it.each([['1', 'settingsPage.accounts.signedIn'], ['0', 'settingsPage.accounts.signedOut']] as const)(
    '&signedin=%s: the settings page shows the account so, and Kizuna Soniox calls no backend',
    async (signedIn, state) => {
      const before = window.location.href;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => { void input; return new Response('{}'); });
      vi.stubGlobal('fetch', fetchMock);
      window.history.replaceState(null, '', `/?preview=spine&settings=1&provider=kizunaai_soniox&signedin=${signedIn}`);
      try {
        render(<SpinePreview />);
        fireEvent.click(await screen.findByRole('button', { name: 'settingsPage.categories.accounts' }));
        await screen.findByText(state);
        for (const call of fetchMock.mock.calls) {
          expect(String(call[0])).not.toContain('/soniox/');
        }
      } finally {
        window.history.replaceState(null, '', before);
        vi.unstubAllGlobals();
      }
    },
  );

  // Task 5, plan 1e-2b ruling 12: `&punctuation=1` downloads the punctuation
  // pack before autostart so a `sentences` cut gets a real punctuator instead
  // of racing a background load. Last in the file: an earlier test also
  // started the app's (module-singleton) runner, but stopped it and awaited
  // `settled()` first, so it is idle again here — the two Task 9 tests above
  // never touch it; nothing after this depends on it staying idle.
  it('with &punctuation=1, downloads the punctuation pack before autostart when it is not ready', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/?preview=spine&autostart=1&punctuation=1');
    // Start is offered only over a line-up that is ready; the tests before this one left another.
    runsOn('fake');
    const download = vi.fn(async () => {
      useSegmentationStore.setState({ phase: 'ready' });
    });
    useSegmentationStore.setState({ phase: 'missing', download });
    // What the pack's phase was when the run started: `ready` only once the download has finished.
    const phaseAtStart: string[] = [];
    runnerStart.mockReset();
    runnerStart.mockImplementation(() => { phaseAtStart.push(useSegmentationStore.getState().phase); });
    try {
      render(<SpinePreview />);
      await waitFor(() => expect(runnerStart).toHaveBeenCalledTimes(1));
      expect(download).toHaveBeenCalledTimes(1);
      expect(phaseAtStart).toEqual(['ready']);
    } finally {
      window.history.replaceState(null, '', before);
    }
  });
});
