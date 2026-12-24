/**
 * Measure the AI proposals against one closed month.
 *
 *   npm run accounting:measure-ai -- --month 2026-02 --restaurant <uuid> --db postgresql://postgres:postgres@127.0.0.1:54322/postgres
 *   npm run accounting:measure-ai -- --month 2026-02 --file /path/outside/data.json
 *
 *   --out <path>  the report. Default: ~/accounting-reports/ai-<month>.txt
 *   --ai          call the AI model for the lines that no earlier step answers.
 *                 This sends the bank lines to OpenRouter. It needs OPENROUTER_API_KEY.
 *
 * The command reads only a database on this machine, and it writes nothing to it.
 * With no --ai, no data leaves this machine.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { formatReport, measureMonth, type MeasureInput } from '../supabase/functions/_shared/accounting/aiMeasure.ts';
import type { ModelCall } from '../supabase/functions/_shared/accounting/aiPipeline.ts';
import { assertLocalDatabase, EXPORT_SQL, resolveReportPath } from './measure-ai-lib.ts';

function readDatabase(url: string, restaurant: string | undefined): MeasureInput {
  assertLocalDatabase(url);
  if (!restaurant || !/^[0-9a-f-]{36}$/i.test(restaurant)) throw new Error('Give the restaurant id with --restaurant.');
  const output = execFileSync(
    'psql', [url, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-v', `restaurant=${restaurant}`, '-f', '-'],
    { input: EXPORT_SQL, encoding: 'utf8', maxBuffer: 1 << 30, env: { ...process.env, PGOPTIONS: '-c default_transaction_read_only=on' } });
  return JSON.parse(output);
}

async function modelCall(): Promise<ModelCall> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('--ai needs OPENROUTER_API_KEY.');
  // The edge function code reads its settings from Deno.
  Object.assign(globalThis, { Deno: { env: { get: (name: string) => process.env[name] } } });
  const { callAIWithFallbackStreaming } = await import('../supabase/functions/_shared/ai-caller.ts');
  return async (body) => (await callAIWithFallbackStreaming<unknown>(body, key, 'measure-ai'))?.data ?? null;
}

async function main() {
  const { values } = parseArgs({
    options: {
      month: { type: 'string' }, file: { type: 'string' }, db: { type: 'string' },
      restaurant: { type: 'string' }, out: { type: 'string' }, ai: { type: 'boolean', default: false },
    },
  });
  if (!values.month || Boolean(values.file) === Boolean(values.db)) {
    throw new Error('Give --month YYYY-MM and one of --file or --db.');
  }
  const repoRoot = realpathSync(path.resolve(import.meta.dirname, '..'));
  const out = resolveReportPath(values.out ?? path.join(homedir(), 'accounting-reports', `ai-${values.month}.txt`), repoRoot, process.cwd());
  const input: MeasureInput = values.file
    ? JSON.parse(readFileSync(values.file, 'utf8'))
    : readDatabase(values.db as string, values.restaurant);

  const text = formatReport(await measureMonth(input, values.month, values.ai ? await modelCall() : undefined));
  mkdirSync(path.dirname(out), { recursive: true });
  // A link can point back into the repository.
  resolveReportPath(realpathSync(path.dirname(out)), repoRoot, '/');
  writeFileSync(out, text, { mode: 0o600 });
  console.log(text);
  console.log(`Report: ${out}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
