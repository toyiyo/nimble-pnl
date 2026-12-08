import { describe, expect, it } from 'vitest';

import {
  defaultTipEligibleForPosition,
  isTipEligible,
  missingTipParticipants,
  resolveTipParticipants,
  type TipParticipantEmployee,
} from '@/utils/tipParticipants';

function emp(id: string, overrides: Partial<TipParticipantEmployee> = {}): TipParticipantEmployee {
  return {
    id,
    name: id,
    status: 'active',
    compensation_type: 'hourly',
    tip_eligible: true,
    ...overrides,
  };
}

describe('isTipEligible', () => {
  it('keeps active non-salary employees with tip_eligible true or null', () => {
    expect(isTipEligible(emp('a'))).toBe(true);
    expect(isTipEligible(emp('b', { tip_eligible: null }))).toBe(true);
    expect(isTipEligible(emp('c', { tip_eligible: false }))).toBe(false);
    expect(isTipEligible(emp('d', { compensation_type: 'salary' }))).toBe(false);
    expect(isTipEligible(emp('e', { status: 'inactive' }))).toBe(false);
  });
});

describe('resolveTipParticipants', () => {
  const employees = [
    emp('saved'),
    emp('new-with-hours'),
    emp('new-no-hours'),
    emp('excluded'),
    emp('owner', { tip_eligible: false }),
    emp('salaried', { compensation_type: 'salary' }),
  ];
  const hours = {
    saved: 5,
    'new-with-hours': 4,
    excluded: 3,
    owner: 8,
    salaried: 8,
  };

  it('adds every eligible employee with hours, and keeps the saved team', () => {
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: ['saved', 'new-no-hours'],
      hoursByEmployee: hours,
      excludedIds: [],
      previousSplitEmployeeIds: ['saved'],
    });

    expect(result.selectedIds).toEqual(['saved', 'new-no-hours', 'new-with-hours', 'excluded']);
    expect(result.autoAddedIds).toEqual(['new-with-hours', 'excluded']);
    expect(result.newlyAddedIds).toEqual(['new-with-hours', 'excluded']);
  });

  it('leaves out an excluded employee and owners, managers and salaried staff', () => {
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: ['saved'],
      hoursByEmployee: hours,
      excludedIds: ['excluded'],
      previousSplitEmployeeIds: ['saved'],
    });

    expect(result.selectedIds).toEqual(['saved', 'new-with-hours']);
    expect(result.selectedIds).not.toContain('owner');
    expect(result.selectedIds).not.toContain('salaried');
  });

  it('badges nobody when there is no previous split', () => {
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: [],
      hoursByEmployee: hours,
      excludedIds: [],
      previousSplitEmployeeIds: null,
    });

    expect(result.autoAddedIds.length).toBeGreaterThan(0);
    expect(result.newlyAddedIds).toEqual([]);
  });

  it('does not badge an employee who was in the previous split', () => {
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: [],
      hoursByEmployee: hours,
      excludedIds: ['excluded'],
      previousSplitEmployeeIds: ['saved', 'new-with-hours'],
    });

    expect(result.newlyAddedIds).toEqual([]);
  });

  it('badges a new worker even when the saved team holds everyone', () => {
    // An empty saved list selects every eligible employee on the page.
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: ['saved', 'new-with-hours', 'new-no-hours', 'excluded'],
      hoursByEmployee: hours,
      excludedIds: ['excluded'],
      previousSplitEmployeeIds: ['saved'],
    });

    expect(result.autoAddedIds).toEqual([]);
    expect(result.newlyAddedIds).toEqual(['new-with-hours']);
  });

  it('does not badge a saved member with no hours', () => {
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: ['new-no-hours'],
      hoursByEmployee: {},
      excludedIds: [],
      previousSplitEmployeeIds: [],
    });

    expect(result.selectedIds).toEqual(['new-no-hours']);
    expect(result.newlyAddedIds).toEqual([]);
  });

  it('drops a saved team id that is no longer eligible', () => {
    const result = resolveTipParticipants({
      employees,
      savedTeamIds: ['owner', 'saved'],
      hoursByEmployee: {},
      excludedIds: [],
      previousSplitEmployeeIds: null,
    });

    expect(result.selectedIds).toEqual(['saved']);
  });
});

describe('missingTipParticipants', () => {
  const employees = [emp('paid'), emp('zero'), emp('absent'), emp('excluded'), emp('idle'), emp('owner', { tip_eligible: false })];

  it('lists eligible employees with hours and no share, unless excluded', () => {
    const missing = missingTipParticipants({
      employees,
      hoursByEmployee: { paid: 4, zero: 3, absent: 2, excluded: 6, owner: 8 },
      shareCentsByEmployee: { paid: 1500, zero: 0 },
      excludedIds: ['excluded'],
    });

    expect(missing.map((m) => m.id)).toEqual(['zero', 'absent']);
    expect(missing[0]).toEqual({ id: 'zero', name: 'zero', hours: 3 });
  });

  it('ignores hours that round to zero', () => {
    const missing = missingTipParticipants({
      employees,
      hoursByEmployee: { idle: 0 },
      shareCentsByEmployee: {},
      excludedIds: [],
    });

    expect(missing).toEqual([]);
  });

  it('ignores hours that show as 0.0 h on the Tips page', () => {
    const missing = missingTipParticipants({
      employees,
      hoursByEmployee: { idle: 0.04, absent: 0.05 },
      shareCentsByEmployee: {},
      excludedIds: [],
    });

    expect(missing.map((m) => m.id)).toEqual(['absent']);
  });
});

describe('defaultTipEligibleForPosition', () => {
  it.each([
    ['Server', true],
    ['Bartender', true],
    ['', true],
    [null, true],
    ['Manager', false],
    ['General manager', false],
    ['Operations Manager', false],
    ['OWNER', false],
    ['Co-owner', false],
    ['Managerial trainee', true],
  ])('%s -> %s', (position, expected) => {
    expect(defaultTipEligibleForPosition(position)).toBe(expected);
  });
});
