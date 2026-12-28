---
title: "View and Export Financial Statements"
category: "financials-and-accounting"
summary: "Read your Income Statement, Balance Sheet, Cash Flow Statement, and Trial Balance, adjust the date range, and export reports as PDF or CSV."
audience: ["owner", "accountant"]
order: 20
keywords: ["income statement", "balance sheet", "cash flow", "trial balance", "financial statements", "export", "P&L", "COGS", "co-brand", "by brand", "by location", "by department"]
related: ["banking-connect-and-transactions", "chart-of-accounts-and-intelligence", "budget-break-even"]
---

# View and Export Financial Statements

This article explains how to open and read the four core financial reports in EasyShiftHQ — Income Statement, Balance Sheet, Cash Flow Statement, and Trial Balance — set the reporting period, and download any report as a PDF or CSV file. It is written for owners and accountants.

## Before you begin

You must have a restaurant selected before any financial data will load. If you manage more than one location, the page will ask you to pick one before showing any reports.

## Navigate to Financial Statements and select a restaurant

1. In the main navigation, go to **Financial Statements** (route: `/financial-statements`).
2. If no restaurant is selected yet, choose your location from the list that appears on screen.
3. Once a restaurant is selected, the full reporting page loads with the statement tabs and a **Report Period** toolbar.

## Set the report period

The date range you choose applies to all four statements simultaneously.

1. In the **Report Period** row at the top of the page, click the date picker to enter a custom start and end date.
2. To jump to common periods quickly, click **Last Month** or **This Month** — the date range updates immediately.
3. All statement tabs reflect the period you selected. Note that the Balance Sheet and Trial Balance show balances *as of* the end date you choose, while the Income Statement and Cash Flow Statement cover the full date range.

## Where the numbers come from

The four statements read the general ledger. The ledger holds the entries that you or EasyShiftHQ posted. Claude shows the same numbers when you ask for a financial statement.

Bank transactions with no category are not in the statements. A notice shows how many there are and their total amount. Click **Review transactions** to give them a category.

Click a line or a total to see its ledger lines. You can export those lines as a CSV file.

## Read the Income Statement

1. Click the **Income Statement** tab.
2. **Sales** shows your sales accounts. Discounts and refunds are negative. **Net sales** is the total.
3. **Cost of goods sold** comes next, then **Gross profit**.
4. **Labor** shows wages, payroll costs and health insurance. **Prime cost** is the cost of goods sold plus labor.
5. **Costs you control** shows day-to-day costs.
6. **Costs you do not control** shows rent, royalties, other insurance, depreciation and amortization.
7. **Operating income** shows the profit before interest and other items.
8. **Interest and other items** shows costs as positive amounts. Interest income is negative here, because it reduces the costs.
9. **Net income** is the last line. The column on the right shows each amount as a percent of net sales.

## See a profit and loss for each brand, location or department

This report has a column for each brand. Each column shows the sales, the costs and the profit of that brand. The columns add up to your income statement.

**Who needs it:** a store with two brands under one roof (a co-brand), two locations in one set of books, or a bar and a kitchen that you want to compare.

**Who does not need it:** one brand in one location. Your Income Statement already shows all of it.

**An example:** a noodle bar sells $60,000 in a month, and a pretzel stand in the same store sells $40,000. The rent of $10,000 is for the full store. The noodle bar has 60% of the sales, so the report gives it $6,000 of the rent. The pretzel stand gets $4,000.

### Set it up

You need the owner role or the accountant role. The guide has four or five short steps. Each answer saves at once, so you can stop and continue later.

1. Click the **Income Statement** tab. Below the statement, click **See a profit and loss for each**.
2. Click **Start the setup**. Choose brands, locations or departments, and add two or more names.
3. For each register, choose the brand that uses it. If more than one brand uses it, choose the brand of each category. Then change only the items that differ.
4. For each bank account, choose a brand if the account is for one brand only. This step shows only with two or more accounts. It helps when one delivery partner pays each brand into its own account.
5. Choose the suppliers and fees that belong to one brand, for example a royalty. The guide suggests a name when it contains the name of a brand. All other costs are for all brands, and the report divides them by sales.
6. Check the result. The table shows one month, after the change and now. To apply your answers to past entries, choose the period and click **Change … past entries**.
7. Click **Finish and show the report**.

Your answers apply to new entries at once. Past entries change only when you click the button in step 6. The app then reverses each entry and posts it again with the brand. The total of each account stays the same. An entry in a closed month does not change.

> **Note:** Did you use bank deposits as sales before you started Sales Posting? Then the past split follows the bank account. If one register sells items of more than one brand, that split can be wrong.

### Read the report

1. Click the **By brand** tab. The name is **By location** or **By department** if you chose that.
2. The rows at the top show the share of each brand in the sales of each month.
3. **Shared** holds the amounts for all brands, such as rent. With the switch **Divide Shared amounts by net sales** on, the report divides them by sales, and this column is zero.
4. A month from before the setup can say that its sales have no brand yet. This is not an error, and the total is correct. Choose a later month, or click **Apply the brands to past entries**.
5. To change the brand of one transaction, open it on the **Banks** page. Your choice there always wins.
6. Click **Setup guide** to answer the questions again. **All settings** has each list, and the layout of the Excel file.

> **Note:** The report needs register sales in your books. If a register is not in the books, the guide tells you and links to **Sales Posting**.

## Read the Balance Sheet

