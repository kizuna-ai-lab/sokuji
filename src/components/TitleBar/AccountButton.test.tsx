// src/components/TitleBar/AccountButton.test.tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import AccountButton from './AccountButton';
import { setUseOwnBalance } from '../../lib/session/payerChoice';
import { useAccountStore } from '../../stores/accountStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, d?: string) => d ?? _k }),
}));

const shortfall = vi.hoisted(() => ({ value: false }));
// The button reads the run for the payer prefix; the real module pulls the whole
// app session, which these tests do not build.
const run = vi.hoisted(() => ({ value: { phase: 'idle' } as { phase: string; payer?: 'organization' | 'personal' } }));
vi.mock('../../app/useRun', () => ({ useOccupyingRun: () => run.value }));
vi.mock('./useBalanceShortfall', () => ({ useBalanceShortfall: () => shortfall.value }));

// providerStore imports ServiceFactory at module scope, which chains into
// SettingsService and into i18n's own setup. Stubbed, as every other test
// that pulls in the real providerStore does, so this file stays scoped to
// AccountButton's wiring.
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_k: string, d: unknown) => d,
      setSetting: async () => ({ success: true }),
    }),
  },
}));

let signedIn = false;
let authUser: any = null;
// A fresh function identity on every render, delegating to one spy. That is
// what better-auth's useSession actually hands back, and it is why the refresh
// hook keeps refetch in a ref instead of listing it in its effect deps.
const refetchSpy = vi.fn();
vi.mock('../../lib/auth/hooks', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: signedIn }),
  useUser: () => ({ isLoaded: true, user: authUser, refetch: () => refetchSpy() }),
}));

let quota: any = null;
let kizunaEnabled = true;
vi.mock('../../utils/environment', () => ({
  isKizunaAIEnabled: () => kizunaEnabled,
  // Reached through the run state this button now reads for the payer; the
  // button itself never calls it.
  getApiUrl: () => 'https://sokuji.test/api',
}));

vi.mock('../../contexts/UserProfileContext', () => ({
  useUserProfile: () => ({ quota, refetchAll: vi.fn() }),
}));

let popoverRequested = false;
const setPopoverRequested = vi.fn((next: boolean) => { popoverRequested = next; });
vi.mock('../../stores/settingsStore', () => ({
  useTextOnly: () => false,
  useAccountPopoverRequested: () => popoverRequested,
  useSetAccountPopoverRequested: () => setPopoverRequested,
}));

// The popover itself is covered by AccountPopover.test.tsx; here it stands in
// only as a presence signal, so these tests stay about the wiring.
vi.mock('./AccountPopover', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="account-popover" /> : null,
}));

beforeEach(() => {
  cleanup();
  kizunaEnabled = true;
  signedIn = false;
  authUser = null;
  quota = null;
  // No organization carried over from another test: who pays is now part of the button's name.
  useAccountStore.setState({ account: null });
  shortfall.value = false;
  popoverRequested = false;
  setPopoverRequested.mockClear();
  refetchSpy.mockClear();
});

