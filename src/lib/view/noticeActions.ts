/**
 * What a notice offers the user to do about it, in one place (spec
 * 2026-10-05 §6). A code resolves to an action here; MainPanel owns the
 * handlers; rows and the status line only draw the label.
 */
import { MIC_BLOCKED } from '../audio/capture/micFailure';
import { LOOPBACK_DENIED } from '../audio/capture/systemAudio';
import type { LegName } from '../conversation/types';
import { ORG_INSUFFICIENT_BALANCE } from '../session/orgNotice';
import { BALANCE_BELOW_FLOOR } from '../session/shape';
import { settingsTargetForCode } from './noticeTargets';
import { providerTarget } from './providerTarget';

export type NoticeActionSpec =
  | { kind: 'settings'; target: string }
  /** `subject: 'organization'`: the billing page opens on the organization's wallet (its owner's Top up). */
  | { kind: 'top-up'; subject?: 'organization' }
  /** `provider`: the managed provider the notice is about; signed in already, its account row is where to look. */
  | { kind: 'sign-in'; provider?: string }
  | { kind: 'system-settings'; pane: 'screen-recording' | 'audio-capture' }
  | { kind: 'show-in-folder'; dir: string }
  | { kind: 'engine-slot'; leg: LegName; stage: 'tts' }
  // Windows' own settings, opened directly (spec 2026-10-13 §3).
  | { kind: 'windows-settings'; page: 'microphone-privacy' }
  // The saved row's way into the record History kept (spec 2026-12-01 ③): a panel note's own, never a code's.
  | { kind: 'open-history'; recordId: string };

/** The managed provider's lease refused a start, or the gate did, on the balance: both are fixed by topping up. */
const TOP_UP_CODES: ReadonlySet<string> = new Set([BALANCE_BELOW_FLOOR, 'insufficient_balance']);

/** An organization's owner tops up the organization: the billing page opens on its wallet. */
const ORG_TOP_UP: NoticeActionSpec = { kind: 'top-up', subject: 'organization' };

/** A lease's grant ran out on the balance (`providers/soniox/lease.ts`, `providers/qwen_livetranslate/lease.ts`). */
const BUDGET_EXHAUSTED = 'budget_exhausted';

/** Local inference's text-only warnings (#619), each naming its leg: the fix is that direction's TTS slot. */
const TTS_SLOT_LEGS: ReadonlyMap<string, LegName> = new Map([
  ['speaker_tts_missing', 'speaker'],
  ['participant_tts_missing', 'participant'],
  ['participant_tts_over_budget', 'participant'],
  ['participant_tts_needs_clip', 'participant'],
]);

/**
 * `params` is the notice's own: an organization's low balance is the owner's to top up, so it offers Top up by
 * `role` (a member is told to ask the owner); a notice about a key or a sign-in names its provider, and opens
 * that provider's account row.
 */
export function actionForCode(code: string | undefined, params?: Record<string, string | number>): NoticeActionSpec | null {
  if (code === undefined) return null;
  if (code === ORG_INSUFFICIENT_BALANCE) return params?.role === 'owner' ? ORG_TOP_UP : null;
  // A run that ended on its balance (the owner's call, 2026-11-23): Top up on the row itself; an organization's only for its owner.
  if (code === BUDGET_EXHAUSTED) {
    if (params?.payer !== 'organization') return { kind: 'top-up' };
    return params.role === 'owner' ? ORG_TOP_UP : null;
  }
  if (code === LOOPBACK_DENIED) return { kind: 'system-settings', pane: 'screen-recording' };
  if (code === MIC_BLOCKED) return { kind: 'windows-settings', page: 'microphone-privacy' };
  if (TOP_UP_CODES.has(code)) return { kind: 'top-up' };
  if (code === 'sign_in_required') {
    const provider = params?.provider;
    return typeof provider === 'string' && provider !== '' ? { kind: 'sign-in', provider } : { kind: 'sign-in' };
  }
  const leg = TTS_SLOT_LEGS.get(code);
  if (leg) return { kind: 'engine-slot', leg, stage: 'tts' };
  const target = settingsTargetForCode(code, params);
  return target ? { kind: 'settings', target } : null;
}

/**
 * Where a sign-in action leads: the Settings target of the account row of the provider it is about, for a user who
 * is signed in and was still refused; null for the sign-in itself (signed out, or no provider named).
 */
export function signedInTarget(spec: Extract<NoticeActionSpec, { kind: 'sign-in' }>, signedIn: boolean): string | null {
  return signedIn && spec.provider ? providerTarget(spec.provider) : null;
}

/** The action's label: a key every catalog has, and the English `defaultValue`. */
export function actionLabel(action: NoticeActionSpec): { key: string; fallback: string } {
  switch (action.kind) {
    case 'settings': return { key: 'settings.title', fallback: 'Settings' };
    case 'top-up': return { key: 'common.topUp', fallback: 'Top up' };
    case 'sign-in': return { key: 'common.signIn', fallback: 'Sign In' };
    case 'system-settings': return { key: 'audioPanel.openSystemSettings', fallback: 'Open System Settings' };
    case 'show-in-folder': return { key: 'mainPanel.export.autoSave.showInFolder', fallback: 'Show in folder' };
    case 'engine-slot': return { key: 'settings.title', fallback: 'Settings' };
    case 'windows-settings': return { key: 'audioPanel.openSystemSettings', fallback: 'Open System Settings' };
    case 'open-history': return { key: 'prompts.savedRow.open', fallback: 'Open this record' };
  }
}
