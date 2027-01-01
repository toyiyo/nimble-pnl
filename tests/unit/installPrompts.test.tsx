import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InstallBanner } from '@/components/InstallBanner';
import { isIosDevice, isStandalone, needsIosInstall } from '@/lib/installState';
import { isDismissalActive, readDismissedAt, writeDismissedAt, PROMPT_DISMISSAL_MS } from '@/lib/promptDismissal';

const native = vi.hoisted(() => ({ value: false }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => native.value } }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => true }));

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const KEY = 'install-banner-dismissed';

const setDevice = (userAgent: string, maxTouchPoints = 0) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
};
const setStandalone = (value: boolean) =>
  Object.defineProperty(navigator, 'standalone', { value, configurable: true });

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <InstallBanner />
    </MemoryRouter>,
  );

beforeEach(() => {
  localStorage.clear();
  native.value = false;
  setStandalone(false);
  setDevice(IPHONE, 5);
});
afterEach(() => vi.restoreAllMocks());

describe('installState', () => {
  it('needs the shortcut in an iPhone tab, and not from the Home Screen or in the native app', () => {
    expect(needsIosInstall()).toBe(true);
    setStandalone(true);
    expect(isStandalone()).toBe(true);
    expect(needsIosInstall()).toBe(false);
    setStandalone(false);
    native.value = true;
    expect(needsIosInstall()).toBe(false);
  });

  it('reads an iPad with a Mac user agent as iOS, and a Mac as not iOS', () => {
    setDevice(MAC, 5);
    expect(isIosDevice()).toBe(true);
    setDevice(MAC, 0);
    expect(isIosDevice()).toBe(false);
  });
});

describe('promptDismissal', () => {
  it('holds for 30 days', () => {
    expect(isDismissalActive(null, 1_000)).toBe(false);
    expect(isDismissalActive(1_000, 1_000 + PROMPT_DISMISSAL_MS - 1)).toBe(true);
    expect(isDismissalActive(1_000, 1_000 + PROMPT_DISMISSAL_MS)).toBe(false);
  });

  it('reads the old value "true" as no dismissal', () => {
    localStorage.setItem(KEY, 'true');
    expect(readDismissedAt(KEY)).toBeNull();
  });

  it('does not throw when the storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(readDismissedAt(KEY)).toBeNull();
    expect(writeDismissedAt(KEY, 5)).toBe(5);
  });
});

describe('InstallBanner on an iPhone', () => {
  it('gives the alert steps on a crew page', () => {
    renderAt('/employee/schedule');
    expect(screen.getByText('Turn on shift alerts')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument();
  });

  it('keeps the general text on other pages', () => {
    renderAt('/auth');
    expect(screen.getByText('Install EasyshiftHQ')).toBeInTheDocument();
    expect(screen.queryByText('Turn on shift alerts')).not.toBeInTheDocument();
  });

  it('hides for 30 days after "Not now", then asks again', () => {
    const { unmount } = renderAt('/employee/schedule');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('Turn on shift alerts')).not.toBeInTheDocument();
    unmount();

    const second = renderAt('/employee/schedule');
    expect(screen.queryByText('Turn on shift alerts')).not.toBeInTheDocument();
    second.unmount();

    localStorage.setItem(KEY, String(Date.now() - PROMPT_DISMISSAL_MS));
    renderAt('/employee/schedule');
    expect(screen.getByText('Turn on shift alerts')).toBeInTheDocument();
  });

  it('asks a user who dismissed the old banner', () => {
    localStorage.setItem(KEY, 'true');
    renderAt('/employee/schedule');
    expect(screen.getByText('Turn on shift alerts')).toBeInTheDocument();
  });

  it('shows nothing from the Home Screen', () => {
    setStandalone(true);
    renderAt('/employee/schedule');
    expect(screen.queryByText('Turn on shift alerts')).not.toBeInTheDocument();
  });
});
