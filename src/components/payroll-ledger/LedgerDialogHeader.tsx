import type { LucideIcon } from 'lucide-react';

import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface LedgerDialogHeaderProps {
  icon: LucideIcon;
  title: string;
  description: string;
}

export function LedgerDialogHeader({ icon: Icon, title, description }: LedgerDialogHeaderProps) {
  return (
    <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
          <Icon className="h-5 w-5 text-foreground" aria-hidden="true" />
        </div>
        <div className="text-left">
          <DialogTitle className="text-[17px] font-semibold text-foreground">{title}</DialogTitle>
          <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">{description}</DialogDescription>
        </div>
      </div>
    </DialogHeader>
  );
}
