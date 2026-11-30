/**
 * The organization refusal codes (see `orgNotice.ts` for what each means), in a module that imports nothing: the
 * reconnect policy reads them, and the mobile app type-checks that policy through `vendor/sokuji`, so nothing it
 * reaches may pull in the desktop's stores, even as a type.
 */
export const ORG_BALANCE_HELD = 'org_balance_held';
export const ORG_INSUFFICIENT_BALANCE = 'org_insufficient_balance';
export const NOT_ORG_MEMBER = 'not_org_member';
export const ORG_WALLET_FROZEN = 'org_wallet_frozen';

export type OrgRefusalCode = typeof ORG_BALANCE_HELD | typeof ORG_INSUFFICIENT_BALANCE | typeof NOT_ORG_MEMBER | typeof ORG_WALLET_FROZEN;

/** The codes whose refusal says the organization's wallet changed, so the quota is stale. */
export const ORG_REFUSAL_CODES: ReadonlySet<string> = new Set([ORG_BALANCE_HELD, ORG_INSUFFICIENT_BALANCE, NOT_ORG_MEMBER, ORG_WALLET_FROZEN]);
