// src/lib/prompts/names.ts
//
// The names the prompts' analytics events carry: which prompt, which action, and where History or a notes switch was
// used from. Names only, never text, a record id or a link.

/** Every prompt: the card (①), the idle live-notes hint (②), the saved row (③), History's dot and tip (④), the beta
 *  dialog (⑤), the beta idle hint (⑥), the record page's hint (⑦) and the reminder that the WASM/WebGPU engine is no
 *  longer updated. */
export type PromptName =
  | 'local_engine'
  | 'try_features'
  | 'live_notes_idle'
  | 'saved_to_history'
  | 'history_dot'
  | 'history_tip'
  | 'mobile_beta'
  | 'mobile_beta_hint'
  | 'record_hint';

/** What a prompt's button did. */
export type PromptAction =
  | 'live_notes'
  | 'sign_in'
  | 'import'
  | 'import_needs'
  | 'mobile_beta'
  | 'see_all'
  | 'turn_on'
  | 'open_record'
  | 'how_to_join'
  | 'copy_link'
  | 'open_history'
  | 'show_me';

/** Where History was opened from. */
export type HistoryOpenSource = 'title_bar' | 'saved_row' | 'try_features' | 'live_notes_panel';

/** Where a notes switch was turned on or off from. */
export type NotesToggleSource = 'settings' | 'try_features' | 'idle_prompt';
