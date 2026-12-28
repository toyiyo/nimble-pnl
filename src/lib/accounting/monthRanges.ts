export interface DateRange {
  /** YYYY-MM-DD */
  start: string;
  end: string;
}

/** Cut a period into parts of 7 days. The last part can be shorter. */
export function weekRanges(start: string, end: string): DateRange[] {
  const ranges: DateRange[] = [];
  const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  for (let from = start; from <= end; from = addDays(from, 7)) {
    const last = addDays(from, 6);
    ranges.push({ start: from, end: last < end ? last : end });
  }
  return ranges;
}

/** Cut a period into calendar months. The first and the last part can be shorter. */
export function monthRanges(start: string, end: string): DateRange[] {
  const ranges: DateRange[] = [];
  let from = start;
  while (from <= end) {
    const [year, month] = from.split('-').map(Number);
    // Day 0 of the next month is the last day of this month.
    const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    ranges.push({ start: from, end: last < end ? last : end });
    from = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  }
  return ranges;
}