1. Click the **Balance Sheet** tab. It shows balances **as of** the end date of your Report Period.
2. **Assets**, **Liabilities** and **Equity** show each account with its true sign. For example, accumulated depreciation and owner draws are negative.
3. **Retained earnings from earlier years** is the profit or loss before January 1 of this year.
4. **Net income this year** is the profit or loss since January 1.
5. **Total assets** equals **Total liabilities and equity**. If it does not, a notice shows the difference.

## Read the Cash Flow Statement

1. Click the **Cash Flow** tab.
2. **Operating activities** shows cash from day-to-day business.
3. **Investing activities** shows cash for equipment and other long-term assets.
4. **Financing activities** shows loans and owner money.
5. **Net change in cash** equals the change in your bank and cash accounts. Transfers between your own accounts do not count.

## Read the Trial Balance

1. Click the **Trial Balance** tab.
2. Each account with a balance shows its amount in the **Debit** or the **Credit** column.
3. Sales and cost accounts start on January 1. One line shows the retained earnings from earlier years.
4. The two totals are equal when the books balance.

An account with a zero balance does not show. An inactive account with a balance shows with the label **Inactive**.

## Read the Operations tab

The **Operations** tab shows register sales, inventory usage and labor from time punches. These are estimates, not the books. They can differ from the statements.

## Export a statement as PDF or CSV

You can export any of the four statements independently.

1. While viewing any statement tab, click the **Export** button on the right side of the statement header.
2. A small menu appears with two options:
   - **Export as CSV** — downloads a spreadsheet file you can open in Excel or Google Sheets.
   - **Export as PDF** — downloads a formatted PDF with the restaurant name and date range in the header.
3. The file downloads automatically. A confirmation message will appear when the export is complete.

## Set the opening balances

Use this when you move your books from a different system, such as Wave or QuickBooks.

1. Click **Opening Balances** in the Report Period toolbar. The **Journal Entries** page opens.
2. Choose the date of your trial balance.
3. Click **Import a CSV file**, or type each account and its debit or credit.
4. Choose an account for each row that has none. The debits and the credits must be equal.
5. If a warning shows entries before the date, check the total by account.
6. Click **Post opening balances**.

> **Note:** You can post the opening balances again. The new balances replace the old ones.

## Rebuild all account balances

Use this after correcting or importing transactions in bulk to ensure every account reflects the latest data.

1. Click **Rebuild Balances** in the Report Period toolbar.
2. EasyShiftHQ recalculates every account balance from the underlying journal entries.
3. A success message confirms how many accounts were updated.

## Fix a reconciliation issue

If historical bank transactions were imported after your opening balance was set, EasyShiftHQ detects the gap and shows a **Reconciliation Issue Detected** banner below the date controls. The banner explains the date of the earliest out-of-order transaction, the resulting discrepancy amount, and what the opening balance will be changed to.

1. Review the details in the banner to confirm the adjustment looks correct.
2. Click **Fix Reconciliation** to automatically correct the opening balance.
3. A confirmation message will show the old and new opening balance values as well as the updated boundary date.

---

## Tips

- Use **Last Month** before sharing financials with your accountant — it guarantees a complete, closed period.
- The percentage-of-revenue column on the Income Statement is the fastest way to see if any cost category is running high relative to your sales.
- If you see the notice about transactions with no category, give them a category first. The statements do not include them.
- Export a PDF for your records and a CSV if you want to do additional calculations in a spreadsheet.
- The statements always read the current ledger. **Rebuild Balances** refreshes only the balances on the Chart of Accounts page.

---

## Troubleshooting

**The page says "Please select a restaurant to view financial statements."**
No restaurant is selected. Choose your location from the selector that appears and the reports will load.

**Numbers look wrong or totals don't add up.**
Look for the notice about transactions with no category and give them a category. Then click a line to check its ledger entries. If a **Reconciliation Issue Detected** banner shows, use **Fix Reconciliation**.

**A statement shows that the books do not balance.**
A ledger entry has debits that do not equal its credits. Contact support and give the difference that the notice shows.

**The Export button is grayed out or stuck on "Exporting..."**
The report data may still be loading. Wait for the statement to finish rendering, then try again.

---

## Frequently asked questions

**Which date range do the Balance Sheet and Trial Balance use?**
Both the Balance Sheet and Trial Balance show balances *as of* the **end date** of your Report Period, not the full range. The Income Statement and Cash Flow Statement cover the entire date range from start to end.

**Why do I not see a tab for each brand?**
A restaurant with no brands, locations or departments does not have the tab. See "See a profit and loss for each brand, location or department" above.

**Why do the sales differ from my register?**
The statements show the sales that are posted to the ledger. The **Operations** tab shows the sales from the register.

**When should I use Opening Balances vs. Rebuild Balances?**
Use **Opening Balances** one time, when you move your books from a different system. Use **Rebuild Balances** to refresh the account totals from your entries.

**Can I export all four statements at once?**
No. Each statement has its own **Export** button. You need to export them one at a time from the respective tab.

---

## Related articles

- [Connect Your Bank and Manage Transactions](/help/banking-connect-and-transactions)
- [Set Up the Chart of Accounts and View Financial Intelligence](/help/chart-of-accounts-and-intelligence)
- [Understand Your Break-Even and Set Operating Costs](/help/budget-break-even)
- [Roles and What Each One Can Access](/help/roles-and-permissions)
