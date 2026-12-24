import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { SegmentAccountsPanel, SegmentItemsPanel } from '@/components/ledger-segments/SegmentSourcePanels';

const mutate = vi.hoisted(() => vi.fn());
const account = {
  id: 'a1', account_code: '6903', account_name: 'Test Rent', is_active: true,
  default_segment_id: null, shared_segment_id: null, report_section: 'controllable',
};
vi.mock('@/hooks/useLedgerSegments', () => ({
  useSegmentAccounts: () => ({ data: [account], isLoading: false, error: null }),
  useSetAccountSegment: () => ({ mutate }),
  useSegmentCandidates: () => ({ data: [], isLoading: false, error: null }),
  useSetItemSegment: () => ({ mutate }),
  useSegmentRules: () => ({ data: [], isLoading: false, error: null }),
  useSetRuleSegment: () => ({ mutate }),
}));

function pick(control: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: control }), { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('option', { name: option }));
}

describe('the account settings', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
  });
  beforeEach(() => mutate.mockClear());

  it('sets the statement section of an account', () => {
    render(<SegmentAccountsPanel restaurantId="r1" segments={[]} />);
    expect(screen.getByRole('combobox', { name: 'Statement section of Test Rent' })).toHaveTextContent('Controllable expenses');
    pick('Statement section of Test Rent', 'Other income and expenses');
    expect(mutate).toHaveBeenCalledWith({ id: 'a1', report_section: 'other' });
  });

  it('Automatic stores an empty value', () => {
    render(<SegmentAccountsPanel restaurantId="r1" segments={[]} />);
    pick('Statement section of Test Rent', 'Automatic (from the account type)');
    expect(mutate).toHaveBeenCalledWith({ id: 'a1', report_section: null });
  });

  it('tells the owner how to apply a register change to past days', () => {
    render(<SegmentItemsPanel restaurantId="r1" segments={[]} />);
    expect(screen.getByText(/last 31 days/)).toBeInTheDocument();
  });
});
