import { describe, it, expect } from 'vitest';

import {
  firstStep, kindWords, pastPeriods, registerItemTitle, sharedLabel, stepBeside, tabName, visibleSteps,
} from '@/lib/accounting/segmentSetup';

const location = [{ kind: 'location' as const }];

describe('the words of the kind', () => {
  it('the tab and the lists follow the kind', () => {
    expect(tabName([{ kind: 'brand' }])).toBe('By brand');
    expect(tabName(location)).toBe('By location');
    expect(kindWords([{ kind: 'department' }])).toEqual({ one: 'department', many: 'departments' });
    expect(sharedLabel(location)).toBe('Shared by all locations');
  });
});

describe('the steps', () => {
  it('the bank step shows only with two or more accounts', () => {
    expect(visibleSteps(0)).toEqual(['names', 'registers', 'costs', 'check']);
    expect(visibleSteps(1)).not.toContain('banks');
    expect(visibleSteps(undefined)).toContain('banks');
    expect(visibleSteps(2)).toEqual(['names', 'registers', 'banks', 'costs', 'check']);
  });

  it('the guide opens at the first screen, at the names, or where the owner stopped', () => {
    expect(firstStep(null, 0)).toBeNull();
    expect(firstStep('costs', 0)).toBeNull();
    expect(firstStep('costs', 1)).toBe('names');
    expect(firstStep('costs', 2)).toBe('costs');
    expect(firstStep('costs', 2, 1)).toBe('names');
    expect(firstStep(null, 2)).toBe('registers');
    expect(firstStep('an old step', 2)).toBe('registers');
  });

  it('the next step skips a step that does not show', () => {
    const steps = visibleSteps(1);
    expect(stepBeside(steps, 'registers', 1)).toBe('costs');
    expect(stepBeside(steps, 'names', -1)).toBeNull();
    expect(stepBeside(steps, 'check', 1)).toBeNull();
  });
});

describe('the name of a register row', () => {
  const guid = '{"guid":"00000000-0000-4000-8000-000000000001","entityType":"MenuGroup"}';

  it('a category with no name shows its items, not the code', () => {
    const row = registerItemTitle({ match_type: 'category', label: guid, pos_category: null, example_items: ['Ramen', 'Gyoza'] });
    expect(row.title).toBe('Items such as Ramen and Gyoza');
    expect(JSON.stringify(row)).not.toContain('guid');
  });

  it('a category with a name shows the name and its items', () => {
    expect(registerItemTitle({ match_type: 'category', label: 'Bowls', pos_category: null, example_items: ['Ramen'] }))
      .toEqual({ title: 'Bowls', detail: 'Category. Items such as Ramen' });
  });

  it('an item in a category with no name does not show the code', () => {
    expect(registerItemTitle({ match_type: 'item', label: 'Ramen', pos_category: guid, example_items: null })).toEqual({ title: 'Ramen', detail: 'Item' });
    expect(registerItemTitle({ match_type: 'item', label: 'Ramen', pos_category: 'Bowls', example_items: null }).detail).toBe('Item in Bowls');
  });
});

it('the periods start on the first day of a month, also over a new year', () => {
  expect(pastPeriods('2027-02-14').map((period) => period.start)).toEqual(['2027-02-01', '2026-12-01', '2027-01-01', '2026-03-01']);
});
