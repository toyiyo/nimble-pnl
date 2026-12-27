import { Panel } from '@/components/sales-posting/Panel';
import { HELP_TEXT } from '@/components/sales-posting/styles';
import { EXAMPLE_DAY } from '@/lib/salesPostingSetup';
import { formatCurrency } from '@/lib/utils';

const WITHOUT = [
  'Your bank deposits are your sales.',
  'Sales tax and tips are inside that number, but you owe them to other people.',
  'The card company and the delivery partner already subtracted their fees, so you do not see the cost.',
];
const WITH = [
  'Your register gives the sales of each day.',
  'Sales tax and tips show as money that you owe. Fees show as a cost.',
  'A deposit only pays what the card company or the delivery partner owes you. It is not a new sale.',
];

const { sales, tax, tips, guestsPay, cardFee, deposit } = EXAMPLE_DAY;
const EXAMPLE_ROWS = [
  { label: 'Sales', without: deposit, with: sales },
  { label: 'Sales tax that you owe', without: null, with: tax },
  { label: 'Tips that you owe', without: null, with: tips },
  { label: 'Card fees', without: null, with: cardFee },
];

function Points({ title, points }: Readonly<{ title: string; points: string[] }>) {
  return (
    <div className="space-y-2">
      <h3 className="text-[14px] font-medium text-foreground">{title}</h3>
      <ul className="list-disc pl-4 space-y-1.5">
        {points.map((point) => <li key={point} className={HELP_TEXT}>{point}</li>)}
      </ul>
    </div>
  );
}

/** What changes for the owner, with one example day. */
export function HowItWorks() {
  return (
    <Panel title="What Sales Posting changes">
      <div className="p-4 space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <Points title="Without Sales Posting" points={WITHOUT} />
          <Points title="With Sales Posting" points={WITH} />
        </div>
        <div className="space-y-2 border-t border-border/40 pt-4">
          <h3 className="text-[14px] font-medium text-foreground">One example day</h3>
          <p className={HELP_TEXT}>
            Your guests pay {formatCurrency(guestsPay)} by card: {formatCurrency(sales)} for food and drinks,{' '}
            {formatCurrency(tax)} of sales tax and {formatCurrency(tips)} of tips. The card company
            keeps {formatCurrency(cardFee)} and sends {formatCurrency(deposit)} to your bank.
          </p>
          <table className="w-full max-w-xl text-left text-[13px] sm:text-[14px]">
            <caption className="sr-only">Your books for the example day, without and with Sales Posting</caption>
            <thead>
              <tr className="text-[12px] text-muted-foreground uppercase tracking-wider">
                <th scope="col" className="py-2 pr-2 font-medium">In your books</th>
                <th scope="col" className="py-2 px-2 font-medium text-right">Without</th>
                <th scope="col" className="py-2 pl-2 font-medium text-right">With</th>
              </tr>
            </thead>
            <tbody>
              {EXAMPLE_ROWS.map((row) => (
                <tr key={row.label} className="border-t border-border/40 text-foreground">
                  <th scope="row" className="py-2 pr-2 font-normal">{row.label}</th>
                  <td className="py-2 px-2 text-right text-muted-foreground">
                    {row.without === null ? 'Not shown' : formatCurrency(row.without)}
                  </td>
                  <td className="py-2 pl-2 text-right font-medium">{formatCurrency(row.with)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  );
}
