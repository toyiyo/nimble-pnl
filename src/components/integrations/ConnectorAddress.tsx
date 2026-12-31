import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';

import { Check, Copy } from 'lucide-react';

import { CONNECTOR_URL } from '@/lib/connectorGuide';

const COPIED_MS = 2000;

/** The address of the connector, with a copy button. */
export function ConnectorAddress() {
  const [result, setResult] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CONNECTOR_URL);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };

  const Icon = result === 'copied' ? Check : Copy;

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="flex-1 min-w-0 break-all text-[13px] px-3 py-2 rounded-lg bg-background border border-border/40 text-foreground">
          {CONNECTOR_URL}
        </code>
        <Button
          type="button"
          onClick={copy}
          aria-label="Copy the connector address"
          className="h-11 sm:h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          <Icon className="h-4 w-4 mr-2" aria-hidden="true" />
          {result === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <p role="status" className="sr-only">{result === 'copied' ? 'The address is copied.' : ''}</p>
      {result === 'failed' && (
        <p role="alert" className="text-[13px] text-destructive">
          We could not copy the address. Select it and copy it by hand.
        </p>
      )}
    </div>
  );
}
