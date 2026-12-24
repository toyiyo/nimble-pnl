import { memo } from 'react';

import { Button } from '@/components/ui/button';

import { ShieldCheck } from 'lucide-react';

import type { PendingWrite } from '@/types/ai-chat';

import { MAX_PREVIEW_ROWS, previewRows } from '@/lib/aiWritePreviewRows';
import { writeToolTitle } from '@/lib/aiWriteToolTitle';

interface WritePreviewCardProps {
  write: PendingWrite;
  onApprove: (callId: string) => void;
  onCancel: (callId: string) => void;
}

/**
 * Shows one write preview with an Approve and a Cancel button. Only a click on
 * Approve approves the write. The card shows text from tool results, so it
 * shows plain text only: no markdown and no links.
 */
export const WritePreviewCard = memo(function WritePreviewCard({
  write,
  onApprove,
  onCancel,
}: WritePreviewCardProps) {
  const title = writeToolTitle(write.toolName);
  const rows = previewRows(write);
  const shown = rows.slice(0, MAX_PREVIEW_ROWS);
  const hidden = rows.length - shown.length;

  return (
    <section
      className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden"
      aria-label={`Preview of ${title}`}
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border/40 bg-muted/50">
        <ShieldCheck className="h-4 w-4 text-foreground" aria-hidden="true" />
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
      </div>
      <div className="px-4 py-3 space-y-1.5">
        {shown.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">The preview has no details.</p>
        ) : (
          <dl className="space-y-1.5">
            {shown.map((row, index) => (
              <div key={`${row.label}-${index}`} data-testid="write-preview-row" className="flex gap-2 text-[13px]">
                <dt className="shrink-0 text-muted-foreground">
                  {row.label}
                  <span aria-hidden="true">:</span>
                </dt>
                {/* overflow-wrap: anywhere lets a long value with no spaces wrap. The card then stays as wide as the panel. */}
                <dd className="min-w-0 [overflow-wrap:anywhere] text-foreground">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {hidden > 0 && (
          <p className="text-[12px] text-muted-foreground">
            {hidden} more {hidden === 1 ? 'row is' : 'rows are'} hidden.
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 px-4 py-3 border-t border-border/40">
        <Button
          type="button"
          variant="ghost"
          onClick={() => onCancel(write.callId)}
          aria-label={`Cancel ${title}`}
          className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          Cancel
        </Button>
        <Button
          type="button"
          onClick={() => onApprove(write.callId)}
          aria-label={`Approve ${title}`}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          Approve
        </Button>
      </div>
    </section>
  );
});