describe('AccountButton', () => {
  it('shows a generic person mark and no initial when signed out', () => {
    render(<AccountButton />);
    const btn = screen.getByRole('button');
    expect(btn.querySelector('svg')).toBeTruthy();
    expect(btn.querySelector('.account-button__initial')).toBeNull();
  });

  it('shows the uppercased initial of the name when signed in', () => {
    signedIn = true;
    authUser = { name: 'jiang zhuo', email: 'you@example.com', emailVerified: true };
    render(<AccountButton />);
    expect(screen.getByText('J')).toBeTruthy();
  });

  it('falls back to the e-mail when the account has no name', () => {
    signedIn = true;
    authUser = { name: null, email: 'zed@example.com', emailVerified: true };
    render(<AccountButton />);
    expect(screen.getByText('Z')).toBeTruthy();
  });

  it('renders the balance compactly, not at full precision', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 1_552 };
    render(<AccountButton />);
    expect(screen.getByText('< $0.01')).toBeTruthy();
  });

  // Owner, 2026-11-17: the name while the title bar has room for it; the payer's icon only when it does not (jsdom lays
  // nothing out, so the bar always has room here: the name shows).
  it('names who pays beside the balance — never by leaving the prefix out', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 3_000_000 };
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, frozen: false }, personal: { balanceMicroUsd: 40_000_000, frozen: false },
    } });
    localStorage.clear();
    const { unmount } = render(<AccountButton />);
    // The organization's name, because it is paying; its icon beside it for a title bar with no room for the name.
    const org = screen.getByText('Acme').closest('[data-payer]')!;
    expect(org.getAttribute('data-payer')).toBe('organization');
    expect(org.querySelector('svg')).not.toBeNull();
    // Who pays is in the button's name too: a screen reader hears it whether the name or the icon shows (review).
    expect(screen.getByRole('button', { name: 'Account (Acme)' })).toBeInTheDocument();
    unmount();

    setUseOwnBalance(true);
    render(<AccountButton />);
    // Spelled out: a session with no payer shows no name, and the two must not look alike.
    const own = screen.getByText('Personal').closest('[data-payer]')!;
    expect(own.getAttribute('data-payer')).toBe('personal');
    expect(own.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Account (Personal)' })).toBeInTheDocument();
    setUseOwnBalance(false);
  });

  it('follows the payer the running session was started with, not the switch', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 3_000_000 };
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, frozen: false }, personal: { balanceMicroUsd: 40_000_000, frozen: false },
    } });
    // Another window flipped the switch; this session still spends the organization's money.
    localStorage.clear();
    setUseOwnBalance(true);
    run.value = { phase: 'running', payer: 'organization' };
    const { unmount } = render(<AccountButton />);
    expect(screen.getByText('Acme')).toBeTruthy();
    unmount();
    run.value = { phase: 'idle' };
    setUseOwnBalance(false);
  });

  it('shows no name at all for a session that carries no payer', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 3_000_000 };
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, frozen: false }, personal: { balanceMicroUsd: 40_000_000, frozen: false },
    } });
    localStorage.clear();
    run.value = { phase: 'running' };
    render(<AccountButton />);
    // Neither the personal mark nor the organization's: who pays is unknown.
    expect(screen.queryByTitle('Acme')).toBeNull();
    expect(screen.queryByTitle('Personal')).toBeNull();
    expect(document.querySelector('[data-payer]')).toBeNull();
    run.value = { phase: 'idle' };
  });

  it('shows the balance of the payer that will be used: the organization, or the member\'s own with the switch on', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 3_000_000 };
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, frozen: false }, personal: { balanceMicroUsd: 40_000_000, frozen: false },
    } });
    localStorage.clear();
    const { unmount } = render(<AccountButton />);
    expect(screen.getByText('$3.00')).toBeTruthy();
    unmount();
    setUseOwnBalance(true);
    render(<AccountButton />);
    expect(screen.getByText('$40.00')).toBeTruthy();
    setUseOwnBalance(false);
  });

  it('shows the organization\'s committed balance when present, and the available one when not', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 3_000_000 };
    localStorage.clear();
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, committedBalanceMicroUsd: 8_000_000, frozen: false },
    } });
    const { unmount } = render(<AccountButton />);
    expect(screen.getByText('$8.00')).toBeTruthy();
    unmount();
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, frozen: false },
    } });
    render(<AccountButton />);
    expect(screen.getByText('$3.00')).toBeTruthy();
  });

  it('shows no balance, not $0, with the switch on and no personal wallet known', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 3_000_000 };
    useAccountStore.setState({ account: {
      status: 'known', balanceMicroUsd: 3_000_000, frozen: false,
      organization: { name: 'Acme', availableMicroUsd: 3_000_000, frozen: false },
    } });
    localStorage.clear();
    setUseOwnBalance(true);
    render(<AccountButton />);
    expect(screen.queryByText(/\$/)).toBeNull();
    setUseOwnBalance(false);
  });

  it('renders no balance label at all when signed out', () => {
    render(<AccountButton />);
    expect(screen.queryByText(/\$/)).toBeNull();
  });
});

describe('AccountButton status dot', () => {
  const signIn = (over: Partial<{ emailVerified: boolean }> = {}) => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true, ...over };
  };

  it('shows nothing while signed out, even with no verified e-mail', () => {
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')).toBeNull();
  });

  it('shows an amber dot for an unverified e-mail on any provider', () => {
    signIn({ emailVerified: false });
    quota = { balance: 12_340_000 };
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')!.getAttribute('data-tone'))
      .toBe('unverified');
  });

  it('shows a red dot for a low balance under a managed provider', () => {
    shortfall.value = true;
    signIn();
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')!.getAttribute('data-tone'))
      .toBe('low');
  });

  it('lets red outrank amber when both apply', () => {
    shortfall.value = true;
    signIn({ emailVerified: false });
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')!.getAttribute('data-tone'))
      .toBe('low');
  });

  it('shows no dot when verified and funded', () => {
    shortfall.value = false;
    signIn();
    quota = { balance: 12_340_000 };
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')).toBeNull();
  });
});

