/**
 * Everything the app plays, behind the runner's `PlaybackPort` (spec:
 * "Playback"): a clip queue per leg and one for replay, the preview route,
 * the route table kept live from the routing settings, and the tts tap.
 */
import { realClock, type Clock } from '../contract/clock';
import type { LegName, Segment } from '../conversation/types';
import { describeCause, reportError } from '../diagnostics/report';
import type { PlaybackPort } from '../session/ports';
import { SpeedStage, type SpeedOptions, type ClipReport } from './speed/stage';
import { SPEED_OFF } from './speed/setting';
import type { ClipKey } from './clipKey';
import { ClipQueue, type ClipEnd, type QueueView } from './clipQueue';
import type { AudioGraph, BusMeter, OneShot } from './graph';
import { LiveStream } from './liveStream';
import type { PcmTap } from './pcmTap';
import type { OutletName } from './outlets';
import type { PreviewClip } from './previewClip';
import { routesFor, type Edge, type Outlet, type RoutingSettings } from './routes';

/** How long playback must be quiet — no run live, nothing queued, no preview — before its context rests. */
export const QUIET_MS = 5_000;

export { parseClipKey, type ClipKey } from './clipKey';

export function clipKey(leg: LegName, ref: number | undefined, index: number): ClipKey {
  return `${leg}:${ref ?? 'none'}:${index}`;
}

/** The routing settings, live: the app reads its stores, the preview its toggles, a test a fixture. */
export interface RoutingSource {
  get(): RoutingSettings;
  subscribe(listener: () => void): () => void;
}

export interface Playback extends PlaybackPort {
  /** As the port's, always present: covers the speaker and participant queues, never replay. */
  onVoiceIdle(listener: (voice: LegName) => void): () => void;
  /** As the port's, always present: one report per clip of a voice, as it is enqueued. */
  onClipReport(listener: (r: ClipReport) => void): () => void;
  /** As the port's, always present: once per clip of a voice, when nothing more of it will play. */
  onClipEnd(listener: (voice: LegName, key: ClipKey, how: ClipEnd) => void): () => void;
  /** Called once if the stretch worker fails and stretching is switched off for the page, with the voice of the failing call. */
  onStretchOff?(listener: (voice: LegName) => void): () => void;
  /** As the port's, always present: the voice's queued seconds plus what the stretch worker will still return. */
  backlogS(voice: LegName): number;
  readonly queues: Readonly<Record<'speaker' | 'participant' | 'replay', QueueView<ClipKey>>>;
  /**
   * Plays a segment's kept speech on the outlet of its row — mine on me (the other person's in face-to-face), the
   * other's on them — replacing any replay in progress. Several segments (a line that joins an exchange's sentences)
   * play one after another, as one replay.
   */
  replay(leg: LegName, segments: Segment | readonly Segment[]): void;
  stopReplay(): void;
  /** Plays a clip on an outlet (me unless told otherwise), stopping the previous one; resolves when it ends or is stopped. */
  preview(clip: PreviewClip, outlet?: OutletName): Promise<void>;
  stopPreview(): void;
  /** How much of the preview has played, in seconds; null while none plays. */
  previewedS(): number | null;
  /** The microphone's chunk, processed: the original voice under the translation. The passthrough route and its ratio decide whether the meeting hears it. */
  passthrough(pcm: Int16Array): void;
  /** The translated speech as played, before any route: the echo monitor's reference. */
  readonly ttsTap: PcmTap;
  /** What an outlet carries, for a waveform: the virtual one is what the meeting hears. */
  meter(bus: Outlet): BusMeter | null;
  dispose(): Promise<void>;
}

