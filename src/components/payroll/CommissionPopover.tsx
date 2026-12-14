import { Link } from 'react-router-dom';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ArrowRight } from 'lucide-react';
import type { CommissionItem } from '@/utils/payrollCalculations';
import { formatCurrency } from '@/utils/payrollCalculations';

interface CommissionPopoverProps {
  employeeName: string;
  /** In cents. */
  commissionPay: number;
  /** In cents. The commission part of the OT pay. */
  commissionOtPremium: number;
  commissionItems: CommissionItem[];
  /** The Commissions page link for the same pay period. */
  commissionsHref: string;
}

/**
 * The Commission cell of the Payroll table (D8). A value that is not 0 opens
 * a popover with the items, the OT premium, and a link to the Commissions page.
 */
export function CommissionPopover({
  employeeName,
  commissionPay,
  commissionOtPremium,
  commissionItems,
  commissionsHref,
}: Readonly<CommissionPopoverProps>) {
  if (commissionPay === 0) return <span>-</span>;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Commission details for ${employeeName}`}
          className="underline decoration-dotted underline-offset-4 hover:text-foreground transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border"
        >
          {formatCurrency(commissionPay)}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0 border-border/40 rounded-xl">
        <div className="px-4 py-3 border-b border-border/40">
          <p className="text-[14px] font-semibold text-foreground">Commission</p>
          <p className="text-[13px] text-muted-foreground">{employeeName}</p>
        </div>
        <table className="w-full text-[13px]">
          <caption className="sr-only">Commission by item for {employeeName}</caption>
          <thead>
            <tr className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
              <th scope="col" className="px-4 py-2 text-left font-medium">Item</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Count</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            {commissionItems.map((item) => (
              <tr key={item.itemName} className="border-t border-border/40">
                <td className="px-4 py-2 text-foreground">{item.itemName}</td>
                <td className="px-2 py-2 text-right text-muted-foreground">{item.quantity}</td>
                <td className="px-4 py-2 text-right text-foreground">{formatCurrency(item.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {commissionOtPremium > 0 && (
          <div className="flex items-center justify-between px-4 py-2 border-t border-border/40 text-[13px]">
            <span className="text-muted-foreground">OT premium (in OT Pay)</span>
            <span className="text-foreground">{formatCurrency(commissionOtPremium)}</span>
          </div>
        )}
        <div className="px-4 py-3 border-t border-border/40">
          <Link
            to={commissionsHref}
            className="inline-flex items-center gap-1 text-[13px] font-medium text-foreground hover:underline"
          >
            Open Commissions
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
