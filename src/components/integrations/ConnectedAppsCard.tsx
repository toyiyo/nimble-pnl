import { Link } from 'react-router-dom';

import { ConnectedAppsList } from '@/components/integrations/ConnectedAppsList';
import { ConnectorAddress } from '@/components/integrations/ConnectorAddress';
import { CONNECT_AI_PATH } from '@/components/AppSidebar.nav.data';

import { Sparkles } from 'lucide-react';

/** The connector address, and the applications that the user allowed. */
export function ConnectedAppsCard() {
  return (
    <section
      aria-labelledby="connected-apps-heading"
      className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-foreground" aria-hidden="true" />
        <h2 id="connected-apps-heading" className="text-[13px] font-semibold text-foreground">
          AI assistants and connected apps
        </h2>
      </div>

      <div className="p-4 space-y-4">
        <div className="space-y-2">
          <p className="text-[14px] text-foreground">
            Ask Claude or ChatGPT about your sales, P&amp;L, labor, and inventory. Add a custom connector with
            this address, then sign in to EasyShiftHQ.{' '}
            <Link to={CONNECT_AI_PATH} className="font-medium underline underline-offset-2">
              See each step
            </Link>
          </p>
          <ConnectorAddress />
        </div>

        <div className="space-y-2">
          <h3 className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Connected apps</h3>
          <ConnectedAppsList />
        </div>
      </div>
    </section>
  );
}
