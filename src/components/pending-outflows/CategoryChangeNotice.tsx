interface CategoryChangeNoticeProps {
  lineCategoryId: string | null;
  lineCategoryName: string | null;
  expenseCategoryId: string | null;
  expenseCategoryName: string | null | undefined;
  hasLoanOrAsset?: boolean;
}

/** Shows the two categories when the match changes the category of the bank line. */
export function CategoryChangeNotice({
  lineCategoryId,
  lineCategoryName,
  expenseCategoryId,
  expenseCategoryName,
  hasLoanOrAsset = false,
}: Readonly<CategoryChangeNoticeProps>): React.JSX.Element | null {
  if (!lineCategoryId || !expenseCategoryId || lineCategoryId === expenseCategoryId) return null;

  return (
    <p className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[13px] text-foreground">
      The categories differ. The bank line is in <strong>{lineCategoryName ?? 'an unknown category'}</strong>. The match
      changes it to <strong>{expenseCategoryName ?? 'the category of the expense'}</strong>.
      {hasLoanOrAsset && ' This line records a loan payment or an asset purchase. The match ends that record.'}
    </p>
  );
}
