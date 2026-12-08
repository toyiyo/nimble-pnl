import { describe, expect, it } from 'vitest';

import {
  eligibleSignature,
  exclusionsSaveBlock,
  exclusionsToSend,
  exclusionsToStore,
  hoursSignature,
  isTipGridEmployee,
  leftOutWithReason,
  reasonedExclusionIds,
  tipBannerEmployeeIds,
} from '@/utils/tipExclusions';

describe('reasonedExclusionIds', () => {
  it('returns only the people with a reason that is not blank', () => {
    expect(reasonedExclusionIds({ a: 'trainee', b: '', c: '   ' })).toEqual(['a']);
  });
});

describe('exclusionsToStore', () => {
  it('keeps a reason for a person with no hours now', () => {
    // A resumed split can show 0 hours for a person that was left out before.
    expect(exclusionsToStore({ zeroHours: 'not tipped' })).toEqual([
      { employee_id: 'zeroHours', reason: 'not tipped' },
    ]);
  });

  it('skips blank reasons and trims the stored reason', () => {
    expect(exclusionsToStore({ a: '  trainee ', b: '' })).toEqual([{ employee_id: 'a', reason: 'trainee' }]);
  });
});

describe('exclusionsToSend', () => {
  it('sends nothing when there is no reason and no stored row', () => {
    // The save then does not touch tip_split_exclusions at all.
    expect(exclusionsToSend({ a: '' }, 0, true)).toBeUndefined();
  });

  it('sends an empty list when stored rows must be deleted', () => {
    expect(exclusionsToSend({}, 2, false)).toEqual([]);
  });

  it('sends the reasons when there are some', () => {
    expect(exclusionsToSend({ a: 'trainee' }, 0, false)).toEqual([{ employee_id: 'a', reason: 'trainee' }]);
  });

  it('sends an empty list when the stored rows are unknown and the user changed them', () => {
    // Right after the first save, the page has no split id, but the save
    // updates the split of that date. A "Put back" must delete its stored row.
    expect(exclusionsToSend({ a: '' }, null, true)).toEqual([]);
  });

  it('sends nothing when the stored rows are unknown and the user changed none', () => {
    // Another editor can create the split of that date with exclusions.
    // The page did not load that split, so the save must keep its rows.
    expect(exclusionsToSend({}, null, false)).toBeUndefined();
  });

  it('sends the reasons when the stored rows are unknown and the user left someone out', () => {
    expect(exclusionsToSend({ a: 'trainee' }, null, true)).toEqual([{ employee_id: 'a', reason: 'trainee' }]);
  });
});

describe('leftOutWithReason', () => {
  it('lists people with a reason in employee order', () => {
    const employees = [
      { id: 'b', name: 'Bea' },
      { id: 'a', name: 'Al' },
      { id: 'c', name: 'Cy' },
    ];
    expect(leftOutWithReason({ a: ' trainee ', c: '', b: 'not tipped' }, employees)).toEqual([
      { id: 'b', name: 'Bea', reason: 'not tipped' },
      { id: 'a', name: 'Al', reason: 'trainee' },
    ]);
  });
});

describe('isTipGridEmployee', () => {
  const ctx = {
    selectedIds: new Set(['in']),
    savedTeamIds: new Set(['team']),
    excluded: { out: '' },
    hoursByEmployee: { worked: 4, tiny: 0.01 },
  };

  it('keeps a team member with 0 hours after an uncheck', () => {
    expect(isTipGridEmployee('team', ctx)).toBe(true);
  });

  it('keeps people in the split, people left out, and people with hours', () => {
    expect(['in', 'out', 'worked'].map((id) => isTipGridEmployee(id, ctx))).toEqual([true, true, true]);
  });

  it('skips a person with hours below the threshold and no other link', () => {
    expect(isTipGridEmployee('tiny', ctx)).toBe(false);
    expect(isTipGridEmployee('nobody', ctx)).toBe(false);
  });
});

describe('tipBannerEmployeeIds', () => {
  const resolved = { autoAddedIds: ['a', 'b'], newlyAddedIds: ['b'] };

  it('names the newly added people when the previous split loaded', () => {
    expect(tipBannerEmployeeIds(resolved, false)).toEqual(['b']);
  });

  it('names everyone the system added when the previous split did not load', () => {
    expect(tipBannerEmployeeIds({ ...resolved, newlyAddedIds: [] }, true)).toEqual(['a', 'b']);
  });
});

describe('hoursSignature', () => {
  it('does not change with key order or zero entries', () => {
    expect(hoursSignature({ b: 2, a: 1, c: 0 })).toBe(hoursSignature({ a: 1, b: 2 }));
  });

  it('changes when an hour value changes', () => {
    expect(hoursSignature({ a: 1 })).not.toBe(hoursSignature({ a: 1.5 }));
  });
});

describe('exclusionsSaveBlock', () => {
  const clear = { exclusionsError: null, exclusionsPending: false, splitLookupError: null, splitLookupPending: false };

  it('blocks on a read error first, then while the seed waits', () => {
    expect(exclusionsSaveBlock({ ...clear, exclusionsError: new Error('x'), exclusionsPending: true })).toBe('error');
    expect(exclusionsSaveBlock({ ...clear, exclusionsPending: true })).toBe('pending');
    expect(exclusionsSaveBlock(clear)).toBeNull();
  });

  it('blocks while the split of today loads, because its id selects the stored reasons', () => {
    expect(exclusionsSaveBlock({ ...clear, splitLookupPending: true })).toBe('pending');
  });

  it('blocks on an error in the read of the split of today', () => {
    expect(exclusionsSaveBlock({ ...clear, splitLookupError: new Error('x'), splitLookupPending: true })).toBe('error');
  });
});

describe('eligibleSignature', () => {
  it('does not depend on the order of the people', () => {
    expect(eligibleSignature([{ id: 'b' }, { id: 'a' }])).toBe(eligibleSignature([{ id: 'a' }, { id: 'b' }]));
  });

  it('changes when a person stops being eligible', () => {
    expect(eligibleSignature([{ id: 'a' }, { id: 'b' }])).not.toBe(eligibleSignature([{ id: 'a' }]));
  });
});