describe('AccountButton accessibility', () => {
  const signIn = (over: Partial<{ emailVerified: boolean }> = {}) => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true, ...over };
  };

  // The dot is aria-hidden, so without this the entire early-warning value of
  // the status dot is invisible to a screen reader: the button would just say
  // "Account" whether or not the session is about to be refused.
  it('names the low-balance state in the accessible label', () => {
    shortfall.value = true;
    signIn();
    render(<AccountButton />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toMatch(/balance/i);
  });

  it('names the unverified state in the accessible label', () => {
    signIn({ emailVerified: false });
    quota = { balance: 12_340_000 };
    render(<AccountButton />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toMatch(/verif/i);
  });

  it('says just "Account" when there is nothing to report', () => {
    signIn();
    quota = { balance: 12_340_000 };
    render(<AccountButton />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Account');
  });
});

describe('AccountButton under the Kizuna master gate', () => {
  // A build with VITE_ENABLE_KIZUNA_AI unset registers no managed provider and
  // has no wallet, so an account is worth nothing there. Offering to register
  // would promise a service that build does not contain. AccountSection guarded
  // on this before it was removed; the guard has to survive the move.
  it('renders nothing at all when the Kizuna gate is closed', () => {
    kizunaEnabled = false;
    const { container } = render(<AccountButton />);
    expect(container.querySelector('.account-button')).toBeNull();
  });

  it('still renders nothing when the gate is closed and a user is signed in', () => {
    kizunaEnabled = false;
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    quota = { balance: 12_340_000 };
    const { container } = render(<AccountButton />);
    expect(container.querySelector('.account-button')).toBeNull();
  });
});

describe('AccountButton popover', () => {
  it('opens the popover on click and closes it on a second click', () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
    render(<AccountButton />);
    const btn = screen.getByRole('button');
    expect(screen.queryByTestId('account-popover')).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByTestId('account-popover')).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByTestId('account-popover')).toBeNull();
  });

  it('opens the popover while signed out too — that is the registration entry', () => {
    render(<AccountButton />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByTestId('account-popover')).toBeTruthy();
  });

  it('opens on a request raised elsewhere, and clears the request behind it', () => {
    // The provider sign-in notice raises the store flag rather than owning a
    // second sign-in affordance. Asserted as a TRANSITION, not as a mount: a
    // flag that is already true on the first render would be honoured even by
    // an effect that ignores its own dependencies, and the flag has to be
    // cleared or the popover could never be closed again.
    const { rerender } = render(<AccountButton />);
    expect(screen.queryByTestId('account-popover')).toBeNull();

    popoverRequested = true;
    rerender(<AccountButton />);

    expect(screen.getByTestId('account-popover')).toBeTruthy();
    expect(setPopoverRequested).toHaveBeenCalledWith(false);
  });
});

describe('AccountButton e-mail verification', () => {
  const signIn = (emailVerified: boolean) => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified };
  };
  const regainFocus = () => act(() => { window.dispatchEvent(new Event('focus')); });

  // The user finishes verifying in a browser and switches back. Nothing in the
  // app notices on its own: the old polling ran only during the 60-second
  // resend cooldown, inside a component that is now mounted only while the
  // popover is open. AccountButton is always mounted, so the listener is here.
  it('refetches the session when the window regains focus while unverified', () => {
    signIn(false);
    render(<AccountButton />);
    regainFocus();
    expect(refetchSpy).toHaveBeenCalledTimes(1);
  });

  // This used to stop once the e-mail was verified. Verified users are exactly
  // the ones moving between the app and the dashboard, so they are the ones
  // most likely to have signed out over there — dropping the session cookie
  // this app shares. Refetching on return is what lets the app notice, instead
  // of showing an avatar and a balance for a session the server has forgotten.
  it('keeps refetching after the e-mail is verified', () => {
    signIn(true);
    render(<AccountButton />);
    regainFocus();
    expect(refetchSpy).toHaveBeenCalledTimes(1);
  });

  it('verification shows as the dot clearing; nothing else (spec 2026-10-05 §5, T5)', () => {
    signIn(false);
    const { container, rerender } = render(<AccountButton />);
    expect(container.querySelector('.account-button__dot[data-tone="unverified"]')).not.toBeNull();
    signIn(true);
    rerender(<AccountButton />);
    expect(container.querySelector('.account-button__dot')).toBeNull();
  });
});

describe('AccountButton signed-out label', () => {
  // A bare 14px person glyph sitting between two labelled buttons reads as a
  // missing label, and says nothing about what clicking it does — on the one
  // control whose whole job is to be found by someone who has not signed up.
  it('labels the signed-out entry, like its neighbours', () => {
    render(<AccountButton />);
    expect(screen.getByRole('button').textContent).toContain('Sign In');
  });

  it('still shows no balance while signed out', () => {
    render(<AccountButton />);
    expect(screen.queryByText(/\$/)).toBeNull();
  });
});

describe("AccountButton balance dot — the start gate's own answer", () => {
  const signIn = () => {
    signedIn = true;
    authUser = { name: 'J', email: 'you@example.com', emailVerified: true };
  };

  // The dot is exactly the hook's answer, whatever the provider — including
  // an own-key one, which the hook itself (useBalanceShortfall.test.tsx,
  // case 3) never marks short. The floor computation lives there now, not
  // here: this file is only the wiring between the hook and the dot.
  it('the dot is the start gate\'s: it shows exactly when the hook says the balance is short', () => {
    shortfall.value = true;
    signIn();
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')!.getAttribute('data-tone')).toBe('low');

    cleanup();
    shortfall.value = false;
    render(<AccountButton />);
    expect(document.querySelector('.account-button__dot')).toBeNull();
  });
});
