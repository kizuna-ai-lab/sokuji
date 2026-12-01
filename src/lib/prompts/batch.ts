// src/lib/prompts/batch.ts
//
// The card's batch id: changed when the card's items change, kept by patch releases. Not valid JSON on purpose, so the
// settings service reads it back as the string it stored. No imports: the end-to-end tests seed it.
export const FEATURE_BATCH = 'try-features-1';
