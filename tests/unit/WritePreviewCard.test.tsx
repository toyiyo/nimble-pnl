import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WritePreviewCard } from '@/components/ai-chat/WritePreviewCard';
import { previewRows, MAX_PREVIEW_ROWS, MAX_VALUE_LENGTH } from '@/lib/aiWritePreviewRows';
import type { PendingWrite } from '@/types/ai-chat';

const write = (overrides: Partial<PendingWrite> = {}): PendingWrite => ({
  key: 'msg_a:call_p',
  callId: 'call_p',
  toolName: 'delete_time_punch',
  args: { punch_id: 'p-1', reason: 'Duplicate' },
  result: { ok: true, data: { preview: true, preview_token: 'tok', employee_name: 'Ana', punch_time: '09:00' } },
  ...overrides,
});

describe('previewRows', () => {
  it('gives the arguments, then the preview facts, with no preview or preview_token row', () => {
    expect(previewRows(write())).toEqual([
      { label: 'Punch id', value: 'p-1' },
      { label: 'Reason', value: 'Duplicate' },
      { label: 'Employee name', value: 'Ana' },
      { label: 'Punch time', value: '09:00' },
    ]);
  });

  it('gives JSON text for an object or array value', () => {
    const rows = previewRows(write({ args: { ids: ['a', 'b'] }, result: { ok: true, data: { change: { old: 1, new: 2 } } } }));
    expect(rows).toEqual([
      { label: 'Ids', value: '["a","b"]' },
      { label: 'Change', value: '{"old":1,"new":2}' },
    ]);
  });

  it('cuts a long value', () => {
    const long = 'x'.repeat(MAX_VALUE_LENGTH + 50);
    const [row] = previewRows(write({ args: { note: long }, result: { ok: true, data: {} } }));
    expect(row.value).toHaveLength(MAX_VALUE_LENGTH + 1);
    expect(row.value.endsWith('…')).toBe(true);
  });

  it.each([
    ['an empty string', '', ''],
    ['null', null, 'null'],
    ['zero', 0, '0'],
    ['a negative number', -12.5, '-12.5'],
  ])('gives the exact text for %s', (_name, value, text) => {
    expect(previewRows(write({ args: { note: value }, result: { ok: true, data: { delta: value } } }))).toEqual([
      { label: 'Note', value: text },
      { label: 'Delta', value: text },
    ]);
  });

  it('accepts a result with no data object', () => {
    expect(previewRows(write({ args: {}, result: { ok: true } }))).toEqual([]);
  });
});

describe('WritePreviewCard', () => {
  it('shows the tool title and the rows as plain text', () => {
    render(<WritePreviewCard write={write({ args: { note: '**bold** [link](http://x.test)' } })} onApprove={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByText('Delete time punch')).toBeInTheDocument();
    expect(screen.getByText('**bold** [link](http://x.test)')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Employee name')).toBeInTheDocument();
    expect(screen.getByText('Ana')).toBeInTheDocument();
  });

  it('shows at most the row limit and says how many rows it hides', () => {
    const args = Object.fromEntries(Array.from({ length: MAX_PREVIEW_ROWS + 3 }, (_, i) => [`field_${i}`, i]));
    render(<WritePreviewCard write={write({ args, result: { ok: true, data: {} } })} onApprove={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getAllByTestId('write-preview-row')).toHaveLength(MAX_PREVIEW_ROWS);
    expect(screen.getByText('3 more rows are hidden.')).toBeInTheDocument();
  });

  it('calls onApprove and onCancel with the call id', () => {
    const onApprove = vi.fn();
    const onCancel = vi.fn();
    render(<WritePreviewCard write={write()} onApprove={onApprove} onCancel={onCancel} />);

    fireEvent.click(screen.getByRole('button', { name: 'Approve Delete time punch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Delete time punch' }));

    expect(onApprove).toHaveBeenCalledWith('msg_a:call_p');
    expect(onCancel).toHaveBeenCalledWith('msg_a:call_p');
  });
});
