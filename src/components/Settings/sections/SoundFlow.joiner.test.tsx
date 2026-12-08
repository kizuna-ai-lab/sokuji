// A merged box's whole name joins its stages with the language's own joiner (full-width "＋" in Japanese and Chinese),
// where no ready-made name for that combination exists.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { SoundFlow, type FlowGroup, type SoundFlowProps } from './SoundFlow';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, d?: string, o?: Record<string, string>) => (k === 'settingsPage.audio.flow.joiner' ? '＋' : (d ?? k).replace(/\{\{(\w+)\}\}/g, (_m, n: string) => o?.[n] ?? '')),
  }),
}));

afterEach(() => cleanup());

const g = (stages: FlowGroup['stages']): FlowGroup => ({ stages, service: 'Svc' });
const PROPS: SoundFlowProps = {
  mine: true, theirs: true, micOn: true, theirInputOn: true, groups: [g(['transcription']), g(['translation', 'speech'])],
  otherHears: true, meToo: true, passthroughOn: true, passthroughPercent: 30, iHear: true, conflict: 'none',
};

describe('SoundFlow merged name', () => {
  it('joins stage names with the locale joiner', () => {
    const { container } = render(<SoundFlow {...PROPS} onGo={() => {}} />);
    const names = [...container.querySelectorAll('[role="button"]')].map((b) => b.getAttribute('aria-label') ?? '');
    expect(names.some((n) => n.includes('Translate＋Speech'))).toBe(true);
    expect(names.some((n) => n.includes(' + '))).toBe(false);
    expect(container.textContent).not.toContain('Translate + Speech');
  });
});
