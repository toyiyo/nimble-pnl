import { useState } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import { CalendarPlus } from 'lucide-react';

import { useBlockCloseWhile } from '@/hooks/useBlockCloseWhile';

import type { SchedulePlanTemplate } from '@/types/scheduling';

import { WeekTemplateApplyFlow } from '@/components/scheduling/WeekTemplates/WeekTemplateApplyFlow';

interface ApplyWeekTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  template: SchedulePlanTemplate;
  restaurantId: string;
  /** Restaurant IANA time zone. */
  tz: string;
  onViewWeek: (monday: Date) => void;
}

export function ApplyWeekTemplateDialog({
  open,
  onOpenChange,
  template,
  restaurantId,
  tz,
  onViewWeek,
}: Readonly<ApplyWeekTemplateDialogProps>) {
  const [busy, setBusy] = useState(false);
  // The dialog does not close while the apply runs.
  const closeGuard = useBlockCloseWhile(busy);

  const handleOpenChange = (next: boolean) => {
    if (closeGuard.blocksClose(next)) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-md max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40"
        {...closeGuard.contentProps}
      >
        <DialogHeader className="sticky top-0 z-10 bg-background px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <CalendarPlus className="h-5 w-5 text-foreground" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-[17px] font-semibold text-foreground">Apply template</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5 truncate">
                {template.name}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {open && (
          <WeekTemplateApplyFlow
            restaurantId={restaurantId}
            tz={tz}
            template={template}
            onCancel={() => handleOpenChange(false)}
            onViewWeek={onViewWeek}
            onBusyChange={setBusy}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
