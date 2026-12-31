import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { createHealthResponder } from '../../supabase/functions/_shared/punchRemindersHealth';

async function read(res: Response) {
  return { status: res.status, body: await res.text() };
}

describe('createHealthResponder', () => {
  it.each([
    [true, 200, '{"ok":true}'],
    [false, 503, '{"ok":false}'],
  ])('a check of %s gives %s', async (ok, status, body) => {
    const respond = createHealthResponder(async () => ok, () => 0);
    expect(await read(await respond())).toEqual({ status, body });
  });

  it('gives 503 with no error detail when the check fails', async () => {
    const respond = createHealthResponder(async () => {
      throw new Error('relation punch_reminders does not exist');
    }, () => 0);
    expect(await read(await respond())).toEqual({ status: 503, body: '{"ok":false}' });
  });

  it('keeps the result for 30 s', async () => {
    let ms = 1000;
    const check = vi.fn(async () => true);
    const respond = createHealthResponder(check, () => ms);
    await respond();
    ms += 29_000;
    await respond();
    expect(check).toHaveBeenCalledTimes(1);
    ms += 2_000;
    await respond();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('runs one check for calls at the same time', async () => {
    const check = vi.fn(async () => true);
    const respond = createHealthResponder(check, () => 0);
    await Promise.all([respond(), respond()]);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe.each(['punch-reminders-health', 'auto-bank-transfers-health'])('%s entry file', (name) => {
  it('answers through the shared health responder', () => {
    const source = readFileSync(resolve(__dirname, `../../supabase/functions/${name}/index.ts`), 'utf8');
    expect(source).toContain('createHealthResponder(');
    expect(source).toContain('respond()');
  });
});
