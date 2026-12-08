// src/providers/nameKey.ts
//
// The translation key of a provider's name. Where the native engine is offered, the older local engine is no longer
// "This device" alone but the second of two ("This device (WASM/WebGPU)" beside "This device (Native)"); where it is
// not offered (the extension, or Local Native still flagged off), that engine keeps the name it always had.
import { presentProviders } from './registry';

/**
 * Whether the WASM/WebGPU engine is the one no longer updated here: wherever the native engine is offered, the desktop
 * app, the native one is developed and the older one gets no more updates (owner, 2026-12-09). The extension and the
 * web, which have no native engine, keep it as their one local engine, unmarked.
 */
export const localInferenceRetiring = (): boolean => presentProviders().some((p) => p.id === 'local_native');

export const providerNameKey = (id: string): string =>
  id === 'local_inference' && localInferenceRetiring()
    ? 'providers.local_inference.nameWithNative'
    : `providers.${id}.name`;
