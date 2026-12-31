import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { NoAccess } from '@/components/accounting-guide/NoAccess';
import { ConnectedAppsList } from '@/components/integrations/ConnectedAppsList';
import { ConnectorAddress } from '@/components/integrations/ConnectorAddress';
import { PageHeader } from '@/components/PageHeader';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { ExternalLink, Sparkles } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';

import {
  ASSISTANT_GUIDES,
  CONNECTOR_READS,
  CONNECTOR_WRITES,
  forRole,
  type AssistantGuide,
} from '@/lib/connectorGuide';
import { isConnectorRole } from '../../supabase/functions/_shared/connectorRoles';

const BODY = 'text-[14px] text-foreground';
const NOTE = 'text-[13px] text-muted-foreground';

/** Text with **bold** names of buttons and menus. */
function Rich({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {text.split('**').map((part, index) =>
        // Each second part is between two marks. The text is constant, so the index is a stable key.
        index % 2 === 1 ? <strong key={index} className="font-semibold">{part}</strong> : part,
      )}
    </>
  );
}

function Section({ id, title, children }: Readonly<{ id: string; title: string; children: ReactNode }>) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h2 id={id} className="text-[15px] font-semibold text-foreground">{title}</h2>
      </div>
      <div className="p-4 space-y-3">{children}</div>
    </section>
  );
}

function BulletList({ items }: Readonly<{ items: readonly string[] }>) {
  return (
    <ul className={`list-disc space-y-1 pl-5 ${BODY}`}>
      {items.map((item) => <li key={item}><Rich text={item} /></li>)}
    </ul>
  );
}

function Steps({ guide }: Readonly<{ guide: AssistantGuide }>) {
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-[14px] font-semibold text-foreground">Before you start</h3>
        <BulletList items={guide.before} />
      </div>
      <a
        href={guide.link.href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-2 text-[14px] font-medium text-foreground underline underline-offset-2"
      >
        {guide.link.label}
        <ExternalLink className="h-4 w-4" aria-hidden="true" />
        <span className="sr-only">(a new tab)</span>
      </a>
      <ol className={`list-decimal space-y-2 pl-5 ${BODY}`}>
        {guide.steps.map((step) => <li key={step}><Rich text={step} /></li>)}
      </ol>
    </div>
  );
}

/** How to connect Claude or ChatGPT to EasyShiftHQ. */
export default function ConnectAi() {
  const { selectedRestaurant, loading } = useRestaurantContext();
  const { role, hasCapability } = usePermissions();

  if (loading) {
    return (
      <div className="space-y-4 p-4 md:p-8" role="status" aria-label="The page loads">
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-56 w-full rounded-xl" />
      </div>
    );
  }
  if (!selectedRestaurant) return <p className={`p-6 ${NOTE}`}>Select a restaurant to see this page.</p>;
  if (!isConnectorRole(role)) {
    return <NoAccess title="You cannot use Claude or ChatGPT here." text="Your role has no access to the connector. Ask the owner." />;
  }

  const reads = forRole(CONNECTOR_READS, role, hasCapability);
  const writes = forRole(CONNECTOR_WRITES, role, hasCapability);

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-0 md:p-4">
      <PageHeader
        icon={Sparkles}
        iconVariant="purple"
        title="Use Claude or ChatGPT"
        subtitle="Ask about your restaurant in the assistant that you use now. The setup takes a few minutes."
      />

      <Section id="connect-address" title="1. Copy this address">
        <ConnectorAddress />
        <p className={NOTE}>You paste it into Claude or ChatGPT in the next part.</p>
      </Section>

      <Section id="connect-steps" title="2. Add EasyShiftHQ to your assistant">
        <Tabs defaultValue={ASSISTANT_GUIDES[0].id}>
          <TabsList aria-label="Choose your assistant" className="h-11 w-full sm:w-auto">
            {ASSISTANT_GUIDES.map(({ id, name }) => (
              <TabsTrigger key={id} value={id} className="h-9 flex-1 px-6 sm:flex-none">{name}</TabsTrigger>
            ))}
          </TabsList>
          {ASSISTANT_GUIDES.map((guide) => (
            <TabsContent key={guide.id} value={guide.id} className="mt-4"><Steps guide={guide} /></TabsContent>
          ))}
        </Tabs>
        <p className={NOTE}>Claude and OpenAI can change their screens. We checked these steps in their help pages on December 31, 2026.</p>
      </Section>

      <Section id="connect-ask" title="3. Ask your first question">
        <p className={BODY}>Start with this one. It proves that the connection works:</p>
        <p className="rounded-lg border border-border/40 bg-background px-3 py-2 text-[14px] text-foreground">
          List my restaurants in EasyShiftHQ.
        </p>
        <p className={BODY}>Then ask, for example:</p>
        <BulletList items={reads.map(({ question }) => question)} />
      </Section>

      <Section id="connect-access" title="What it can see and change">
        <p className={BODY}>Your role in EasyShiftHQ sets the limits. Claude or ChatGPT gets no more access than you have.</p>
        <h3 className="text-[14px] font-semibold text-foreground">It can read</h3>
        <BulletList items={reads.map(({ text }) => text)} />
        <h3 className="text-[14px] font-semibold text-foreground">It can change</h3>
        {writes.length > 0 ? (
          <>
            <BulletList items={writes.map(({ text }) => text)} />
            <p className={NOTE}>
              EasyShiftHQ makes a preview of each change first, and tells the assistant to ask you for a yes. Read the
              preview before you agree, because the change is real.
            </p>
          </>
        ) : (
          <p className={BODY}>Nothing. Your role can only read with the connector.</p>
        )}
        <p className={NOTE}>
          When you ask a question, the data for the answer goes to your Claude or ChatGPT account. The privacy terms of
          Anthropic or OpenAI then apply. An assistant can make a mistake, so check a number before you act on it.
        </p>
      </Section>

      <Section id="connect-stop" title="How to disconnect">
        <p className={BODY}>Select <strong className="font-semibold">Revoke</strong> next to the app. Its access stops.</p>
        <ConnectedAppsList />
        <p className={BODY}>Then delete EasyShiftHQ in the assistant too:</p>
        <BulletList items={ASSISTANT_GUIDES.map(({ disconnect }) => disconnect)} />
      </Section>

      <p className={NOTE}>
        Do you need more help? <Link to="/help/use-claude-or-chatgpt" className="font-medium text-foreground underline underline-offset-2">Read the help article</Link>.
      </p>
    </div>
  );
}
