import { describe, expect, it } from 'vitest';

import { autoAddedBannerText } from '@/utils/tipParticipantText';

describe('autoAddedBannerText', () => {
  it('matches the approved banner copy for two people', () => {
    expect(autoAddedBannerText(['Alfredo Dominguez', 'Susannah Norris'])).toBe(
      '2 people worked this period and were added to tips: Alfredo Dominguez, Susannah Norris. Review before saving.',
    );
  });

  it('uses the singular for one person', () => {
    expect(autoAddedBannerText(['Alfredo Dominguez'])).toBe(
      '1 person worked this period and was added to tips: Alfredo Dominguez. Review before saving.',
    );
  });
});
