import { useState } from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { Settings2 } from 'lucide-react';

import { SEGMENT_KIND_LABELS, segmentKind, type LedgerSegment } from '@/hooks/useLedgerSegments';

import { ExportLayoutPanel } from './ExportLayoutPanel';
import { SegmentListPanel } from './SegmentListPanel';
import { SegmentRetagPanel } from './SegmentRetagPanel';
import { SegmentAccountsPanel, SegmentItemsPanel, SegmentRulesPanel } from './SegmentSourcePanels';

interface SegmentSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  segments: readonly LedgerSegment[];
  start: string;
  end: string;
}

export function SegmentSettingsDialog({ open, onOpenChange, restaurantId, segments, start, end }: SegmentSettingsDialogProps) {
  const [tab, setTab] = useState('names');
  const names = SEGMENT_KIND_LABELS[segmentKind(segments)];
  const tabs = [
    { value: 'names', label: names.many, content: <SegmentListPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'items', label: 'Register items', content: <SegmentItemsPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'accounts', label: 'Accounts', content: <SegmentAccountsPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'rules', label: 'Rules', content: <SegmentRulesPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'past', label: 'Past entries', content: <SegmentRetagPanel restaurantId={restaurantId} start={start} end={end} /> },
    { value: 'layout', label: 'Export layout', content: <ExportLayoutPanel restaurantId={restaurantId} segments={segments} /> },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[80vh] max-w-2xl flex-col gap-0 border-border/40 p-0">
        <DialogHeader className="px-6 pt-6 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted/50">
              <Settings2 className="h-5 w-5 text-foreground" />
            </div>
            <div className="text-left">
              <DialogTitle className="text-[17px] font-semibold text-foreground">{names.one} settings</DialogTitle>
              <DialogDescription className="mt-0.5 text-[13px] text-muted-foreground">
                The order is: your choice on a transaction, a rule, a register item, the account default, Shared.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="h-auto w-full shrink-0 justify-start overflow-x-auto rounded-none border-b border-border/40 bg-transparent px-6 py-0">
            {tabs.map(({ value, label }) => (
              <TabsTrigger
                key={value} value={value}
                className="mr-6 shrink-0 rounded-none border-b-2 border-transparent px-0 py-3 text-[14px] font-medium text-muted-foreground data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabs.map(({ value, content }) => (
            <TabsContent key={value} value={value} className="mt-0 min-h-0 flex-1 overflow-y-auto px-6 py-5">{content}</TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
