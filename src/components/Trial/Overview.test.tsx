import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Overview } from './Overview';
import { useTrialView } from './useTrial';

const initial = useTrialView.getState();

function viewBox(fromMs: number, viewMs: number, lengthMs: number) {
  useTrialView.setState({ place: { tryId: 1, fromMs, leadMs: 0 } });
  const { container } = render(<Overview peaks={[]} lengthMs={lengthMs} viewMs={viewMs} items={[]} onGo={() => {}} onPick={() => {}} />);
  const { left, width } = container.querySelector<HTMLElement>('.trial-overview__view')!.style;
  return { left: parseFloat(left), width: parseFloat(width) };
}

describe('Overview', () => {
  afterEach(() => useTrialView.setState(initial, true));

  it('marks the part of the recording that is in view', () => {
    expect(viewBox(15_000, 30_000, 60_000)).toEqual({ left: 25, width: 50 });
  });

  // A running try is drawn further than it has come, so the timeline's view can reach past the strip's end.
  it.each([[42_000, 30_000, 70_000], [70_000, 30_000, 70_000], [75_000, 30_000, 70_000]])('ends with the strip: %i + %i of %i ms', (fromMs, viewMs, lengthMs) => {
    const { left, width } = viewBox(fromMs, viewMs, lengthMs);
    expect(width).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeCloseTo(100);
  });
});
