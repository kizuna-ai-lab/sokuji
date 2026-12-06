/**
 * The `playback_speed` analytics event's per-voice properties (unified-speed design), defined once so the mobile
 * app, which imports the speed code through `vendor/sokuji`, sends the same properties and the two compare in
 * PostHog. Types only: platform-neutral, like `reconnectEvents.ts`. Numbers and booleans only.
 */

/** One voice's playback speed over a run: `playback_speed` less the run's identity and the voice (`channel`). */
export interface PlaybackSpeedProperties {
  /** The run's playback speed mode, and its number: `max` in auto, `fixed` in fixed. */
  speed_mode: 'auto' | 'fixed'; speed_setting: number; server_paced: boolean; clips: number;
  received_s: number; played_s: number; trimmed_s: number; stretched_s: number;
  rate_mean: number; rate_max: number; engine_rate_mean?: number; engine_rate_max?: number; hinted_refs: number;
  stretch_entries: number; stretch_exits: number; starved_flushes: number;
  backlog_p50_ms: number; backlog_p95_ms: number; backlog_max_ms: number;
  lag_p50_ms?: number; lag_p95_ms?: number; lag_max_ms?: number; lag_refs: number;
  arrival_rate: number; arrival_rate_max_5s: number; stretch_fallbacks: number;
}
