import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Link2 } from 'lucide-react';

import { useAuth } from '@/hooks/useAuth';
import { useOAuthGrants } from '@/hooks/useOAuthGrants';

const GRANT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/**
 * The grant date in the viewer's time zone. A grant belongs to the user, not
 * to a restaurant, so the restaurant clock does not apply.
 */
function formatGrantDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : GRANT_DATE_FORMAT.format(date);
}

/** The applications that the user allowed. Revoke stops the access of an application. */
export function ConnectedAppsList() {
  const { user } = useAuth();
  const { grants, revoke } = useOAuthGrants(user?.id ?? null);
  const [confirmClientId, setConfirmClientId] = useState<string | null>(null);
  const revokingId = revoke.isPending ? revoke.variables : null;

  return (
    <div className="space-y-2">
      {grants.isLoading && (
        <div data-testid="connected-apps-loading" className="space-y-2">
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      )}

      {grants.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          We could not load your connected apps. Reload the page to try again.
        </p>
      )}

      {grants.data && grants.data.length === 0 && (
        <p className="text-[13px] text-muted-foreground">No app has access to your account.</p>
      )}

      {grants.data && grants.data.length > 0 && (
        <ul className="space-y-2">
          {grants.data.map((grant) => {
            const name = grant.client.name || 'An application';
            const confirming = confirmClientId === grant.client.id;
            return (
              <li
                key={grant.client.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border border-border/40 bg-background"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-8 w-8 rounded-lg bg-muted/50 flex items-center justify-center shrink-0">
                    <Link2 className="h-4 w-4 text-foreground" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-foreground truncate">{name}</p>
                    <p className="text-[13px] text-muted-foreground">Allowed {formatGrantDate(grant.granted_at)}</p>
                  </div>
                </div>
                {confirming ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setConfirmClientId(null)}
                      disabled={revoke.isPending}
                      className="h-9 px-3 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => revoke.mutate(grant.client.id, { onSettled: () => setConfirmClientId(null) })}
                      disabled={revoke.isPending}
                      aria-label={`Confirm: revoke access for ${name}`}
                      className="h-9 px-3 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
                    >
                      {revokingId === grant.client.id ? 'Revoking…' : 'Confirm revoke'}
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setConfirmClientId(grant.client.id)}
                    disabled={revoke.isPending}
                    aria-label={`Revoke access for ${name}`}
                    className="h-9 px-3 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
                  >
                    Revoke
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {revoke.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          We could not revoke the access. Try again.
        </p>
      )}
    </div>
  );
}
