/** A typed amount in dollars, or null when it is not whole cents. */
export function parseAmount(text: string): number | null {
  const trimmed = text.replace(/[$\s]/g, '');
  // A comma is only a thousands separator. "12,50" is not 1250.
  if (trimmed.includes(',') && !/^-?\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(trimmed)) return null;
  const clean = trimmed.replace(/,/g, '');
  return /^-?(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(clean) ? Number(clean) : null;
}
