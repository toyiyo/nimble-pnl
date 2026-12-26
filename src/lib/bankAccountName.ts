/** "Test Bank ••0001", or only the name when the bank gives no mask. */
export function formatBankName(institutionName: string, accountMask?: string | null): string {
  return accountMask ? `${institutionName} ••${accountMask}` : institutionName;
}
