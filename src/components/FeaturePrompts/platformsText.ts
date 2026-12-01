// src/components/FeaturePrompts/platformsText.ts
//
// The open mobile platforms as words: "iPhone", "Android" or "iPhone and Android". Platform names stay as they are.
import type { TFunction } from 'i18next';
import { sortedPlatforms } from '../../lib/prompts/coordinator';
import type { MobilePlatform } from '../../lib/prompts/mobileBeta';

export function platformsText(t: TFunction, platforms: readonly MobilePlatform[]): string {
  const open = sortedPlatforms(platforms);
  if (open.length === 2) return t('prompts.platforms.both', 'iPhone and Android');
  if (open[0] === 'ios') return t('prompts.platforms.ios', 'iPhone');
  if (open[0] === 'android') return t('prompts.platforms.android', 'Android');
  return '';
}
