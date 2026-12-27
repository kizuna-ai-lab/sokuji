import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SpeechReviewLine } from './SpeechReviewLine';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import type { SpeechReviewItem } from '../../lib/session/ports';

const approveSpeech = vi.fn();
const skipSpeech = vi.fn();
const controls = { send: approveSpeech, skip: skipSpeech };
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }));

const item = (n: number, ready = true): SpeechReviewItem => ({ leg: 'speaker', ref: n, id: `s${n}`, source: '', translation: `t${n}`, ready });
const store = () => useSpeechReviewStore.getState();

beforeEach(() => {
  approveSpeech.mockReset();
  skipSpeech.mockReset();
  useSpeechReviewStore.setState({ ...useSpeechReviewStore.getInitialState() }, true);
});

describe('SpeechReviewLine', () => {
  it('draws nothing for a sentence never under review', () => {
    const { container } = render(<SpeechReviewLine id="s1" controls={controls} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('gives only the oldest waiting sentence Skip and Send; the next gets them once it is decided', () => {
    store().update([item(1), item(2), item(3)]);
    const { container } = render(<>{[1, 2, 3].map((n) => <SpeechReviewLine key={n} controls={controls} id={`s${n}`} />)}</>);
    const labels = () => [...container.querySelectorAll('.speech-review__state-label')].map((e) => e.textContent);
    expect(labels()).toEqual(['Waiting for your OK', 'Waiting for the sentence before', 'Waiting for the sentence before']);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Skip', 'Send']);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(approveSpeech).toHaveBeenCalledWith(item(1));
    act(() => { store().outcome('s1', 'queued'); store().update([item(2), item(3)]); });
    expect(labels()).toEqual(['Sent', 'Waiting for your OK', 'Waiting for the sentence before']);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(skipSpeech).toHaveBeenCalledWith(item(2));
  });

  it('cannot send a translation still being written, and says why, but can skip it', () => {
    store().update([item(1, false)]);
    render(<SpeechReviewLine id="s1" controls={controls} />);
    expect(screen.getByText('Still translating')).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription('Still translating');
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
  });

  it.each([
    ['queued', 'Sent'], ['played', 'Played'],
    ['partial', 'Some of the speech was not played'], ['unsent', 'Not sent'],
  ] as const)('keeps the mark %s without buttons, after the run too', (outcome, label) => {
    store().outcome('s1', outcome);
    store().clear();
    render(<SpeechReviewLine id="s1" controls={controls} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('moves a keyboard decision on to the next sentence\'s line, never to its Send', () => {
    store().update([item(1), item(2)]);
    approveSpeech.mockImplementation(() => { store().update([item(2)]); });
    const { container } = render(<><SpeechReviewLine id="s1" controls={controls} /><SpeechReviewLine id="s2" controls={controls} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }), { detail: 0 });
    expect(document.activeElement).toBe(container.querySelector('[data-review-oldest]'));
  });

  it('reads out a waiting sentence\'s changes, not what became of a decided one', () => {
    store().update([item(1, false)]);
    render(<SpeechReviewLine id="s1" controls={controls} />);
    const label = screen.getByText('Still translating');
    expect(label).toHaveAttribute('aria-live', 'polite');
    act(() => { store().update([item(1)]); });
    // The same element: one put in with its words is not read out.
    expect(screen.getByText('Waiting for your OK')).toBe(label);
    act(() => { store().outcome('s1', 'queued'); store().update([]); });
    expect(screen.getByText('Sent')).not.toHaveAttribute('aria-live');
  });

  it('shows the polished text being approved, and leaves its original to the row above', () => {
    const optimized = {
      ...item(1), translation: 'Polished words', originalTranslation: 'Raw words', optimized: true, ready: true,
    };
    store().update([optimized]);
    render(<SpeechReviewLine id="s1" controls={controls} text="Raw bubble words" />);
    expect(screen.getByText('Will be spoken')).toBeInTheDocument();
    expect(screen.getByText('Polished words')).toBeInTheDocument();
    expect(screen.queryByText('Original translation')).toBeNull();
    expect(screen.queryByText('Raw words')).toBeNull();
    // A joined line names its sentence by the words it has in the row.
    expect(screen.getByText('Raw bubble words')).toHaveClass('row-review__text');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(approveSpeech).toHaveBeenCalledWith(optimized);
  });

  it('adds no line when optimization changed nothing', () => {
    store().update([{ ...item(1), optimized: true }]);
    render(<SpeechReviewLine id="s1" controls={controls} />);
    expect(screen.queryByText('Will be spoken')).toBeNull();
  });

  it('shows only the optimizing status while polish runs, and keeps non-optimized rows compact', () => {
    store().update([{ ...item(1, false), optimizing: true }]);
    const { rerender } = render(<SpeechReviewLine id="s1" controls={controls} text="Raw text" />);
    expect(screen.getByText('Optimizing translation')).toBeInTheDocument();
    expect(screen.queryByText('Will be spoken')).toBeNull();

    store().update([item(1)]);
    rerender(<SpeechReviewLine id="s1" controls={controls} text="Raw text" />);
    expect(screen.getByText('Raw text')).toHaveClass('row-review__text');
    expect(screen.queryByText('Will be spoken')).toBeNull();
    expect(screen.queryByText('Original translation')).toBeNull();
  });

  it('leaves the focus alone after a click', () => {
    store().update([item(1), item(2)]);
    approveSpeech.mockImplementation(() => { store().update([item(2)]); });
    render(<><SpeechReviewLine id="s1" controls={controls} /><SpeechReviewLine id="s2" controls={controls} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }), { detail: 1 });
    expect(document.activeElement).toBe(document.body);
  });
});
