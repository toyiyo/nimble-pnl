import { Link } from 'react-router-dom';
import { ShiftAlertsSetting } from '@/components/employee/ShiftAlertsSetting';
import { TradeCountBadge } from '@/components/employee/TradeCountBadge';
import { Clock, KeyRound, CalendarCheck, ShoppingBag, Coins, Settings, ChevronRight, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useClaimableTradeBadge } from '@/hooks/useClaimableTradeBadge';
import { shiftsUpForGrabsText } from '@/lib/claimableTrades';
import { MARKETPLACE_PATH } from '@/lib/tradeDeepLink';

interface NavItem {
  path: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

const mainItems: NavItem[] = [
  { path: '/employee/timecard', label: 'Timecard', description: 'Hours worked this period', icon: Clock },
  { path: '/employee/pin', label: 'Kiosk PIN', description: 'Manage your clock-in PIN', icon: KeyRound },
  { path: '/employee/portal', label: 'Requests', description: 'Time off & availability', icon: CalendarCheck },
  { path: MARKETPLACE_PATH, label: 'Shift Marketplace', description: 'Pick up available shifts', icon: ShoppingBag },
  { path: '/employee/tips', label: 'Tips', description: 'Tip history & breakdown', icon: Coins },
];

function EmployeeMore() {
  const { signOut } = useAuth();
  const { count: tradeCount, hasUrgentTrade } = useClaimableTradeBadge();

  return (
    <div className="space-y-3">
      <div className="pt-2 pb-1">
        <h1 className="text-[20px] font-bold text-foreground">More</h1>
      </div>

      <div className="rounded-xl border border-border/40 bg-background overflow-hidden">
        {mainItems.map((item, index) => {
          const showBadge = item.path === MARKETPLACE_PATH && tradeCount > 0;
          return (
            <Link
              key={item.path}
              to={item.path}
              className={`flex items-center justify-between p-4 hover:bg-muted/50 transition-colors ${
                index < mainItems.length - 1 ? 'border-b border-border/40' : ''
              }`}
            >
              <div className="flex items-center gap-3">
                <item.icon className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                <div>
                  <div className="text-[14px] font-medium text-foreground">{item.label}</div>
                  <div className="text-[11px] text-muted-foreground">{item.description}</div>
                  {showBadge && <span className="sr-only">{shiftsUpForGrabsText(tradeCount)}</span>}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {showBadge && <TradeCountBadge count={tradeCount} isUrgent={hasUrgentTrade} />}
                <ChevronRight className="h-4 w-4 text-muted-foreground/50" aria-hidden="true" />
              </div>
            </Link>
          );
        })}
      </div>

      <div className="rounded-xl border border-border/40 bg-background overflow-hidden">
        <ShiftAlertsSetting />
      </div>

      <div className="rounded-xl border border-border/40 bg-background overflow-hidden">
        <Link
          to="/settings"
          className="flex items-center justify-between p-4 hover:bg-muted/50 transition-colors"
        >
          <div className="flex items-center gap-3">
            <Settings className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            <span className="text-[14px] font-medium text-foreground">Settings</span>
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground/50" aria-hidden="true" />
        </Link>
      </div>

      <div className="pt-2 text-center">
        <button
          onClick={() => signOut()}
          aria-label="Sign out"
          className="text-[13px] font-medium text-destructive hover:text-destructive/80 transition-colors py-3 px-6"
        >
          Sign Out
        </button>
      </div>
    </div>
  );
}

export default EmployeeMore;
