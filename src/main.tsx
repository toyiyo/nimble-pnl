import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { PostHogProvider } from 'posthog-js/react';
import type { CaptureResult } from 'posthog-js';
import { initFaro } from './lib/faro';
import { setupDeepLinkAuth } from './utils/capacitorAuth';
import { Capacitor } from '@capacitor/core';
import { isUnactionableScriptError } from './lib/errorTrackingFilter';
import { isAnalyticsHostAllowed } from './lib/analytics';

// Initialize Grafana Faro for frontend observability (must be first)
initFaro();

// Listen for OAuth deep link callbacks on native (must be before render)
setupDeepLinkAuth();

// Validate PostHog environment variables
const POSTHOG_KEY = import.meta.env.VITE_PUBLIC_POSTHOG_KEY;
const POSTHOG_HOST = import.meta.env.VITE_PUBLIC_POSTHOG_HOST;

// NOTE: this object is intentionally a module-level constant (created once,
// outside React). If it's ever moved inside a component, it must be
// memoized (e.g. useMemo) — a new object identity on every render would
// make PostHogProvider re-initialize the client on every render.
const posthogOptions = POSTHOG_HOST ? {
  api_host: POSTHOG_HOST,
  person_profiles: 'identified_only' as const,
  capture_pageview: true,
  capture_pageleave: true,
  before_send: (event: CaptureResult | null) =>
    (isUnactionableScriptError(event) ? null : event),
} : null;

// Preview builds, localhost and other non-production hosts must not send
// events to the production PostHog project. Their signups and trials count
// as real ones. Without the provider, posthog-js does not start and
// posthog.capture sends nothing.
const isAnalyticsHost = isAnalyticsHostAllowed({
  hostname: window.location.hostname,
  isNativeApp: Capacitor.isNativePlatform(),
  forceEnable: import.meta.env.VITE_PUBLIC_POSTHOG_FORCE_ENABLE,
});

// Check if PostHog is properly configured
const isPostHogConfigured = !!(POSTHOG_KEY && posthogOptions && isAnalyticsHost);

// Log warning if PostHog env vars are missing
if (!POSTHOG_KEY) {
  console.warn('PostHog API key is not configured. Analytics will be disabled.');
}
if (!POSTHOG_HOST) {
  console.warn('PostHog host is not configured. Analytics will be disabled.');
}
if (!isAnalyticsHost) {
  console.info(`PostHog is disabled on host ${window.location.hostname}. Set VITE_PUBLIC_POSTHOG_FORCE_ENABLE=true to send events.`);
}

// Conditionally wrap app with PostHogProvider
const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);

if (isPostHogConfigured) {
  root.render(
    <PostHogProvider apiKey={POSTHOG_KEY} options={posthogOptions}>
      <App />
    </PostHogProvider>
  );
} else {
  root.render(<App />);
}
