import { useState } from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { Settings2 } from 'lucide-react';

import { SEGMENT_KIND_LABELS, segmentKind, type LedgerSegment } from '@/hooks/useLedgerSegments';

import { kindWords } from '@/lib/accounting/segmentSetup';

import { BankAccountsPanel } from './BankAccountsPanel';
import { CostsPanel } from './CostsPanel';
import { ExportLayoutPanel } from './ExportLayoutPanel';
import { PastEntriesPanel } from './PastEntriesPanel';
import { RegistersPanel } from './RegistersPanel';
import { SegmentListPanel } from './SegmentListPanel';
import { SegmentAccountsPanel, SegmentRulesPanel } from './SegmentSourcePanels';

interface SegmentSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  segments: readonly LedgerSegment[];
}

export function SegmentSettingsDialog({ open, onOpenChange, restaurantId, segments }: SegmentSettingsDialogProps) {
  const [tab, setTab] = useState('names');
  const words = kindWords(segments);
  const names = SEGMENT_KIND_LABELS[segmentKind(segments)];
  const tabs = [
    { value: 'names', label: names.many, content: <SegmentListPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'registers', label: 'Registers', content: <RegistersPanel restaurantId={restaurantId} segments={segments} showAllRegisters /> },
    { value: 'banks', label: 'Bank accounts', content: <BankAccountsPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'costs', label: 'Suppliers and fees', content: <CostsPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'accounts', label: 'Ledger accounts', content: <SegmentAccountsPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'rules', label: 'Rules', content: <SegmentRulesPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'past', label: 'Past entries', content: <PastEntriesPanel restaurantId={restaurantId} segments={segments} /> },
    { value: 'layout', label: 'Excel layout', content: <ExportLayoutPanel restaurantId={restaurantId} segments={segments} /> },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-dvh max-h-dvh max-w-2xl flex-col gap-0 border-border/40 p-0 sm:h-[80vh] sm:max-h-[80vh]">
        <DialogHeader className="px-6 pt-6 pb-4 pr-12">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted/50">
              <Settings2 className="h-5 w-5 text-foreground" />
            </div>
            <div className="text-left">
              <DialogTitle className="text-[17px] font-semibold text-foreground">All {words.one} settings</DialogTitle>
              <DialogDescription className="mt-0.5 text-[13px] text-muted-foreground">
                The setup guide is enough for most owners. If two choices do not agree, your choice on a transaction wins.
                Then the order is: a rule, the register item or the supplier, the register or the bank account, the ledger account.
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
