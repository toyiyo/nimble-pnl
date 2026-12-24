/** A typed amount in dollars, or null when it is not whole cents. */
export function parseAmount(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, '');
  return /^-?(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(clean) ? Number(clean) : null;
}
