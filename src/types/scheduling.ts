import type { ShiftProtectionSettings } from '@/lib/shiftProtection';
import type { Tables } from '@/integrations/supabase/types';

// The compensation types, the employee status and the labor output types
// moved to the shared labor engine. Re-export them so the old import path
// keeps working.
import type {
  CompensationType,
  PayPeriodType,
  ContractorPaymentInterval,
  EmployeeStatus,
  CompensationHistoryEntry,
} from '../../supabase/functions/_shared/labor/types';

export type {
  CompensationType,
  PayPeriodType,
  ContractorPaymentInterval,
  EmployeeStatus,
  CompensationHistoryEntry,
  DailyLaborAllocation,
  CompensationSummary,
  LaborCostBreakdown,
} from '../../supabase/functions/_shared/labor/types';

export type DeactivationReason = 'seasonal' | 'left_company' | 'on_leave' | 'other';
export type EmploymentType = 'full_time' | 'part_time';

export interface Employee {
  id: string;
  restaurant_id: string;
  name: string;
  email?: string;
  phone?: string;
  position: string;
  area?: string;
  status: EmployeeStatus;
  hire_date?: string;
  termination_date?: string; // Date when employee was terminated/inactivated
  notes?: string;
  created_at: string;
  updated_at: string;
  user_id?: string; // Link to auth.users for self-service
  
  // Activation tracking (for deactivate/reactivate flow)
  is_active: boolean; // Controls login, PIN, and scheduling access
  deactivation_reason?: DeactivationReason | string; // Why employee was deactivated
  deactivated_at?: string; // Timestamp of deactivation
  deactivated_by?: string; // User ID who deactivated
  reactivated_at?: string; // Timestamp of reactivation
  reactivated_by?: string; // User ID who reactivated
  last_active_date?: string; // Date of last shift or punch (set automatically)
  
  // Compensation fields
  compensation_type: CompensationType; // Determines which fields are relevant
  
  // Hourly employees
  hourly_rate: number; // In cents (used when compensation_type = 'hourly')
  
  // Salaried employees
  salary_amount?: number | null; // In cents (per-period amount)
  pay_period_type?: PayPeriodType | null; // How often they're paid
  allocate_daily?: boolean | null; // Whether to spread salary across days for Daily P&L
  
  // Contractors
  contractor_payment_amount?: number; // In cents (per-interval payment)
  contractor_payment_interval?: ContractorPaymentInterval;
  
  // Daily rate employees
  daily_rate_amount?: number; // In cents (derived daily rate - source of truth)
  daily_rate_reference_weekly?: number; // In cents (weekly reference for display)
  daily_rate_reference_days?: number; // Standard work days (e.g., 6)
  
  // Time tracking & tips
  requires_time_punch?: boolean; // Must clock in/out (true for hourly, optional for others)
  tip_eligible?: boolean; // Can receive tip pool distributions

  // FLSA exempt status
  is_exempt?: boolean; // Exempt employees skip OT calculations

  // Employment classification
  employment_type?: EmploymentType; // Defaults to 'full_time' at DB level
  date_of_birth?: string; // YYYY-MM-DD, optional
  /**
   * Computed by public.employees_secure, not by the client.
   *
   * date_of_birth is masked behind view:employee_pii, and isMinor() returns
   * false for a null date. Reading the badge off the raw date would delete a
   * labor-compliance cue for every user without the flag. The view returns
   * the boolean to every member and keeps the date gated.
   */
  is_minor?: boolean;

  // Compensation history (optional join)
  compensation_history?: CompensationHistoryEntry[];
}

export type RecurrenceType = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'weekday' | 'custom';
export type RecurrenceEndType = 'never' | 'on' | 'after';

export interface RecurrencePattern {
  type: RecurrenceType;
  interval?: number; // e.g., 1 for every week, 2 for every 2 weeks
  daysOfWeek?: number[]; // 0=Sunday, 6=Saturday (for weekly/custom)
  dayOfMonth?: number; // 1-31 (for monthly)
  weekOfMonth?: number; // 1-5 (for monthly "third Sunday" pattern)
  monthOfYear?: number; // 1-12 (for yearly)
  endType: RecurrenceEndType;
  endDate?: string; // ISO date string (when endType is "on")
  occurrences?: number; // (when endType is "after")
}

export interface Shift {
  id: string;
  restaurant_id: string;
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number; // In minutes
  position: string;
  notes?: string;
  status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled';
  recurrence_pattern?: RecurrencePattern | null;
  recurrence_parent_id?: string | null;
  is_recurring?: boolean;
  published_at?: string | null;
  published_by?: string | null;
  is_published: boolean;
  locked: boolean;
  source: 'manual' | 'ai' | 'template';
  shift_template_id?: string | null; // References shift_templates.id for planner bucketing
  created_at: string;
  updated_at: string;
  employee?: Employee; // Joined data
}

