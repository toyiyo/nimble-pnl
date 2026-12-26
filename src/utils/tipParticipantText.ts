/** "2 people worked this period and were added to tips: A, B. Review before saving." */
export function autoAddedBannerText(names: string[]): string {
  const count = names.length;
  const who = count === 1 ? '1 person' : `${count} people`;
  const verb = count === 1 ? 'was' : 'were';
  return `${who} worked this period and ${verb} added to tips: ${names.join(', ')}. Review before saving.`;
}
