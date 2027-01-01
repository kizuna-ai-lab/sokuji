# Sokuji Analytics Events Documentation

This document provides a comprehensive overview of all analytics events tracked in the Sokuji real-time translation application. All events are sent to PostHog for product analytics.

## Table of Contents
1. [Application Lifecycle Events](#application-lifecycle-events)
2. [Onboarding Events](#onboarding-events)
3. [Translation Session Events](#translation-session-events)
4. [Audio Device Management Events](#audio-device-management-events)
5. [Settings & Configuration Events](#settings--configuration-events)
6. [User Interaction Events](#user-interaction-events)
7. [Performance & Latency Events](#performance--latency-events)
8. [Error Tracking Events](#error-tracking-events)
9. [Extension-Specific Events](#extension-specific-events)
10. [Feature Adoption Events](#feature-adoption-events)

## Application Lifecycle Events

### `app_startup`
**Description**: Tracked when the application starts  
**Properties**:
- None (version and platform are in Super Properties)

### `app_shutdown`
**Description**: Tracked when the application is closed  
**Properties**:
- `session_duration` (number): Total time the app was open in milliseconds

## Onboarding Events

### `onboarding_started`
**Description**: User begins the onboarding flow  
**Properties**:
- `is_first_time_user` (boolean): Whether this is the user's first time
- `onboarding_version` (string): Version of the onboarding flow

### `onboarding_completed`
**Description**: User completes or skips onboarding  
**Properties**:
- `completion_method` ('finished' | 'skipped'): How onboarding ended
- `steps_completed` (number): Number of steps completed
- `total_steps` (number): Total number of steps
- `duration_ms` (number): Time spent in onboarding
- `onboarding_version` (string): Version of the onboarding flow

### `onboarding_step_viewed`
**Description**: User views a specific onboarding step  
**Properties**:
- `step_index` (number): Zero-based index of the step
- `step_target` (string): DOM selector of the highlighted element
- `step_title` (string): Title of the step

## Translation Session Events

### `translation_session_start`
**Description**: User starts a translation session  
**Properties**:
- `source_language` (string): Source language code
- `target_language` (string): Target language code
- `session_id` (string): Unique session identifier
- `provider` (string): AI provider (openai, gemini, comet_api, palabra_ai)
- `model` (string, optional): Model name
- `vad_mode` (string, optional): Voice activity detection mode
- `asr_model` (string, optional): Speaker leg's ASR model — local providers only
- `translation_model` (string, optional): Speaker leg's translation model, or `'unknown'`. In a mixed session (one side only transcribes) it is the translating leg's
- `tts_model` (string, optional): Speaker leg's TTS model, or `'none'`. In a mixed session it is the translating leg's
- `participant_asr_model` (string, optional): Participant leg's own ASR model; absent unless that leg started
- `participant_translation_model` (string, optional): Participant leg's own translation model, or `'none'`
- `noise_suppression_enabled` (boolean, optional): Whether noise suppression is on
- `noise_suppression_mode` (string, optional): Noise suppression mode
- `echo_cancellation_enabled` (boolean, optional): Whether echo cancellation is on
- `real_voice_passthrough_enabled` (boolean, optional): Whether the speaker hears their own voice
- `transport` (string, optional): `'websocket'` or `'webrtc'`
- `platform` (string, optional): `'app'`, `'extension'` or `'web'`
- `input_device_on` (boolean, optional): Whether the microphone is unmuted
- `monitor_device_on` (boolean, optional): Whether the monitor output is unmuted
- `channels` (string[], optional): Which legs started — `['speaker']`, `['participant']` or both
- `transcribed_only_sides` (string[], optional): In a Both session where one side's Translate is off, that side — `['speaker']` or `['participant']`. Absent when every side translates, and when neither does
- `sentence_segmentation_enabled` (boolean, optional): The sentence segmentation toggle
- `sentence_segmentation_active` (boolean, optional): Toggle on AND all three punctuation models on disk — the only one of the two that says whether this session could seal anything
- `sentence_segmentation_chunk_sentences` (number, optional): Sentences per bubble, 1-5

### `translation_session_end`
**Description**: Translation session ends  
**Properties**:
- `session_id` (string): Unique session identifier
- `duration` (number): Session duration in milliseconds
- `translation_count` (number): Number of translations performed
- `provider` (string): AI provider used
- `error_count` (number, optional): Number of errors during session
- `segmentation_seals` (object, optional): Seals by reason, per leg — keys are `<leg>_<reason>` with reason one of `sentences`, `length`, `end`, e.g. `{ speaker_sentences: 12, speaker_length: 3 }`; values are counts
- `segmentation_model_calls` (object, optional): Punctuation model calls, keyed by leg, e.g. `{ speaker: 40 }`
- `segmentation_terminals_per_100` (object, optional): Sentence terminals per 100 raw characters, keyed `<leg>_<asr model>_<language>` — the measure of where punctuation is actually absent. Measured on the ASR's own text, before the stage inserts anything. The ASR model is `unknown` for a provider that names no model of its own; `provider` above is what tells those apart. Only sessions where the stage was active report this at all, so read it against `sentence_segmentation_active` on the matching `translation_session_start`.

### `playback_speed`
**Description**: Sent at the end of a session, just before `translation_session_end`, once per voice that played translated speech (none for a voice that played nothing). It says how far playback fell behind and what auto speed (trimming long pauses, speeding playback up to the chosen maximum) did about it. Reported in fixed mode too (`speed_mode: fixed`). There the rates are the client's stretch only, as actually played. Its target is the fixed speed, capped at the service's speed limit when it has one, over the speed the engine already spoke at. A clip the stage could not stretch in time (for example a short clip still in the stretcher's start-up when the wait for more audio ran out) plays at 1 and counts as 1. A voice that spoke at the fixed speed itself (Edge, Local Inference, a Local Native voice that honours speed) reports 1, and Soniox at fixed 1.5 (engine 1.3) about 1.15. Numbers, booleans and ids only; never text. Seconds are rounded to 0.01, milliseconds to integers.  
**Properties**:
- `session_id` (string): Unique session identifier
- `provider` (string): The provider that transcribes
- `stages` (object, optional): Who serves each stage (`transcription`, `translation`, `speech`)
- `channel` (string): The voice, `speaker` or `participant`
- `speed_mode` (string): The playback speed mode the run used, `auto` or `fixed`
- `speed_setting` (number): The mode's number: the highest total speed (1.1 to 2.0) in `auto`, the requested fixed speed (0.5 to 2.0) in `fixed`; a service with a speed limit plays at most that limit
- `server_paced` (boolean): The voice's provider paces its own speech (false today: no provider supplies this)
- `clips` (number): Clips the voice played
- `received_s` (number): Seconds of speech received
- `played_s` (number): Seconds of speech enqueued after trimming and stretching
- `trimmed_s` (number): Seconds removed by trimming long pauses
- `stretched_s` (number): Seconds of speech that went through the speed-up
- `rate_mean` (number): The client playback rate, weighting each clip by its seconds left after trimming (all of a clip's seconds when nothing was trimmed); 1 when every clip played at the speed it was received, below 1 when the client slowed the received speech down (a fixed speed under 1× from a service that did not speak at it)
- `rate_max` (number): The highest playback rate reached
- `engine_rate_mean` (number, optional): The speed factor the provider's engine made the speech at, weighted the same way as `rate_mean`. Averaged over all of the voice's clips, counting a clip without an engine factor as 1. Only for a voice whose provider carried one (Soniox)
- `engine_rate_max` (number, optional): The highest such factor
- `hinted_refs` (number): Sentences that got a per-sentence speed-up hint
- `stretch_entries` (number): Times the speed-up started on the voice
- `stretch_exits` (number): Times it stopped
- `starved_flushes` (number): Times the speed-up was flushed because the voice ran out of audio to hold
- `backlog_p50_ms` / `backlog_p95_ms` / `backlog_max_ms` (number): Queued speech when each clip arrived (median, 95th percentile by nearest rank, maximum)
- `lag_p50_ms` / `lag_p95_ms` / `lag_max_ms` (number, optional): How far behind its source each sentence's voice ended: the scheduled end of the sentence's last clip minus where its source's heard speech ended. Only where the source has heard pieces (Soniox, Local Inference, Local Native); absent otherwise
- `lag_refs` (number): Sentences the lag figures cover
- `arrival_rate` (number): Seconds of speech received per second between the first and last arrival; 0 with fewer than two clips
- `arrival_rate_max_5s` (number): The most speech received in any 5 second window ending at an arrival, per second
- `stretch_fallbacks` (number): Clips played at normal speed because the speed-up failed

**Lag caveat**: for the two local providers the source span runs from the start of voice detection (with its pre-pad) to the end of it (after its trailing silence), so the source appears to end later than the speaker stopped, and lag reads smaller than it is. Soniox's span is word-accurate.  
**Not the same as**: `translation_completed.latency_ms`, which measures text translation (item created to completed). Playback lag is how far the spoken translation trails the speaker.

### `translation_completed`
**Description**: Individual translation completed  
**Properties**:
- `session_id` (string): Session identifier
- `source_language` (string): Source language code
- `target_language` (string): Target language code
- `latency_ms` (number): Translation latency in milliseconds. Measured from the item's `createdAt` to the first update that shows it `completed`, so on a session whose `translation_session_start` carries `sentence_segmentation_active: true` it also contains the stage's punctuation fill-in wait (up to 1 s, `FILL_IN_BUDGET_MS`): the seven server-definite clients flip the item to `completed` only after that call returns. Compare stage-on against stage-off sessions with that in mind.
- `provider` (string): AI provider used

## Audio Device Management Events

### `audio_device_changed`
**Description**: User changes audio input/output device  
**Properties**:
- `device_type` ('input' | 'output'): Type of device changed
- `device_name` (string, optional): Name of the new device
- `change_type` ('selected' | 'connected' | 'disconnected'): Type of change
- `during_session` (boolean): Whether change happened during active session

### `audio_quality_metric`
**Description**: Periodic audio quality measurements  
**Properties**:
- `quality_score` (number): Audio quality score (0-100)
- `latency` (number): Audio processing latency
- `echo_cancellation_enabled` (boolean): Echo cancellation status
- `noise_suppression_enabled` (boolean): Noise suppression status

### `audio_passthrough_toggled`
**Description**: User toggles real voice passthrough  
**Properties**:
- `enabled` (boolean): Whether passthrough was enabled
- `volume_level` (number): Volume level (0-0.6)

### `virtual_device_warning`
**Description**: User attempts to select virtual device  
**Properties**:
- `device_type` ('input' | 'output'): Type of virtual device
- `action_taken` ('ignored' | 'changed_device'): User's response

## Settings & Configuration Events

### `settings_modified`
**Description**: User modifies any setting  
**Properties**:
- `setting_name` (string): Name of the setting changed
- `old_value` (any, optional): Previous value
- `new_value` (any, optional): New value
- `provider` (string, optional): Provider if provider-specific setting
- `category` ('api' | 'audio' | 'language' | 'advanced'): Setting category

### `language_changed`
**Description**: User changes language settings  
**Properties**:
- `from_language` (string, optional): Previous language
- `to_language` (string): New language
- `language_type` ('source' | 'target' | 'ui'): Type of language setting

### `provider_switched`
**Description**: User switches AI provider  
**Properties**:
- `from_provider` (string): Previous provider
- `to_provider` (string): New provider
- `during_session` (boolean): Whether switch happened during active session

### `session_preset_created`
**Description**: User saves the current settings of "Session and audio" and "Word list and background" as a new session preset  
**Properties**:
- `preset_count` (number): Number of presets after this one was made

### `session_preset_switched`
**Description**: User switches to another session preset (sent once its values are applied, also when part of that failed)  
**Properties**:
- `preset_count` (number): Number of presets
- `surface` ('settings' | 'footer'): Where the switch was made: a settings page's title row, or the main screen's footer

Counts only: a preset's name and its setting values are never sent.

### `api_key_validated`
**Description**: API key validation attempt  
**Properties**:
- `provider` (string): Provider being validated
- `success` (boolean): Whether validation succeeded
- `error_type` (string, optional): Type of validation error

## User Interaction Events

### `ui_interaction`
**Description**: General UI interaction tracking  
**Properties**:
- `component` (string): Component name
- `action` (string): Action performed
- `element` (string, optional): Specific element interacted with
- `value` (any, optional): Value associated with interaction

### `push_to_talk_used`
**Description**: User uses push-to-talk feature  
**Properties**:
- `session_id` (string): Session identifier
- `hold_duration_ms` (number): How long button was held

### `session_control_clicked`
**Description**: User clicks session start/stop button  
**Properties**:
- `action` ('start' | 'stop'): Action performed
- `method` ('button' | 'keyboard'): How action was triggered

### `panel_viewed`
**Description**: User views different panels  
**Properties**:
- `panel_name` ('main' | 'settings' | 'audio' | 'logs'): Panel viewed
- `view_duration_ms` (number, optional): How long panel was viewed

### `help_accessed`
**Description**: User accesses help resources  
**Properties**:
- `help_type` ('onboarding' | 'tutorial' | 'documentation'): Type of help
- `source` (string): Where help was accessed from

## Performance & Latency Events

### `performance_metric`
**Description**: General performance measurements  
**Properties**:
- `metric_name` (string): Name of the metric
- `value` (number): Metric value
- `unit` (string, optional): Unit of measurement
- `percentile` (number, optional): Percentile for statistical metrics

### `latency_measurement`
**Description**: Specific latency measurements  
**Properties**:
- `operation` ('api_call' | 'audio_processing' | 'translation' | 'websocket'): Operation type
- `latency_ms` (number): Latency in milliseconds. For `operation: 'translation'` this is the same figure as `translation_completed.latency_ms` and carries the same caveat: on a session with `sentence_segmentation_active: true` it includes the stage's punctuation fill-in wait, up to 1 s.
- `provider` (string, optional): Provider if applicable

### `latency_trial`
**Description**: One finished try of the latency trial (Settings, the Trial tab), sent once when the try is kept, also when it was stopped or failed. A try that was dropped, or a recording that made none, sends nothing. A try sends none of a session's events. Numbers and ids only; never text, languages, sound or a setting's value.  
**Properties**:
- `providers` (object): Provider id of each stage (`transcription`, `translation`, `speech`); an empty string for a stage that did not run
- `side` ('speaker' | 'participant'): Whose speech was tried
- `turn_mode` ('auto' | 'push-to-talk' | 'push-to-translate'): The turn mode the try ran in
- `kind` ('cut' | 'stream'): Whether the service cuts the speech into sentences, or never does
- `output` ('sound' | 'text'): Whether the translation was spoken or only shown. Text is there sooner than sound, so compare the three times below only among tries of one kind
- `recording` ('new' | 'repeat'): Whether the user spoke during the try, or an earlier recording was run again
- `first_ms` (number | null): From the first word to the first translated sound. With `output: 'text'`, "shown" takes the place of "heard" in all three times. Whole milliseconds, like the two below; null when it is not known
- `average_ms` (number | null): From the start of a sentence to the start of its sound, the mean. Always null for `stream`
- `after_stop_ms` (number | null): From the last word to the end of the translated sound
- `cuts` (number): Pieces the speech was cut into; 0 for `stream`
- `end` ('quiet' | 'stopped' | 'limit' | 'failed'): How the try ended: by itself, by the user, two minutes after the recording, or with its run
- `hint_applied` (string, optional): Id of the setting that a hint's button changed since the try before, e.g. `soniox.speechWaitMs` or `autoMaxSpeed`. Absent when none was, or when it was taken back

### `connection_status`
**Description**: Connection state changes  
**Properties**:
- `status` ('connected' | 'disconnected' | 'reconnecting'): Connection status
- `provider` (string): Provider connection
- `duration_ms` (number, optional): Connection duration

## Error Tracking Events

### `error_occurred`
**Description**: General error tracking  
**Properties**:
- `error_type` (string): Type of error
- `error_message` (string): Error message
- `component` (string, optional): Component where error occurred
- `severity` ('low' | 'medium' | 'high' | 'critical'): Error severity
- `provider` (string, optional): Provider if applicable
- `recoverable` (boolean): Whether error is recoverable

### `api_error`
**Description**: API-specific errors  
**Properties**:
- `provider` (string): API provider
- `endpoint` (string, optional): API endpoint
- `status_code` (number, optional): HTTP status code
- `error_code` (string, optional): Provider or transport error code as sent — `'503'`, `'408'`, `'socket_error'`. A string because the codes that matter are not all numeric
- `error_message` (string): Error message. Clients that localize their user-facing text send the untranslated original separately, so this field stays comparable across UI languages. Not a guarantee for every event — a client that neither localizes nor supplies an original falls through to whatever it put in the error, so treat cross-language comparability as true for the paths that opt in, not as a property of the event
- `error_type` ('auth' | 'rate_limit' | 'network' | 'server' | 'client' | 'device'): Error category. `'device'` is a session start that failed because a capture source would not open (a microphone, system audio, a tab), not the provider; its `error_code` is the source's notice code when it has one (`mic_in_use`, `mic_unreadable`, `mic_blocked`, `loopback_denied`), and its `error_message` keeps the browser's words (e.g. `NotReadableError: Audio capture device already in use`). Before 2026-10-13 these were sent as `'server'`

### `audio_error`
**Description**: Audio-related errors  
**Properties**:
- `error_type` ('device_access' | 'processing' | 'playback' | 'recording'): Error category
- `error_message` (string): Error message
- `device_info` (string, optional): Device information

## Extension-Specific Events

### `extension_installed`
**Description**: Extension installed  
**Properties**:
- `extension_version` (string): Version of extension

### `extension_uninstalled`
**Description**: Extension uninstalled  
**Properties**:
- `extension_version` (string): Version of extension

### `extension_popup_opened`
**Description**: Extension popup opened  
**Properties**:
- `is_supported_site` (boolean): Whether on supported site
- `hostname` (string | null): Current site hostname
- `browser_type` (string, optional): Browser type

### `extension_popup_supported_state_shown`
**Description**: Popup shows supported site state  
**Properties**:
- `hostname` (string): Site hostname
- `site_name` (string): Friendly site name

### `extension_popup_unsupported_state_shown`
**Description**: Popup shows unsupported site state  
**Properties**:
- `hostname` (string): Site hostname
- `supported_sites_count` (number): Number of supported sites

### `extension_popup_error`
**Description**: Error in extension popup  
**Properties**:
- `error_type` (string): Type of error
- `error_message` (string, optional): Error details

### `extension_side_panel_opened`
**Description**: Side panel opened  
**Properties**:
- `trigger` ('popup' | 'action' | 'context_menu'): How panel was opened
- `site` (string, optional): Current site

### `extension_side_panel_closed`
**Description**: Side panel closed  
**Properties**:
- `duration_ms` (number): How long panel was open

### `extension_site_navigated`
**Description**: User navigates to supported site  
**Properties**:
- `from_site` (string, optional): Previous site
- `to_site` (string): Target site
- `navigation_source` ('popup' | 'link'): Navigation source

### `extension_permissions_requested`
**Description**: Extension requests permissions  
**Properties**:
- `permission_type` (string): Type of permission
- `granted` (boolean): Whether permission was granted

## Feature Adoption Events

### `feature_discovered`
**Description**: User discovers a feature  
**Properties**:
- `feature_name` (string): Name of feature
- `discovery_method` ('onboarding' | 'exploration' | 'documentation'): How discovered

### `feature_first_use`
**Description**: First time feature is used  
**Properties**:
- `feature_name` (string): Name of feature
- `time_since_install_hours` (number, optional): Hours since installation

### `segmentation_models_download`
**Description**: The sentence segmentation pack — three punctuation models, one opt-in download — finished, from either the confirmation dialog or the settings status line's Retry  
**Properties**:
- `size_mb` (number): Size of the whole pack in MB (1024 base, the same number the confirmation dialog showed)
- `result` ('ok' | 'error' | 'cancelled'): `cancelled` is the user turning the toggle back off mid-fetch
- `duration_ms` (number): How long the download ran before it settled

### `segmentation_model_load`
**Description**: One punctuation model reached memory  
**Properties**:
- `model` (string): `fireredpunc`, `edge-punct-en` or `sat-3l-sm`
- `backend` ('webgpu' | 'wasm'): Which backend it loaded on — a WASM fallback is several times slower
- `load_ms` (number): Load time in milliseconds
- `result` ('ok' | 'error'): Only `ok` is emitted today; a failed load reaches the diagnostic log instead

## Super Properties

These properties are automatically included with every event:

- `app_version`: Application version
- `environment`: 'development' or 'production'
- `platform`: 'app' (Electron), 'extension', or 'web'
- `component`: Component sending the event (e.g., 'main', 'popup')

## Privacy Considerations

The following data is automatically sanitized before sending:
- Email addresses
- Phone numbers
- Physical addresses
- IP addresses
- Passwords and tokens
- Audio content
- Translation text
- User input
- API keys

All analytics are opt-in and respect user privacy preferences.
