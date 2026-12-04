import { redact } from '../../diagnostics/redact';

/**
 * The engine's sentence when it refused the voice, else null. The signal is the wire's own: a native error reaches the
 * app as `<function>: <sentence> (status N)` (the sidecar sends the message only), and a refusal is `sk_tts_set_voice`
 * answering SK_ERR_INVALID_ARGUMENT (-1). Not-initialised (-2, "model is unloaded"), a backend failure (-3), another
 * call's error and a dropped socket (no such origin) are not refusals of the voice. The sentence is redacted as the
 * notice's message is, and carries neither the prefix nor the status.
 */
export function voiceRefusalReason(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const match = /^(?:sk_tts_set_voice:\s*)+([\s\S]*?)\s*\(status -1\)$/.exec(error.message);
  return match ? redact(match[1]) : null;
}
