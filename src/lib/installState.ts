import { Capacitor } from '@capacitor/core';

/** True on iPhone, iPad, and iPod. An iPad can report "Macintosh" with touch points. */
export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (/iphone|ipad|ipod/i.test(navigator.userAgent)) return true;
  return /macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
}

/** True when the app runs from the Home Screen shortcut. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches);
}

/**
 * True in an iPhone or iPad browser tab. iOS gives web push only to an app on
 * the Home Screen, so this user must add the shortcut before alerts can work.
 */
export function needsIosInstall(): boolean {
  return isIosDevice() && !isStandalone() && !Capacitor.isNativePlatform();
}
