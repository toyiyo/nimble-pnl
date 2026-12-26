/**
 * The name of a vendor in small letters, with no word that has a digit.
 * The merchant name wins over the description. NULL when no text is left.
 * The SQL function bank_vendor_key must give the same result.
 */
export function vendorKey(merchantName: string | null, description: string | null): string | null {
  const source = merchantName?.trim() ? merchantName : description ?? '';
  const words = source.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word && !/[0-9]/.test(word));
  return words.join(' ') || null;
}
