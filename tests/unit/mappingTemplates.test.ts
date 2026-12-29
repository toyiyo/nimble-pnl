import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockFrom, mockUpsert } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockUpsert: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: mockFrom },
}));

import { saveMappingTemplate } from '@/utils/mappingTemplates';
import type { ColumnMapping } from '@/components/ColumnMappingDialog';

const MAPPINGS: ColumnMapping[] = [
  { csvColumn: 'Item', targetField: 'itemName', confidence: 'high' },
  { csvColumn: 'Tip', targetField: 'adjustment', confidence: 'medium', isAdjustment: true, adjustmentType: 'tip' },
];

describe('saveMappingTemplate', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-10T15:30:00.000Z'));
    mockFrom.mockReset();
    mockUpsert.mockReset();
    mockFrom.mockReturnValue({ upsert: mockUpsert });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('upserts the column mappings with the restaurant and template name', async () => {
    mockUpsert.mockResolvedValue({ error: null });

    const result = await saveMappingTemplate('rest-1', 'Square export', ['Item', 'Tip'], MAPPINGS);

    expect(result).toEqual({ success: true });
    expect(mockFrom).toHaveBeenCalledWith('csv_mapping_templates');
    expect(mockUpsert).toHaveBeenCalledWith(
      {
        restaurant_id: 'rest-1',
        template_name: 'Square export',
        csv_headers: ['Item', 'Tip'],
        column_mappings: MAPPINGS,
        updated_at: '2026-03-10T15:30:00.000Z',
      },
      { onConflict: 'restaurant_id,template_name' },
    );
  });

  it('returns the database error message when the upsert fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockUpsert.mockResolvedValue({ error: { message: 'duplicate key' } });

    const result = await saveMappingTemplate('rest-1', 'Square export', ['Item'], MAPPINGS);

    expect(result).toEqual({ success: false, error: 'duplicate key' });
  });
});
