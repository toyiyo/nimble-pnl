---
title: "Put Payroll in the Books"
category: "financials-and-accounting"
summary: "Import a processed payroll from any payroll provider, and match it with the bank payments for net pay and taxes."
audience: ["owner", "manager", "accountant"]
order: 64
keywords: ["payroll", "payroll provider", "gusto", "adp", "paychex", "quickbooks payroll", "square payroll", "toast payroll", "wages", "payroll taxes", "net pay", "books"]
related: ["run-payroll", "banking-connect-and-transactions", "accounting-start"]
---

# Put Payroll in the Books

The bank shows only the payments: what your staff received, and the taxes. The books also need the full wages behind these payments.

This page works with each payroll provider. If your provider is not in the list, select **Other** and type its name.

## Before you begin

Process the payroll with your provider first. Then get one of these:

- The totals of the payroll: gross pay, employee taxes, employer taxes and net pay. Look for them in the payroll summary of your provider.
- A CSV file with one row for each employee. Many providers call it a payroll journal or a payroll register.

## Import a payroll

1. In the menu, open **Books** and select **Payroll in the Books**.
2. The first time, select **Set up accounts**. The owner or the accountant does this.
3. Select **Import payroll**.
4. Select your payroll provider. The app remembers it for the next import.
5. Type the totals, or select **Journal file** and then the CSV file.
6. Check the amounts, and select **Post payroll**.

## Select the columns of a CSV file

Each provider uses its own column names. The app finds the names that it knows. When a necessary column is missing, the app shows all columns of the file.

1. Say what each column holds, for example **Net Pay** or **Employee Taxes**. Select the employee names too. They stay in your browser, and they help the app hide the pay of one person.
2. If the file has more than one tax column, give each one the same use. The app adds them up. Do not select a column that already has the sum.
3. If the file has no dates, type them.
4. Select **Read the file again**.

To see the columns again, select **Change the columns**.

The app checks each row. The net pay must agree with the wages, the taxes and the deductions. If the file has no employer taxes, type the totals of the payroll.

## Match the bank payments

The page shows which part of each payroll is still open. Select **Bank lines**, and match the payment of the net pay and the payment of the taxes. Then nothing counts two times.

- **The line is not in the list.** Select **Show all bank lines near this date**.
- **One line pays the net pay and a fee of the provider.** Select **Split**. Type the net pay, and type the rest in **Payroll fee**. The fee is a cost.
- **A line is only a fee.** Do not match it. Give it a category on the **Banking** page.

## Troubleshooting

**The app says that the payroll is already in the books, with a different provider.** If it is the same payroll, select **Replace the entry**. If you ran two payrolls with the same dates, select **This is a second payroll**.

**The payroll is in the wrong month or has a mistake.**
1. Select **Bank lines** on the payroll, and undo each match. **Undo** shows on the payroll only when it has no match.
2. Select **Undo** on the payroll.
3. Import the payroll again.

## Related articles

- [Run Payroll: View Wages, Hours, and Tips](/help/run-payroll)
- [Start Accounting: the Checklist and the Pages](/help/accounting-start)
