import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '@/integrations/supabase/client';
import { guardFetch, hostedSupabaseHost } from '../helpers/hostedSupabaseGuard';

const HOSTED_URL = 'https://example-project.supabase.co/rest/v1/products';
const GUARD_MESSAGE = /hosted Supabase project example-project\.supabase\.co/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('hostedSupabaseHost', () => {
  it.each([
    ['a string', HOSTED_URL],
    ['a URL', new URL(HOSTED_URL)],
    ['a Request', new Request(HOSTED_URL)],
    ['an uppercase host', HOSTED_URL.toUpperCase()],
    ['a host with a final dot', 'https://example-project.supabase.co./rest/v1/products'],
  ])('finds the hosted host in %s', (_name, input) => {
    expect(hostedSupabaseHost(input)).toMatch(/^example-project\.supabase\.co\.?$/);
  });

  it.each([
    ['the local stack', 'http://127.0.0.1:54321/rest/v1/products'],
    ['a different domain with a similar start', 'https://example.supabase.co.example.com/'],
    ['a hosted address in the query', `https://example.com/?next=${HOSTED_URL}`],
    ['a relative address', '/api/products'],
    ['a data address', 'data:text/plain,hello'],
  ])('ignores %s', (_name, input) => {
    expect(hostedSupabaseHost(input)).toBeNull();
  });
});

describe('guardFetch', () => {
  it('rejects a hosted address and does not call the real fetch', async () => {
    const realFetch = vi.fn<typeof fetch>();

    await expect(guardFetch(realFetch)(HOSTED_URL)).rejects.toThrow(GUARD_MESSAGE);
    expect(realFetch).not.toHaveBeenCalled();
  });

  it('sends other addresses to the real fetch with the same arguments', async () => {
    const response = new Response('ok');
    const realFetch = vi.fn<typeof fetch>().mockResolvedValue(response);
    const init = { method: 'POST' };

    await expect(guardFetch(realFetch)('http://127.0.0.1:9/x', init)).resolves.toBe(response);
    expect(realFetch).toHaveBeenCalledWith('http://127.0.0.1:9/x', init);
  });
});

describe('the test setup', () => {
  it('installs the guard on the global fetch', async () => {
    await expect(fetch(HOSTED_URL)).rejects.toThrow(GUARD_MESSAGE);
  });

  it('lets a test replace fetch with a mock', async () => {
    const response = new Response('mock');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    await expect(fetch(HOSTED_URL)).resolves.toBe(response);
  });

  it('gives the Supabase client an address that is not hosted', () => {
    expect(SUPABASE_URL).toBe('http://127.0.0.1:9');
    expect(SUPABASE_ANON_KEY).toBe('test-anon-key');
  });
});
