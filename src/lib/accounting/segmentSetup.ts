/** The words and the step order of the setup guide for the report by brand. */
import { categoryTitle } from '@/lib/salesPostingSetup';

export type SegmentKind = 'brand' | 'location' | 'department';

export const SEGMENT_KIND_LABELS: Record<SegmentKind, { one: string; many: string }> = {
  brand: { one: 'Brand', many: 'Brands' },
  location: { one: 'Location', many: 'Locations' },
  department: { one: 'Department', many: 'Departments' },
};

/** One restaurant uses one kind. The first segment decides it. */
export function segmentKind(segments: readonly { kind: SegmentKind }[]): SegmentKind {
  return segments[0]?.kind ?? 'brand';
}

/** The words inside a sentence: "brand" and "brands". */
export function kindWords(segments: readonly { kind: SegmentKind }[]): { one: string; many: string } {
  const { one, many } = SEGMENT_KIND_LABELS[segmentKind(segments)];
  return { one: one.toLowerCase(), many: many.toLowerCase() };
}

export const tabName = (segments: readonly { kind: SegmentKind }[]) => `By ${kindWords(segments).one}`;

/** The report calls this column "Shared". A list also says what that is. */
export const sharedLabel = (segments: readonly { kind: SegmentKind }[]) => `Shared by all ${kindWords(segments).many}`;

/** The text under the report and under the preview. */
export const sharedHelp = (segments: readonly { kind: SegmentKind }[]) =>
  `Shared holds the amounts for all ${kindWords(segments).many}, such as rent.`;

/** The day of the first name, YYYY-MM-DD. An entry from before that day got no brand. */
export function firstNameDay(segments: readonly { created_at: string }[], toDay: (value: string) => string): string | null {
  const times = segments.map((segment) => segment.created_at).filter(Boolean).sort();
  return times.length > 0 ? toDay(times[0]) : null;
}

export const SETUP_STEPS = ['names', 'registers', 'banks', 'costs', 'check'] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number];
export const MIN_NAMES = 2;

const isSetupStep = (value: unknown): value is SetupStepId => SETUP_STEPS.includes(value as SetupStepId);

/**
 * One bank account cannot tell two brands apart, so that step does not show.
 * undefined: the read failed. The step shows, because it has the error and a retry.
 */
export function visibleSteps(bankAccountCount: number | undefined): SetupStepId[] {
  return SETUP_STEPS.filter((step) => step !== 'banks' || (bankAccountCount ?? 2) > 1);
}

/** Where the guide opens. null is the first screen, which explains the report. */
export function firstStep(savedStep: string | null, nameCount: number, activeCount = nameCount): SetupStepId | null {
  if (nameCount === 0) return null;
  if (activeCount < MIN_NAMES) return 'names';
  return isSetupStep(savedStep) ? savedStep : 'registers';
}

/** The step after or before this one. null at the end of the list. */
export function stepBeside(steps: readonly SetupStepId[], step: SetupStepId, offset: 1 | -1): SetupStepId | null {
  return steps[steps.indexOf(step) + offset] ?? null;
}

export interface RegisterItemName {
  match_type: 'item' | 'category';
  label: string;
  pos_category: string | null;
  example_items: string[] | null;
}

/** A name for each row. A register can send only a code, so no raw code shows. */
export function registerItemTitle(item: RegisterItemName): { title: string; detail: string } {
  if (item.match_type === 'category') {
    const { title, detail } = categoryTitle(item.label, item.example_items);
    const examples = title === item.label && item.example_items?.length ? `Items such as ${item.example_items.join(', ')}` : null;
    return { title, detail: ['Category', detail ?? examples].filter(Boolean).join('. ') };
  }
  const category = item.pos_category ? categoryTitle(item.pos_category, null) : null;
  return { title: item.label, detail: category && category.title === item.pos_category ? `Item in ${category.title}` : 'Item' };
}

export type PastPeriodId = 'month' | 'quarter' | 'year' | 'twelve';

export interface PastPeriod {
  id: PastPeriodId;
  label: string;
  /** YYYY-MM-DD */
  start: string;
  end: string;
}

/** The choices for past entries. `today` is the day of the restaurant, YYYY-MM-DD. */
export function pastPeriods(today: string): PastPeriod[] {
  const [year, month] = today.split('-').map(Number);
  const monthsAgo = (count: number) => new Date(Date.UTC(year, month - 1 - count, 1)).toISOString().slice(0, 10);
  return [
    { id: 'month', label: 'This month', start: monthsAgo(0), end: today },
    { id: 'quarter', label: 'The last 3 months', start: monthsAgo(2), end: today },
    { id: 'year', label: 'Since January 1', start: `${year}-01-01`, end: today },
    { id: 'twelve', label: 'The last 12 months', start: monthsAgo(11), end: today },
  ];
}
