import { useState } from 'react';

import { useFinancialStatements } from '@/hooks/useFinancialStatements';
import { useRestaurant } from '@/hooks/useRestaurant';

import type { FinancialStatements, StatementLine, StatementType } from '../../../../supabase/functions/_shared/accounting/ledgerReports';

import { periodLabel, toReportDate } from '@/lib/reportDates';
import { downloadCsvText } from '@/utils/csvExport';
import { generateFinancialReportPDF, generateStandardFilename } from '@/utils/pdfExport';
import { GeneralLedgerSheet, LEDGER_START, type LedgerSelection } from '../GeneralLedgerSheet';
import { LineRow } from './LineRow';
import { statementCsv } from './statementExport';
import { StatementFrame } from './StatementFrame';

export interface StatementProps {
  restaurantId: string;
  dateFrom: Date;
  dateTo: Date;
}

export interface StatementConfig {
  type: StatementType;
  title: string;
  sections: [section: string, label: string][];
  check?: keyof FinancialStatements['checks'];
  /** The totals with a background. */
  highlights: string[];
  /** Show each amount as a percent of this total. */
  percentOf?: string;
  /** A balance opens all lines to date. A period amount opens the lines of the period. */
  balance?: boolean;
  ledgerNote?: string;
}

function lineVariant(line: StatementLine, highlights: string[]) {
  if (highlights.includes(line.line_key)) return 'highlight';
  return line.line_type === 'total' ? 'total' : 'account';
}

export function StatementView({ config, restaurantId, dateFrom, dateTo }: StatementProps & { config: StatementConfig }) {
  const { data: statements, isLoading, error } = useFinancialStatements(restaurantId, dateFrom, dateTo);
  const { data: restaurant } = useRestaurant(restaurantId);
  const [selection, setSelection] = useState<LedgerSelection | null>(null);

  const lines = statements?.[config.type] ?? [];
  const base = Number(lines.find((l) => l.line_key === config.percentOf)?.amount ?? 0);
  const percent = (amount: number) => (base > 0 ? `${((amount / base) * 100).toFixed(1)}%` : '—');
  const subtitle = periodLabel(dateFrom, dateTo, config.balance);
  const filename = () => {
    const [from, to, asOf] = config.balance ? [undefined, undefined, dateTo] : [dateFrom, dateTo, undefined];
    return generateStandardFilename(config.type.replace('_', '-'), restaurant?.name || 'restaurant', from, to, asOf);
  };

  const exportPdf = () => generateFinancialReportPDF({
    title: config.title,
    restaurantName: restaurant?.name || 'Restaurant',
    dateRange: subtitle,
    data: config.sections.flatMap(([section, label]) => [
      { label, isBold: true },
      ...lines.filter((l) => l.section === section).map((l) => ({
        label: [l.account_code, l.account_name].filter(Boolean).join(' - '),
        amount: Number(l.amount),
        indent: l.line_type === 'total' ? 0 : 1,
        isSubtotal: l.line_type === 'total',
        isTotal: config.highlights.includes(l.line_key),
      })),
    ]),
    filename: `${filename()}.pdf`,
  });

  const openLedger = (line: StatementLine) => setSelection({
    title: `${line.account_code} ${line.account_name}`,
    note: config.ledgerNote,
    query: {
      restaurantId,
      start: config.balance ? LEDGER_START : toReportDate(dateFrom),
      end: toReportDate(dateTo),
      accountId: line.account_id,
    },
  });

  return (
    <StatementFrame
      title={config.title}
      subtitle={subtitle}
      isLoading={isLoading}
      error={error}
      statements={statements}
      difference={config.check && statements && Number(statements.checks[config.check])}
      onExportCSV={() => downloadCsvText(statementCsv(config.title, subtitle, lines), `${filename()}.csv`)}
      onExportPDF={exportPdf}
    >
      {!lines.some((l) => l.account_id) && (
        <p className="text-[13px] text-muted-foreground">The ledger has no lines for this statement in this period.</p>
      )}
      {config.sections.map(([section, label]) => (
        <div key={section}>
          <h3 className="text-[13px] font-semibold text-foreground px-3 mb-1">{label}</h3>
          <div className="space-y-1">
            {lines.filter((l) => l.section === section).map((line) => (
              <LineRow
                key={line.line_key}
                lineKey={line.line_key}
                code={line.account_code}
                name={line.account_name}
                isActive={line.is_active}
                amounts={[Number(line.amount)]}
                percent={config.percentOf ? percent(Number(line.amount)) : undefined}
                variant={lineVariant(line, config.highlights)}
                onOpen={line.account_id ? () => openLedger(line) : undefined}
              />
            ))}
          </div>
        </div>
      ))}
      {selection && <GeneralLedgerSheet selection={selection} onClose={() => setSelection(null)} />}
    </StatementFrame>
  );
}
