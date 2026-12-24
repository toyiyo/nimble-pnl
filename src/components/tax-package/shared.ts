export const inputClass = 'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';
export const labelClass = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';

export function errorText(error: unknown): string {
  return error instanceof Error || (typeof error === 'object' && error !== null && 'message' in error)
    ? String((error as { message: unknown }).message)
    : 'Unknown error';
}
