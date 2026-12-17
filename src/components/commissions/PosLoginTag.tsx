import { cn } from '@/lib/utils';
import { loginKey, posLoginTag, type PosLoginIdentity } from '@/lib/commissions/loginKey';

interface PosLoginTagProps {
  login: PosLoginIdentity;
  /** True when the restaurant has logins from both POS systems. Then the badge shows. */
  showBadge: boolean;
}

/** The POS tag of a login: "Focus #17" or "Toast server 1a2b3c4d", with a POS badge for mixed lists. */
export function PosLoginTag({ login, showBadge }: Readonly<PosLoginTagProps>) {
  const isToast = login.pos_system === 'toast';
  return (
    <>
      <span
        className={cn('text-[13px] font-normal text-muted-foreground', isToast && 'font-mono')}
        title={isToast ? login.pos_employee_id : undefined}
        data-login-key={loginKey(login)}
      >
        · {posLoginTag(login)}
      </span>
      {showBadge && (
        <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">
          {isToast ? 'Toast' : 'Focus'}
        </span>
      )}
    </>
  );
}
