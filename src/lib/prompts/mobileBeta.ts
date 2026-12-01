// src/lib/prompts/mobileBeta.ts
//
// The website's mobile version file: which platforms are open for the mobile beta. Any failure counts as none open.
import { getBackendUrl } from '../../utils/environment';

export type MobilePlatform = 'android' | 'ios';

/** The page that explains how to join, and carries the QR code. */
export const MOBILE_JOIN_PAGE = 'https://sokuji.kizuna.ai/download#mobile';
export const MOBILE_VERSION_TIMEOUT_MS = 5_000;

/** Whether `value` is an https URL on exactly `host`. */
function onHost(value: unknown, host: string): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === host;
  } catch {
    return false;
  }
}

const child = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

/** The platforms the file opens, sorted: iOS with a TestFlight link, Android with both its group and its testing link. */
export function openPlatforms(file: unknown): MobilePlatform[] {
  const open: MobilePlatform[] = [];
  const play = child(child(file, 'android'), 'playTest');
  if (onHost(child(play, 'group'), 'groups.google.com') && onHost(child(play, 'join'), 'play.google.com')) open.push('android');
  if (onHost(child(child(child(file, 'ios'), 'testflight'), 'join'), 'testflight.apple.com')) open.push('ios');
  return open;
}

/** Reads the file; never rejects. */
export async function fetchMobileBeta(send: typeof fetch = (input, init) => fetch(input, init)): Promise<MobilePlatform[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MOBILE_VERSION_TIMEOUT_MS);
  try {
    const response = await send(`${getBackendUrl()}/mobile/version.json`, { method: 'GET', signal: controller.signal });
    if (!response.ok) return [];
    return openPlatforms(await response.json());
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

let asked: Promise<MobilePlatform[]> | null = null;

/** One shared request per launch. */
export function mobileBetaOnce(): Promise<MobilePlatform[]> {
  asked ??= fetchMobileBeta();
  return asked;
}

/** For tests. */
export function forgetMobileBeta(): void {
  asked = null;
}
