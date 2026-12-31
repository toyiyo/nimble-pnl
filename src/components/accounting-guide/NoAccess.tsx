import { ShieldAlert } from 'lucide-react';

/** The role can open the URL, but not the data. */
export function NoAccess({ title, text }: Readonly<{ title: string; text: string }>) {
  return (
    <div className="p-6">
      <div className="mx-auto max-w-md rounded-xl border border-border/40 bg-muted/30 p-8 text-center">
        <ShieldAlert className="mx-auto mb-2 h-6 w-6 text-muted-foreground" aria-hidden="true" />
        <p className="text-[14px] font-medium text-foreground">{title}</p>
        <p className="mt-1 text-[13px] text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}
