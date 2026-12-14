import { format } from 'date-fns';
import { Edit, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLocalDate } from '@/lib/shiftInterval';
import { useSearchParamState } from '@/hooks/useSearchParamState';
import { dayParam } from '@/lib/schedulingUrlParams';
import { pickDefaultMobileDay } from '@/lib/scheduleMobile';
import { describeHourException, type HourException } from '@/lib/hourExceptions';
import { type WeekAvailabilitySummary } from '@/lib/effectiveAvailability';
import type { EmployeeWeekTimeOff } from '@/lib/scheduleTimeOff';
import { SchedulingTimeOffCellContent } from '@/pages/SchedulingTimeOffCellContent';
import { ShiftCard } from '@/pages/SchedulingShiftCard';
import { WeeklyAvailabilityChip } from '@/pages/SchedulingWeeklyAvailabilityChip';
import type { DefaultEmployee } from '@/components/ShiftDialog';
import type { Employee, Shift } from '@/types/scheduling';

export interface WeekScheduleMobileProps {
  weekDays: Date[];
  employees: Employee[];
  getShiftsForEmployee: (employeeId: string, day: Date) => Shift[];
  weekTimeOff: Map<string, EmployeeWeekTimeOff>;
  weekAvailabilityByEmployee: Map<string, WeekAvailabilitySummary>;
  hoursPerEmployee: Map<string, number>;
  selectionMode: boolean;
  selectedShiftIds: Set<string>;
  onEditEmployee: (employee: Employee) => void;
  onAddShift: (date?: Date, employee?: DefaultEmployee) => void;
  onEditShift: (shift: Shift) => void;
  onDeleteShift: (shift: Shift) => void;
  onToggleSelectShift: (shiftId: string) => void;
  /** Hour exceptions for the week, keyed by local day key (YYYY-MM-DD). */
  exceptionsByDay: Map<string, HourException>;
  /** Today in the restaurant time zone (YYYY-MM-DD). Drives the today dot. */
  restaurantToday: string;
}

function initialsFor(name: string): string {
  return name.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase();
}

interface DayPickerStripProps {
  weekDays: Date[];
  selectedDayIndex: number;
  onSelect: (index: number) => void;
  exceptionsByDay: Map<string, HourException>;
  restaurantToday: string;
}

