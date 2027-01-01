import { usePostHog } from '../contexts/PostHogContext';
import { isDevelopment, getPlatform } from '../config/analytics';
import type { DeviceProfile } from '../utils/deviceProfile';
import type { LegName } from './conversation/types';
import type { RunStage } from './lineup/types';
import type { TurnMode } from './run/types';
import type { Timeline } from './trial/timeline';
import type { Try } from './trial/types';
import type { HistoryOpenSource, NotesToggleSource, PromptAction, PromptName } from './prompts/names';
import { reportWarning } from './diagnostics/report';
import { describeCause } from './diagnostics/describeCause';
import type { ReconnectAnalyticsEvents } from './session/reconnectEvents';
import type { PlaybackSpeedProperties } from './session/speedEvents';

// Analytics event types - Comprehensive product metrics for Sokuji
/**
 * Who serves each stage of a session: the stored line-up's ids, or, while none is stored, the id of the provider
 * that runs on all three. Every event that names the session's provider carries it; `provider` stays the one
 * that transcribes. Null: no unit ran that stage (Translate off).
 */
export interface SessionStages { transcription: string; translation: string | null; speech: string | null }

export interface AnalyticsEvents extends ReconnectAnalyticsEvents {
  // Application lifecycle
  // Version and platform are Super Properties; the device profile is not --
  // it costs an async GPU probe, so it rides this once-per-launch event, and
  // $set mirrors it onto the person so one lookup answers what a reporter runs.
  'app_startup': Partial<DeviceProfile> & { $set?: Partial<DeviceProfile> };
  'app_shutdown': { session_duration: number };
  
  // Tour events (spec §2.3).
  'onboarding_started': { chapter: string; is_first_time_user: boolean; onboarding_version: number };
  'onboarding_completed': { chapter: string; completion_method: 'finished' | 'skipped'; steps_completed: number; total_steps: number; duration_ms: number; onboarding_version: number };
  'onboarding_step_viewed': { chapter: string; step_index: number; step_id: string };
  'onboarding_step_skipped': {
    chapter: string;
    step_id: string;
    reason: 'target-missing';
  };
  
  // Translation sessions
  'translation_session_start': {
    source_language: string;
    target_language: string;
    session_id: string;
    /** Who serves each stage of the session (ids only); always sent. */
    stages: SessionStages;
    /** The provider that transcribes: the session's identity where one id is asked for. */
    provider: string;
    model?: string;
    vad_mode?: string;
    asr_model?: string;
    translation_model?: string;
    tts_model?: string;
    /** The participant leg resolves its own models — see localParticipantConfig.ts.
     *  Absent unless a split session's participant channel actually started. */
    participant_asr_model?: string;
    participant_translation_model?: string;
    noise_suppression_enabled?: boolean;
    noise_suppression_mode?: string;
    echo_cancellation_enabled?: boolean;
    real_voice_passthrough_enabled?: boolean;
    transport?: string;
    platform?: string;
    input_device_on?: boolean;
    monitor_device_on?: boolean;
    /** Translation I hear at start (spec 2026-10-10 §6.4). */
    participant_speech?: boolean;
    /**
     * The sides of a Both session that were only transcribed while the other side translated (spec 2026-12-12
     * per-side Translate §8). Absent: every side as `stages` says (a session that only transcribes names no
     * translation stage).
     */
    transcribed_only_sides?: Array<'speaker' | 'participant'>;
    /** Each outlet's resolved channel at start. */
    outlet_channels?: Record<'other' | 'me' | 'them', 'both' | 'left' | 'right'>;
    /** Symmetric channel composition — which clients actually started.
     *  ['speaker'] = scenario 1, ['participant'] = scenario 2, both = scenario 3. */
    channels?: string[];
    /** A2: the mode resolved to By sentences for this provider. On its own it
     *  says only what the user asked for. */
    sentence_segmentation_enabled?: boolean;
    /** A1: the mode is By sentences AND all three models are on disk. The only
     *  one of the two that says whether this session could seal anything. */
    sentence_segmentation_active?: boolean;
    /** The resolved size: 0 is Auto (punctuate, never seal), 1-5 seal every N
     *  sentences. */
    sentence_segmentation_chunk_sentences?: number;
  };
  'translation_session_end': {
    session_id: string;
    duration: number;
    provider: string;
    stages?: SessionStages;
    error_count?: number;
    /** Seals by reason, per leg, e.g. { speaker_sentences: 12, speaker_length: 3 }. */
    segmentation_seals?: Record<string, number>;
    segmentation_model_calls?: Record<string, number>;
    /** Sentence terminals per 100 characters, per leg / ASR model / language.
     *  The measure of where punctuation is actually absent. Counts only. */
    segmentation_terminals_per_100?: Record<string, number>;
    /** Reconnects that succeeded, the time spent down across them, and whether the session ended on a give-up. */
    reconnect_count?: number;
    reconnect_down_ms?: number;
    reconnect_failed?: boolean;
  };
  /** One per voice that played, at the run's end, just before `translation_session_end` (docs/ANALYTICS_EVENTS.md). Numbers and booleans only. */
  'playback_speed': { session_id: string; provider: string; stages?: SessionStages; channel: LegName } & PlaybackSpeedProperties;
  'translation_completed': {
    session_id: string;
    source_language: string;
    target_language: string;
    latency_ms: number;
    provider: string;
  };
  
