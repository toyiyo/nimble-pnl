import { memo } from 'react';
import { cellText, isTotalRow, taxSection } from '@/lib/taxPackage/sections';
import type { ReportRow, TaxSectionKey } from '@/lib/taxPackage/types';
import { cn } from '@/lib/utils';

interface ReportTableProps {
  section: TaxSectionKey;
  rows: ReportRow[];
  /** Hides columns, for example the account when one account is selected. */
  hide?: readonly string[];
}

/** One report. The columns are the columns of the Excel file. */
export const ReportTable = memo(function ReportTable({ section, rows, hide = [] }: ReportTableProps) {
  const { title, columns } = taxSection(section);
  const shown = columns.filter((column) => !hide.includes(column.key));
  return (
    <div className="overflow-x-auto rounded-xl border border-border/40">
      <table className="w-full text-[13px]">
        <caption className="sr-only">{title}</caption>
        <thead className="bg-muted/50">
          <tr>
            {shown.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cn('px-3 py-2.5 text-[12px] font-medium text-muted-foreground', column.kind === 'text' ? 'text-left' : 'text-right')}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={String(row.line_id ?? row.line_order ?? index)}
              className={cn('border-t border-border/40', isTotalRow(row) && 'bg-muted/30 font-semibold')}
            >
              {shown.map((column) => (
                <td
                  key={column.key}
                  className={cn('px-3 py-2 text-foreground', column.kind === 'text' ? 'text-left' : 'whitespace-nowrap text-right tabular-nums')}
                >
                  {cellText(row, column)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});