export function createPlayback(graph: AudioGraph, routing: RoutingSource, clock: Pick<Clock, 'setTimeout' | 'now'> = realClock, speed?: SpeedOptions): Playback {
  const queues: Record<LegName, ClipQueue<ClipKey>> = {
    speaker: new ClipQueue<ClipKey>(graph.timeline('speaker')),
    participant: new ClipQueue<ClipKey>(graph.timeline('participant')),
  };
  const replayQueue = new ClipQueue<ClipKey>(graph.timeline('replay'));
  const stage = new SpeedStage(queues, speed ?? { speed: () => SPEED_OFF }, clock);
  const passthroughStream = new LiveStream(graph.timeline('passthrough'));
  /**
   * Per `${leg}:${ref}`, how many clips have arrived: the next one's speech
   * entry index, since L1 appends one entry per `audio` event, in order.
   */
  const counts = new Map<string, number>();
  /**
   * Translation I hear (#595). Off: the other side's speech stops at once
   * and its audio is dropped as it arrives. A segment that audio reached
   * stays unheard once back on, so speech resumes with the next segment,
   * never in the middle of one.
   */
  let themOn = routing.get().speak.them;
  const unheard = new Set<number>();
  let held = false;
  /** Where the replay and preview feeds go: the outlet of the row the clip belongs to. */
  let replayOutlet: OutletName = 'me';
  let previewOutlet: OutletName = 'me';
  let current: OneShot | null = null;
  let live = false;
  let rest: (() => void) | null = null;
  let disposing: Promise<void> | null = null;

  const quiet = () => !live && current === null
    && queues.speaker.pending === 0 && queues.participant.pending === 0 && replayQueue.pending === 0
    && stage.holding('speaker') === 0 && stage.holding('participant') === 0;

  /** Rests the graph once it has stayed quiet for QUIET_MS; anything that plays resumes it. */
  const restLater = () => {
    rest?.();
    rest = clock.setTimeout(() => {
      rest = null;
      if (quiet()) void graph.suspend();
    }, QUIET_MS);
  };

  /**
   * Whether the original-voice route is open. While it is closed nothing is
   * scheduled: a stream queued behind a closed route would be let out when the
   * key opens it — push-to-talk's press the voice from before it,
   * push-to-translate's release the held voice. Closing it stops what is
   * already scheduled too: the route only disconnects the feed, so a quick
   * reopen would otherwise play that late.
   */
  let passthroughOpen = false;
  /** The edges the last `apply()` routed: which outlets a voice's clip plays on now. */
  let edges: Edge[] = [];

  const apply = () => {
    const settings = routing.get();
    if (themOn && !settings.speak.them) {
      stage.clear('participant');
      queues.participant.clear();
    }
    themOn = settings.speak.them;
    edges = [
      ...routesFor(settings, held),
      { from: 'replay', to: replayOutlet, gain: 1 },
      { from: 'preview', to: previewOutlet, gain: 1 },
    ];
    const open = edges.some((e) => e.from === 'passthrough');
    if (passthroughOpen && !open) passthroughStream.clear();
    passthroughOpen = open;
    graph.route(edges);
    void graph.setSinks(settings.sinks);
  };
  apply();
  const unsubscribeRouting = routing.subscribe(apply);
  // Any clip starting or ending, on any queue, may turn playback quiet (or
  // end a quiet stretch): re-arm the rest timer whenever it does. The stage's
  // worker holding clips, or letting them go, counts the same.
  const unsubscribeQueues = [
    ...[queues.speaker, queues.participant, replayQueue].map((q) => q.subscribe(() => { if (quiet()) restLater(); })),
    stage.onChange(() => { if (quiet()) restLater(); }),
  ];
  restLater();

  /**
   * A voice goes idle when what it has pending — its queue's clips and the
   * stage's clips waiting or in the stretch worker — falls from above 0 to 0:
   * its last clip played out, or a clear dropped what was queued. A clear of
   * an empty voice changes nothing, so it says nothing. Replay is not a voice.
   */
  const idleListeners = new Set<(voice: LegName) => void>();
  const unsubscribeIdle = (['speaker', 'participant'] as const).flatMap((voice) => {
    const queue = queues[voice];
    let pending = queue.pending + stage.holding(voice);
    const check = () => {
      const was = pending;
      pending = queue.pending + stage.holding(voice);
      if (was === 0 || pending > 0) return;
      for (const listener of [...idleListeners]) {
        try {
          listener(voice);
        } catch (error) {
          reportError('Playback', `A voice-idle listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'playback:voiceIdle' });
        }
      }
    };
    return [queue.subscribe(check), stage.onChange((changed) => { if (changed === voice) check(); })];
  });

  /** The user's outlets a voice's clips play on under the last routing: never the meeting's virtual microphone. */
  const outletsOf = (voice: LegName): OutletName[] =>
    edges.filter((e) => e.from === voice && e.to !== 'virtual').map((e) => e.to as OutletName);

  const stopPreview = () => {
    current?.stop();
    current = null;
  };

  // The clips were scheduled on a context that is gone. The indices (`counts`)
  // stay: L1's speech entries go on, so the next clip keeps its place.
  const unsubscribeReset = graph.onReset((at) => {
    // The queues before the stage: clips end in the order they came.
    queues.speaker.clear(at);
    queues.participant.clear(at);
    stage.clear();
    replayQueue.clear();
    passthroughStream.clear();
    stopPreview();
    // The new context runs from the start: it rests like the first one.
    if (quiet()) restLater();
  });

  return {
    queues: { speaker: queues.speaker, participant: queues.participant, replay: replayQueue },

    audio(leg, ref, pcm, voice = leg, facts, speechIndex) {
      const id = `${leg}:${ref ?? 'none'}`;
      const next = counts.get(id) ?? 0;
      const index = speechIndex ?? next;
      counts.set(id, Math.max(next, index + 1));
      // The clip is keyed by the row's leg (L1 counts it there) and plays through the voice's queue and outlet.
      if (voice === 'participant' && (!themOn || (ref !== undefined && unheard.has(ref)))) {
        if (!themOn && ref !== undefined) unheard.add(ref);
        return [];
      }
      void graph.resume();
      // A clip with no pcm, or one trimming leaves none of, keeps its index, but the queue takes nothing: it plays on no outlet.
      return stage.push(voice, clipKey(leg, ref, index), pcm, facts) ? outletsOf(voice) : [];
    },

    onVoiceIdle(listener) {
      idleListeners.add(listener);
      return () => { idleListeners.delete(listener); };
    },

    onClipReport: (listener) => stage.onReport(listener),

    onClipEnd: (listener) => stage.onClipEnd(listener),

    onStretchOff: (listener) => stage.onStretchOff(listener),

    backlogS: (voice) => stage.backlogS(voice),

    held(next) {
      if (next === held) return;
      held = next;
      apply();
    },

    live(on) {
      live = on;
      if (on) {
        // Awake before the first clip, which would otherwise wait for the outputs to start.
        void graph.resume();
      } else {
        // A manual turn's key already gates this route (the routing's `gate`);
        // ending a run must drop whatever the microphone still had in flight too.
        passthroughStream.clear();
        restLater();
      }
    },

    clear() {
      // The queues before the stage: clips end in the order they came.
      queues.speaker.clear();
      queues.participant.clear();
      stage.clear();
      replayQueue.clear();
      // L1's `clear()` empties every segment's speech too: the indices restart together.
      counts.clear();
      // Refs restart with the next run too.
      unheard.clear();
    },

    replay(leg, segments) {
      replayQueue.clear();
      const list: readonly Segment[] = Array.isArray(segments) ? segments : [segments as Segment];
      // A segment another leg's voice read replays on that voice's outlet: the voice of an entry that will play
      // (retention may have dropped the voiced one; what is left is the row's own), else the row's own. A line's
      // segments share their language, so one voice reads them all: the first one stated decides.
      const voice = list.flatMap((s) => s.speech).find((entry) => entry.voice !== undefined && entry.pcm.length > 0)?.voice ?? leg;
      const outlet: OutletName = voice === 'participant' ? 'them' : routing.get().faceToFace ? 'other' : 'me';
      if (outlet !== replayOutlet) {
        replayOutlet = outlet;
        apply();
      }
      void graph.resume();
      for (const segment of list) {
        segment.speech.forEach((entry, index) => {
          // An entry whose pcm retention dropped plays nothing, but keeps its index.
          if (entry.pcm.length > 0) replayQueue.enqueue(clipKey(leg, segment.ref, index), entry.pcm);
        });
      }
    },

    stopReplay: () => replayQueue.clear(),

    preview(clip, outlet = 'me') {
      stopPreview();
      if (clip.audio.length === 0) return Promise.resolve();
      if (outlet !== previewOutlet) {
        previewOutlet = outlet;
        apply();
      }
      void graph.resume();
      let shot: OneShot;
      try {
        shot = graph.playOnce(clip.audio, clip.sampleRate);
      } catch (error) {
        // createBuffer rejects a rate outside its supported range: a caller
        // awaiting this promise must see a rejection, not a synchronous throw.
        return Promise.reject(error);
      }
      current = shot;
      return shot.ended.then(() => {
        if (current === shot) current = null;
        restLater();
      });
    },

    stopPreview,

    previewedS: () => current?.playedS() ?? null,

    passthrough(pcm) {
      if (!live || !passthroughOpen) return;
      void graph.resume();
      passthroughStream.push(pcm);
    },

    ttsTap: graph.ttsTap,

    meter: (bus) => graph.meter(bus),

    dispose() {
      disposing ??= (async () => {
        rest?.();
        unsubscribeRouting();
        unsubscribeReset();
        for (const off of unsubscribeQueues) off();
        for (const off of unsubscribeIdle) off();
        idleListeners.clear();
        stage.dispose();
        queues.speaker.clear();
        queues.participant.clear();
        replayQueue.clear();
        passthroughStream.clear();
        stopPreview();
        await graph.close();
      })();
      return disposing;
    },
  };
}