  // Audio handling
  'audio_device_changed': { 
    device_type: 'input' | 'output';
    device_name?: string;
    change_type: 'selected' | 'connected' | 'disconnected';
    during_session: boolean;
  };
  'audio_passthrough_toggled': {
    enabled: boolean;
    volume_level: number;
  };
  'noise_suppression_toggled': {
    enabled: boolean;
    mode?: 'off' | 'standard' | 'enhanced';
    during_session: boolean;
  };
  'echo_cancellation_changed': {
    mode: 'app' | 'all';
    during_session: boolean;
  };
  'virtual_device_warning': {
    device_type: 'input' | 'output';
    action_taken: 'ignored' | 'changed_device';
  };
  'echo_detected': {
    cause: 'tts-echo' | 'meeting-echo' | 'far-end-echo' | 'self-capture' | 'routing-loop';
    lag_ms: number;
    /** Level of the stream the echo was found in, dBFS. */
    probe_db: number;
    /** Estimated level of the echo inside it, dBFS. */
    echo_db: number;
  };
  
  // Settings & Configuration
  'region_recommendation': {
    provider: 'kizunaai_soniox' | 'kizunaai_qwen';
    medians: Record<string, number | null>;
    current: string;
    recommended: string | null;
    outcome: 'switched' | 'kept' | 'no_change' | 'gave_up';
    chosen: string;
  };
  'settings_modified': { 
    setting_name: string;
    old_value?: any;
    new_value?: any;
    provider?: string;
    category: 'api' | 'audio' | 'language' | 'advanced';
  };
  'language_changed': {
    from_language?: string;
    to_language: string;
    language_type: 'source' | 'target' | 'ui';
  };
  // Appearance (spec 2026-10-22 §4): the setting, not the resolved scheme.
  'theme_changed': {
    from: 'system' | 'light' | 'dark';
    to: 'system' | 'light' | 'dark';
  };
  'provider_switched': {
    from_provider: string;
    to_provider: string;
    during_session: boolean;
  };
  /** A stage of the line-up changed on the settings page: provider ids, never content. */
  'lineup_changed': {
    stage: 'transcription' | 'translation' | 'speech' | 'summarisation';
    from: string | null;
    to: string | null;
    moved: readonly ('transcription' | 'translation' | 'speech' | 'summarisation')[];
    during_session: boolean;
  };
  /** A session preset was made from the current settings: the count after it, never a name or a value. */
  'session_preset_created': { preset_count: number };
  /** A session preset was switched to, from the settings pages or the main screen's footer: counts only. */
  'session_preset_switched': { preset_count: number; surface: 'settings' | 'footer' };
  'api_key_validated': {
    provider: string;
    success: boolean;
    error_type?: string;
  };
  
