import { describe, it, expect, vi } from 'vitest';

// Another platform supplies its own `Stretch` (stretch.ts): the stretcher's logic must load without the WASM module.
vi.mock('./signalsmithStretch.mjs', () => {
  throw new Error('signalsmithStretch.mjs was loaded');
});

describe('the stretcher logic without the WASM module', () => {
  it('loads voiceStretcher, stretchHandler and inlineStretch', async () => {
    await expect(import('./voiceStretcher')).resolves.toHaveProperty('VoiceStretcher');
    await expect(import('./stretchHandler')).resolves.toHaveProperty('createStretchHandler');
    await expect(import('./inlineStretch')).resolves.toHaveProperty('createInlineStretch');
  });

  it('would notice the WASM module being loaded', async () => {
    await expect(import('./streamingStretch')).rejects.toThrow();
  });
});