export interface ShiftTemplate {
  id: string;
  restaurant_id: string;
  name: string;
  days: number[]; // [0,1,2,3,4,5,6] — 0=Sunday, 6=Saturday
  start_time: string;
  end_time: string;
  break_duration: number;
  position: string;
  capacity: number;
  area?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface TimeOffRequest {
  id: string;
  restaurant_id: string;
  employee_id: string;
  start_date: string;
  end_date: string;
  reason?: string;
  status: 'pending' | 'approved' | 'rejected';
  requested_at: string;
  reviewed_at?: string;
  reviewed_by?: string;
  created_at: string;
  updated_at: string;
  employee?: Employee; // Joined data
}

export interface ScheduleWeek {
  startDate: Date;
  endDate: Date;
  shifts: Shift[];
}

export interface LaborMetrics {
  totalHours: number;
  totalCost: number; // In cents
  employeeCount: number;
  averageHourlyRate: number; // In cents
}

export interface EmployeeAvailability {
  id: string;
  restaurant_id: string;
  employee_id: string;
  day_of_week: number; // 0 = Sunday, 6 = Saturday
  start_time: string; // legacy UTC; use the _local fields
  end_time: string; // legacy UTC; use the _local fields
  start_time_local: string | null; // TIME format (HH:MM:SS), restaurant local time
  end_time_local: string | null; // TIME format (HH:MM:SS), restaurant local time
  is_available: boolean;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface AvailabilityException {
  id: string;
  restaurant_id: string;
  employee_id: string;
  date: string; // DATE format (YYYY-MM-DD)
  start_time?: string; // TIME format (HH:MM:SS) - null if unavailable all day
  end_time?: string; // TIME format (HH:MM:SS) - null if unavailable all day
  is_available: boolean; // false for unavailable, true for available with specific hours
  reason?: string;
  created_at: string;
  updated_at: string;
}

export interface ConflictCheck {
  has_conflict: boolean;
  conflict_type?: 'recurring' | 'exception' | 'time-off';
  message?: string;
  time_off_id?: string;
  start_date?: string;
  end_date?: string;
  status?: string;
  available_start?: string; // legacy UTC; use the _local fields
  available_end?: string; // legacy UTC; use the _local fields
  available_start_local?: string | null; // TIME format (HH:MM:SS), restaurant local time
  available_end_local?: string | null; // TIME format (HH:MM:SS), restaurant local time
}

export interface NotificationSettings {
  id: string;
  restaurant_id: string;
  notify_time_off_request: boolean;
  notify_time_off_approved: boolean;
  notify_time_off_rejected: boolean;
  time_off_notify_managers: boolean;
  time_off_notify_employee: boolean;
  created_at: string;
  updated_at: string;
}

export type ChangeType = 'created' | 'published' | 'updated' | 'deleted' | 'unpublished';

export interface ScheduleChangeLog {
  id: string;
  restaurant_id: string;
  shift_id: string | null;
  employee_id: string | null;
  change_type: ChangeType;
  /** Null for a service-role (system) write, for example the Sling sync. */
  changed_by: string | null;
  changed_at: string;
  reason: string | null;
  /**
   * A snapshot of the `shifts` row before the change. Null when the change has no old row.
   * The snapshots are partial: an old log row lacks the columns that later migrations added.
   */
  before_data: Partial<Tables<'shifts'>> | null;
  /** A snapshot of the `shifts` row after the change. Null for a delete, and for a range-level unpublish row. */
  after_data: Partial<Tables<'shifts'>> | null;
  employee?: Employee;
}

export interface SchedulePublication {
  id: string;
  restaurant_id: string;
  week_start_date: string;
  week_end_date: string;
  published_at: string;
  published_by: string;
  notes: string | null;
  shift_count: number;
  open_shifts_broadcast_at: string | null;
  open_shifts_broadcast_by: string | null;
  /**
   * Whether notify-schedule-published actually reached anyone for this row.
   * Gates the retraction notification: pulling back a week nobody was told
   * about should not generate the first message they ever receive about it.
   */
  notification_sent: boolean;
}

// Staffing suggestions
export interface MinCrew {
  [position: string]: number;
}

// The row also holds the 8 Shift Protection rule columns. They keep one
// definition, in @/lib/shiftProtection.
export interface StaffingSettings extends ShiftProtectionSettings {
  id: string;
  restaurant_id: string;
  target_splh: number;
  avg_ticket_size: number;
  target_labor_pct: number;
  min_staff: number;
  lookback_weeks: number;
  manual_projections: ManualProjections | null;
  min_crew: MinCrew | null;
  open_shifts_enabled: boolean;
  require_shift_claim_approval: boolean;
  created_at: string;
  updated_at: string;
}

export interface ManualProjections {
  [dayOfWeek: string]: number;
}

export interface HourlySalesData {
  hour: number;
  avgSales: number;
  sampleCount: number;
}

export interface HourlyStaffingRecommendation {
  hour: number;
  projectedSales: number;
  /** Raw pre-floor demand: ceil(projectedSales / target_splh), 0 when projectedSales <= 0. */
  demand: number;
  recommendedStaff: number;
  estimatedLaborCost: number;
  laborPct: number;
  overTarget: boolean;
}

export interface ShiftBlock {
  startHour: number;
  endHour: number;
  headcount: number;
  day: string;
}

// --- Schedule Plan Templates ---

export interface TemplateShiftSnapshot {
  day_offset: number;       // 0=Monday through 6=Sunday (Monday-anchored)
  start_time: string;       // HH:MM:SS
  end_time: string;         // HH:MM:SS
  break_duration: number;
  position: string;
  employee_id: string;
  employee_name: string;
  notes: string | null;
}

export interface SchedulePlanTemplate {
  id: string;
  restaurant_id: string;
  name: string;
  shifts: TemplateShiftSnapshot[];
  shift_count: number;
  created_at: string;
  updated_at: string;
}

/** A template shift in the Week Templates editor. `key` is local only. */
export interface DraftShift extends TemplateShiftSnapshot {
  key: string;
}

/** The fields the shift dialog edits. Times may be HH:MM or HH:MM:SS. */
export type DraftShiftInput = Pick<
  TemplateShiftSnapshot,
  'start_time' | 'end_time' | 'break_duration' | 'position' | 'notes'
>;

export interface TemplateDraft {
  /** null until the first save. */
  id: string | null;
  name: string;
  /** Raw `updated_at` string from PostgREST. Never round-trip it through Date (microseconds). */
  updatedAt: string | null;
  /** Row order. Includes rows with no shifts; those rows are not saved. */
  rowEmployeeIds: string[];
  shifts: DraftShift[];
}

/** How apply treats shifts that already exist in the target week. */
export type TemplateMergeMode = 'replace' | 'fill_gaps';

/** What a template apply does on a day with approved time off. */
export type TemplateTimeOffMode = 'skip' | 'trade';

export interface OpenShiftClaim {
  id: string;
  restaurant_id: string;
  shift_template_id: string;
  shift_date: string;
  claimed_by_employee_id: string;
  status: 'pending_approval' | 'approved' | 'rejected' | 'cancelled';
  resulting_shift_id: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OpenShift {
  template_id: string;
  template_name: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  position: string;
  area: string | null;
  capacity: number;
  assigned_count: number;
  pending_claims: number;
  open_spots: number;
}

// --- Coverage engine types (used by shiftCoverage.ts + planner) ---

/** A shift as seen by the coverage engine — minimal fields needed for the sweep. */
export interface CoverageShift {
  employee_id: string;
  employee_name?: string | null;
  start_time: string; // ISO UTC from Supabase
  end_time: string;   // ISO UTC
  position: string;
  status?: string | null;
  /** Work area for the shift (template's area, or employee.area when no template). Distinct from
   *  `homeArea`. Set by ShiftPlannerTab; used by the opt-in area filter in computeLoanedOut. */
  area?: string | null;
  /** Employee's home area (shift.employee.area). Distinct from `area` (work area).
   *  Set by ShiftPlannerTab; used to compute covering vs loaned-out. */
  homeArea?: string | null;
}

/** A contiguous sub-interval of the slot window, either fully covered (n≥C) or a gap (n<C). */
export interface CoverageSegment {
  startMin: number; // minutes from local midnight of the slot date
  endMin: number;
  covered: boolean;
}

/** One employee's clipped presence within the slot window. */
export interface CoveringEmployee {
  employeeId: string;
  employeeName?: string | null;
  startMin: number; // clipped to [w0, w1]
  endMin: number;
  /** Employee's home area. */
  homeArea?: string | null;
  /** Where the shift is worked (slot/work area). */
  workArea?: string | null;
}

/** Full per-cell coverage: `computeCellFill`'s fill fields + `computeLoanedOut`'s ghosts,
 *  assembled by `ShiftPlannerTab` for one (template slot, date) pair. */
export interface SlotCoverage {
  minConcurrent: number;
  openSpots: number;
  coveragePct: number;         // 0..100, rounded
  segments: CoverageSegment[]; // contiguous covered/gap runs across the window
  coveringEmployees: CoveringEmployee[];
  /** Employees whose home area == this slot's area but who are working a
   *  different area during the window (loaned out). Empty when slot area is null.
   *  Does NOT affect minConcurrent/openSpots. */
  loanedOut: CoveringEmployee[];
}
