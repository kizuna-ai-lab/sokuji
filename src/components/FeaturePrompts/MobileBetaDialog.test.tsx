// ⑤ The mobile beta's join dialog (spec 2026-12-01): the join page's QR code and the steps of each open platform only,
// on the hosted service only, with no tester counts; hidden while another dialog is over it or a session runs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => env.electron,
}));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
// `trial`: a latency trial's try occupies the app, while the session's own phase stays idle.
const run = vi.hoisted(() => ({ phase: 'idle' as string, trial: false }));
vi.mock('../../app/useRun', () => ({ useRunPhase: () => run.phase, useSessionLocked: () => run.phase !== 'idle' || run.trial }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, def: unknown) => def, setSetting: async () => ({ success: true }) }) },
}));

import '../../locales';
import { appTrack } from '../../app/appTrack';
import { MOBILE_JOIN_PAGE } from '../../lib/prompts/mobileBeta';
import { testEnv, testFacts } from '../../lib/prompts/testing';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import MobileBetaDialog from './MobileBetaDialog';

const TITLE = 'Sokuji on your phone (beta)';
const calls = (event: string) => vi.mocked(appTrack).mock.calls.filter(([e]) => e === event);
const writeText = vi.fn(async (_text: string) => undefined);
const open = (platforms: ('android' | 'ios')[], over: Parameters<typeof testFacts>[0] = {}) =>
  act(() => useFeaturePrompts.setState({ betaDialog: true, platforms, facts: testFacts({ betaOffered: true, platforms, ...over }) }));

beforeEach(() => {
  env.electron = true;
  run.phase = 'idle';
  run.trial = false;
  useFeaturePrompts.setState({ ...useFeaturePrompts.getInitialState(), loaded: true, platformsKnown: true, env: testEnv() }, true);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  writeText.mockClear();
  vi.mocked(appTrack).mockClear();
});
afterEach(cleanup);

describe('the mobile beta dialog', () => {
  it('lists only the open platforms, with a QR code of the join page', () => {
    open(['ios']);
    render(<MobileBetaDialog />);
    const dialog = screen.getByRole('dialog', { name: TITLE });
    expect(within(dialog).getByRole('img', { name: 'QR code of the join page' })).toBeTruthy();
    expect(within(dialog).getByText('1. Install TestFlight from the App Store. 2. Open the invite link and follow the prompts.')).toBeTruthy();
    expect(within(dialog).queryByText(/Google group/)).toBeNull();
    expect(within(dialog).queryByText('Needs a Google account')).toBeNull();
    expect(within(dialog).getByText(/Kizuna AI hosted service only/)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/\d+ tester/);
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'mobile_beta' });
  });

  it('shows Android’s steps and its Google account line when Android is open', () => {
    open(['android']);
    render(<MobileBetaDialog />);
    const dialog = screen.getByRole('dialog', { name: TITLE });
    expect(within(dialog).getByText(/^1\. Join the testers' Google group\./)).toBeTruthy();
    expect(within(dialog).getByText('Needs a Google account')).toBeTruthy();
    expect(within(dialog).queryByText(/TestFlight/)).toBeNull();
  });

  it('shows both blocks when both are open', () => {
    open(['android', 'ios']);
    render(<MobileBetaDialog />);
    const dialog = screen.getByRole('dialog', { name: TITLE });
    expect(within(dialog).getByText(/TestFlight/)).toBeTruthy();
    expect(within(dialog).getByText(/Google group/)).toBeTruthy();
  });

  it('copies the join page link and closes', async () => {
    open(['ios']);
    render(<MobileBetaDialog />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await act(async () => { await Promise.resolve(); });
    expect(writeText).toHaveBeenCalledWith(MOBILE_JOIN_PAGE);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(calls('prompt_clicked')).toEqual([['prompt_clicked', { prompt: 'mobile_beta', action: 'copy_link' }]]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).find((b) => b.classList.contains('mobile-beta__btn'))!); // the footer's; the header × has the same name
    expect(useFeaturePrompts.getState().betaDialog).toBe(false);
    expect(calls('prompt_dismissed')).toEqual([['prompt_dismissed', { prompt: 'mobile_beta' }]]);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  });

  it('records a failed copy as a warning and says nothing was copied', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    open(['ios']);
    render(<MobileBetaDialog />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  });

  it('is not drawn off the hosted service, under another dialog, or during a session', () => {
    open(['ios'], { betaOffered: false });
    const { container, rerender } = render(<MobileBetaDialog />);
    expect(container).toBeEmptyDOMElement();
    open(['ios'], { covered: true });
    rerender(<MobileBetaDialog />);
    expect(container).toBeEmptyDOMElement();
    run.phase = 'running';
    open(['ios']);
    rerender(<MobileBetaDialog />);
    expect(container).toBeEmptyDOMElement();
    run.phase = 'idle';
    run.trial = true;
    rerender(<MobileBetaDialog />);
    expect(container).toBeEmptyDOMElement();
    expect(calls('prompt_shown')).toHaveLength(0);
    // Back when the cover goes: still open.
    run.trial = false;
    rerender(<MobileBetaDialog />);
    expect(screen.getByRole('dialog', { name: TITLE })).toBeTruthy();
  });

  it('is not drawn off the desktop', () => {
    env.electron = false;
    open(['ios']);
    const { container } = render(<MobileBetaDialog />);
    expect(container).toBeEmptyDOMElement();
  });
});
