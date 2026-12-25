import type { ElementType, ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Loader2 } from 'lucide-react';

import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';

const FIELD_CLASS = 'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';
const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
export const PRIMARY_BUTTON = 'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';
export const GHOST_BUTTON = 'h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground';

interface TextFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'date' | 'month' | 'number';
  placeholder?: string;
  hint?: string;
  money?: boolean;
  disabled?: boolean;
}

export function TextField({ id, label, value, onChange, type = 'text', placeholder, hint, money, disabled }: Readonly<TextFieldProps>) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className={LABEL_CLASS}>{label}</Label>
      <Input
        id={id}
        type={type}
        inputMode={money ? 'decimal' : undefined}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD_CLASS}
      />
      {hint && <p id={`${id}-hint`} className="text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

interface ChoiceFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  placeholder?: string;
  hint?: string;
  disabled?: boolean;
}

export function ChoiceField({ id, label, value, onChange, options, placeholder, hint, disabled }: Readonly<ChoiceFieldProps>) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className={LABEL_CLASS}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} aria-describedby={hint ? `${id}-hint` : undefined} className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <p id={`${id}-hint`} className="text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

interface AccountFieldProps extends Omit<ChoiceFieldProps, 'options'> {
  accounts: readonly LedgerAccountOption[];
}

export function AccountField({ accounts, placeholder = 'Select an account', ...props }: Readonly<AccountFieldProps>) {
  const options = accounts.map((a) => ({ value: a.id, label: `${a.account_code} ${a.account_name}` }));
  return <ChoiceField {...props} placeholder={placeholder} options={options} />;
}

interface LedgerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: ElementType;
  title: string;
  description: string;
  submitLabel: string;
  canSubmit: boolean;
  isSaving: boolean;
  onSubmit: () => void;
  children: ReactNode;
}

export function LedgerDialog({
  open, onOpenChange, icon: Icon, title, description, submitLabel, canSubmit, isSaving, onSubmit, children,
}: Readonly<LedgerDialogProps>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3 text-left">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center shrink-0">
              <Icon className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">{title}</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">{description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && !isSaving) onSubmit();
          }}
        >
          <div className="px-6 py-5 space-y-5">{children}</div>
          <div className="flex justify-end gap-2 px-6 pb-6">
            <Button type="button" variant="ghost" className={GHOST_BUTTON} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" className={PRIMARY_BUTTON} disabled={!canSubmit || isSaving}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