  // User interactions
  'ui_interaction': { 
    component: string;
    action: string;
    element?: string;
    value?: any;
  };
  'ui_mode_toggled': {
    from_mode: 'basic' | 'advanced';
    to_mode: 'basic' | 'advanced';
  };
  // The Settings panel's Quick/Advanced toggle, and the Speech section's
  // tuning link, which leaves Quick for Advanced's Provider tab.
  'settings_mode_switched': {
    from_mode: 'basic' | 'advanced';
    to_mode: 'basic' | 'advanced';
    during_session: boolean;
  };
  // Setup wizard (spec §1.9)
  'setup_started': { variant: 'first-run' | 'rerun' };
  'setup_step_viewed': { step: number; step_id: string };
  'setup_abandoned': { step: number };
  'setup_completed': {
    scenario: string;
    provider_path: string;
    provider: string;
    source_language: string;
    target_language: string;
    credentials_pending: boolean;
    /** The line-up Finish wrote: a provider id per stage. */
    stages: { transcription: string; translation: string; speech: string };
  };
  'push_to_talk_used': {
    session_id: string;
    hold_duration_ms: number;
    mode: 'push-to-talk' | 'push-to-translate';
  };
  'text_input_sent': {
    session_id: string;
    provider: string;
    stages?: SessionStages;
    text_length: number;
  };
  'speech_mode_changed': {
    provider: string;
    stages?: SessionStages;
    from_mode: string;
    to_mode: string;
  };
  'session_control_clicked': {
    action: 'start' | 'stop' | 'cancel';
    /** `window`: the Electron window closing, or an update installing, ended the run. */
    method: 'button' | 'keyboard' | 'window';
  };
  'panel_viewed': {
    panel_name: 'main' | 'settings' | 'audio' | 'logs';
    view_duration_ms?: number;
  };
  'help_accessed': {
    help_type: 'onboarding' | 'tutorial' | 'documentation';
    source: string;
  };
  
  // Performance metrics
  'performance_metric': {
    metric_name: string;
    value: number;
    unit?: string;
    percentile?: number;
  };
  'latency_measurement': {
    operation: 'api_call' | 'audio_processing' | 'translation' | 'websocket';
    latency_ms: number;
    provider?: string;
  };
  'connection_status': {
    status: 'connected' | 'disconnected' | 'reconnecting';
    provider: string;
    stages?: SessionStages;
    /** On `disconnected` only: the session's length. */
    duration_ms?: number;
    /** The leg; absent in events from before the session runner. */
    channel?: 'speaker' | 'participant';
  };
  
  // Error tracking
  'error_occurred': {
    error_type: string;
    error_message: string;
    component?: string;
    severity: 'low' | 'medium' | 'high' | 'critical';
    provider?: string;
    stages?: SessionStages;
    recoverable: boolean;
  };
  'api_error': {
    provider: string;
    stages?: SessionStages;
    endpoint?: string;
    status_code?: number;
    /** Provider wire code as sent: '503', '408', 'socket_error', … Kept a
     *  string because the codes that matter are not all numeric, and one
     *  field beats a numeric/symbolic pair. */
    error_code?: string;
    error_message: string;
    error_type: 'auth' | 'rate_limit' | 'network' | 'server' | 'client' | 'device';
    /** Which audio leg reported it: 'speaker' (microphone) or 'participant'
     *  (far end / system audio). Split Both mode runs the two as independent
     *  provider streams that fail independently, so an untagged api_error
     *  cannot distinguish "the whole session died" from "one direction died".
     *  Optional: errors raised before any leg exists carry no channel. */
    channel?: 'speaker' | 'participant';
  };
  'audio_error': {
    error_type: 'device_access' | 'processing' | 'playback' | 'recording';
    error_message: string;
    device_info?: string;
  };

  // LAN caption sharing (spec 2026-10-04 §7.5): host side only, no content.
  'caption_share_started': { address_kind: 'wifi' | 'wired' | 'other' | 'virtual' };
  'caption_share_ended': { duration_ms: number; peak_viewers: number };

  // Readings (#545, spec 2026-10-15 R16): the switch only.
  'readings_changed': { surface: 'conversation' | 'subtitle'; language: string; enabled: boolean };

  // Screen context (spec 2026-10-22 §3.6): the kind of area and where, never a title or a pixel.
  /** A run went running with a capture area: once per run. */
  'screen_context_on': { session_id: string; provider: string; stages?: SessionStages; source_kind: 'window' | 'screen' | 'tab'; platform: string };
  /** A leg was told its capture area is gone (the adapter's `screen_context_lost` degradation), beside its `api_error`. */
  'screen_context_lost': { session_id: string; provider: string; stages?: SessionStages; channel: LegName };

  // Extension specific events
  'extension_installed': { extension_version: string };
  'extension_uninstalled': { extension_version: string };
  'extension_popup_opened': {
    is_supported_site: boolean;
    hostname: string | null;
    browser_type?: string;
  };
  'extension_popup_supported_state_shown': {
    hostname: string;
    site_name: string;
  };
  'extension_popup_unsupported_state_shown': {
    hostname: string;
    supported_sites_count: number;
  };
  'extension_popup_error': {
    error_type: string;
    error_message?: string;
  };
  'extension_side_panel_opened': {
    trigger: 'popup' | 'action' | 'context_menu';
    site?: string;
  };
  'extension_side_panel_closed': {
    duration_ms: number;
  };
  'extension_site_navigated': {
    from_site?: string;
    to_site: string;
    navigation_source: 'popup' | 'link';
  };
  'extension_permissions_requested': {
    permission_type: string;
    granted: boolean;
  };
  
