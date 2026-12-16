import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

import { summaryOf, useSummaryText } from './summary';

const L = { 'settings.common.sourceLanguage': 'en', 'settings.common.targetLanguage': 'ja' };

describe('summaryOf', () => {
  it('reads the mode and the pair', () => {
    expect(summaryOf({ 'audio.mode': 'both', ...L })).toEqual({ mode: 'both', source: 'en', target: 'ja' });
  });
  it('takes anything but a mode for speaker, and a missing or non-text pair for empty', () => {
    expect(summaryOf({ 'audio.mode': 'loud', 'settings.common.sourceLanguage': 3 })).toEqual({ mode: 'speaker', source: '', target: '' });
    expect(summaryOf({})).toEqual({ mode: 'speaker', source: '', target: '' });
  });
});

describe('useSummaryText', () => {
  const text = (s: Parameters<ReturnType<typeof useSummaryText>>[0]) => renderHook(() => useSummaryText()).result.current(s);
  it('points the arrow the way the mode translates', () => {
    expect(text({ mode: 'speaker', source: 'en', target: 'ja' })).toBe('Me · English → Japanese');
    expect(text({ mode: 'participant', source: 'en', target: 'ja' })).toBe('Other · English ← Japanese');
    expect(text({ mode: 'both', source: 'en', target: 'ja' })).toBe('Both · English ⇄ Japanese');
  });
  it('names a bidirectional pair once, and one language once', () => {
    expect(text({ mode: 'speaker', source: 'en+ja', target: 'en+ja' })).toBe('Me · English ⇄ Japanese');
    expect(text({ mode: 'speaker', source: 'en', target: 'en' })).toBe('Me · English');
  });
  it('is the mode alone with no language', () => {
    expect(text({ mode: 'speaker', source: '', target: '' })).toBe('Me');
  });
});
