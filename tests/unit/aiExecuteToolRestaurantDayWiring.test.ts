import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Source-contract guards for wiring executeGetScheduleOverview and
 * executeGetTimePunches to the restaurant-day helpers.
 *
 * The edge entry file uses Deno https imports, so Vitest cannot import it.
 * These tests read the source, the same pattern as
 * ai-restaurant-today-wiring.test.ts and aiLaborEmployeeReads.test.ts.
 */

const root = resolve(__dirname, '../..');
const source = readFileSync(resolve(root, 'supabase/functions/ai-execute-tool/index.ts'), 'utf8');

/** The body of `async function <name>(` up to the next top-level function. */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`async function ${name}(`);
  if (start === -1) throw new Error(`function ${name} not found`);
  const next = src.slice(start + 1).search(/\n(?:async )?function |\nserve\(|\nDeno\.serve\(/);
  return next === -1 ? src.slice(start) : src.slice(start, start + 1 + next);
}

describe('ai-execute-tool imports the restaurant-day helpers', () => {
  it('imports restaurantDayBounds from _shared/restaurantDate.ts', () => {
    expect(source).toMatch(/restaurantDayBounds/);
  });

  it('imports scheduleOverviewDays and groupShiftsByRestaurantDay from _shared/scheduleOverview.ts', () => {
    expect(source).toMatch(/from '\.\.\/_shared\/scheduleOverview\.ts'/);
    expect(source).toMatch(/scheduleOverviewDays/);
    expect(source).toMatch(/groupShiftsByRestaurantDay/);
  });

  it('imports buildTimePunchShifts from _shared/timePunchShifts.ts', () => {
    expect(source).toMatch(/from '\.\.\/_shared\/timePunchShifts\.ts'/);
    expect(source).toMatch(/buildTimePunchShifts/);
  });
});

describe('the dispatcher passes restaurantTimeZone and restaurantNow', () => {
  it('passes both to executeGetScheduleOverview', () => {
    expect(source).toMatch(
      /executeGetScheduleOverview\(args, restaurant_id, supabase, restaurantTimeZone, restaurantNow\)/
    );
  });

  it('passes both to executeGetTimePunches', () => {
    expect(source).toMatch(
      /executeGetTimePunches\(args, restaurant_id, supabase, userRestaurant\.role, restaurantTimeZone, restaurantNow\)/
    );
  });
});

describe('executeGetScheduleOverview', () => {
  const body = functionBody(source, 'executeGetScheduleOverview');

  it('takes restaurantTimeZone and restaurantNow', () => {
    expect(body).toMatch(/restaurantTimeZone: string/);
    expect(body).toMatch(/restaurantNow: Date/);
  });

  it('gets the days from scheduleOverviewDays with restaurantNow', () => {
    expect(body).toMatch(/scheduleOverviewDays\([^)]*restaurantNow\s*\)/);
  });

  it('gets the instants from restaurantDayBounds', () => {
    expect(body).toMatch(/restaurantDayBounds\(/);
  });

  it('queries start_time with the instant ISO strings', () => {
    expect(body).toMatch(/\.gte\('start_time', \w+\.start\.toISOString\(\)\)/);
    expect(body).toMatch(/\.lte\('start_time', \w+\.end\.toISOString\(\)\)/);
  });

  it('gives the cost engine scheduledCostInputs, not the instant bounds', () => {
    expect(body).toMatch(/scheduledCostInputs\(/);
    expect(body).not.toMatch(/calculateScheduledLaborCost\([^)]*bounds\./);
  });

  it('groups with groupShiftsByRestaurantDay', () => {
    expect(body).toMatch(/groupShiftsByRestaurantDay\(/);
  });

  it('does not group with a raw toLocalYMD(new Date(shift.start_time)) call', () => {
    expect(body).not.toMatch(/toLocalYMD\(new Date\(shift\.start_time\)\)/);
  });
});

describe('executeGetTimePunches', () => {
  const body = functionBody(source, 'executeGetTimePunches');

  it('takes restaurantTimeZone and restaurantNow', () => {
    expect(body).toMatch(/restaurantTimeZone: string/);
    expect(body).toMatch(/restaurantNow: Date/);
  });

  it('gets the days from calculateDateRange with restaurantNow', () => {
    expect(body).toMatch(/calculateDateRange\([^)]*restaurantNow\)/);
  });

  it('gets the instants from restaurantDayBounds and passes them to fetchLaborData', () => {
    expect(body).toMatch(/restaurantDayBounds\(/);
    expect(body).toMatch(/fetchLaborData\(/);
  });

  it('builds the rows with buildTimePunchShifts', () => {
    expect(body).toMatch(/buildTimePunchShifts\(/);
  });
});

describe('executeGetScheduleOverview keeps its result below the connector limit', () => {
  const body = functionBody(source, 'executeGetScheduleOverview');

  it('cuts the data with fitOverviewToLimit and OVERVIEW_TEXT_LIMIT', () => {
    expect(body).toMatch(/fitOverviewToLimit\(\s*overview,\s*OVERVIEW_TEXT_LIMIT\s*\)/);
  });

  it('does not call compactConflictsToFit directly', () => {
    expect(body).not.toMatch(/compactConflictsToFit\(/);
  });
});

describe('executeGetAiInsights gets the restaurant time zone', () => {
  // It calls executeGetKpis with restaurantTimeZone. Without the parameter,
  // the name is not defined and every get_ai_insights call fails.
  it('declares restaurantTimeZone as a parameter', () => {
    const header = functionBody(source, 'executeGetAiInsights').split('{')[0];
    expect(header).toMatch(/restaurantTimeZone: string/);
  });

  it('gets the time zone from the dispatcher', () => {
    expect(source).toMatch(
      /executeGetAiInsights\(args, restaurant_id, supabase, restaurantNow, restaurantTimeZone\)/,
    );
  });
});

describe('the labor tools use the shared restaurant labor window', () => {
  it('imports restaurantLaborWindow from _shared/labor/restaurantLaborWindow.ts', () => {
    expect(source).toMatch(
      /import \{ restaurantLaborWindow \} from "\.\.\/_shared\/labor\/restaurantLaborWindow\.ts"/,
    );
    expect(source).not.toMatch(/function restaurantLaborWindow\(/);
  });

  it.each(['executeGetKpis', 'executeGetLaborCosts', 'executeGetPayrollSummary'])(
    '%s builds the window from the restaurant time zone and uses it for the punches and the days',
    (name) => {
      const body = functionBody(source, name);
      expect(body).toMatch(/restaurantLaborWindow\(startDateStr, endDateStr, restaurantTimeZone\)/);
      expect(body).toMatch(/laborWindow\.fetchStart/);
      expect(body).toMatch(/laborWindow\.fetchEnd/);
      expect(body).toMatch(/laborWindow\.dayStart,\s*laborWindow\.dayEnd/);
    },
  );

  it('executeGetLaborCosts counts the hours inside the restaurant days only', () => {
    expect(functionBody(source, 'executeGetLaborCosts')).toMatch(
      /calculateHoursPerEmployee\([^)]*laborWindow\.windowStart,\s*laborWindow\.windowEnd,\s*restaurantTimeZone,?\s*\)/,
    );
  });
});

describe('executeGetTipSummary', () => {
  const body = functionBody(source, 'executeGetTipSummary');

  it('checks the tip pool gaps fail-soft, in the restaurant time zone', () => {
    expect(body).toMatch(/fetchTipPoolGapsOrNull\(supabase, \{/);
    expect(body).toMatch(/timeZone: restaurantTimeZone/);
    expect(body).not.toMatch(/await fetchTipPoolGaps\(/);
  });

  it('reports the gap-check error next to a null list', () => {
    expect(body).toMatch(/eligible_with_hours_not_in_pool: eligibleWithHoursNotInPool/);
    expect(body).toMatch(/eligible_with_hours_not_in_pool_error: gapCheck\.error/);
  });

  it('reports the skip note of a long range next to a null list', () => {
    expect(body).toMatch(/eligible_with_hours_not_in_pool_note: gapCheck\.note/);
  });
});

describe('the labor tools read every page of punches', () => {
  // One PostgREST request stops at max_rows (1000) with no error. A month of
  // punches is more than that, so each read must page with fetchPunchPages.
  it('imports fetchPunchPages from _shared/labor/fetchPunchPages.ts', () => {
    expect(source).toMatch(/import \{ fetchPunchPages \} from "\.\.\/_shared\/labor\/fetchPunchPages\.ts"/);
  });

  it.each(['executeGetKpis', 'fetchLaborData', 'executeGetPayrollSummary'])(
    '%s reads the punches with fetchPunchPages, not one request',
    (name) => {
      const body = functionBody(source, name);
      expect(body).toMatch(/fetchPunchPages\(/);
      expect(body).not.toMatch(/from\('time_punches'\)/);
    },
  );
});
