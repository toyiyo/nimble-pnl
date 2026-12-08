import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Employee, EmployeeStatus, CompensationType, PayPeriodType, ContractorPaymentInterval, EmploymentType } from '@/types/scheduling';
import { useCreateEmployee, useUpdateEmployee } from '@/hooks/useEmployees';
import { usePermissions } from '@/hooks/usePermissions';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { PositionCombobox } from '@/components/PositionCombobox';
import { AreaCombobox } from '@/components/AreaCombobox';
import { HelpCircle, Info, AlertTriangle } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { suggestRateCorrections } from '@/hooks/useEmployeeLaborCosts';
import { computeAge, isMinor } from '@/lib/employeeUtils';
import { safeTz, toBusinessDay } from '@/lib/restaurantClock';
import { cn } from '@/lib/utils';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { AvailabilityGrid, type AvailabilityRowValue } from '@/components/scheduling/availability/AvailabilityGrid';
import { deriveDefaultAvailability } from '@/lib/availabilityDefaults';
import { useShiftTemplates } from '@/hooks/useShiftTemplates';
import { useBulkSetAvailability } from '@/hooks/useBulkSetAvailability';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { toAvailabilityWindows } from '@/lib/availabilityTimeUtils';
import { isActiveForStatus } from '@/utils/employeeFilters';
import { useRestaurantMembers, findMemberByEmail } from '@/hooks/useRestaurantMembers';
import { EmployeeAppAccessRow } from '@/components/employees/EmployeeAppAccessRow';
import type { RoleWithGrants } from '@/hooks/useRoles';
import { ROLE_METADATA } from '@/lib/permissions/definitions';
import { CUSTOM_ROLE } from '@/lib/permissions/invitations';
import { defaultTipEligibleForPosition } from '@/utils/tipParticipants';

interface EmployeeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee?: Employee;
  restaurantId: string;
}

// Shared by the create-mode invite (fired on submit) and the edit-mode invite
// (fired immediately from the row) so the two call sites cannot build the
// payload differently. roleId must be ABSENT (not undefined) for a non-custom
// role — send-team-invitation/index.ts:111 rejects the pairing when
// role !== CUSTOM_ROLE && roleId.
function invitePayloadFor(role: RoleWithGrants | null) {
  const isCustomRole = !!role && role.legacy_role === null;
  return {
    role: isCustomRole ? CUSTOM_ROLE : (role?.legacy_role ?? 'staff'),
    ...(isCustomRole ? { roleId: role.id } : {}),
  };
}

// undefined drops out of the JSON body; null writes a real erase. An empty
// box is ambiguous by itself: a masked read starts empty with nothing to
// erase, but a caller who can see the date can also clear it on purpose.
// `initialDateOfBirth` tells the two apart — it only holds a real date when
// the box opened with one visible, so a clear against a masked-empty box
// still sends undefined, not null.
function resolveDateOfBirthForSubmit(
  dateOfBirth: string,
  initialDateOfBirth: string
): string | null | undefined {
  if (dateOfBirth) return dateOfBirth;
  if (initialDateOfBirth) return null;
  return undefined;
}

