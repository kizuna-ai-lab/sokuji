import { beforeEach, describe, expect, it } from 'vitest';
import { ledgerClaim, ledgerEffectiveReserve, ledgerReset, stageOfKey } from './ledger';

describe('ledger keyed per loaded model', () => {
  beforeEach(() => ledgerReset());

  it('treats a stage as loaded when any key of that stage is claimed', () => {
    ledgerClaim('asr|a.gguf|vulkan', 9);
    expect(ledgerEffectiveReserve('translate', { asr: 5, tts: 7 })).toBe(7);
  });

  it('still reserves the estimate of a stage with no claim', () => {
    expect(ledgerEffectiveReserve('translate', { asr: 5, tts: 7 })).toBe(12);
  });

  it('stageOfKey is the text before the first |', () => {
    expect(stageOfKey('asr|a|b')).toBe('asr');
    expect(stageOfKey('tts')).toBe('tts');
  });
});
