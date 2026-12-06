import { describe, expect, it } from 'vitest';

import { exclusionsToStore, reasonedExclusionIds } from '@/utils/tipExclusions';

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