export const EmployeeDialog = ({ open, onOpenChange, employee, restaurantId }: EmployeeDialogProps) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  // Access is opt-in and separate from the email field. Typing an email used to
  // silently provision a staff login — that unlabelled side effect is the bug
  // this switch exists to remove. Drives both the create-mode invite (below)
  // and the EmployeeAppAccessRow's own switch — there is only one decision
  // to make about a given email, not two.
  const [appAccessGrant, setAppAccessGrant] = useState(false);
  // The role chosen in EmployeeAppAccessRow's picker. null means "unchosen" —
  // the invite payload then defaults to staff, same as before this picker existed.
  const [appAccessInviteRole, setAppAccessInviteRole] = useState<RoleWithGrants | null>(null);
  // Edit-mode invite (EmployeeAppAccessRow's "Send invite" button) fires
  // immediately, not on Save — this tracks that in-flight request only.
  const [sendingInvite, setSendingInvite] = useState(false);
  // Offered instead of inviting when the typed email already belongs to a team
  // member — linking avoids double-provisioning a second account for the same person.
  const [linkToExisting, setLinkToExisting] = useState(false);
  const { data: restaurantMembers } = useRestaurantMembers(restaurantId);
  // Declared before `getToday` below (which calls this immediately, via
  // `useState(getToday())`) -- threading a local into an earlier hook while
  // declaring it lower is a TDZ ReferenceError at render that tsc does not
  // catch (memory/lessons.md:1303-1304).
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantTimezone = safeTz(selectedRestaurant?.restaurant?.timezone);
  // A caller without view:pay_rates sees a blank (masked) amount box, not a
  // real stored value — typing into it and saving would write a fabricated
  // rate. Disable the rate-setting controls below until the role resolves
  // and grants the flag, instead of letting a blind write reach the mutation
  // (which then silently strips it — see src/lib/employeeMaskedFields.ts).
  const { hasCapability, isResolved: isPermissionsResolved } = usePermissions();
  const canSeePayRates = isPermissionsResolved && hasCapability('view:pay_rates');
  // Contact details (email, phone, date of birth) gate on view:employee_pii,
  // the same way pay amounts gate on view:pay_rates. The write path already
  // strips these keys for a caller without the flag, so this gate makes the
  // disabled state honest and stops a masked blank box from reading as a clear.
  const canSeePii = isPermissionsResolved && hasCapability('view:employee_pii');
  // null while loading, on error, and for non-members — all mean "behave normally".
  const existingMember = findMemberByEmail(restaurantMembers, email);
  // Both call sites pass the selected restaurant (Employees.tsx, Scheduling.tsx),
  // but a mismatch must not silently borrow another restaurant's role — that
  // would gate the app-access row on the wrong permissions.
  const callerRole =
    selectedRestaurant?.restaurant_id === restaurantId ? selectedRestaurant.role : null;
  const [phone, setPhone] = useState('');
  const [position, setPosition] = useState('Server');
  // "Shares in tips". For a new employee it follows the position until the
  // user sets it by hand.
  const [tipEligible, setTipEligible] = useState(true);
  const [tipEligibleTouched, setTipEligibleTouched] = useState(false);
  const [area, setArea] = useState('');
  const [employmentType, setEmploymentType] = useState<EmploymentType>('full_time');
  const [dateOfBirth, setDateOfBirth] = useState('');
  // The date the dialog opened with. Empty means either "no date on file" or
  // "the caller lacks view:employee_pii and the box reads masked". The submit
  // payload below needs to tell those two apart from an intentional clear.
  const [initialDateOfBirth, setInitialDateOfBirth] = useState('');
  const [status, setStatus] = useState<EmployeeStatus>('active');
  const [hireDate, setHireDate] = useState('');
  const [terminationDate, setTerminationDate] = useState('');
  const [notes, setNotes] = useState('');
  
  // Compensation type state
  const [compensationType, setCompensationType] = useState<CompensationType>('hourly');
  
  // FLSA exempt toggle
  const [isExempt, setIsExempt] = useState(false);

  // Hourly employee fields
  const [hourlyRate, setHourlyRate] = useState('');
  
  // Salaried employee fields
  const [salaryAmount, setSalaryAmount] = useState('');
  const [payPeriodType, setPayPeriodType] = useState<PayPeriodType>('bi-weekly');
  const [allocateDaily, setAllocateDaily] = useState(true);
  
  // Contractor fields
  const [contractorPaymentAmount, setContractorPaymentAmount] = useState('');
  const [contractorPaymentInterval, setContractorPaymentInterval] = useState<ContractorPaymentInterval>('monthly');

  // Daily rate fields
  const [dailyRateWeekly, setDailyRateWeekly] = useState('');
  const [dailyRateStandardDays, setDailyRateStandardDays] = useState('6');

  // Calculate derived daily rate (preview)
  const standardDays = Number.parseInt(dailyRateStandardDays) || 1;
  const derivedDailyRate = useMemo(() => {
    const weekly = parseFloat(dailyRateWeekly) || 0;
    return weekly / standardDays;
  }, [dailyRateWeekly, standardDays]);

  // An operator recording a pay change in the evening, US-zone, gets the
  // effective date pre-filled from the restaurant's business day -- the UTC
  // day (toISOString) rolls to tomorrow hours before local midnight, which
  // would otherwise write a compensation-history row dated a day early.
  // Memoized on the zone: now that this closes over `restaurantTimezone`, the
  // reset effect below has to re-run when the zone changes, or a dialog left
  // open across a settings change keeps pre-filling the stale business day.
  const getToday = useCallback(
    () => toBusinessDay(new Date(), restaurantTimezone),
    [restaurantTimezone],
  );

  type CompensationHistoryPayload = {
    restaurantId: string;
    compensationType: CompensationType;
    amountInCents?: number;
    payPeriodType?: PayPeriodType;
  };

  type PendingCompChange = {
    employeeId: string;
    updatePayload: Partial<Employee> & { id: string };
    historyPayload: CompensationHistoryPayload | null;
  } | null;

  const [effectiveDate, setEffectiveDate] = useState(getToday());
  const [isEffectiveDateModalOpen, setIsEffectiveDateModalOpen] = useState(false);
  const [pendingCompChange, setPendingCompChange] = useState<PendingCompChange>(null);
  const [savingCompHistory, setSavingCompHistory] = useState(false);
  
  // High rate warning dialog state
  const [isHighRateWarningOpen, setIsHighRateWarningOpen] = useState(false);
  const [highRateSuggestions, setHighRateSuggestions] = useState<{ value: number; label: string }[]>([]);
  const [pendingFormSubmit, setPendingFormSubmit] = useState<(() => Promise<void>) | null>(null);

  // Threshold for high hourly rate warning (in dollars)
  const HIGH_RATE_THRESHOLD = 50;

  const createEmployee = useCreateEmployee();
  const updateEmployee = useUpdateEmployee();
  const { toast } = useToast();

  // --------------------------------------------------------------------------
  // Default availability (create mode only)
  // --------------------------------------------------------------------------
  const isCreateMode = !employee;

  const [availabilityChoice, setAvailabilityChoice] =
    useState<'apply_default' | 'set_later'>('apply_default');
  const [availabilityExpanded, setAvailabilityExpanded] = useState(false);

  const { templates: shiftTemplatesForDefaults = [] } = useShiftTemplates(restaurantId);

  const defaultAvailability = useMemo<AvailabilityRowValue[]>(
    () => deriveDefaultAvailability({ templates: shiftTemplatesForDefaults }),
    [shiftTemplatesForDefaults],
  );
  const [availabilityGrid, setAvailabilityGrid] =
    useState<AvailabilityRowValue[]>(defaultAvailability);

  useEffect(() => {
    // Re-seed when templates load
    setAvailabilityGrid(defaultAvailability);
  }, [defaultAvailability]);

  const bulkSetAvailability = useBulkSetAvailability({ silent: true });

  // The zone changing has to re-seed the effective date -- see `getToday`'s
  // useCallback above. It gets its own effect rather than riding along in the
  // reset below: that one re-seeds every field from `employee` and clears the
  // access decision, so hanging it off the zone would let a settings change
  // made anywhere else in the app silently discard what the admin has typed
  // and the role they just picked, with the dialog open in front of them.
  useEffect(() => {
    setEffectiveDate(getToday());
  }, [getToday]);

  useEffect(() => {
    setEffectiveDate(getToday());
    setIsEffectiveDateModalOpen(false);
    setPendingCompChange(null);
    setSavingCompHistory(false);

    // The access decision belongs to whoever is on screen right now, so it is
    // cleared for BOTH branches below. The edit branch re-seeds every other
    // field from `employee` but has nothing to re-seed these from -- leaving
    // them alone would carry a role picked for the last person into the next
    // person's invite payload, and the "Send invite" button doesn't show what
    // role it is about to send.
    setAppAccessGrant(false);
    setAppAccessInviteRole(null);
    setLinkToExisting(false);

    if (employee) {
      setName(employee.name);
      setEmail(employee.email || '');
      setPhone(employee.phone || '');
      setPosition(employee.position);
      setTipEligible(employee.tip_eligible ?? true);
      setTipEligibleTouched(true);
      setArea(employee.area || '');
      setEmploymentType(employee.employment_type || 'full_time');
      setDateOfBirth(employee.date_of_birth || '');
      setInitialDateOfBirth(employee.date_of_birth || '');
      setStatus(employee.status);
      setHireDate(employee.hire_date || '');
      setTerminationDate(employee.termination_date || '');
      setNotes(employee.notes || '');
      
      // Compensation fields
      setCompensationType(employee.compensation_type || 'hourly');
      setIsExempt(employee.is_exempt ?? false);
      // Only set hourly rate if it's a valid finite number
      setHourlyRate(
        typeof employee.hourly_rate === 'number' && Number.isFinite(employee.hourly_rate)
          ? (employee.hourly_rate / 100).toFixed(2)
          : ''
      );
      setSalaryAmount(employee.salary_amount ? (employee.salary_amount / 100).toFixed(2) : '');
      setPayPeriodType(employee.pay_period_type || 'bi-weekly');
      setAllocateDaily(employee.allocate_daily ?? true);
      setContractorPaymentAmount(employee.contractor_payment_amount ? (employee.contractor_payment_amount / 100).toFixed(2) : '');
      setContractorPaymentInterval(employee.contractor_payment_interval || 'monthly');
      setDailyRateWeekly(employee.daily_rate_reference_weekly ? (employee.daily_rate_reference_weekly / 100).toFixed(2) : '');
      setDailyRateStandardDays(employee.daily_rate_reference_days?.toString() || '6');
    } else {
      resetForm();
    }
    // Deliberately NOT depending on `getToday`: this effect is "the person on
    // screen changed", and the zone is not the person. The effect above owns
    // the tz re-seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee, open]);

  // Editing the email invalidates the access decision the user made against the
  // previous address (grant a new login vs. link to whoever that email belongs
  // to), so disarm both switches on every change. existingMember is recomputed
  // from the new value, so the correct panel re-appears on the next keystroke.
  const handleEmailChange = (value: string) => {
    setEmail(value);
    setAppAccessGrant(false);
    setAppAccessInviteRole(null);
    setLinkToExisting(false);
  };

  const resetForm = () => {
    setName('');
    setEmail('');
    setAppAccessGrant(false);
    setAppAccessInviteRole(null);
    setLinkToExisting(false);
    setPhone('');
    setPosition('Server');
    setTipEligible(defaultTipEligibleForPosition('Server'));
    setTipEligibleTouched(false);
    setArea('');
    setEmploymentType('full_time');
    setDateOfBirth('');
    setInitialDateOfBirth('');
    setStatus('active');
    setHireDate('');
    setTerminationDate('');
    setNotes('');
    
    // Reset compensation fields
    setCompensationType('hourly');
    setIsExempt(false);
    setHourlyRate('');
    setSalaryAmount('');
    setPayPeriodType('bi-weekly');
    setAllocateDaily(true);
    setContractorPaymentAmount('');
    setContractorPaymentInterval('monthly');
    setDailyRateWeekly('');
    setDailyRateStandardDays('6');

    // Reset create-mode availability prompt so subsequent "Add New Employee"
    // opens default-on rather than persisting a prior "set later" choice.
    setAvailabilityChoice('apply_default');
    setAvailabilityExpanded(false);
  };

  const hasCompensationChanged = (
    existing: Employee,
    payload: {
      compensationType: CompensationType;
      hourlyRateInCents: number | undefined;
      salaryAmountInCents?: number;
      payPeriodType?: PayPeriodType;
      contractorAmountInCents?: number;
      contractorInterval?: ContractorPaymentInterval;
    }
  ) => {
    // An unknown (masked) amount is not a change. Without this guard, a
    // caller without view:pay_rates would compare the real stored amount
    // against `undefined`, always read as "changed", and open the
    // effective-date modal for an amount the caller cannot even see.
    if (payload.compensationType === 'hourly' && payload.hourlyRateInCents === undefined) {
      return false;
    }
    if (payload.compensationType === 'salary' && payload.salaryAmountInCents === undefined) {
      return false;
    }
    if (payload.compensationType === 'contractor' && payload.contractorAmountInCents === undefined) {
      return false;
    }

    if (existing.compensation_type !== payload.compensationType) {
      return true;
    }

    switch (payload.compensationType) {
      case 'hourly':
        return existing.hourly_rate !== payload.hourlyRateInCents;
      case 'salary':
        return (
          existing.salary_amount !== payload.salaryAmountInCents ||
          existing.pay_period_type !== payload.payPeriodType
        );
      case 'contractor':
        return (
          existing.contractor_payment_amount !== payload.contractorAmountInCents ||
          existing.contractor_payment_interval !== payload.contractorInterval
        );
      default:
        return false;
    }
  };

  const buildHistoryPayload = (
    restaurant: string,
    hourlyRateInCents: number | undefined,
    salaryAmountInCents?: number,
    contractorAmountInCents?: number
  ): CompensationHistoryPayload | null => {
    switch (compensationType) {
      case 'hourly':
        return hourlyRateInCents > 0
          ? { restaurantId: restaurant, compensationType, amountInCents: hourlyRateInCents }
          : null;
      case 'salary':
        return salaryAmountInCents
          ? {
              restaurantId: restaurant,
              compensationType,
              amountInCents: salaryAmountInCents,
              payPeriodType,
            }
          : null;
      case 'contractor':
        return contractorAmountInCents
          ? { restaurantId: restaurant, compensationType, amountInCents: contractorAmountInCents }
          : null;
      default:
        return null;
    }
  };

  const insertCompensationHistoryEntry = async (params: {
    employeeId: string;
    payload: CompensationHistoryPayload | null;
    effectiveDate: string;
  }) => {
    if (!params.payload || !params.payload.amountInCents || params.payload.amountInCents <= 0) {
      return;
    }

    const { error } = await supabase.from('employee_compensation_history').upsert({
      employee_id: params.employeeId,
      restaurant_id: params.payload.restaurantId,
      compensation_type: params.payload.compensationType,
      amount_cents: params.payload.amountInCents,
      pay_period_type:
        params.payload.compensationType === 'salary' ? params.payload.payPeriodType : null,
      effective_date: params.effectiveDate,
    }, { onConflict: 'employee_id,effective_date' });

    if (error) {
      throw error;
    }
  };

  const createEmployeeWithHistory = async (
    employeePayload: Omit<Employee, 'id' | 'created_at' | 'updated_at'>,
    historyPayload: CompensationHistoryPayload | null,
    historyEffectiveDate: string
  ) => {
    try {
      const newEmployee = await createEmployee.mutateAsync(employeePayload);

      try {
        await insertCompensationHistoryEntry({
          employeeId: newEmployee.id,
          payload: historyPayload,
          effectiveDate: historyEffectiveDate,
        });
      } catch (historyError: unknown) {
        console.error('Error recording compensation history:', historyError);
        toast({
          title: 'Compensation history not saved',
          description: (historyError as Error)?.message || 'Please retry saving the new rate.',
          variant: 'destructive',
        });
        setPendingCompChange({
          employeeId: newEmployee.id,
          updatePayload: { id: newEmployee.id, ...(employeePayload as Partial<Employee>) },
          historyPayload,
        });
        setEffectiveDate(historyEffectiveDate);
        setIsEffectiveDateModalOpen(true);
        return;
      }

      if (isCreateMode && availabilityChoice === 'apply_default') {
        try {
          await bulkSetAvailability.mutateAsync({
            restaurantId,
            employeeIds: [newEmployee.id],
            availability: toAvailabilityWindows(availabilityGrid),
          });
        } catch {
          toast({
            title: 'Employee created',
            description: `${name} was added but default availability didn't save. Set it manually from the team page.`,
            variant: 'default',
          });
        }
      }

      if (existingMember) {
        if (linkToExisting) {
          const { data: linkRows, error: linkError } = await supabase.rpc('link_employee_to_user', {
            p_employee_id: newEmployee.id,
            p_user_id: existingMember.userId,
          });
          const result = Array.isArray(linkRows) ? linkRows[0] : linkRows;
          // The RPC returns success = TRUE for an idempotent re-link (the
          // employee is already tied to this account), so a plain success check
          // covers retries and double-submits without string-matching messages.
          if (linkError || !result?.success) {
            toast({
              title: 'Employee created, but not linked',
              description: result?.message ?? 'Could not link this employee to the existing account.',
              variant: 'destructive',
            });
          } else {
            toast({
              title: 'Employee created and linked',
              description: `${name} can now clock in with their existing account.`,
            });
          }
        } else {
          toast({ title: 'Employee created', description: `${name} was added.` });
        }
      } else if (appAccessGrant && email?.trim()) {
        supabase.functions.invoke('send-team-invitation', {
          body: {
            restaurantId: restaurantId,
            email: email.trim(),
            ...invitePayloadFor(appAccessInviteRole),
            employeeId: newEmployee.id, // Pass employee ID for linking
          },
        }).then(({ error }) => {
          if (error) {
            console.error('Error sending invitation:', error);
            toast({
              title: 'Employee created',
              description: `${name} was added but invitation email failed to send. You can resend from the Team page.`,
              variant: 'default',
            });
          } else {
            toast({
              title: 'Employee created and invited',
              description: `${name} was added and an invitation was sent to ${email}`,
            });
          }
        }).catch((error) => {
          console.error('Error invoking send-team-invitation:', error);
          toast({
            title: 'Employee created',
            description: `${name} was added but invitation email failed to send.`,
            variant: 'default',
          });
        });
      }

      onOpenChange(false);
      resetForm();
    } catch (error) {
      console.error('Error creating employee', error);
    }
  };

  // Fires immediately from EmployeeAppAccessRow's "Send invite" button — not
  // on Save. The edit path has two exits below (a plain update, and a
  // compensation-change detour through the effective-date modal); hanging an
  // outward-facing email off either would be three trigger sites for the same
  // action instead of one.
  const handleSendInvite = async () => {
    if (!employee?.email) return;
    setSendingInvite(true);
    try {
      const { error } = await supabase.functions.invoke('send-team-invitation', {
        body: {
          restaurantId,
          email: employee.email,
          ...invitePayloadFor(appAccessInviteRole),
          employeeId: employee.id,
        },
      });
      if (error) throw error;
      toast({ title: `Invitation sent to ${employee.email}` });
    } catch (e) {
      console.error('Error sending invitation:', e);
      toast({
        title: "Couldn't send the invitation",
        description: 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSendingInvite(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Build compensation data based on type
    // An empty box is "unknown", not "zero". A fabricated 0 reaches
    // hasCompensationChanged below, compares unequal to the real rate, and
    // writes a permanent $0.00 row into the compensation history.
    const hourlyRateInCents = compensationType === 'hourly' && hourlyRate.trim() !== ''
      ? Math.round(Number.parseFloat(hourlyRate) * 100)
      : undefined;
    
    const salaryAmountInCents = compensationType === 'salary' && salaryAmount
      ? Math.round(Number.parseFloat(salaryAmount) * 100)
      : undefined;
    
    const contractorAmountInCents = compensationType === 'contractor' && contractorPaymentAmount
      ? Math.round(Number.parseFloat(contractorPaymentAmount) * 100)
      : undefined;

    // Daily rate calculations
    const dailyRateWeeklyInCents = compensationType === 'daily_rate' && dailyRateWeekly
      ? Math.round(Number.parseFloat(dailyRateWeekly) * 100)
      : undefined;
    
    const dailyRateDays = compensationType === 'daily_rate' && dailyRateStandardDays
      ? standardDays
      : undefined;
    
    const dailyRateAmountInCents = dailyRateWeeklyInCents && dailyRateDays
      ? Math.round(dailyRateWeeklyInCents / dailyRateDays)
      : undefined;

    // Block a compensation-type change when the new type's amount is
    // undefined. A masked caller sees a blank box for the current type, so a
    // blank box is normal there — but a real type change with no new amount
    // must not reach hasCompensationChanged, which would read "unchanged"
    // and write an inconsistent record (old type, no new amount, no history row).
    if (employee && employee.compensation_type !== compensationType) {
      const newTypeAmountInCents = {
        hourly: hourlyRateInCents,
        salary: salaryAmountInCents,
        contractor: contractorAmountInCents,
        daily_rate: dailyRateAmountInCents,
      }[compensationType];

      if (newTypeAmountInCents === undefined) {
        toast({
          title: 'Amount needed',
          description: 'Enter an amount for the new compensation type before you save.',
          variant: 'destructive',
        });
        return;
      }
    }

    // Check for unusually high hourly rate. hourlyRateInCents is undefined
    // for a masked or blank box, so this division reads NaN. NaN > threshold
    // is false, so the check below skips the warning instead of throwing —
    // the same intentional short-circuit as the guard in hasCompensationChanged.
    const hourlyRateInDollars = hourlyRateInCents / 100;
    if (compensationType === 'hourly' && hourlyRateInDollars > HIGH_RATE_THRESHOLD) {
      const suggestions = suggestRateCorrections(hourlyRateInDollars);
      setHighRateSuggestions(suggestions);
      
      // Store the submit action for later execution if user confirms
      setPendingFormSubmit(() => async () => {
        await proceedWithSubmit(
          hourlyRateInCents,
          salaryAmountInCents,
          contractorAmountInCents,
          dailyRateWeeklyInCents,
          dailyRateDays,
          dailyRateAmountInCents
        );
      });
      setIsHighRateWarningOpen(true);
      return;
    }

    await proceedWithSubmit(
      hourlyRateInCents,
      salaryAmountInCents,
      contractorAmountInCents,
      dailyRateWeeklyInCents,
      dailyRateDays,
      dailyRateAmountInCents
    );
  };

  const proceedWithSubmit = async (
    hourlyRateInCents: number | undefined,
    salaryAmountInCents: number | undefined,
    contractorAmountInCents: number | undefined,
    dailyRateWeeklyInCents: number | undefined,
    dailyRateDays: number | undefined,
    dailyRateAmountInCents: number | undefined
  ) => {
    const employeeData = {
      restaurant_id: restaurantId,
      name,
      email: email || undefined,
      phone: phone || undefined,
      position,
      tip_eligible: tipEligible,
      area: area.trim() || null,
      employment_type: employmentType,
      // See resolveDateOfBirthForSubmit for the undefined-vs-null rule.
      date_of_birth: resolveDateOfBirthForSubmit(dateOfBirth, initialDateOfBirth),
      status,
      hire_date: hireDate || undefined,
      termination_date: (status === 'inactive' || status === 'terminated') && terminationDate 
        ? terminationDate 
        : null,
      notes: notes || undefined,
      is_active: isActiveForStatus(status),
      compensation_type: compensationType,
      is_exempt: isExempt,
      hourly_rate: hourlyRateInCents,
      // A type other than salary sends null for the salary fields, so a save
      // also clears an old stale value (Bug 1). The DB trigger
      // clear_stale_salary_fields does the same on a type change.
      salary_amount: compensationType === 'salary' ? salaryAmountInCents : null,
      pay_period_type: compensationType === 'salary' ? payPeriodType : null,
      allocate_daily: compensationType === 'salary' ? allocateDaily : null,
      contractor_payment_amount: contractorAmountInCents,
      contractor_payment_interval: compensationType === 'contractor' ? contractorPaymentInterval : undefined,
      daily_rate_amount: dailyRateAmountInCents,
      daily_rate_reference_weekly: dailyRateWeeklyInCents,
      daily_rate_reference_days: dailyRateDays,
    };

    const historyPayload = buildHistoryPayload(
      restaurantId,
      hourlyRateInCents,
      salaryAmountInCents,
      contractorAmountInCents
    );

    if (employee) {
      const compensationChanged = hasCompensationChanged(employee, {
        compensationType,
        hourlyRateInCents,
        salaryAmountInCents,
        payPeriodType,
        contractorAmountInCents,
        contractorInterval: contractorPaymentInterval,
      });

      if (compensationChanged) {
        setPendingCompChange({
          employeeId: employee.id,
          updatePayload: { id: employee.id, ...employeeData },
          historyPayload,
        });
        setEffectiveDate(getToday());
        setIsEffectiveDateModalOpen(true);
        return;
      }

      try {
        await updateEmployee.mutateAsync({ id: employee.id, ...employeeData });
        onOpenChange(false);
        resetForm();
      } catch (error) {
        console.error('Error updating employee', error);
      }
    } else {
      await createEmployeeWithHistory(
        employeeData,
        historyPayload,
        hireDate || getToday()
      );
    }
  };

  const handleConfirmHighRate = async () => {
    setIsHighRateWarningOpen(false);
    if (pendingFormSubmit) {
      await pendingFormSubmit();
      setPendingFormSubmit(null);
    }
  };

  const handleSelectSuggestedRate = (suggestedRate: number) => {
    setHourlyRate(suggestedRate.toFixed(2));
    setIsHighRateWarningOpen(false);
    setPendingFormSubmit(null);
  };

  const handleApplyCompChange = async () => {
    if (!pendingCompChange) return;

    setSavingCompHistory(true);
    try {
      await updateEmployee.mutateAsync(pendingCompChange.updatePayload);
      await insertCompensationHistoryEntry({
        employeeId: pendingCompChange.employeeId,
        payload: pendingCompChange.historyPayload,
        effectiveDate,
      });
      setIsEffectiveDateModalOpen(false);
      onOpenChange(false);
      resetForm();
    } catch (error: unknown) {
      console.error('Error applying compensation change', error);
      toast({
        title: 'Unable to save new rate',
        description: (error as Error)?.message || 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSavingCompHistory(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[500px] max-h-[90vh] p-0 gap-0 flex flex-col overflow-hidden border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40 shrink-0">
            <DialogTitle className="text-[17px] font-semibold text-foreground">
              {employee ? 'Edit Employee' : 'Add New Employee'}
            </DialogTitle>
            <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
              {employee ? 'Update employee details and compensation.' : 'Add a new team member to your restaurant.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
            <div className="flex-1 overflow-y-auto px-6 py-5">
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="name">
                  Name <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="John Doe"
                  required
                  aria-label="Employee name"
                  className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="position">
                  Position <span className="text-destructive">*</span>
                </Label>
                <PositionCombobox
                  restaurantId={restaurantId}
                  value={position}
                  onValueChange={(next) => {
                    setPosition(next);
                    if (!tipEligibleTouched) setTipEligible(defaultTipEligibleForPosition(next));
                  }}
                  placeholder="Select or type a position..."
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border/40 bg-muted/30 p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="tipEligible" className="text-[14px] font-medium text-foreground cursor-pointer">
                    Shares in tips
                  </Label>
                  <p className="text-[13px] text-muted-foreground">
                    Tip splits add this person on each day they have hours.
                  </p>
                </div>
                <Switch
                  id="tipEligible"
                  checked={tipEligible}
                  onCheckedChange={(checked) => {
                    setTipEligible(checked);
                    setTipEligibleTouched(true);
                  }}
                  className="data-[state=checked]:bg-foreground"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="area">
                  Area
                </Label>
                <AreaCombobox
                  restaurantId={restaurantId}
                  value={area}
                  onValueChange={setArea}
                  placeholder="Select area (optional)..."
                />
              </div>

              {/* Employment Type Toggle */}
              <div className="space-y-2">
                <Label className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                  Employment Type
                </Label>
                <div className="flex rounded-lg border border-border/40 overflow-hidden w-fit">
                  <button
                    type="button"
                    onClick={() => setEmploymentType('full_time')}
                    className={cn(
                      'px-4 py-2 text-[13px] font-medium transition-colors',
                      employmentType === 'full_time'
                        ? 'bg-foreground text-background'
                        : 'bg-background text-muted-foreground hover:text-foreground'
                    )}
                    aria-label="Full-time employment"
                    aria-pressed={employmentType === 'full_time'}
                  >
                    Full-Time
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmploymentType('part_time')}
                    className={cn(
                      'px-4 py-2 text-[13px] font-medium transition-colors border-l border-border/40',
                      employmentType === 'part_time'
                        ? 'bg-foreground text-background'
                        : 'bg-background text-muted-foreground hover:text-foreground'
                    )}
                    aria-label="Part-time employment"
                    aria-pressed={employmentType === 'part_time'}
                  >
                    Part-Time
                  </button>
                </div>
                <p className="text-[12px] text-muted-foreground">
                  Used by the scheduler to plan weekly hours
                </p>
              </div>

              {/* Compensation Type Selector */}
              <div className="space-y-2">
                <Label htmlFor="compensationType">
                  Compensation Type <span className="text-destructive">*</span>
                </Label>
                <Select
                  value={compensationType}
                  onValueChange={(value) => {
                    const newType = value as CompensationType;
                    setCompensationType(newType);
                    if (newType !== 'hourly') setIsExempt(false);
                  }}
                  disabled={!canSeePayRates}
                >
                  <SelectTrigger id="compensationType" aria-label="Compensation type" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hourly">Hourly</SelectItem>
                    <SelectItem value="salary">Salary</SelectItem>
                    <SelectItem value="daily_rate">Per Day Worked</SelectItem>
                    <SelectItem value="contractor">Contractor</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Hourly Fields - shown for hourly employees */}
              {compensationType === 'hourly' && (
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor="hourlyRate" className="flex items-center gap-1.5">
                      Hourly Rate ($) <span className="text-destructive">*</span>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                          </TooltipTrigger>
                          <TooltipContent side="right" className="max-w-xs">
                            <p className="text-xs">Regular hourly rate. Overtime (over 40 hrs/week) automatically calculated at 1.5× this rate.</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Label>
                    <Input
                      id="hourlyRate"
                      type="number"
                      step="0.01"
                      min="0"
                      value={hourlyRate}
                      onChange={(e) => setHourlyRate(e.target.value)}
                      placeholder="15.00"
                      aria-label="Hourly rate in dollars"
                      disabled={!canSeePayRates}
                      className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                    />
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-border/40 bg-muted/30 p-3">
                    <div className="space-y-0.5">
                      <Label htmlFor="isExempt" className="text-[14px] font-medium text-foreground cursor-pointer">
                        Exempt from Overtime
                      </Label>
                      <p className="text-[13px] text-muted-foreground">
                        Exempt employees are not eligible for overtime pay
                      </p>
                    </div>
                    <Switch
                      id="isExempt"
                      checked={isExempt}
                      onCheckedChange={setIsExempt}
                      className="data-[state=checked]:bg-foreground"
                      aria-label="Mark employee as exempt from overtime"
                      // Overtime exemption is pay configuration, the same class
                      // as pay period and payment interval below. Gate it on
                      // view:pay_rates for the same reason (see canSeePayRates
                      // above). employeeMaskedFields.ts strips is_exempt from
                      // the write for the same caller, so a bypassed disabled
                      // prop still cannot change it.
                      disabled={!canSeePayRates}
                    />
                  </div>

                  {(() => {
                    const annualizedPay = Number.parseFloat(hourlyRate || '0') * 2080;
                    if (!isExempt || annualizedPay >= 35568) return null;
                    // annualizedPay is a NUMBER, not a date, so toLocaleString is safe
                    // here; the restaurant-clock rule flags any toLocaleString call.
                    // eslint-disable-next-line no-restricted-syntax
                    const annualizedPayDisplay = annualizedPay.toLocaleString('en-US', { maximumFractionDigits: 0 });
                    return (
                      <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 border border-amber-500/20 p-3">
                        <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
                        <p className="text-[13px] text-amber-700 dark:text-amber-400">
                          This employee's annualized pay (${annualizedPayDisplay}/year) is below the FLSA exempt threshold ($35,568/year). Consult labor law before classifying as exempt.
                        </p>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Salary Fields - shown for salary employees */}
              {compensationType === 'salary' && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="salaryAmount" className="flex items-center gap-1.5">
                      Salary Amount ($) <span className="text-destructive">*</span>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                          </TooltipTrigger>
                          <TooltipContent side="right" className="max-w-xs">
                            <p className="text-xs">Enter the amount paid per pay period (e.g., $2,000 for bi-weekly means $2,000 every two weeks, not per year)</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Label>
                    <Input
                      id="salaryAmount"
                      type="number"
                      step="0.01"
                      min="0"
                      value={salaryAmount}
                      onChange={(e) => setSalaryAmount(e.target.value)}
                      placeholder="52000.00"
                      aria-label="Salary amount in dollars"
                      disabled={!canSeePayRates}
                      className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="payPeriodType" className="flex items-center gap-1.5">
                      Pay Period <span className="text-destructive">*</span>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                          </TooltipTrigger>
                          <TooltipContent side="right" className="max-w-xs">
                            <div className="text-xs space-y-1">
                              <p><strong>Weekly:</strong> 52 paychecks/year</p>
                              <p><strong>Bi-Weekly:</strong> 26 paychecks/year</p>
                              <p><strong>Semi-Monthly:</strong> 24 paychecks/year (1st & 15th)</p>
                              <p><strong>Monthly:</strong> 12 paychecks/year</p>
                            </div>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Label>
                    <Select
                      value={payPeriodType}
                      onValueChange={(value) => setPayPeriodType(value as PayPeriodType)}
                      disabled={!canSeePayRates}
                    >
                      <SelectTrigger id="payPeriodType" aria-label="Pay period" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="bi-weekly">Bi-weekly</SelectItem>
                        <SelectItem value="semi-monthly">Semi-monthly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center space-x-2">
                      <Checkbox
                        id="allocateDaily"
                        checked={allocateDaily}
                        onCheckedChange={(checked) => setAllocateDaily(checked === true)}
                        aria-label="Allocate to Daily P&L"
                        disabled={!canSeePayRates}
                      />
                      <Label htmlFor="allocateDaily" className="cursor-pointer flex items-center gap-1.5">
                        Allocate to Daily P&L
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                            </TooltipTrigger>
                            <TooltipContent side="right" className="max-w-xs">
                              <p className="font-semibold text-xs mb-1">Accrual vs Cash Basis</p>
                              <div className="text-xs space-y-1">
                                <p><strong>On (Accrual):</strong> Salary appears daily on dashboard</p>
                                <p><strong>Off (Cash):</strong> Appears only on payday</p>
                              </div>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </Label>
                    </div>
                    <p className="text-xs text-muted-foreground ml-6">
                      When enabled, salary costs are spread evenly across each day for smoother P&L reporting.
                    </p>
                  </div>
                </>
              )}

              {/* Contractor Fields - shown for contractors */}
              {compensationType === 'contractor' && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="contractorPaymentAmount" className="flex items-center gap-1.5">
                      Payment Amount ($) <span className="text-destructive">*</span>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                          </TooltipTrigger>
                          <TooltipContent side="right" className="max-w-xs">
                            <p className="text-xs">Amount paid per interval (weekly/monthly) or per completed project. No overtime or benefits included.</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Label>
                    <Input
                      id="contractorPaymentAmount"
                      type="number"
                      step="0.01"
                      min="0"
                      value={contractorPaymentAmount}
                      onChange={(e) => setContractorPaymentAmount(e.target.value)}
                      placeholder="2500.00"
                      aria-label="Payment amount in dollars"
                      disabled={!canSeePayRates}
                      className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="contractorPaymentInterval">
                      Payment Interval <span className="text-destructive">*</span>
                    </Label>
                    <Select
                      value={contractorPaymentInterval}
                      onValueChange={(value) => setContractorPaymentInterval(value as ContractorPaymentInterval)}
                      disabled={!canSeePayRates}
                    >
                      <SelectTrigger id="contractorPaymentInterval" aria-label="Payment interval" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="bi-weekly">Bi-weekly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                        <SelectItem value="per-job">Per Job</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </>
              )}

              {/* Daily Rate Fields - shown for per-day workers */}
              {compensationType === 'daily_rate' && (
                <div className="space-y-4 p-4 bg-muted/50 rounded-lg border">
                  <div className="flex items-start gap-2">
                    <Info className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <p className="text-sm text-muted-foreground">
                      Employees are paid only for the days they work. Hours don't affect pay.
                    </p>
                  </div>
                  
                  <div className="space-y-2">
                    <Label htmlFor="dailyRateWeekly" className="flex items-center gap-1.5">
                      Weekly Reference Amount ($) <span className="text-destructive">*</span>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                          </TooltipTrigger>
                          <TooltipContent side="right" className="max-w-xs">
                            <p className="text-xs font-semibold mb-1">What is this?</p>
                            <p className="text-xs">The "anchor" amount you think of (e.g., "$1000 per week"). This is for reference only - actual pay is based on days worked.</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Label>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground">$</span>
                      <Input
                        id="dailyRateWeekly"
                        type="number"
                        step="0.01"
                        min="0"
                        value={dailyRateWeekly}
                        onChange={(e) => setDailyRateWeekly(e.target.value)}
                        placeholder="1000.00"
                        required
                        aria-label="Weekly reference amount"
                        disabled={!canSeePayRates}
                        className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                      />
                      <span className="text-sm text-muted-foreground whitespace-nowrap">per week</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="dailyRateStandardDays">
                      Standard Work Days <span className="text-destructive">*</span>
                    </Label>
                    <Select
                      value={dailyRateStandardDays}
                      onValueChange={setDailyRateStandardDays}
                      disabled={!canSeePayRates}
                    >
                      <SelectTrigger id="dailyRateStandardDays" aria-label="Standard work days per week" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="5">5 days (2 days off)</SelectItem>
                        <SelectItem value="6">6 days (1 day off)</SelectItem>
                        <SelectItem value="7">7 days (no days off)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* CRITICAL: Show the derived rate */}
                  {dailyRateWeekly && parseFloat(dailyRateWeekly) > 0 && (
                    <div className="p-3 rounded-xl border border-border/40 bg-muted/30">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[13px] font-medium text-muted-foreground">Daily Rate</span>
                        <span className="text-[15px] font-semibold text-foreground">
                          ${derivedDailyRate.toFixed(2)} / day
                        </span>
                      </div>
                      
                      {/* Examples */}
                      <div className="mt-3 space-y-1 text-xs text-muted-foreground border-t pt-2">
                        <div className="flex justify-between">
                          <span>3 days worked:</span>
                          <span className="font-medium">${(derivedDailyRate * 3).toFixed(2)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>{dailyRateStandardDays} days worked:</span>
                          <span className="font-medium">${dailyRateWeekly}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>7 days worked:</span>
                          <span className={`font-medium ${standardDays < 7 ? 'text-amber-600 dark:text-amber-400' : ''}`}>
                            ${(derivedDailyRate * 7).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Warn about 7-day scenario */}
                  {standardDays < 7 && (
                    <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs">
                      <Info className="h-3.5 w-3.5 text-amber-500 mt-0.5 flex-shrink-0" />
                      <p className="text-amber-700 dark:text-amber-400">
                        If this employee works 7 days, they'll earn <strong>${(derivedDailyRate * 7).toFixed(2)}</strong>,
                        which is more than the weekly reference amount.
                      </p>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => handleEmailChange(e.target.value)}
                    placeholder="john@example.com"
                    aria-label="Employee email"
                    disabled={!canSeePii}
                    className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="phone">Phone</Label>
                  <Input
                    id="phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="(555) 123-4567"
                    aria-label="Employee phone number"
                    disabled={!canSeePii}
                    className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                  />
                </div>
              </div>

              {/* An existing member matching the typed email offers linking
                  instead — the invite switch below would double-provision
                  the same person, so the row is skipped entirely rather than
                  showing both options. */}
              {!(isCreateMode && existingMember) && (
                <EmployeeAppAccessRow
                  // The row owns "is the invite panel expanded" locally, which
                  // is per-person state the row has no other way to reset --
                  // the dialog is reused across employees rather than
                  // remounted. Keying on the employee remounts just this row.
                  key={employee?.id ?? 'new'}
                  restaurantId={restaurantId}
                  callerRole={callerRole}
                  employee={employee}
                  email={email}
                  grantAppAccess={appAccessGrant}
                  onGrantAppAccessChange={setAppAccessGrant}
                  inviteRole={appAccessInviteRole}
                  onInviteRoleChange={setAppAccessInviteRole}
                  onSendInvite={!isCreateMode ? handleSendInvite : undefined}
                  sendingInvite={sendingInvite}
                />
              )}

              {isCreateMode && existingMember && (
                <div className="rounded-lg border border-border/40 bg-muted/30 p-3 space-y-2">
                  <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 border border-amber-500/20 p-2.5">
                    <AlertTriangle className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <p className="text-[13px] text-foreground">
                      <strong>{existingMember.fullName ?? existingMember.email}</strong> already has an
                      EasyShiftHQ account ({ROLE_METADATA[existingMember.role]?.label ?? existingMember.role}).
                    </p>
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5 pr-4">
                      <Label htmlFor="linkToExisting" className="text-[14px] font-medium text-foreground cursor-pointer">
                        Link this employee record to their account
                      </Label>
                      <p id="linkToExistingHint" className="text-[13px] text-muted-foreground">
                        They keep their current access and can also clock in. No second account is
                        created. Not them? Leave this off — the employee record is still created,
                        without linking or inviting.
                      </p>
                    </div>
                    <Switch
                      id="linkToExisting"
                      checked={linkToExisting}
                      onCheckedChange={setLinkToExisting}
                      aria-describedby="linkToExistingHint"
                      className="data-[state=checked]:bg-foreground"
                      aria-label="Link this employee record to their existing account"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="status">Status</Label>
                  <Select value={status} onValueChange={(value) => setStatus(value as EmployeeStatus)}>
                    <SelectTrigger id="status" aria-label="Employee status" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="inactive">Inactive</SelectItem>
                      <SelectItem value="terminated">Terminated</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="hireDate">Hire Date</Label>
                  <Input
                    id="hireDate"
                    type="date"
                    value={hireDate}
                    onChange={(e) => setHireDate(e.target.value)}
                    aria-label="Hire date"
                    className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="dateOfBirth">Date of Birth</Label>
                  <Input
                    id="dateOfBirth"
                    type="date"
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    aria-label="Date of birth"
                    disabled={!canSeePii}
                    className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                  />
                  {dateOfBirth && isMinor(dateOfBirth) && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-600 font-medium inline-block">
                      Minor ({computeAge(dateOfBirth)} yrs)
                    </span>
                  )}
                </div>
              </div>

              {/* Termination Date - Only show when status is inactive or terminated */}
              {(status === 'inactive' || status === 'terminated') && (
                <div className="space-y-2">
                  <Label htmlFor="terminationDate">
                    Termination Date {status === 'terminated' && <span className="text-destructive">*</span>}
                  </Label>
                  <Input
                    id="terminationDate"
                    type="date"
                    value={terminationDate}
                    onChange={(e) => setTerminationDate(e.target.value)}
                    required={status === 'terminated'}
                    aria-label="Termination date"
                    className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                  />
                  <p className="text-xs text-muted-foreground">
                    Payroll allocations will stop being generated after this date
                  </p>
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="notes">Notes</Label>
                <Textarea
                  id="notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Additional information about this employee..."
                  rows={3}
                  aria-label="Employee notes"
                  className="text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border resize-none"
                />
              </div>
            </div>

            {isCreateMode && (
              <div className="space-y-3 pt-4 border-t border-border/40">
                <Label className="text-[13px] font-semibold">Default availability</Label>
                <RadioGroup
                  value={availabilityChoice}
                  onValueChange={(v) => setAvailabilityChoice(v as 'apply_default' | 'set_later')}
                  className="space-y-2"
                >
                  <label className="flex items-start gap-2">
                    <RadioGroupItem value="apply_default" id="avail-apply-default" aria-label="Apply default template" />
                    <div className="flex-1">
                      <p className="text-[14px] text-foreground">Apply default template</p>
                      <p className="text-[12px] text-muted-foreground">
                        Mon–Sun {availabilityGrid[1]?.start_time?.slice(0, 5) ?? '09:00'}–{availabilityGrid[1]?.end_time?.slice(0, 5) ?? '17:00'}
                      </p>
                    </div>
                  </label>
                  <label className="flex items-start gap-2">
                    <RadioGroupItem value="set_later" id="avail-set-later" aria-label="Set later" />
                    <p className="text-[14px] text-foreground">Set later</p>
                  </label>
                </RadioGroup>

                {availabilityChoice === 'apply_default' && (
                  <Collapsible open={availabilityExpanded} onOpenChange={setAvailabilityExpanded}>
                    <CollapsibleTrigger asChild>
                      <Button type="button" variant="link" className="h-auto p-0 text-[13px]">
                        {availabilityExpanded ? 'Hide' : 'Edit'}
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-2">
                      <AvailabilityGrid
                        value={availabilityGrid}
                        onChange={setAvailabilityGrid}
                        idPrefix="employee-avail"
                      />
                    </CollapsibleContent>
                  </Collapsible>
                )}
              </div>
            )}
            </div>

            <DialogFooter className="px-6 py-4 border-t border-border/40 shrink-0">
              <Button
                type="button"
                variant="ghost"
                onClick={() => onOpenChange(false)}
                className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createEmployee.isPending || updateEmployee.isPending}
                className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
              >
                {(() => {
                  if (createEmployee.isPending || updateEmployee.isPending) return 'Saving...';
                  if (employee) return 'Update Employee';
                  return 'Add Employee';
                })()}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isEffectiveDateModalOpen}
        onOpenChange={(open) => {
          setIsEffectiveDateModalOpen(open);
          if (!open) {
            setPendingCompChange(null);
            setSavingCompHistory(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-[425px] p-0 gap-0 border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <DialogTitle className="text-[17px] font-semibold text-foreground">
              Apply New Compensation Rate
            </DialogTitle>
            <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
              We'll keep your historical records intact. This change only applies to shifts worked on or after the effective date.
            </DialogDescription>
          </DialogHeader>
          <div className="px-6 py-5 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="effectiveDate" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                Effective Date <span className="text-destructive">*</span>
              </Label>
              <Input
                id="effectiveDate"
                type="date"
                value={effectiveDate}
                onChange={(e) => setEffectiveDate(e.target.value)}
                required
                aria-label="Effective date for new compensation rate"
                className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
              />
            </div>
          </div>
          <DialogFooter className="px-6 py-4 border-t border-border/40">
            <Button
              variant="ghost"
              onClick={() => setIsEffectiveDateModalOpen(false)}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              onClick={handleApplyCompChange}
              disabled={savingCompHistory || updateEmployee.isPending || !effectiveDate}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              {savingCompHistory ? 'Saving...' : 'Save New Rate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* High Rate Warning Dialog */}
      <AlertDialog open={isHighRateWarningOpen} onOpenChange={setIsHighRateWarningOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-destructive" />
              Unusually High Rate
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-3">
              <p>
                <span className="font-semibold">${hourlyRate}/hr</span> is significantly higher than typical hourly rates.
              </p>
              {highRateSuggestions.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm">Did you mean one of these?</p>
                  <div className="flex flex-wrap gap-2">
                    {highRateSuggestions.map((suggestion) => (
                      <Button
                        key={suggestion.value}
                        variant="outline"
                        size="sm"
                        onClick={() => handleSelectSuggestedRate(suggestion.value)}
                      >
                        {suggestion.label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => {
              setIsHighRateWarningOpen(false);
              setPendingFormSubmit(null);
            }}>
              Edit Manually
            </AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleConfirmHighRate}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Keep ${hourlyRate}/hr
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