  // Feature adoption
  'feature_discovered': {
    feature_name: string;
    discovery_method: 'onboarding' | 'exploration' | 'documentation';
  };
  'feature_first_use': {
    feature_name: string;
    time_since_install_hours?: number;
  };
  /** The sentence segmentation pack: three punctuation models, one opt-in
   *  download. 'cancelled' is the user turning the toggle back off mid-fetch. */
  'segmentation_models_download': { size_mb: number; result: 'ok' | 'error' | 'cancelled'; duration_ms: number };
  /** One punctuation model reaching memory. The backend is the fact worth
   *  having: a WASM fallback is several times slower than WebGPU. */
  'segmentation_model_load': { model: string; backend: 'webgpu' | 'wasm'; load_ms: number; result: 'ok' | 'error' };

  // Authentication events
  'sign_in_attempted': { method: 'email' };
  'sign_in_succeeded': { method: 'email' };
  'sign_in_failed': { method: 'email'; error_type: 'invalid_credentials' | 'network' | 'rate_limit' | 'server' };
  'sign_up_attempted': { method: 'email' };
  'sign_up_succeeded': { method: 'email' };
  'sign_up_failed': { method: 'email'; error_type: string };
  'sign_out_clicked': Record<string, never>;
  'sign_out_succeeded': Record<string, never>;
  'sign_out_failed': { error_code?: number };
  // The server rejected a session the app still believed in — almost always
  // because the user signed out in the dashboard tab the app opened, which
  // drops the shared cookie. Worth counting: it is invisible to the user
  // until something fails, and the rate tells us how often that path is hit.
  'session_expired_detected': { source: 'one_time_token' };

  // Password reset events
  'password_reset_initiated': Record<string, never>;
  'otp_requested': Record<string, never>;
  'otp_request_succeeded': Record<string, never>;
  'otp_request_failed': { error_type: 'rate_limit' | 'invalid_email' | 'network' | 'server' };
  'otp_resend_clicked': Record<string, never>;
  'password_reset_submitted': Record<string, never>;
  'password_reset_succeeded': Record<string, never>;
  'password_reset_failed': { error_type: 'invalid_otp' | 'expired_otp' | 'validation_error' | 'network' };

  // Email verification events
  'email_verification_requested': { trigger: 'manual' | 'auto' };
  'email_verification_sent': Record<string, never>;
  'email_verification_failed': { error_type: 'rate_limit' | 'network' };
  'email_verification_completed': Record<string, never>;

  // User profile events
  'user_profile_loaded': { has_subscription: boolean; email_verified: boolean };
  'user_profile_refresh_clicked': Record<string, never>;
  'account_management_clicked': Record<string, never>;
  /**
   * Notes written for a meeting (after a session, from History, again from a newer transcript): counted by service,
   * outcome and time; never the text, the service's answer or a record id. `service`: the line-up's notes service,
   * `own` when it did not name one, `none` when none is set up. A `sign_in` failure: Kizuna AI writes the notes and the
   * user is signed out (`no_service`: nothing else is missing but a service).
   */
  'notes_started': { service: string };
  'notes_finished': { outcome: 'complete' | 'failed' | 'cancelled'; failure?: 'no_service' | 'sign_in' | 'service' | 'error'; service: string; duration_ms: number };
  /**
   * A file turned into a transcript: imported as a new record, or a record's recording transcribed again. Counted by
   * kind, who paid (`hosted`: Kizuna AI), how it ended, a failure's code and the time taken; never the file or its text.
   */
  'file_job_started': { kind: 'import' | 'transcribe' };
  'file_job_finished': { kind: 'import' | 'transcribe'; hosted: boolean; outcome: 'complete' | 'failed' | 'cancelled'; failure?: string; duration_ms: number };
  /** One session's live notes: updates run, kept, given up, and their mean time; never the text. Sent when they end. */
  'live_notes_summary': { service: string; updates: number; accepted: number; given_up: number; avg_latency_ms: number };
  /**
   * One finished try of the latency trial, also one that was stopped or failed; a dropped one sends nothing. Numbers and
   * ids only: never the text, the languages or the sound. `providers`: who ran each stage, '' for a stage that did not
   * run. `output`: whether the times are of the translation's sound or of its text, which is there sooner. Times are
   * whole ms, null where the client cannot tell. `hint_applied`: the setting a hint changed since the try before, by its
   * id, never its value.
   */
  'latency_trial': {
    providers: Record<RunStage, string>;
    side: LegName;
    turn_mode: TurnMode;
    kind: Timeline['kind'];
    output: 'sound' | 'text';
    recording: 'new' | 'repeat';
    first_ms: number | null;
    average_ms: number | null;
    after_stop_ms: number | null;
    cuts: number;
    end: Try['end'];
    hint_applied?: string;
  };
  /** Where the Top up was clicked: the account popover, the status line above Start, or a notice row in the conversation. */
  'top_up_clicked': { source: 'account_popover' | 'status_line' | 'notice' };
  /**
   * The status line began saying that the balance keeps Start from starting: `reason` is its code (the gate's
   * `balance_below_floor`, the server's `insufficient_balance`, or an organization's). Once each time it appears.
   */
  'start_blocked': { reason: string };
  'subscription_management_clicked': Record<string, never>;

