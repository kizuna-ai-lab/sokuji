import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import SpeechReviewBar, { reviewControls } from './SpeechReviewBar';
import { SpeechReviewLine } from '../Conversation/SpeechReviewLine';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';

const approveSpeech = vi.fn();
const skipSpeech = vi.fn();
vi.mock('../../app/session', () => ({
  getAppSession: () => ({ runner: { approveSpeech, skipSpeech } }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, options?: Record<string, unknown>) =>
      (fallback ?? _key).replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? '')),
  }),
}));

beforeEach(() => {
  approveSpeech.mockReset();
  skipSpeech.mockReset();
  useSpeechReviewStore.setState(useSpeechReviewStore.getInitialState(), true);
});

describe('SpeechReviewBar', () => {
  it('shows the heard and translated text and sends or skips the first waiting sentence', () => {
    useSpeechReviewStore.setState({
      items: [
        { leg: 'speaker', ref: 2, source: 'Hello, how are you?', translation: 'こんにちは、お元気ですか？', ready: true },
        { leg: 'speaker', ref: 4, source: 'I am fine.', translation: '元気です。', ready: true },
      ],
    });
    render(<SpeechReviewBar />);
    expect(screen.getByText('Hello, how are you?')).toBeInTheDocument();
    expect(screen.getByText('こんにちは、お元気ですか？')).toBeInTheDocument();
    expect(screen.getByText('2 waiting')).toBeInTheDocument();
    expect(screen.getByText('Waiting for your OK')).toBeInTheDocument();
    expect(screen.queryByText('Still translating')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(approveSpeech).toHaveBeenCalledWith('speaker', 2);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(skipSpeech).toHaveBeenCalledWith('speaker', 2);
  });

  it('disables Send until the translation is complete and nonempty', () => {
    useSpeechReviewStore.setState({
      items: [{ leg: 'speaker', ref: 2, source: 'Hello', translation: '', ready: false }],
    });
    render(<SpeechReviewBar />);
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription('Still translating');
    expect(screen.getByText('Still translating')).toBeInTheDocument();
    fireEvent.click(send);
    expect(approveSpeech).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(skipSpeech).toHaveBeenCalledWith('speaker', 2);
  });

  it('shows Optimizing translation while polish runs, Send disabled, and the optimized and original texts once ready', () => {
    const store = useSpeechReviewStore.getState();
    store.update([{ leg: 'speaker', ref: 2, id: 's1', source: 'Hello', translation: 'Raw text', ready: false, optimizing: true }]);
    render(<SpeechReviewBar />);
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription('Optimizing translation');
    expect(screen.getByText('Optimizing translation')).toBeInTheDocument();
    fireEvent.click(send);
    expect(approveSpeech).not.toHaveBeenCalled();

    act(() => {
      useSpeechReviewStore.getState().update([{
        leg: 'speaker', ref: 2, id: 's1', source: 'Hello', translation: 'Polished text', originalTranslation: 'Raw text', ready: true, optimized: true,
      }]);
    });
    expect(screen.getByText('Will be spoken')).toBeInTheDocument();
    expect(screen.getByText('Polished text')).toBeInTheDocument();
    expect(screen.getByText('Original translation')).toBeInTheDocument();
    expect(screen.getByText('Raw text')).toBeInTheDocument();
    expect(screen.getByText('Waiting for your OK')).toBeInTheDocument();
  });

  it('shows the same optimized and original comparison alone in the visible row, or alone in the bar when the row is offscreen', () => {
    const item = { leg: 'speaker' as const, ref: 2, id: 's1', source: 'Hello', translation: 'Polished', originalTranslation: 'Raw', ready: true, optimized: true };
    useSpeechReviewStore.getState().update([item]);
    const row = render(<SpeechReviewLine id="s1" controls={{ send: approveSpeech, skip: skipSpeech }} />);
    expect(screen.getByText('Polished')).toBeInTheDocument();
    expect(screen.getByText('Raw')).toBeInTheDocument();
    expect(screen.getByText('Will be spoken')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Send' })).toHaveLength(1);
    row.unmount();

    render(<SpeechReviewBar />);
    expect(screen.getByText('Will be spoken')).toBeInTheDocument();
    expect(screen.getByText('Polished')).toBeInTheDocument();
    expect(screen.getByText('Original translation')).toBeInTheDocument();
    expect(screen.getByText('Raw')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Send' })).toHaveLength(1);
  });

  describe('after a keyboard decision', () => {
    const item = (n: number, id?: string) => ({ leg: 'speaker' as const, ref: n, id, source: '', translation: `t${n}`, ready: true });
    /** As the main panel: the hint's place is empty while the oldest sentence has a row. */
    function Panel() {
      const inRow = useSpeechReviewStore((s) => s.items[0]?.id !== undefined);
      return <>{['s1', 's2'].map((id) => <SpeechReviewLine key={id} id={id} controls={reviewControls} />)}{!inRow && <SpeechReviewBar />}</>;
    }
    const update = useSpeechReviewStore.getState().update;
    const key = (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      fireEvent.click(button, { detail: 0 });
    };

    it('goes from the bar to the next sentence\'s row', () => {
      update([item(1), item(2, 's2')]);
      skipSpeech.mockImplementation(() => { update([item(2, 's2')]); });
      const { container } = render(<Panel />);
      key('Skip');
      expect(document.activeElement).toBe(container.querySelector('[data-review-oldest]'));
    });

    it('goes from a row to the bar, and a row that comes later does not take it', () => {
      update([item(1, 's1'), item(2)]);
      approveSpeech.mockImplementation(() => { update([item(2)]); });
      const { container } = render(<><Panel /><input /></>);
      key('Send');
      expect(document.activeElement).toBe(container.querySelector('section.speech-review'));
      const input = container.querySelector('input')!;
      input.focus();
      act(() => { update([item(2, 's2')]); });
      expect(container.querySelector('[data-review-oldest]')).not.toBeNull();
      expect(document.activeElement).toBe(input);
    });

    it('leaves the button while the bar stays, so a second Enter decides nothing', () => {
      update([item(1), item(2)]);
      skipSpeech.mockImplementation(() => { update([item(2)]); });
      const { container } = render(<Panel />);
      key('Skip');
      expect(document.activeElement).toBe(container.querySelector('section.speech-review'));
    });
  });

  it('renders nothing while no sentence waits', () => {
    const { container } = render(<SpeechReviewBar />);
    expect(container).toBeEmptyDOMElement();
  });
});
