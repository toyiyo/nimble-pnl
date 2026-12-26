import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { CopyWeekDialog } from '@/components/scheduling/ShiftPlanner/CopyWeekDialog';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn() },
}));

vi.mock('@/hooks/useSchedulePlanTemplates', () => ({
  MAX_SCHEDULE_PLAN_TEMPLATES: 10,
  useSchedulePlanTemplates: () => ({
    templates: [],
    isLoading: false,
    saveTemplate: { mutate: vi.fn(), isPending: false },
    deleteTemplate: { mutate: vi.fn(), isPending: false },
  }),
}));

// The apply flow is not under test. A button reports a pending apply, as a slow RPC does.
vi.mock('@/components/scheduling/WeekTemplates/WeekTemplateApplyFlow', () => ({
  WeekTemplateApplyFlow: ({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) => (
    <button type="button" onClick={() => onBusyChange?.(true)}>Start apply</button>
  ),
}));

function renderDialog() {
  return render(
    <CopyWeekDialog
      open
      onOpenChange={vi.fn()}
      sourceWeekStart={new Date(2099, 0, 5)}
      sourceWeekEnd={new Date(2099, 0, 11)}
      shifts={[]}
      restaurantId="r-1"
      timezone="America/Chicago"
      onConfirm={vi.fn()}
      isPending={false}
      canManageTemplates
    />,
  );
}

describe('CopyWeekDialog', () => {
  it('keeps the apply flow mounted while a template apply runs (Codex P2)', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: /Templates/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start apply' }));

    const copyTab = screen.getByRole('tab', { name: 'Copy from Week' });
    expect(copyTab).toBeDisabled();

    fireEvent.click(copyTab);
    expect(screen.getByRole('button', { name: 'Start apply' })).toBeInTheDocument();
  });

  it('allows a tab switch when no apply runs', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: /Templates/ }));
    fireEvent.click(screen.getByRole('tab', { name: 'Copy from Week' }));
    expect(screen.queryByRole('button', { name: 'Start apply' })).not.toBeInTheDocument();
  });
});
