/** Hearing a try again: what was said, quietly, with the translation over it, on the user's own playback device. */
import { Play, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAppTrial } from '../../app/trial';
import { getAppAudio } from '../../lib/audio/appAudio';
import type { Playback } from '../../lib/audio/playback';
import type { PreviewClip } from '../../lib/audio/previewClip';
import { describeCause, reportError } from '../../lib/diagnostics/report';
import { mixForListening } from '../../lib/trial/listen';
import type { Try } from '../../lib/trial/types';
import { Note } from './TrialControls';
import { useHeld } from './useTrial';

export interface Listening {
  playing: boolean;
  /** It could not be played. */
  failed: boolean;
  /** Why it cannot be heard now. */
  refusal: 'session' | 'trial' | null;
  /** Plays from this place on the timeline shown, also while it plays. */
  start(fromMs?: number): void;
  stop(): void;
  /** Where the sound is on the timeline, by its own clock; null while there is none. */
  placeMs(): number | null;
}

/** One press of the button, or one place clicked. */
interface Shot { fromMs: number; playback: Playback | null }

/** What `t` sounded like, from its recording's first sample: the 0 of its whole timeline. */
function mixOf(t: Try): PreviewClip {
  const recording = getAppTrial().state.getState().recordings.find((r) => r.id === t.recordingId);
  return mixForListening(recording?.pcm ?? new Int16Array(0), t.startedAt - t.chunkMs, t.played ?? []);
}

/** `leadMs`: the silence the timeline leaves out (`lead.ts`), which is not played either. */
export function useListen(t: Try, leadMs: number): Listening {
  const refusal = useHeld();
  const [state, setState] = useState<'idle' | 'playing' | 'failed'>('idle');
  const current = useRef<Shot | null>(null);
  // Kept while it plays, for a click on another place; minutes of sound are not kept longer.
  const mix = useRef<PreviewClip | null>(null);

  const stop = useCallback(() => {
    const shot = current.current;
    if (!shot) return;
    current.current = null;
    mix.current = null;
    setState('idle');
    // Without one the sound was still on its way, and what plays now is not ours.
    shot.playback?.stopPreview();
  }, []);

  const start = useCallback((fromMs = 0) => {
    if (refusal) return;
    const shot: Shot = { fromMs, playback: null };
    current.current = shot;
    setState('playing');
    const end = (to: 'idle' | 'failed') => {
      // Another place was clicked meanwhile, or it was stopped.
      if (current.current !== shot) return;
      current.current = null;
      mix.current = null;
      setState(to);
    };
    void (async () => {
      const { playback } = await getAppAudio();
      if (current.current !== shot) return;
      const { audio, sampleRate } = (mix.current ??= mixOf(t));
      const ended = playback.preview({ audio: audio.subarray(Math.round(((leadMs + fromMs) * sampleRate) / 1000)), sampleRate }, 'me');
      shot.playback = playback;
      await ended;
    })().then(() => end('idle'), (error: unknown) => {
      if (current.current === shot) reportError('Trial', `A try could not be played: ${describeCause(error)}`, { cause: error });
      end('failed');
    });
  }, [refusal, t, leadMs]);

  // Another try on screen, or the tab left: its sound goes with it.
  useEffect(() => () => { stop(); setState('idle'); }, [t.id, stop]);
  useEffect(() => { if (refusal) stop(); }, [refusal, stop]);

  const placeMs = useCallback(() => {
    const shot = current.current;
    if (!shot) return null;
    return shot.fromMs + (shot.playback?.previewedS() ?? 0) * 1000;
  }, []);

  return { playing: state === 'playing', failed: state === 'failed', refusal, start, stop, placeMs };
}

export function ListenButton({ listen }: { listen: Listening }) {
  const { t } = useTranslation();
  const { playing, refusal, start, stop } = listen;
  return (
    <button type="button" className="trial-btn" disabled={refusal !== null} onClick={() => (playing ? stop() : start())}>
      {playing ? <Square size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
      {playing ? t('trial.listen.stop', 'Stop listening') : t('trial.listen.hear', 'Hear this try')}
    </button>
  );
}

/** Why a try cannot be heard. `listen`: null without a sound that could be. */
export function ListenNotes({ t: shown, listen }: { t: Try; listen: Listening | null }) {
  const { t } = useTranslation();
  if (shown.played === null) return <Note tone="reason">{t('trial.listen.letGo', 'The sound of this try was let go to save memory, so it cannot be played. Its timeline and numbers stay.')}</Note>;
  if (!listen) return null;
  return (
    <>
      {listen.refusal === 'session' && <Note tone="reason">{t('trial.listen.session', 'End the session to hear this try. Its sound would mix with the translation.')}</Note>}
      {listen.failed && <Note tone="error">{t('trial.listen.failed', 'This try could not be played. Check "My playback device" on the Audio tab.')}</Note>}
    </>
  );
}
