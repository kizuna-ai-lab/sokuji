// src/lib/prompts/testing.ts
//
// For tests: an app state and the facts the prompts read, with everything in place for a prompt unless a test says
// otherwise.
import { DEFAULT_FLAGS, type PromptEnv, type PromptFacts, type PromptFlags } from './coordinator';

/**
 * Ready, idle, on the main screen with nothing over it; live notes off and usable, import ready, nothing imported, no
 * beta, nothing on the WASM/WebGPU engine to move.
 */
export function testEnv(over: Partial<PromptEnv> = {}): PromptEnv {
  return {
    ready: true,
    idle: true,
    mainScreen: true,
    covered: false,
    liveNotes: { on: false, explained: false, access: 'ready' },
    importAccess: { ready: true },
    imported: false,
    betaOffered: false,
    localEngine: false,
    ...over,
  };
}

/** `testEnv()` on a launch that may show the card, with nothing stored and no platform open. */
export function testFacts(over: Partial<PromptFacts> = {}, flags: Partial<PromptFlags> = {}): PromptFacts {
  return { ...testEnv(), cardLaunch: true, platforms: [], ...over, flags: { ...DEFAULT_FLAGS, ...over.flags, ...flags } };
}