  // Feature prompts (spec 2026-12-01): which prompt, which action, and where History or a notes switch was used from;
  // never text, a record id or a link.
  /** A prompt came on screen: once per launch per prompt. */
  'prompt_shown': { prompt: PromptName };
  'prompt_clicked': { prompt: PromptName; action: PromptAction };
  'prompt_dismissed': { prompt: PromptName };
  'history_opened': { source: HistoryOpenSource };
  'live_notes_toggled': { on: boolean; source: NotesToggleSource };
  'notes_after_session_toggled': { on: boolean; source: NotesToggleSource };

  // Navigation events
  'forgot_password_link_clicked': Record<string, never>;
  'sign_up_link_clicked': Record<string, never>;
  'sign_in_link_clicked': Record<string, never>;
}

// Sensitive fields that should be excluded from analytics
const SENSITIVE_FIELDS = [
  'email', 'phone', 'address', 'ip', 'password', 'token',
  'audio_content', 'translation_text', 'user_input', 'api_key'
];

// Function to sanitize data before sending to analytics
function sanitizeData(data: Record<string, any>): Record<string, any> {
  const sanitized = { ...data };
  
  for (const field of SENSITIVE_FIELDS) {
    if (field in sanitized) {
      delete sanitized[field];
    }
  }
  
  return sanitized;
}

// Function to sync PostHog distinct_id to background script in extension environment
export async function syncDistinctIdToBackground(posthogInstance?: any): Promise<void> {
  // Only run in extension environment
  if (getPlatform() !== 'extension') {
    return;
  }

  try {
    // Get PostHog distinct_id from provided posthog instance
    let distinctId = null;
    
    // posthog-js-lite uses getDistinctId() method (no underscore)
    if (posthogInstance && typeof posthogInstance.getDistinctId === 'function') {
      distinctId = posthogInstance.getDistinctId();
    }
    
    // Send message to background script to update uninstall URL
    (window as any).chrome.runtime.sendMessage({
      type: 'UPDATE_UNINSTALL_URL',
      distinct_id: distinctId
    }, () => {
      const lastError = (window as any).chrome.runtime.lastError;
      if (lastError) {
        reportWarning('Analytics', `Failed to sync the analytics identity to the background: ${describeCause(lastError)}`, { cause: lastError, dedupeKey: 'analytics.syncDistinctId' });
      }
    });
  } catch (error) {
    reportWarning('Analytics', `Failed to sync the analytics identity to the background: ${describeCause(error)}`, { cause: error, dedupeKey: 'analytics.syncDistinctId' });
  }
}

/**
 * Person traits for an identified user, with the address attached under both
 * names PostHog uses.
 *
 * Both copies are added AFTER sanitisation on purpose: 'email' is in
 * SENSITIVE_FIELDS, so a plain trait of that name would be stripped before it
 * could leave. `$email` is what PostHog's user lookup reads; the unprefixed
 * `email` is what the person list displays and filters on. With only `$email`
 * set, a person falls back to whatever `name` holds -- which is how a reporter
 * ended up unfindable by the address their bug report came from.
 */
export function buildIdentifyTraits(
  sanitizedTraits: Record<string, any>,
  email?: string,
): Record<string, any> {
  if (!email) return sanitizedTraits;
  return { ...sanitizedTraits, email, $email: email };
}

