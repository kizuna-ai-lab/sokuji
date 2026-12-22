import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SpeechReviewBar from './SpeechReviewBar';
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
  approveSpeech.mockClear();
  skipSpeech.mockClear();
  useSpeechReviewStore.setState({ items: [] });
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

  it('renders nothing while no sentence waits', () => {
    const { container } = render(<SpeechReviewBar />);
    expect(container).toBeEmptyDOMElement();
  });
});
