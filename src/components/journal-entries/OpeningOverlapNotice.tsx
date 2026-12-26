import { Link } from 'react-router-dom';

import { AlertTriangle } from 'lucide-react';

import { useCurrentOpening, useOpeningOverlap } from '@/hooks/useOpeningBalances';
import { usePermissions } from '@/hooks/usePermissions';

import { noticeClass } from './styles';

/** Tells the reader of a report that the books can count some amounts two times. */
export function OpeningOverlapNotice({ restaurantId }: Readonly<{ restaurantId: string }>) {
  const { hasCapability } = usePermissions();
  // The overlap function needs this capability. Without it, no query runs.
  const id = hasCapability('view:transactions') ? restaurantId : undefined;
  const { data: opening } = useCurrentOpening(id);
  const date = opening?.isTrialBalance ? opening.entry_date : '';
  const { data: overlap } = useOpeningOverlap(id, date);
  const count = overlap?.entry_count ?? 0;

  if (!date || count === 0) return null;
  return (
    <div role="status" className={`${noticeClass} mt-4`}>
      <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
      <p>
        The books have {count} {count === 1 ? 'entry' : 'entries'} on or before {date}, the date of your opening balances.
        The reports can count these amounts two times.{' '}
        <Link to="/journal-entries?tab=opening" className="font-medium underline underline-offset-2">Check the opening balances</Link>
      </p>
    </div>
  );
}
