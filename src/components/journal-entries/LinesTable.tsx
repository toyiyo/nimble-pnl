import { formatCents } from '@/lib/journalEntryDraft';

export interface LinesTableRow {
  id: string;
  account: string;
  debit: number;
  credit: number;
  note?: string | null;
}

const money = (dollars: number) => (dollars ? formatCents(Math.round(dollars * 100)) : '');

/** The lines of one entry. */
export function LinesTable({ lines }: Readonly<{ lines: LinesTableRow[] }>) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border/40">
      <table className="w-full text-[13px]">
        <thead className="bg-muted/50 text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">Account</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Debit</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id} className="border-t border-border/40">
              <td className="px-3 py-2 text-foreground">
                {line.account}
                {line.note && <span className="block text-muted-foreground">{line.note}</span>}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{money(line.debit)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{money(line.credit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
