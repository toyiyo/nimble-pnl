export interface DateRange {
  /** YYYY-MM-DD */
  start: string;
  end: string;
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
