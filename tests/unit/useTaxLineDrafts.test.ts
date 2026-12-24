import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useTaxLineDrafts } from '@/hooks/useTaxLineDrafts';

const EMPTY = { tax_line: '', tax_form: '', note: '' };

describe('useTaxLineDrafts', () => {
  it('saves a changed draft one time and then forgets it', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useTaxLineDrafts(save));
    act(() => result.current.change('a', EMPTY, { tax_line: 'Line 26' }));
    await act(() => result.current.saveAll());
    expect(save).toHaveBeenCalledExactlyOnceWith('a', { ...EMPTY, tax_line: 'Line 26' }, EMPTY);
    expect(result.current.drafts).toEqual({});
    expect(result.current.status.a).toBe('saved');
  });

  it('sends no request when the value is the same', async () => {
    const save = vi.fn();
    const { result } = renderHook(() => useTaxLineDrafts(save));
    act(() => result.current.change('a', { ...EMPTY, tax_line: 'Line 1' }, { tax_line: 'Line 1 ' }));
    await act(() => result.current.saveDraft('a'));
    expect(save).not.toHaveBeenCalled();
    expect(result.current.drafts).toEqual({});
  });

  it('keeps the text after an error, and a second save works', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const { result } = renderHook(() => useTaxLineDrafts(save));
    act(() => result.current.change('a', EMPTY, { tax_line: 'Line 2' }));
    await act(() => result.current.saveDraft('a'));
    expect(result.current.status.a).toBe('error');
    expect(result.current.drafts.a.tax_line).toBe('Line 2');
    await act(() => result.current.saveDraft('a'));
    expect(result.current.status.a).toBe('saved');
  });

  it('saves the text that the user typed during a save', async () => {
    let release = () => {};
    const save = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; })).mockResolvedValue(undefined);
    const { result } = renderHook(() => useTaxLineDrafts(save));
    act(() => result.current.change('a', EMPTY, { tax_line: 'Line 2' }));
    let first: Promise<void>;
    await act(async () => { first = result.current.saveDraft('a'); });
    act(() => result.current.change('a', EMPTY, { tax_line: 'Line 25' }));
    await act(async () => { const second = result.current.saveDraft('a'); release(); await first; await second; });
    expect(save.mock.calls.map(([, values]) => values.tax_line)).toEqual(['Line 2', 'Line 25']);
    expect(result.current.drafts).toEqual({});
  });

  it('does not delete the form and the note when the user clears the line', async () => {
    const save = vi.fn();
    const old = { tax_line: 'Line 26', tax_form: 'Form 1120-S', note: 'Ask the owner' };
    const { result } = renderHook(() => useTaxLineDrafts(save));
    act(() => result.current.change('a', old, { tax_line: '' }));
    await act(() => result.current.saveDraft('a'));
    expect(save).not.toHaveBeenCalled();
    expect(result.current.drafts.a).toEqual({ ...old, tax_line: '' });
  });

  it('keeps a form with no line in the draft and sends nothing', async () => {
    const save = vi.fn();
    const { result } = renderHook(() => useTaxLineDrafts(save));
    act(() => result.current.change('a', EMPTY, { tax_form: 'Form 1120-S' }));
    await act(() => result.current.saveAll());
    expect(save).not.toHaveBeenCalled();
    expect(result.current.drafts.a.tax_form).toBe('Form 1120-S');
  });
});
