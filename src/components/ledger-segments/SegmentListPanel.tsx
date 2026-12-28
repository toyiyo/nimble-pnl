import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

import { Trash2 } from 'lucide-react';

import {
  SEGMENT_KIND_LABELS, segmentKind, useDeleteSegment, useSaveSegment, useSetSegmentKind, type LedgerSegment, type SegmentKind,
} from '@/hooks/useLedgerSegments';

import { MIN_NAMES } from '@/lib/accounting/segmentSetup';

interface SegmentListPanelProps {
  restaurantId: string;
  segments: readonly LedgerSegment[];
}

export function SegmentListPanel({ restaurantId, segments }: SegmentListPanelProps) {
  const [newKind, setNewKind] = useState<SegmentKind>('brand');
  const [newName, setNewName] = useState('');
  const save = useSaveSegment(restaurantId);
  const setKind = useSetSegmentKind(restaurantId);
  const remove = useDeleteSegment(restaurantId);
  const kind = segments.length > 0 ? segmentKind(segments) : newKind;
  const { one: label, many } = SEGMENT_KIND_LABELS[kind];

  const changeKind = (next: SegmentKind) => {
    setNewKind(next);
    if (segments.length > 0) setKind.mutate(next);
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const nextOrder = Math.max(0, ...segments.map((segment) => segment.sort_order)) + 1;
    save.mutate({ name, kind, sort_order: nextOrder }, { onSuccess: () => setNewName('') });
  };

  const rename = (segment: LedgerSegment, input: HTMLInputElement) => {
    const name = input.value.trim();
    if (!name || name === segment.name) {
      input.value = segment.name;
      return;
    }
    save.mutate({ id: segment.id, name }, { onError: () => { input.value = segment.name; } });
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="segment-kind" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
          What do you want to compare?
        </Label>
        <Select value={kind} onValueChange={(value) => changeKind(value as SegmentKind)} disabled={setKind.isPending}>
          <SelectTrigger id="segment-kind" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(SEGMENT_KIND_LABELS).map(([value, names]) => (
              <SelectItem key={value} value={value}>{names.many}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {segments.length < MIN_NAMES && (
        <p className="text-[13px] text-muted-foreground">
          Add {segments.length === 0 ? 'two or more names' : 'one more name'}. Each name gets a column in the report.
        </p>
      )}
      <ul className="space-y-2">
        {segments.map((segment) => (
          <li key={segment.id} className="flex items-center gap-3 rounded-xl border border-border/40 bg-background p-3">
            <Input
              key={segment.name}
              aria-label={`${label} name`}
              defaultValue={segment.name}
              onBlur={(event) => rename(segment, event.currentTarget)}
              className="h-9 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
            />
            <Label htmlFor={`segment-active-${segment.id}`} className="whitespace-nowrap text-[13px] text-muted-foreground">In use</Label>
            <Switch
              id={`segment-active-${segment.id}`}
              checked={segment.is_active}
              onCheckedChange={(isActive) => save.mutate({ id: segment.id, is_active: isActive })}
              className="data-[state=checked]:bg-foreground"
            />
            <Button
              type="button" variant="ghost" size="icon" aria-label={`Delete ${segment.name}`} disabled={remove.isPending}
              onClick={() => remove.mutate(segment.id)}
              className="h-9 w-9 shrink-0 text-destructive hover:text-destructive/80"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>

      <form onSubmit={add} className="flex gap-2">
        <Input
          aria-label={`New ${label.toLowerCase()} name`}
          placeholder={`New ${label.toLowerCase()} name`}
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
        />
        <Button
          type="submit"
          disabled={!newName.trim() || save.isPending}
          className="h-10 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          Add
        </Button>
      </form>
      {segments.length > 0 && (
        <p className="text-[13px] text-muted-foreground">
          Did you close one of your {many.toLowerCase()}? Turn off &quot;In use&quot;. It keeps its past amounts, and you cannot choose it for new ones.
          You can delete only a name with no amounts.
        </p>
      )}
    </div>
  );
}
