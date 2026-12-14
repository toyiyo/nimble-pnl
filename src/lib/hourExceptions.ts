// Pure helpers for restaurant hour exceptions.
// Time values are restaurant-local wall clock. These helpers do no timezone math.

export type HourExceptionKind = 'closed' | 'early_close' | 'late_open';

export interface HourException {
  id: string;
  restaurant_id: string;
  exception_date: string;
  kind: HourExceptionKind;
  open_time: string | null;
  close_time: string | null;
  label: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface HourExceptionForm {
  date: string;
  kind: HourExceptionKind;
  time: string;
  label: string;
}

export interface HourExceptionFormErrors {
  date?: string;
  time?: string;
  label?: string;
}

export interface HourExceptionPayload {
  exception_date: string;
  kind: HourExceptionKind;
  open_time: string | null;
  close_time: string | null;
  label: string | null;
}

export const HOUR_EXCEPTION_LABEL_MAX = 80;

export const HOUR_EXCEPTION_DUPLICATE_ERROR =
  'This date already has an exception. Edit that exception instead.';

export const HOUR_EXCEPTION_GENERIC_ERROR =
  'The hour exception was not saved. Try again.';

const TIME_OF_DAY_PATTERN = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

function parseTimeOfDay(value: string | null | undefined): { hours: number; minutes: number } | null {
  if (!value) return null;
  const match = TIME_OF_DAY_PATTERN.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

/** '15:00:00' -> '3:00 PM'. Returns '' for a missing or bad value. */
export function formatWallClock(value: string | null | undefined): string {
  const parsed = parseTimeOfDay(value);
  if (!parsed) return '';
  const period = parsed.hours < 12 ? 'AM' : 'PM';
  const hour12 = parsed.hours % 12 === 0 ? 12 : parsed.hours % 12;
  return `${hour12}:${String(parsed.minutes).padStart(2, '0')} ${period}`;
}

/** '15:00:00' -> '15:00' for a native time input. Returns '' for a missing or bad value. */
export function toTimeInputValue(value: string | null | undefined): string {
  const parsed = parseTimeOfDay(value);
  if (!parsed) return '';
  return `${String(parsed.hours).padStart(2, '0')}:${String(parsed.minutes).padStart(2, '0')}`;
}

export function describeHourException(
  ex: Readonly<Pick<HourException, 'kind' | 'open_time' | 'close_time'>>,
): string {
  switch (ex.kind) {
    case 'early_close':
      return `Closes ${formatWallClock(ex.close_time)}`;
    case 'late_open':
      return `Opens ${formatWallClock(ex.open_time)}`;
    default:
      return 'Closed';
  }
}

/** True for the kinds that carry a time (`early_close`, `late_open`). */
export function kindNeedsTime(kind: HourExceptionKind): boolean {
  return kind === 'early_close' || kind === 'late_open';
}

/** Badge colors for a kind: red for `closed`, amber for a changed time. */
export function hourExceptionToneClass(kind: HourExceptionKind): string {
  return kind === 'closed'
    ? 'bg-destructive/10 text-destructive-strong'
    : 'bg-warning/10 text-warning-strong';
}

export function validateHourExceptionForm(
  form: Readonly<HourExceptionForm>,
): HourExceptionFormErrors {
  const errors: HourExceptionFormErrors = {};
  if (!form.date.trim()) {
    errors.date = 'Select a date.';
  }
  if (kindNeedsTime(form.kind) && !form.time.trim()) {
    errors.time = form.kind === 'early_close' ? 'Enter a close time.' : 'Enter an open time.';
  }
  if (form.label.trim().length > HOUR_EXCEPTION_LABEL_MAX) {
    errors.label = `Use ${HOUR_EXCEPTION_LABEL_MAX} characters or fewer.`;
  }
  return errors;
}

export function toHourExceptionPayload(form: Readonly<HourExceptionForm>): HourExceptionPayload {
  const time = form.time.trim() || null;
  const label = form.label.trim() || null;
  return {
    exception_date: form.date,
    kind: form.kind,
    open_time: form.kind === 'late_open' ? time : null,
    close_time: form.kind === 'early_close' ? time : null,
    label,
  };
}

/** Maps a save error to user text. Never shows the raw error text. */
export function hourExceptionErrorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  ) {
    return HOUR_EXCEPTION_DUPLICATE_ERROR;
  }
  return HOUR_EXCEPTION_GENERIC_ERROR;
}

type ExceptionAriaFields = Pick<HourException, 'kind' | 'open_time' | 'close_time' | 'label'>;

/**
 * Text to add to the selection-mode header button `aria-label`.
 * Example: " Closed, Christmas." Returns '' when there is no exception.
 */
export function hourExceptionHeaderAriaText(exception: Readonly<ExceptionAriaFields> | undefined): string {
  if (!exception) return '';
  const label = exception.label?.trim();
  const text = describeHourException(exception);
  return label ? ` ${text}, ${label}.` : ` ${text}.`;
}
