import { describe, expect, it } from 'vitest';
import { actionForCode, actionLabel, signedInTarget } from './noticeActions';

describe('signedInTarget', () => {
  it("signed out, the sign-in itself; signed in and still refused, the account row of the provider it is about", () => {
    expect(signedInTarget({ kind: 'sign-in', provider: 'kizunaai_soniox' }, false)).toBeNull();
    expect(signedInTarget({ kind: 'sign-in', provider: 'kizunaai_soniox' }, true)).toBe('provider:kizunaai_soniox');
    expect(signedInTarget({ kind: 'sign-in' }, true)).toBeNull();
  });
});

describe('actionForCode', () => {
  it('sends a NOTICE_TARGETS code to its Settings section', () => {
    expect(actionForCode('credentials_missing')).toEqual({ kind: 'settings', target: 'provider' });
    expect(actionForCode('no_microphone')).toEqual({ kind: 'settings', target: 'microphone' });
  });
  // Spec §2 / Ruling 10: the run continues on another voice; the voices are the provider's own options in the line-up.
  it("sends the voice-preparation warnings to the provider's options", () => {
    expect(actionForCode('speaker_labels_off')).toEqual({ kind: 'settings', target: 'provider-options' });
    expect(actionForCode('voice_fallback')).toEqual({ kind: 'settings', target: 'provider-options' });
    for (const code of ['voice_clip_missing', 'voice_pool_busy', 'voice_build_failed', 'voice_unavailable']) {
      expect(actionForCode(code), code).toEqual({ kind: 'settings', target: 'provider-options' });
    }
  });
  it('sends the balance codes to Top up', () => {
    expect(actionForCode('balance_below_floor')).toEqual({ kind: 'top-up' });
    expect(actionForCode('insufficient_balance')).toEqual({ kind: 'top-up' });
  });
  it('offers Top up for an organization balance only to its owner', () => {
    // The owner's Top up opens the billing page on the organization's wallet, where the money is wanted.
    expect(actionForCode('org_insufficient_balance', { role: 'owner' })).toEqual({ kind: 'top-up', subject: 'organization' });
    expect(actionForCode('org_insufficient_balance', { role: 'member' })).toBeNull();
    expect(actionForCode('org_insufficient_balance')).toBeNull();
    for (const code of ['org_balance_held', 'not_org_member', 'org_wallet_frozen']) expect(actionForCode(code, { role: 'owner' })).toBeNull();
  });
  it('sends a signed-out managed provider to Sign in', () => {
    expect(actionForCode('sign_in_required')).toEqual({ kind: 'sign-in' });
  });
  it("a missing key that names its provider opens that provider's account row; a sign-in keeps Sign in, with the provider", () => {
    expect(actionForCode('credentials_missing', { provider: 'soniox' })).toEqual({ kind: 'settings', target: 'provider:soniox' });
    expect(actionForCode('sign_in_required', { provider: 'kizunaai_soniox' })).toEqual({ kind: 'sign-in', provider: 'kizunaai_soniox' });
    expect(actionLabel({ kind: 'sign-in', provider: 'kizunaai_soniox' })).toEqual({ key: 'common.signIn', fallback: 'Sign In' });
  });
  it('sends loopback_denied to the Screen Recording pane', () => {
    expect(actionForCode('loopback_denied')).toEqual({ kind: 'system-settings', pane: 'screen-recording' });
  });
  it('sends a Windows microphone that would not open to where it is fixed (spec 2026-10-13 §3)', () => {
    // Held by another application: close it, or choose another microphone right away.
    expect(actionForCode('mic_in_use')).toEqual({ kind: 'settings', target: 'microphone' });
    expect(actionForCode('mic_blocked')).toEqual({ kind: 'windows-settings', page: 'microphone-privacy' });
    expect(actionForCode('mic_unreadable')).toEqual({ kind: 'settings', target: 'microphone' });
  });
  it("sends local inference's text-only warnings to the TTS slot of the leg each names (#619)", () => {
    expect(actionForCode('speaker_tts_missing')).toEqual({ kind: 'engine-slot', leg: 'speaker', stage: 'tts' });
    expect(actionForCode('participant_tts_missing')).toEqual({ kind: 'engine-slot', leg: 'participant', stage: 'tts' });
    expect(actionForCode('participant_tts_over_budget')).toEqual({ kind: 'engine-slot', leg: 'participant', stage: 'tts' });
    expect(actionForCode('participant_tts_needs_clip')).toEqual({ kind: 'engine-slot', leg: 'participant', stage: 'tts' });
  });
  // The owner's call (2026-11-23): the row that says the balance ran out offers Top up there and then.
  it('offers Top up where a run ended on its balance, but not an organization member', () => {
    expect(actionForCode('budget_exhausted')).toEqual({ kind: 'top-up' });
    expect(actionForCode('budget_exhausted', { payer: 'organization', organization: 'Acme', role: 'owner' })).toEqual({ kind: 'top-up', subject: 'organization' });
    expect(actionForCode('budget_exhausted', { payer: 'organization', organization: 'Acme', role: 'member' })).toBeNull();
    expect(actionForCode('budget_exhausted', { payer: 'organization' })).toBeNull();
  });
  it('gives the other reasons a run ended no action: the status line carries the fix (spec §2)', () => {
    for (const code of ['segment_ended', 'leg_closed', 'source_ended', 'connection_lost', 'leg_failed']) {
      expect(actionForCode(code), code).toBeNull();
    }
    expect(actionForCode(undefined)).toBeNull();
  });
});

describe('actionLabel', () => {
  it('names each action by an existing catalog key', () => {
    expect(actionLabel({ kind: 'settings', target: 'provider' })).toEqual({ key: 'settings.title', fallback: 'Settings' });
    expect(actionLabel({ kind: 'top-up' })).toEqual({ key: 'common.topUp', fallback: 'Top up' });
    expect(actionLabel({ kind: 'sign-in' })).toEqual({ key: 'common.signIn', fallback: 'Sign In' });
    expect(actionLabel({ kind: 'system-settings', pane: 'screen-recording' })).toEqual({ key: 'audioPanel.openSystemSettings', fallback: 'Open System Settings' });
    expect(actionLabel({ kind: 'show-in-folder', dir: '/tmp' })).toEqual({ key: 'mainPanel.export.autoSave.showInFolder', fallback: 'Show in folder' });
    expect(actionLabel({ kind: 'engine-slot', leg: 'participant', stage: 'tts' })).toEqual({ key: 'settings.title', fallback: 'Settings' });
    expect(actionLabel({ kind: 'windows-settings', page: 'microphone-privacy' })).toEqual({ key: 'audioPanel.openSystemSettings', fallback: 'Open System Settings' });
  });
  it("names the saved row's way into its record (③)", () => {
    expect(actionLabel({ kind: 'open-history', recordId: 'rec1' })).toEqual({ key: 'prompts.savedRow.open', fallback: 'Open this record' });
  });
});
