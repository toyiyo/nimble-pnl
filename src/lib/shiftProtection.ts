/**
 * Shift Protection — client-side policy calculators.
 *
 * These mirror the server rules for display only. The server enforces
 * block mode in triggers and RPCs; a client failure here fails open.
 */

export type ProtectionMode = 'off' | 'warn' | 'block';

export interface ShiftProtectionSettings {
  trade_deadline_mode: ProtectionMode;
  trade_deadline_hours: number;
  trade_auto_expire: boolean;
  timeoff_notice_mode: ProtectionMode;
  timeoff_notice_days: number;
  timeoff_sameday_mode: ProtectionMode;
  timeoff_sameday_limit: number;
  coverage_floor_mode: ProtectionMode;
  trade_position_mode: ProtectionMode;
  trade_overtime_mode: ProtectionMode;
}

/**
 * Keep in sync with the two server copies: the column defaults
 * (20260903034500_shift_protection_settings.sql) and the no-row fallback
 * in get_shift_protection_settings (20260903034600).
 */
export const SHIFT_PROTECTION_DEFAULTS: ShiftProtectionSettings = {
  trade_deadline_mode: 'off',
  trade_deadline_hours: 24,
  trade_auto_expire: false,
  timeoff_notice_mode: 'off',
  timeoff_notice_days: 7,
  timeoff_sameday_mode: 'off',
  timeoff_sameday_limit: 2,
  coverage_floor_mode: 'off',
  trade_position_mode: 'off',
  trade_overtime_mode: 'off',
};

/**
 * Every rule a finding can carry. Some rules come from the settings knobs
 * (trade_deadline, timeoff_notice, timeoff_sameday, coverage_floor,
 * position_mismatch, weekly_overtime). The others are re-checks that the
 * server sends regardless of any knob.
 */
export type ProtectionRule =
  | 'trade_deadline'
  | 'timeoff_notice'
  | 'timeoff_sameday'
  | 'coverage_floor'
  | 'shift_started'
  | 'overlap'
  | 'timeoff_conflict'
  | 'position_mismatch'
  | 'weekly_overtime'
  | 'shift_reassigned';

export interface PolicyFinding {
  rule: ProtectionRule;
  mode: Exclude<ProtectionMode, 'off'>;
  message: string;
}

const PROTECTION_RULES: ReadonlySet<string> = new Set<ProtectionRule>([
  'trade_deadline',
  'timeoff_notice',
  'timeoff_sameday',
  'coverage_floor',
  'shift_started',
  'overlap',
  'timeoff_conflict',
  'position_mismatch',
  'weekly_overtime',
  'shift_reassigned',
]);

function isPolicyFinding(value: unknown): value is PolicyFinding {
  if (typeof value !== 'object' || value === null) return false;
  const { rule, mode, message } = value as Record<string, unknown>;
  return (
    typeof rule === 'string' &&
    PROTECTION_RULES.has(rule) &&
    (mode === 'warn' || mode === 'block') &&
    typeof message === 'string'
  );
}

/**
 * Parse a jsonb finding array from an RPC. The function deletes each entry
 * with an unknown rule, a mode other than warn or block, or no message.
 * A value that is not an array gives an empty list. The server enforces
 * the rules, so a dropped entry changes only the display.
 */
export function parsePolicyFindings(value: unknown): PolicyFinding[] {
  return Array.isArray(value) ? value.filter(isPolicyFinding) : [];
}

/** The first block finding, else the first finding. Undefined for an empty list. */
export function primaryFinding(findings: readonly PolicyFinding[]): PolicyFinding | undefined {
  return findings.find((finding) => finding.mode === 'block') ?? findings[0];
}

/**
 * Deadline check for a trade post or accept. Returns a finding when the
 * shift starts inside the deadline window. The boundary instant flags,
 * which matches the server checks (`now() >= start - window`).
 */
export function tradeDeadlineFinding(
  settings: ShiftProtectionSettings,
  shiftStartIso: string | undefined,
  now: Date
): PolicyFinding | null {
  if (settings.trade_deadline_mode === 'off') return null;
  if (!shiftStartIso) return null;

  const start = new Date(shiftStartIso).getTime();
  if (Number.isNaN(start)) return null;

  const windowMs = settings.trade_deadline_hours * 60 * 60 * 1000;
  const msUntilStart = start - now.getTime();
  if (msUntilStart > windowMs) return null;

  const mode = settings.trade_deadline_mode;
  if (msUntilStart <= 0) {
    return { rule: 'trade_deadline', mode, message: 'This shift already started.' };
  }
  const hoursUntil = Math.floor(msUntilStart / (60 * 60 * 1000));
  return {
    rule: 'trade_deadline',
    mode,
    message: `This shift starts in ${hoursUntil} hours. The trade window closes ${settings.trade_deadline_hours} hours before a shift.`,
  };
}

