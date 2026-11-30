// src/lib/words/entry.ts
//
// One word list entry (see list.ts), in a module that imports nothing: the services' builders (forService.ts) read
// it, and the mobile app type-checks those builders through vendor/sokuji, so nothing they reach may pull in the
// settings storage, even as a type.

/** How a word is written, optionally its translation and what it is often heard as. */
export interface WordEntry {
  written: string;
  translation?: string;
  heardAs?: string;
}
