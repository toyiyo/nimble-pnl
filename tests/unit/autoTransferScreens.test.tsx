import React, { type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoTransferSetting } from '@/components/banking/AutoTransferSetting';
import { MemoizedTransactionRow, type MemoizedTransactionRowProps } from '@/components/banking/MemoizedTransactionRow';
import { ProposalPanel } from '@/components/banking/ProposalPanel';
import type { BankTransaction } from '@/hooks/useBankTransactions';
import { isAutoTransfer, postedLabel } from '@/lib/bankProposals';
import type { BankProposal } from '@/types/bankProposals';

// The label "Recorded automatically" with Undo, and the switch in Banks, Rules. Invented data.

const rpc = vi.hoisted(() => vi.fn());
const permissions = vi.hoisted(() => ({ canRead: true }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => permissions.canRead }) }));
vi.mock('@/hooks/useBankTransactions', () => ({ useSimilarTransactions: () => ({ data: [], isLoading: false, isError: false }) }));
vi.mock('@/hooks/useDateFormat', () => ({ useDateFormat: () => ({ formatTransactionDate: () => '' }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const proposal = (o: Partial<BankProposal> = {}): BankProposal => ({
  id: 'p1', source: 'transfer', action: 'transfer', status: 'posted', account_id: null, candidate_kind: 'auto_transfer', split_lines: null,
  confidence: 'high', agree_count: 0, total_count: 0, reason: 'Both bank texts name a transfer.', similar_ids: [], ...o,
});
const line = (o: Partial<BankTransaction> = {}) => ({
  id: 't1', description: 'Online transfer 01', amount: -100, is_transfer: true, is_categorized: true, is_split: false, is_reconciled: false,
  proposals: [proposal()], ...o,
}) as BankTransaction;

let client: QueryClient;
const wrap = (ui: ReactNode) => <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
const show = (ui: ReactNode) => render(wrap(ui));

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  permissions.canRead = true;
  vi.clearAllMocks();
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
});

describe('the label of a posting', () => {
  it('is only for a transfer that the job recorded', () => {
    expect(isAutoTransfer(proposal())).toBe(true);
    expect(isAutoTransfer(proposal({ candidate_kind: null }))).toBe(false);
    expect(isAutoTransfer(proposal({ status: 'pending' }))).toBe(false);
    expect(isAutoTransfer(null)).toBe(false);
  });

  it('is not "AI" or "Rule" for that transfer', () => {
    expect(postedLabel(proposal())).toBeNull();
    expect(postedLabel(proposal({ candidate_kind: null }))).toBe('AI');
  });
});

describe('the panel on a card and in the detail sheet', () => {
  it('undoes the transfer, then closes', async () => {
    const onDone = vi.fn();
    show(<ProposalPanel transaction={line()} accounts={[]} onDone={onDone} />);
    expect(screen.getByRole('region', { name: 'Recorded automatically' })).toBeInTheDocument();
    expect(screen.queryByText(/confidence|past choices|AI suggestion/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo the automatic transfer: Online transfer 01' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledExactlyOnceWith('undo_bank_transfer', { p_transaction_id: 't1', p_reason: 'Undo by the user' });
  });

  it('sends one undo for a double click', async () => {
    rpc.mockReturnValue(new Promise(() => {}));
    show(<ProposalPanel transaction={line()} accounts={[]} />);
    const button = screen.getByRole('button', { name: /undo the automatic/i });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('keeps the label and gives no undo for a reconciled line', () => {
    show(<ProposalPanel transaction={line({ is_reconciled: true })} accounts={[]} />);
    expect(screen.getByText('Recorded automatically')).toBeInTheDocument();
    expect(screen.getByText(/reconciled, so you cannot undo/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the row of the list', () => {
  const noop = () => {};
  const row = (o: Partial<MemoizedTransactionRowProps> = {}, isAuto = true) => (
    <MemoizedTransactionRow
      transaction={line()} status="categorized" isSelectionMode={false} isSelected={false}
      displayValues={{ isNegative: true, formattedAmount: '$100.00', formattedDate: 'Mar 05, 2026', hasSuggestion: false, isAutoTransfer: isAuto }}
      onSelectionToggle={noop} onQuickAccept={noop} onUndo={noop} onOpenDetail={noop} onOpenSplit={noop} onOpenDelete={noop}
      onCreateRule={noop} onConfirmMatch={noop} onRecordTransfer={noop} onUndoTransfer={noop} onExclude={noop} onUndoExclude={noop} {...o}
    />
  );
  const undoButton = () => screen.queryByRole('button', { name: 'Undo the automatic transfer: Online transfer 01' });

  it('shows the label with Undo', () => {
    const onUndoTransfer = vi.fn();
    show(row({ onUndoTransfer }));
    expect(screen.getByText('Recorded automatically')).toBeInTheDocument();
    fireEvent.click(undoButton()!);
    expect(onUndoTransfer).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it('turns Undo off while an undo runs', () => {
    const { rerender } = show(row());
    expect(undoButton()).toBeEnabled();
    rerender(wrap(row({ isUndoingTransfer: true })));
    expect(undoButton()).toBeDisabled();
  });

  it.each([
    ['a reconciled line', { transaction: line({ is_reconciled: true }) }],
    ['the selection mode', { isSelectionMode: true }],
  ])('shows the label with no Undo for %s', (_name, props) => {
    show(row(props));
    expect(screen.getByText('Recorded automatically')).toBeInTheDocument();
    expect(undoButton()).toBeNull();
  });

  it('shows no label for a transfer that a person recorded', () => {
    show(row({}, false));
    expect(screen.queryByText('Recorded automatically')).toBeNull();
  });
});

describe('the switch "Record clear transfers automatically"', () => {
  const setting = (is_enabled: boolean, is_released = true) => ({ data: { is_released, is_enabled }, error: null });
  const theSwitch = () => screen.findByRole('switch', { name: 'Record clear transfers automatically' });

  it('stops the job', async () => {
    let isEnabled = true;
    rpc.mockImplementation(async (name: string, args: { p_enabled: boolean }) => {
      if (name === 'set_auto_transfer_setting') isEnabled = args.p_enabled;
      return setting(isEnabled);
    });
    show(<AutoTransferSetting restaurantId="r1" canEdit />);
    const control = await theSwitch();
    expect(control).toBeChecked();
    expect(control).toHaveAccessibleDescription(/Turn this off to record each transfer yourself/);
    fireEvent.click(control);
    await waitFor(() => expect(control).not.toBeChecked());
    expect(rpc).toHaveBeenCalledWith('set_auto_transfer_setting', { p_restaurant_id: 'r1', p_enabled: false });
    expect(toast.success).toHaveBeenCalledWith('The app stopped. You record each transfer.');
  });

  it('keeps the saved value until the server answers, and after a refused save', async () => {
    let refuse = (_: unknown) => {};
    rpc.mockImplementation((name: string) =>
      name === 'set_auto_transfer_setting' ? new Promise((resolve) => { refuse = resolve; }) : Promise.resolve(setting(true)));
    show(<AutoTransferSetting restaurantId="r1" canEdit />);
    const control = await theSwitch();
    fireEvent.click(control);
    await waitFor(() => expect(control).toBeDisabled());
    expect(control).toBeChecked();
    refuse({ data: null, error: new Error('no') });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The setting did not change', { description: 'no' }));
    await waitFor(() => expect(control).toBeEnabled());
    expect(control).toBeChecked();
  });

  it('puts a late answer in the cache of its own restaurant', async () => {
    let answer = (_: unknown) => {};
    rpc.mockImplementation((name: string) =>
      name === 'set_auto_transfer_setting' ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(setting(true)));
    const { rerender } = show(<AutoTransferSetting key="r1" restaurantId="r1" canEdit />);
    fireEvent.click(await theSwitch());
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('set_auto_transfer_setting', { p_restaurant_id: 'r1', p_enabled: false }));
    rerender(wrap(<AutoTransferSetting key="r2" restaurantId="r2" canEdit />));
    expect(await theSwitch()).toBeEnabled();
    answer(setting(false));
    await waitFor(() => expect(client.getQueryData(['auto-transfer-setting', 'r1'])).toEqual({ is_released: true, is_enabled: false }));
    expect(await theSwitch()).toBeChecked();
  });

  it('is read-only for a role that cannot change rules', async () => {
    rpc.mockResolvedValue(setting(true));
    show(<AutoTransferSetting restaurantId="r1" canEdit={false} />);
    expect(await theSwitch()).toBeDisabled();
  });

  it('sends no request for a role that cannot read it', () => {
    permissions.canRead = false;
    const { container } = show(<AutoTransferSetting restaurantId="r1" canEdit />);
    expect(container).toBeEmptyDOMElement();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not show before the release', async () => {
    rpc.mockResolvedValue(setting(true, false));
    const { container } = show(<AutoTransferSetting restaurantId="r1" canEdit />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('shows an error with "Try again"', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error('no') }).mockResolvedValue(setting(true));
    show(<AutoTransferSetting restaurantId="r1" canEdit />);
    expect(await screen.findByRole('alert')).toHaveTextContent('did not load');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await theSwitch()).toBeChecked();
  });
});