/**
 * Today as YYYY-MM-DD in the given IANA timezone, else the device zone.
 * The server rules run on the RESTAURANT day (check_timeoff_conflict
 * pattern), so the client must compare in the same frame — a device a
 * timezone ahead would otherwise warn or block one day early.
 */
const dateOnlyFormatters = new Map<string, Intl.DateTimeFormat>();

export function dateOnlyInTimeZone(date: Date, timeZone?: string | null): string {
  // Formatter construction is the expensive part of Intl; cache one per
  // timezone (callers run per render).
  const key = timeZone || '';
  let formatter = dateOnlyFormatters.get(key);
  if (!formatter) {
    try {
      // en-CA formats as YYYY-MM-DD.
      formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined });
    } catch {
      formatter = new Intl.DateTimeFormat('en-CA');
    }
    dateOnlyFormatters.set(key, formatter);
  }
  return formatter.format(date);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const dateOnlyToUtcMs = (dateOnly: string): number | null => {
  if (!DATE_ONLY.test(dateOnly)) return null;
  const ms = Date.parse(`${dateOnly}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Notice check for a time-off request. Dates are restaurant-local
 * calendar days as YYYY-MM-DD strings. A start exactly `notice_days`
 * out passes.
 */
export function timeoffNoticeFinding(
  settings: ShiftProtectionSettings,
  startDate: string | undefined,
  today: string
): PolicyFinding | null {
  if (settings.timeoff_notice_mode === 'off') return null;
  if (!startDate) return null;

  const startMs = dateOnlyToUtcMs(startDate);
  const todayMs = dateOnlyToUtcMs(today);
  if (startMs === null || todayMs === null) return null;

  const daysOut = Math.round((startMs - todayMs) / (24 * 60 * 60 * 1000));
  if (daysOut >= settings.timeoff_notice_days) return null;

  return {
    rule: 'timeoff_notice',
    mode: settings.timeoff_notice_mode,
    message: `This restaurant asks for ${settings.timeoff_notice_days} days of notice. This request starts in ${Math.max(daysOut, 0)} days.`,
  };
}

/**
 * Thrown when a review RPC answers {success:false, code:'policy_warning'}.
 * The caller shows the findings and offers "Approve anyway".
 */
export class PolicyWarningError extends Error {
  readonly warnings: PolicyFinding[];

  constructor(warnings: PolicyFinding[]) {
    super(warnings.map((w) => w.message).join(' ') || 'Policy warning');
    this.name = 'PolicyWarningError';
    this.warnings = warnings;
  }
}

/**
 * Thrown when accept_shift_trade answers {success:false,
 * code:'pickup_refused'}. The reasons hold every finding, block and warn.
 */
export class PickupRefusedError extends Error {
  readonly reasons: PolicyFinding[];

  constructor(message: string, reasons: PolicyFinding[]) {
    super(message);
    this.name = 'PickupRefusedError';
    this.reasons = reasons;
  }
}

export interface RpcPolicyResult {
  success?: boolean;
  code?: string;
  warnings?: PolicyFinding[];
  reasons?: PolicyFinding[];
  error?: string;
}

/**
 * Shared result check for RPCs that can answer with policy findings.
 * Returns on success. Throws PolicyWarningError on 'policy_warning' and
 * PickupRefusedError on 'pickup_refused'. Throws a plain Error otherwise.
 */
export function throwIfPolicyBlocked(
  result: RpcPolicyResult | null | undefined,
  fallbackMessage: string
): void {
  if (result?.success) return;
  if (result?.code === 'policy_warning') {
    throw new PolicyWarningError(result.warnings ?? []);
  }
  if (result?.code === 'pickup_refused') {
    const reasons = result.reasons ?? [];
    throw new PickupRefusedError(
      result.error || primaryFinding(reasons)?.message || fallbackMessage,
      reasons,
    );
  }
  throw new Error(result?.error || fallbackMessage);
}

const SHIFT_PROTECTION_ERROR = /shift_protection:(\w+)\s+(.+)/;

/**
 * Map a `shift_protection:<rule> <text>` trigger message to its parts.
 * Returns null for any other message.
 */
export function parseShiftProtectionError(
  message: string | undefined | null
): { rule: string; message: string } | null {
  if (!message) return null;
  const match = SHIFT_PROTECTION_ERROR.exec(message);
  if (!match) return null;
  return { rule: match[1], message: match[2].trim() };
}

/**
 * Toast content for a block-mode trigger refusal, or null for any other
 * error (the caller then shows its own default toast).
 */
export function shiftProtectionErrorToast(
  error: Error
): { title: string; description: string } | null {
  const parsed = parseShiftProtectionError(error.message);
  if (!parsed) return null;
  return { title: 'Blocked by a shift protection rule', description: parsed.message };
}
