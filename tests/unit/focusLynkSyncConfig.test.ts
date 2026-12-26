import { describe, it, expect, vi } from 'vitest';
import {
  buildLynkSyncConfig,
  type LynkConnectionFields,
} from '../../supabase/functions/_shared/focusLynkSyncConfig';

const ROW: LynkConnectionFields = {
  restaurant_id: 'r-1',
  store_id: 'store-1',
  api_key: 'key-1',
  api_secret_encrypted: 'enc-1',
  environment: 'production',
};

describe('buildLynkSyncConfig', () => {
  it('decrypts the secret and builds the config', async () => {
    const decrypt = vi.fn().mockResolvedValue('secret-1');
    const config = await buildLynkSyncConfig(ROW, decrypt);
    expect(decrypt).toHaveBeenCalledWith('enc-1');
    expect(config).toMatchObject({
      restaurantId: 'r-1',
      storeId: 'store-1',
      apiKey: 'key-1',
      apiSecret: 'secret-1',
    });
    expect(config.baseUrl).toMatch(/^https:\/\//);
  });

  it('uses the sandbox URL for a sandbox connection', async () => {
    const config = await buildLynkSyncConfig(
      { ...ROW, environment: 'sandbox' },
      async () => 's',
      'https://sandbox.example.test',
    );
    expect(config.baseUrl).toBe('https://sandbox.example.test');
  });

  it.each([
    ['api_key', null],
    ['api_secret_encrypted', null],
    ['store_id', null],
    ['api_key', ''],
    ['api_secret_encrypted', ''],
    ['store_id', ''],
  ] as const)(
    'throws and does not decrypt when %s is %j',
    async (field, value) => {
      const decrypt = vi.fn();
      await expect(buildLynkSyncConfig({ ...ROW, [field]: value }, decrypt)).rejects.toThrow(
        /credentials are incomplete/,
      );
      expect(decrypt).not.toHaveBeenCalled();
    },
  );
});
