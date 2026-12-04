/** The engine's sentence for a voice it refused, without the call's prefix and its trailing status (`sk_tts_set_voice: … (status -1)`). */
export function voiceRefusalReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^sk_tts_set_voice:\s*/, '').replace(/\s*\(status -?\d+\)$/, '');
}
