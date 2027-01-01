import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ShiftAlertsSetting } from '@/components/employee/ShiftAlertsSetting';

const hook = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const device = vi.hoisted(() => ({ ios: false, needsInstall: false }));
vi.mock('@/hooks/useWebPushSubscription', () => ({ useWebPushSubscription: () => hook.value }));
vi.mock('@/lib/installState', () => ({
  isIosDevice: () => device.ios,
  needsIosInstall: () => device.needsInstall,
}));

const subscribe = vi.fn();
const unsubscribe = vi.fn();
const renderWith = (over: Record<string, unknown> = {}) => {
  hook.value = {
    isSupported: true, isChecking: false, isSubscribed: false, otherRestaurant: false,
    permission: 'default', isLoading: false, error: null, subscribe, unsubscribe, ...over,
  };
  return render(<ShiftAlertsSetting />);
};
const theSwitch = () => screen.getByRole('switch', { name: 'Shift alerts' });

beforeEach(() => {
  vi.clearAllMocks();
  device.ios = false;
  device.needsInstall = false;
});

describe('ShiftAlertsSetting', () => {
  it('turns alerts on', () => {
    renderWith();
    expect(theSwitch()).not.toBeChecked();
    fireEvent.click(theSwitch());
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('turns alerts off', () => {
    renderWith({ isSubscribed: true, permission: 'granted' });
    expect(theSwitch()).toBeChecked();
    fireEvent.click(theSwitch());
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('shows a skeleton during the check, and disables the switch during a change', () => {
    const { unmount } = renderWith({ isChecking: true });
    expect(screen.getByTestId('shift-alerts-loading')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    unmount();
    renderWith({ isLoading: true });
    expect(theSwitch()).toBeDisabled();
  });

  it('shows the Home Screen steps in an iPhone tab', () => {
    device.ios = true;
    device.needsInstall = true;
    renderWith({ isSupported: false });
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('tells an old iPhone to update, and another browser to use Chrome', () => {
    device.ios = true;
    const { unmount } = renderWith({ isSupported: false });
    expect(screen.getByText(/iOS 16\.4 or later/)).toBeInTheDocument();
    unmount();
    device.ios = false;
    renderWith({ isSupported: false });
    expect(screen.getByText(/Open EasyShiftHQ in Chrome/)).toBeInTheDocument();
  });

  it('tells how to allow blocked alerts', () => {
    renderWith({ permission: 'denied' });
    expect(screen.getByText(/Alerts are blocked/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('names the other restaurant case', () => {
    renderWith({ otherRestaurant: true });
    expect(screen.getByText(/alerts for another restaurant/)).toBeInTheDocument();
    expect(theSwitch()).not.toBeChecked();
  });

  it('shows an error as an alert', () => {
    renderWith({ error: 'Alerts did not turn on. Try again.' });
    expect(screen.getByRole('alert')).toHaveTextContent('Alerts did not turn on. Try again.');
  });
});
