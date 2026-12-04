import { describe, expect, it } from 'vitest';
import { voiceRefusalReason } from './voiceRefusal';

describe('voiceRefusalReason', () => {
  it('is the engine\'s sentence for a refusal of the voice (sk_tts_set_voice, status -1: an invalid argument)', () => {
    expect(voiceRefusalReason(new Error("sk_tts_set_voice: zipvoice cannot read 'こ' (U+3053) (status -1)"))).toBe("zipvoice cannot read 'こ' (U+3053)");
  });

  it('strips every copy of the native function prefix, not just the first', () => {
    expect(voiceRefusalReason(new Error("sk_tts_set_voice: sk_tts_set_voice: zipvoice cannot read 'こ' (U+3053) in the reference clip's transcript: it reads Chinese characters and ASCII letters only (status -1)"))).toBe("zipvoice cannot read 'こ' (U+3053) in the reference clip's transcript: it reads Chinese characters and ASCII letters only");
  });

  it('is null for anything else: another call, another status, a dropped socket, a non-error', () => {
    expect(voiceRefusalReason(new Error('sk_tts_set_voice: model is unloaded (status -2)'))).toBeNull();
    expect(voiceRefusalReason(new Error('sk_tts_set_voice: backend failed (status -3)'))).toBeNull();
    expect(voiceRefusalReason(new Error('sk_tts_synth: bad text (status -1)'))).toBeNull();
    expect(voiceRefusalReason(new Error('sidecar connection closed'))).toBeNull();
    expect(voiceRefusalReason('sk_tts_set_voice: x (status -1)')).toBeNull();
  });

  it('is redacted like the notice message', () => {
    expect(voiceRefusalReason(new Error('sk_tts_set_voice: bad clip at https://h/x?token=abc123 (status -1)'))).toBe('bad clip at https://h/x?token=[REDACTED]');
  });
});