function DayPickerStrip({
  weekDays,
  selectedDayIndex,
  onSelect,
  exceptionsByDay,
  restaurantToday,
}: Readonly<DayPickerStripProps>) {
  return (
    <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-sm border-b border-border/40 px-2 py-2">
      <div className="flex gap-1.5 overflow-x-auto">
        {weekDays.map((day, index) => {
          const dayKey = formatLocalDate(day);
          const dayIsToday = dayKey === restaurantToday;
          const exception = exceptionsByDay.get(dayKey);
          const isSelected = index === selectedDayIndex;
          const dayLabel = format(day, 'EEE d');
          return (
            <button
              key={day.toISOString()}
              type="button"
              onClick={() => onSelect(index)}
              aria-pressed={isSelected}
              aria-current={dayIsToday ? 'date' : undefined}
              aria-label={exception ? `${dayLabel}, ${describeHourException(exception)}` : dayLabel}
              className={cn(
                'flex flex-col items-center justify-center min-h-11 min-w-[44px] px-2 py-1 rounded-lg text-xs font-medium shrink-0 transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isSelected ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/50',
              )}
            >
              <span>{format(day, 'EEE')}</span>
              <span className="text-sm font-semibold">{format(day, 'd')}</span>
              {dayIsToday && (
                <span
                  aria-hidden="true"
                  data-testid="mobile-today-dot"
                  className="h-1 w-1 rounded-full bg-primary mt-0.5"
                />
              )}
              {exception && (
                <span
                  aria-hidden="true"
                  data-testid="mobile-exception-bar"
                  className={cn(
                    'h-0.5 w-3 rounded-full mt-0.5',
                    exception.kind === 'closed' ? 'bg-destructive-strong' : 'bg-warning-strong',
                  )}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SelectedDayException({ exception }: Readonly<{ exception: HourException }>) {
  const label = exception.label?.trim();
  return (
    <div data-testid="mobile-day-exception" className="flex items-center gap-2 min-w-0">
      <span
        className={cn(
          'inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-medium shrink-0',
          exception.kind === 'closed'
            ? 'bg-destructive/10 text-destructive-strong'
            : 'bg-warning/10 text-warning-strong',
        )}
      >
        {describeHourException(exception)}
      </span>
      {label && <span className="text-[13px] text-muted-foreground truncate">{label}</span>}
    </div>
  );
}

interface EmployeeCardHeaderProps {
  employee: Employee;
  weekAvailability: WeekAvailabilitySummary | undefined;
  hours: number;
  selectionMode: boolean;
  onEditEmployee: (employee: Employee) => void;
}

function EmployeeCardHeader({
  employee,
  weekAvailability,
  hours,
  selectionMode,
  onEditEmployee,
}: Readonly<EmployeeCardHeaderProps>) {
  const isMinorEmployee = employee.is_minor === true;

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <div
          className={cn(
            'w-10 h-10 rounded-lg flex items-center justify-center text-xs font-semibold shadow-sm shrink-0',
            employee.is_active
              ? 'bg-gradient-to-br from-primary/20 to-primary/10 text-primary'
              : 'bg-muted text-muted-foreground',
          )}
        >
          {initialsFor(employee.name)}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-medium text-sm text-foreground truncate">{employee.name}</span>
            {!employee.is_active && (
              <span className="text-[10px] px-1.5 py-0 rounded-md bg-muted text-muted-foreground shrink-0">
                Inactive
              </span>
            )}
            {isMinorEmployee && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-warning/10 text-warning font-medium shrink-0">
                Minor
              </span>
            )}
            <WeeklyAvailabilityChip availability={weekAvailability} />
          </div>
          <div className="text-xs text-muted-foreground flex items-center gap-1.5">
            {employee.position}
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground shrink-0">
              {employee.employment_type === 'part_time' ? 'PT' : 'FT'}
            </span>
            {hours > 0 && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">{hours}h</span>
            )}
          </div>
        </div>
      </div>
      {!selectionMode && (
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onEditEmployee(employee)}
          className="h-11 w-11 shrink-0"
          aria-label={`Edit ${employee.name}`}
        >
          <Edit className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

interface EmployeeDayCardProps {
  employee: Employee;
  day: Date;
  dayShifts: Shift[];
  isOff: boolean;
  weekAvailability: WeekAvailabilitySummary | undefined;
  hours: number;
  selectionMode: boolean;
  selectedShiftIds: Set<string>;
  onEditEmployee: (employee: Employee) => void;
  onAddShift: (date?: Date, employee?: DefaultEmployee) => void;
  onEditShift: (shift: Shift) => void;
  onDeleteShift: (shift: Shift) => void;
  onToggleSelectShift: (shiftId: string) => void;
}

function EmployeeDayCard({
  employee,
  day,
  dayShifts,
  isOff,
  weekAvailability,
  hours,
  selectionMode,
  selectedShiftIds,
  onEditEmployee,
  onAddShift,
  onEditShift,
  onDeleteShift,
  onToggleSelectShift,
}: Readonly<EmployeeDayCardProps>) {
  const hasShift = dayShifts.some((s) => s.status !== 'cancelled');

  return (
    <div
      data-testid="week-schedule-mobile-employee-card"
      className="rounded-xl border border-border/40 bg-background p-3 space-y-3"
    >
      <EmployeeCardHeader
        employee={employee}
        weekAvailability={weekAvailability}
        hours={hours}
        selectionMode={selectionMode}
        onEditEmployee={onEditEmployee}
      />
      <SchedulingTimeOffCellContent isOff={isOff} hasShift={hasShift}>
        {dayShifts.length === 0 ? (
          <p className="text-xs text-muted-foreground py-1">No shift scheduled.</p>
        ) : (
          <div className="space-y-2">
            {dayShifts.map((shift) => (
              <ShiftCard
                key={shift.id}
                shift={shift}
                onEdit={onEditShift}
                onDelete={onDeleteShift}
                isSelected={selectedShiftIds.has(shift.id)}
                selectionMode={selectionMode}
                onToggleSelect={onToggleSelectShift}
              />
            ))}
          </div>
        )}
        {!selectionMode && (
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              'w-full h-9 text-xs border border-dashed',
              isOff
                ? 'border-warning/50 text-warning hover:bg-warning/10'
                : 'border-border/50 hover:border-primary/50 hover:bg-primary/5 hover:text-primary',
            )}
            aria-label={`Add shift for ${employee.name} on ${format(day, 'EEE MMM d')}${isOff ? ' despite approved time off' : ''}`}
            onClick={() => onAddShift(day, employee)}
          >
            <Plus className="h-3 w-3 mr-1" />
            {isOff ? 'Add anyway' : 'Add shift'}
          </Button>
        )}
      </SchedulingTimeOffCellContent>
    </div>
  );
}

/**
 * Mobile (`md:hidden`) day-focused schedule view — replaces the 7-column
 * table's initials-only avatar strip with a sticky day-picker strip plus
 * full-name employee cards for the selected day.
 *
 * Design: docs/superpowers/specs/2026-07-19-schedule-calendar-readability-design.md
 * §4 "Mobile day-focused layout". Reuses `pickDefaultMobileDay`,
 * `SchedulingTimeOffCellContent` (time-off/conflict hatch treatment), the
 * weekly availability chip, and `ShiftCard` — no duplicate drag-and-drop
 * (mobile is tap-to-edit only).
 */
export function WeekScheduleMobile({
  weekDays,
  employees,
  getShiftsForEmployee,
  weekTimeOff,
  weekAvailabilityByEmployee,
  hoursPerEmployee,
  selectionMode,
  selectedShiftIds,
  onEditEmployee,
  onAddShift,
  onEditShift,
  onDeleteShift,
  onToggleSelectShift,
  exceptionsByDay,
  restaurantToday,
}: Readonly<WeekScheduleMobileProps>) {
  const [dayParamValue, setDayParam] = useSearchParamState(dayParam);
  const paramIndex = dayParamValue
    ? weekDays.findIndex((d) => formatLocalDate(d) === dayParamValue)
    : -1;
  const selectedDayIndex =
    paramIndex >= 0 ? paramIndex : pickDefaultMobileDay(weekDays, new Date());
  const setSelectedDayIndex = (index: number) => {
    const day = weekDays[index];
    if (day) setDayParam(formatLocalDate(day));
  };

  const selectedDay = weekDays[selectedDayIndex] ?? weekDays[0];

  if (!selectedDay) {
    return null;
  }

  const selectedDayKey = formatLocalDate(selectedDay);
  const selectedDayException = exceptionsByDay.get(selectedDayKey);

  return (
    <div data-testid="week-schedule-mobile" className="md:hidden">
      <DayPickerStrip
        weekDays={weekDays}
        selectedDayIndex={selectedDayIndex}
        onSelect={setSelectedDayIndex}
        exceptionsByDay={exceptionsByDay}
        restaurantToday={restaurantToday}
      />
      <div className="p-3 space-y-3">
        {selectedDayException && <SelectedDayException exception={selectedDayException} />}
        {employees.length === 0 ? (
          <p className="text-center py-10 text-sm text-muted-foreground">
            No team members to show.
          </p>
        ) : (
          employees.map((employee) => {
            const dayShifts = getShiftsForEmployee(employee.id, selectedDay);
            const isOff = !!weekTimeOff.get(employee.id)?.offDayKeys.has(selectedDayKey);
            return (
              <EmployeeDayCard
                key={employee.id}
                employee={employee}
                day={selectedDay}
                dayShifts={dayShifts}
                isOff={isOff}
                weekAvailability={weekAvailabilityByEmployee.get(employee.id)}
                hours={hoursPerEmployee.get(employee.id) ?? 0}
                selectionMode={selectionMode}
                selectedShiftIds={selectedShiftIds}
                onEditEmployee={onEditEmployee}
                onAddShift={onAddShift}
                onEditShift={onEditShift}
                onDeleteShift={onDeleteShift}
                onToggleSelectShift={onToggleSelectShift}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