// Custom hook for analytics
export function useAnalytics() {
  const posthog = usePostHog();

  const trackEvent = <T extends keyof AnalyticsEvents>(
    eventName: T,
    properties: AnalyticsEvents[T]
  ) => {
    try {
      if (posthog) {
        const sanitizedProperties = sanitizeData(properties as Record<string, any>);
        posthog.capture(eventName, sanitizedProperties);
        
        // Sync distinct_id to background script after tracking events
        // Use a small delay to ensure PostHog has processed the event
        setTimeout(() => {
          syncDistinctIdToBackground(posthog);
        }, 100);
      }
    } catch (error) {
      // Every event passes through here, so a broken client would fail on each one.
      reportWarning('Analytics', `Failed to track an analytics event: ${describeCause(error)}`, { cause: error, dedupeKey: 'analytics.trackEvent' });
    }
  };

  /**
   * Identify a user with PostHog
   * @param userId - The user's unique ID
   * @param email - The user's email (stored as $email in PostHog, a special property)
   * @param traits - Additional user properties (will be sanitized)
   */
  const identifyUser = (userId: string, email?: string, traits?: Record<string, any>) => {
    try {
      if (posthog) {
        const sanitizedTraits = traits ? sanitizeData(traits) : {};
        posthog.identify(userId, buildIdentifyTraits(sanitizedTraits, email));

        // Sync distinct_id to background script after identifying user
        setTimeout(() => {
          syncDistinctIdToBackground(posthog);
        }, 100);
      }
    } catch (error) {
      reportWarning('Analytics', `Failed to identify the user for analytics: ${describeCause(error)}`, { cause: error });
    }
  };

  /**
   * Drop the current identity and start a fresh anonymous one.
   *
   * The counterpart to identifyUser, and what sign-out was missing: the
   * distinct_id bound at sign-in otherwise stays bound, so on a shared machine
   * the next person's events are attributed to the previous user. That is worse
   * than missing data — nothing on the event says which of them produced it, so
   * it cannot be separated afterwards.
   *
   * The background sync matters as much as the reset does in the extension: the
   * background script holds a copy of the distinct_id for the uninstall survey
   * URL, so a stale one attributes an uninstall to whoever signed out earlier.
   */
  const resetUser = () => {
    try {
      if (posthog) {
        posthog.reset();

        // The same hand-off identifyUser uses: the background script is a
        // separate context and reads the id after local state has settled.
        setTimeout(() => {
          syncDistinctIdToBackground(posthog);
        }, 100);
      }
    } catch (error) {
      // A warning, not an error: the sign-out itself succeeded. What failed is
      // only that this browser goes on reporting under the old identity.
      reportWarning('Analytics', `Failed to reset the analytics identity: ${describeCause(error)}`, { cause: error });
    }
  };

  const setUserProperties = (properties: Record<string, any>) => {
    try {
      if (posthog) {
        const sanitizedProperties = sanitizeData(properties);
        posthog.identify(posthog.getDistinctId(), { $set: sanitizedProperties });
      }
    } catch (error) {
      reportWarning('Analytics', `Failed to set analytics user properties: ${describeCause(error)}`, { cause: error });
    }
  };

  // Development helpers
  const enableCapturing = () => {
    if (isDevelopment() && posthog) {
      posthog.optIn();
    }
  };

  const disableCapturing = () => {
    if (isDevelopment() && posthog) {
      posthog.optOut();
    }
  };

  const isCapturingEnabled = () => {
    // posthog-js-lite doesn't have has_opted_out_capturing, we'll assume opted in unless explicitly opted out
    // This is a simplified implementation - you might want to track opt-out state separately
    return posthog ? true : false;
  };

  // Helper function to get current distinct_id
  const getDistinctId = () => {
    try {
      if (posthog && posthog.getDistinctId) {
        return posthog.getDistinctId();
      }
      return null;
    } catch (error) {
      reportWarning('Analytics', `Failed to read the analytics identity: ${describeCause(error)}`, { cause: error });
      return null;
    }
  };

  // Sync function that uses the current posthog instance
  const syncDistinctId = () => syncDistinctIdToBackground(posthog);

  return {
    trackEvent,
    identifyUser,
    resetUser,
    setUserProperties,
    syncDistinctIdToBackground: syncDistinctId,
    getDistinctId,
    // Development helpers (only available in development)
    ...(isDevelopment() && {
      enableCapturing,
      disableCapturing,
      isCapturingEnabled,
    }),
  };
}
