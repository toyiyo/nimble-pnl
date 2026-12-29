/**
 * A guard that keeps unit tests away from the hosted Supabase projects.
 *
 * `tests/setup.ts` installs it before each test file. A test that replaces
 * `fetch` with a mock also replaces the guard, so the mock works as usual.
 */

const HOSTED_SUPABASE_HOST = /\.supabase\.co\.?$/;

type FetchInput = Parameters<typeof fetch>[0];

/** Returns the host if the input is a hosted Supabase address, or null. */
export function hostedSupabaseHost(input: FetchInput): string | null {
  // Do not use `instanceof`: jsdom and Node have different URL and Request classes.
  const address = typeof input === 'object' && 'url' in input ? input.url : String(input);
  try {
    const { hostname } = new URL(address);
    return HOSTED_SUPABASE_HOST.test(hostname) ? hostname : null;
  } catch {
    // A relative address has no host.
    return null;
  }
}

/** Wraps `fetch`: a hosted Supabase address rejects, and other addresses pass through. */
export function guardFetch(realFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const host = hostedSupabaseHost(input);
    if (host) {
      throw new Error(
        `A unit test tried to send a request to the hosted Supabase project ${host}. ` +
          'Mock the hook or "@/integrations/supabase/client" in this test.',
      );
    }
    return realFetch(input, init);
  };
}
