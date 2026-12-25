/**
 * Reads a trial balance CSV file of Wave or QuickBooks. The two exports have
 * title rows before the header row, and total rows. The parser shows each row
 * that it skips, so no amount disappears without a message.
 */
import Papa from 'papaparse';

export interface TrialBalanceRow {
  /** The row in the file. The first row is 1. */
  rowNumber: number;
  accountCode: string;
  accountName: string;
  debitCents: number;
  creditCents: number;
}

export interface ParsedTrialBalance {
  rows: TrialBalanceRow[];
  skipped: { rowNumber: number; text: string }[];
  /** YYYY-MM-DD from the "As of" title, or null. */
  asOfDate: string | null;
  error: string | null;
}

interface Columns {
  headerIndex: number;
  code: number;
  name: number;
  debit: number;
  credit: number;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TOTAL_ROW = /^(grand\s+)?total\b/i;
/** "1000 Cash" or "1000 · Cash". QuickBooks writes the number into the name. */
const CODE_IN_NAME = /^(\d[\d.-]*)\s*[·:-]?\s+(\S.*)$/;

const cell = (row: string[], index: number): string => (index < 0 ? '' : (row[index] ?? '').trim());

/** The signed cents of a cell. Null means that the text is not an amount. */
function signedCents(text: string): number | null {
  if (text === '' || text === '-') return 0;
  const negative = /^\(.*\)$/.test(text) || text.includes('-');
  const digits = text.replace(/[$,()\s-]/g, '');
  if (!/^\d*(\.\d{1,2})?$/.test(digits) || digits === '') return null;
  const [whole, fraction = ''] = digits.split('.');
  const cents = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'));
  return negative ? -cents : cents;
}

function findColumns(table: string[][]): Columns | null {
  for (let i = 0; i < table.length; i++) {
    const header = table[i].map((text) => text.trim().toLowerCase());
    const debit = header.findIndex((text) => /^debits?\b/.test(text));
    const credit = header.findIndex((text) => /^credits?\b/.test(text));
    if (debit < 0 || credit < 0) continue;
    const code = header.findIndex((text) => /(number|code|\bno\b|#)/.test(text));
    const named = header.findIndex((text, index) => index !== code && /(account|name)/.test(text));
    const free = header.findIndex((_text, index) => ![code, debit, credit].includes(index));
    return { headerIndex: i, code, name: named >= 0 ? named : free, debit, credit };
  }
  return null;
}

function findAsOfDate(titles: string[][]): string | null {
  const match = /as of\s+([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(titles.map((row) => row.join(' ')).join('\n'));
  if (!match) return null;
  const month = MONTHS.indexOf(match[1].toLowerCase());
  return month < 0 ? null : `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[2].padStart(2, '0')}`;
}

const failed = (error: string): ParsedTrialBalance => ({ rows: [], skipped: [], asOfDate: null, error });

export function parseTrialBalanceCsv(text: string): ParsedTrialBalance {
  const table = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: false }).data;
  const columns = findColumns(table);
  if (!columns || columns.name < 0) return failed('The file has no header row with a Debit column and a Credit column.');

  const rows: TrialBalanceRow[] = [];
  const skipped: ParsedTrialBalance['skipped'] = [];
  for (let i = columns.headerIndex + 1; i < table.length; i++) {
    const rowNumber = i + 1;
    const debit = signedCents(cell(table[i], columns.debit));
    const credit = signedCents(cell(table[i], columns.credit));
    let accountName = cell(table[i], columns.name);
    let accountCode = cell(table[i], columns.code);
    if (debit === null || credit === null) return failed(`Row ${rowNumber}: the amount is not a number.`);
    const net = debit - credit;
    // A section title, an empty row, a footer or an account with no balance.
    if (debit === 0 && credit === 0) continue;
    if (!accountCode && (accountName === '' || TOTAL_ROW.test(accountName))) {
      skipped.push({ rowNumber, text: accountName || '(no name)' });
      continue;
    }
    if (net === 0) continue;
    const inName = accountCode ? null : CODE_IN_NAME.exec(accountName);
    if (inName) [, accountCode, accountName] = inName;
    rows.push({ rowNumber, accountCode, accountName, debitCents: Math.max(net, 0), creditCents: Math.max(-net, 0) });
  }
  if (rows.length === 0) return failed('The file has no account with a balance.');
  return { rows, skipped, asOfDate: findAsOfDate(table.slice(0, columns.headerIndex)), error: null };
}

const normal = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The account with the same name, when only one account has it. A sub-account
 * "Parent:Child" also uses the last part. An equal code decides between equal
 * names. A code alone is not sufficient, because each system has its own numbers.
 */
export function suggestAccountId(
  row: TrialBalanceRow,
  accounts: { id: string; account_code: string; account_name: string }[],
): string | null {
  const names = [row.accountName, row.accountName.split(':').pop() ?? ''].map(normal);
  for (const name of names) {
    const matches = accounts.filter((account) => normal(account.account_name) === name);
    const sameCode = matches.filter((account) => row.accountCode && account.account_code === row.accountCode);
    if (sameCode.length === 1) return sameCode[0].id;
    if (matches.length === 1) return matches[0].id;
  }
  return null;
}
