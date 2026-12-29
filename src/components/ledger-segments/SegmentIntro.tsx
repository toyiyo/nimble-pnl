import { formatCurrency } from '@/lib/utils';

const HEADING = 'text-[15px] font-semibold text-foreground';
const TEXT = 'text-[14px] text-muted-foreground';
const CELL = 'px-3 py-2 text-right text-[13px] tabular-nums';

export const INTRO_TITLE = 'See a profit and loss for each brand, location or department';
export const WHO_SETS_UP = 'The owner or the accountant can set this up.';

/** Invented numbers. The shared rent divides by sales: 60% and 40%. */
const EXAMPLE = [
  { label: 'Sales', amounts: [60000, 40000, 100000] },
  { label: 'Food and royalties', amounts: [30000, 16000, 46000] },
  { label: 'Rent, divided by sales', amounts: [6000, 4000, 10000] },
  { label: 'Profit', amounts: [24000, 20000, 44000] },
];

/**
 * The first screen of the feature: what it gives, who needs it, who does not, and
 * one example. A person who is not an accountant must understand it without help.
 */
export function SegmentIntro() {
  return (
    <div className="space-y-5">
      <section className="space-y-1">
        <h3 className={HEADING}>What you get</h3>
        <p className={TEXT}>
          One report with a column for each brand. Each column shows the sales, the costs and the profit of that brand.
          So you see which one makes money. The columns add up to your income statement.
        </p>
      </section>
      <section className="space-y-1">
        <h3 className={HEADING}>Who needs it</h3>
        <ul className={`${TEXT} list-disc space-y-1 pl-5`}>
          <li>A store with two brands under one roof (a co-brand).</li>
          <li>Two locations in one set of books.</li>
          <li>A bar and a kitchen that you want to compare.</li>
        </ul>
      </section>
      <section className="space-y-1">
        <h3 className={HEADING}>Who does not need it</h3>
        <p className={TEXT}>One brand in one location. Your Income Statement already shows all of it, and you have nothing to set up.</p>
      </section>
      <section className="space-y-2">
        <h3 className={HEADING}>An example</h3>
        <div className="relative overflow-x-auto rounded-xl border border-border/40" role="region" aria-label="Example report" tabIndex={0}>
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-border/40 bg-muted/30">
                <th scope="col" className="px-3 py-2 text-left text-[13px] font-medium text-muted-foreground">One month</th>
                {['Noodle bar', 'Pretzel stand', 'Total'].map((name) => (
                  <th key={name} scope="col" className={`${CELL} font-semibold text-foreground`}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {EXAMPLE.map(({ label, amounts }) => (
                <tr key={label} className="border-b border-border/40 last:border-0 last:font-semibold">
                  <th scope="row" className="px-3 py-2 text-left text-[13px] font-[inherit] text-foreground">{label}</th>
                  {amounts.map((amount, column) => (
                    <td key={column} className={`${CELL} text-foreground`}>{formatCurrency(amount).replace('.00', '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={TEXT}>
          The rent of $10,000 is for the full store. The noodle bar has 60% of the sales, so the report gives it 60% of the rent: $6,000.
        </p>
      </section>
    </div>
  );
}
