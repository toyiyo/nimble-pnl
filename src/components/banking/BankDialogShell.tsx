import { useRef, type ReactNode } from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

import type { LucideIcon } from 'lucide-react';

interface BankDialogShellProps {
  open: boolean;
  onClose: () => void;
  icon: LucideIcon;
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
}

export const FIELD_LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
export const FIELD_CLASS =
  'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';
export const PRIMARY_BUTTON_CLASS =
  'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';
export const GHOST_BUTTON_CLASS =
  'h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground';

/** The dialog frame of the bank account and transfer screens. */
export function BankDialogShell({ open, onClose, icon: Icon, title, description, children, footer }: BankDialogShellProps) {
  // The dialog has no DialogTrigger, so Radix does not know where the focus was.
  const openerRef = useRef<Element | null>(null);
  const handleCloseAutoFocus = (event: Event) => {
    const opener = openerRef.current;
    if (!(opener instanceof HTMLElement) || !opener.isConnected) return;
    event.preventDefault();
    opener.focus();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-w-lg max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40"
        onOpenAutoFocus={() => { openerRef.current = document.activeElement; }}
        onCloseAutoFocus={handleCloseAutoFocus}
      >
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40 text-left">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 shrink-0 rounded-xl bg-muted/50 flex items-center justify-center">
              <Icon className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">{title}</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">{description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="px-6 py-5 space-y-5">{children}</div>
        {footer && <div className="px-6 pb-6 flex flex-wrap justify-end gap-2">{footer}</div>}
      </DialogContent>
    </Dialog>
  );
}
