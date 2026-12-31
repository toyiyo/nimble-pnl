---
title: "Connect Your Bank and Manage Transactions"
category: "financials-and-accounting"
summary: "Connect a bank account or upload a statement, then review, categorize, reconcile, and export your transactions."
audience: ["owner", "manager", "accountant"]
order: 10
keywords: ["banking", "transactions", "bank connect", "reconcile", "categorize", "AI", "rules", "export", "Stripe"]
related: ["financial-statements", "chart-of-accounts-and-intelligence", "expenses-and-print-checks"]
---

# Connect Your Bank and Manage Transactions

This article walks owners, managers, and accountants through every banking feature in EasyShiftHQ: connecting bank accounts, importing statement files, categorizing and reviewing transactions, setting up automation rules, reconciling with your bank statement, and exporting records.

## Before you begin

- You must be signed in as an **owner**, **manager**, or **collaborator (accountant)** to access Banking. Staff and kiosk roles do not have access to this section.
- To connect a live bank account, you will need online banking credentials for that institution. The connection is handled securely through Stripe Financial Connections — EasyShiftHQ never stores your banking credentials.

## Connect a bank account

Linking a live account lets EasyShiftHQ pull in transactions automatically.

1. In the menu, open **Money In & Out** and select **Banks**.
2. In the **Connected Banks** section, click **Connect Bank**.
3. A secure Stripe Financial Connections window opens. Follow the prompts to search for your bank and sign in with your banking username and password.
4. Select the account (or accounts) you want to share, then confirm.
5. Once the connection is verified, your bank appears in the **Connected Banks** list with a status badge showing **Active**.

The bank card shows your institution name, the number of linked accounts, and your current combined balance. Click the **N accounts** link at the bottom of the card to expand individual account details.

## Sync transactions, refresh the balance, or disconnect

Each connected bank card has a menu (the three-dot button on the right) with three options:

- **Sync transactions** — pulls in new transactions from your bank, and applies the changes that your bank made to earlier transactions. Use this any time you want the latest data.
- **Refresh balance** — updates the displayed balance without importing transactions.
- **Disconnect** — removes the bank connection. You will be asked to confirm; you can choose whether to keep or delete existing transaction data.

The same three options are also available on individual account rows if you expand the card.

## Upload a bank statement (PDF, CSV, or Excel)

If you prefer not to connect a live account, or you need to import historical records, you can upload a statement file instead.

1. Go to **Banking** and click the **Upload Statement** tab.
2. Under **Select Bank Statement**, choose a PDF, CSV, or Excel file from your computer. PDF files up to 5 MB are supported; for larger PDFs, split the statement into smaller files before uploading.
3. For **PDF files**: EasyShiftHQ uses AI to read the statement automatically. A progress bar tracks the upload and processing steps; this can take up to 90 seconds for larger files. When processing is complete, you move to a review screen where you can inspect the extracted transactions before importing them.
4. For **CSV and Excel files**: After you select the file, a column-mapping screen appears. Match your file's columns (date, description, amount, etc.) to the fields EasyShiftHQ expects, then confirm to stage the transactions.
5. Once you confirm the import, transactions appear in the **For Review** tab and are ready to categorize.

## Review and categorize transactions

Newly imported transactions land in the **For Review** tab. The number of pending transactions appears as a badge on the tab.

1. Go to **Banking** and make sure you are on the **For Review** tab.
2. Each row shows the date, description, payee, bank account, and amount. For uncategorized transactions, a **Category** column appears where you can assign a Chart of Accounts category.
3. Click the category field on any row and select the appropriate account from the list to categorize that transaction. It moves to the **Categorized** tab automatically.

Once a transaction is categorized it appears on the **Categorized** tab. You can switch between **For Review**, **Categorized**, and **Excluded** tabs at any time.

## Changes from the bank

A bank can change a transaction after it shows as pending. The final amount can be different, or the bank can cancel it.

- **A new amount:** the sync replaces the old amount. The category stays, and your books use the new amount.
- **A canceled transaction with a good copy:** some banks send one payment two times, and then cancel one copy. If the canceled copy is in your books, the good copy takes its place. The category, the split and each match stay. Your totals do not change.
- **A canceled transaction with no good copy:** it stays in your books until you decide.

Transactions that need your decision show under **Changes from the bank** in the **For Review** tab. Examples are a canceled transaction, a split, a transfer, a reconciled transaction, or a transaction in a closed month.

1. Read the change and the next step on the row.
2. If the row tells you to undo something first, do that step.
3. For a new amount, click **Accept** to use the amount of the bank, or **Keep as is**. For a split, **Accept** deletes the split, and you split the new amount again.
4. For a canceled transaction, look at your bank statement:
   - If the row shows one or more copies, click **Use this copy** on the correct one.
   - If there is no copy and the payment is on the statement, click **Keep it**.
   - You cannot undo the next step. If there is no copy and the payment is not on the statement, click **Take it out**.

If older transactions differ from the bank, the owner sees a **Check** button in the same tab. It opens a report with these groups. Nothing changes until the owner confirms the report.

| Group | What occurs |
|---|---|
| **Swap to the good copy** | The good copy takes the place of the canceled copy. Your totals do not change. |
| **Get a new amount** | Your books get the new amount of the bank. |
| **Needs your decision** | Nothing changes now. You decide each one under **Changes from the bank**. |
| **Status only** | We save the values of the bank. Your books do not change. |

## Auto-categorize all uncategorized transactions with AI

When you have uncategorized transactions in **For Review**, an **Auto-Categorize All** button appears at the top of the page.

1. Click **Auto-Categorize All**.
2. EasyShiftHQ's AI reviews every uncategorized transaction and assigns a Chart of Accounts category based on the description and merchant name.
3. The categorized transactions move to the **Categorized** tab. Review them there to confirm the AI's choices were correct; you can always change a category manually.

## Select and bulk-edit multiple transactions

To act on several transactions at once:

1. On the **For Review**, **Categorized**, or **Excluded** tab, click **Select** (top right of the transaction list).
2. Click the checkbox next to each transaction you want to include. A bulk action bar appears at the bottom of the screen showing how many items are selected.
3. From the bulk action bar, choose one of:
   - **Categorize** — assign a single Chart of Accounts category to all selected transactions at once.
   - **Mark as Transfer** — flag the selected transactions as internal transfers so they are excluded from your profit and loss.
   - **Delete** — permanently remove the selected transactions. A confirmation dialog appears before anything is deleted.
4. Click **Done** (or the close button on the action bar) to exit selection mode.

## Search, filter, and sort transactions

A search bar and filter controls appear above the transaction tabs and apply across whichever tab is active.

- **Search box** — type any word to filter by description or payee in real time.
- **Filter button** — opens a filter panel where you can narrow transactions by date range, category, bank account, or amount range. A red badge on the button shows how many filters are active. Click **Clear All** to remove all filters at once.
- **Sort menu** — choose to sort by **Date**, **Payee**, **Amount**, or **Category**. Click the sort-direction button (the up/down arrow icon) next to the sort menu to toggle between ascending and descending order.

## Create automatic categorization rules

Rules tell EasyShiftHQ how to categorize future transactions automatically, saving you from doing it manually each time.

1. Click **Rules** at the top of the Banking page to open the **Categorization Rules** dialog.
2. The dialog has two tabs: **Bank Transactions** (for bank transactions) and **POS Sales** (for point-of-sale data). Make sure **Bank Transactions** is selected.
3. Click **Add New Rule** to open the rule form.
4. Fill in at least one matching condition:
   - **Description Pattern** — text that appears in the transaction description (choose whether the description *contains*, *starts with*, *ends with*, or is an *exact* match).
   - **Supplier** — optionally link the rule to a specific supplier.
   - **Transaction Type** — limit the rule to expenses (debits), income (credits), or either.
   - **Min Amount / Max Amount** — match only transactions within a dollar range.
5. Choose the **Target Category** from your Chart of Accounts.
6. Optionally set a **Priority** (higher numbers run first when multiple rules could match) and toggle **Auto-apply to new records** to have the rule apply automatically as new transactions arrive.
7. Click **Create Rule**.

To edit or delete an existing rule, click the pencil icon on its row. Toggle the **Active** switch to enable or disable a rule without deleting it. Toggle the **Auto** switch to control whether the rule runs automatically on new transactions.

You can also click **AI Suggest** inside the Categorization Rules dialog to have EasyShiftHQ analyze your transaction history and propose rules for you. Review each suggestion and click **Use** to save it or **Skip** to dismiss it.

To apply all active rules to your existing uncategorized transactions immediately, click **Apply to existing** inside the dialog.

## Reconcile an account with its statement

Reconcile proves that your books agree with one bank or card statement. Do it for each account, each month.

1. In the menu, open **Books** and select **Reconcile**. Then click the **Reconcile** button.
2. Select the **Account**. The start balance is the end balance of the last reconciliation.
3. Enter the **Statement ending date** and the **Statement ending balance**. For a card, enter the balance that you owe.
4. If the statement shows interest or fees that are not in your books yet, enter them. They post when you finish.
5. Click **Start**. The list shows the open lines of your books up to the statement date.
6. Check each line that is on the statement. EasyShiftHQ saves your work, so you can continue later.
7. When the **Difference** is **$0.00**, click **Finish**.

The finished report stays in the **Reconciliation** tab. It shows the cleared lines, the open lines, the balances, the user and the date. An owner can undo the latest report of an account with a reason.

If a reconciled line changes later, or if a new line gets a date in a reconciled period, the **Reconciliation** tab shows a warning. The month cannot close until you correct the entry, or undo and reconcile again.

Some older bank lines can have a reconciled mark with no saved report. An owner sees them in the **Reconciliation** tab under **Old reconciled marks**. Read the list, then click **Clear** and confirm. This changes only the marks. It does not change your books.

## Close a month

A closed month accepts no new entry, so your reports for that month do not change. Only an owner can close or reopen a month.

1. In the menu, open **Books** and select **Month Close**.
2. Click **Review** next to the month. The checklist shows what is not done.
3. Reconcile each bank account through the last day of the month. A card needs a statement with a date in that month. The trial balance must also agree. You cannot skip these items.
   - If a card has no statement in the month, but it has one from the last day of the month before, an owner can write a reason to use that statement.
   - Lines that are not on a statement yet show as a warning. They go in the next statement, also when the month is closed.
   - An account with a deleted bank connection stays on the list when it has activity or a balance.
4. For a different open item, write a reason to continue. If the count of the item changes before you close, read the checklist again.
5. Click **Close**. Months close in order, so this can close earlier months in the same step.

To change a closed month, click **Reopen** and write a reason. Months reopen from the last one to the first one.

## View the Reconciliation, Excluded, and Deleted tabs

Beyond **For Review** and **Categorized**, three additional tabs provide visibility into other transaction states:

- **Reconciliation** — the month close, the saved reconciliation reports, and a warning for each reconciled line that changed.
- **Excluded** — transactions that have been marked as duplicates, personal items, or otherwise excluded from your financials. The count appears as a badge on the tab.
- **Deleted** — transactions that were deleted. The count appears as a badge on the tab.

## Export transactions to CSV

You can download the currently visible transactions as a spreadsheet for use in external accounting tools or record-keeping.

1. Go to **Banking** or open **Bank Transactions** in the menu.
2. Apply any search terms, filters, or sorting you want to capture in the export.
3. Click **Export** (shown as a download icon on some screen sizes).
4. A CSV file is downloaded to your computer containing the date, description, merchant, bank, amount, status, and category for each transaction that matched your current view.

## Tips

- Categorize transactions regularly — even once a week — so your **For Review** count stays manageable and your financial reports stay accurate.
- Rules with **Auto-apply to new records** turned on are the most efficient way to stay caught up: set them once and incoming transactions are categorized automatically.
- A bank line goes to your books when it has a category. If **For Review** has many lines, categorize them first, then reconcile.
- For PDF bank statements larger than 5 MB, split the file into smaller date ranges before uploading.
- The **Transactions** page (accessible from the main navigation separately from Banking) gives you a combined all-accounts view with the same search, filter, sort, and export capabilities, plus a quick summary of total debits and credits for the current filtered view.

## Troubleshooting

**My bank is not listed or the connection fails.**
EasyShiftHQ uses Stripe Financial Connections, which supports thousands of institutions. If your bank is not found, use the **Upload Statement** tab to import a PDF, CSV, or Excel statement instead.

**My bank card shows "Requires Reauth."**
This means your banking credentials have changed or the connection has expired. Open the bank card's menu and disconnect, then click **Connect Bank** again to re-authenticate with your bank.

**Transactions are not showing after I click "Sync transactions."**
Open the bank card's menu and click **Sync transactions** again. Some banks take a few minutes to make recent transactions available. If the problem persists, check whether the account status shows **Error** — in that case, disconnecting and reconnecting the bank often resolves it.

**The reconciliation difference is not reaching $0.00.**
Double-check that you have entered the statement ending balance exactly as it appears on your statement (including cents). Also confirm that any interest earned or service charges on the statement are entered in the corresponding fields. Only categorized transactions appear in the matching list — categorize any remaining **For Review** items first.

**A CSV or Excel upload does not map my columns correctly.**
On the column-mapping screen, manually select the correct field for each column from the dropdown. If your file uses a non-standard date format, try reformatting the date column as YYYY-MM-DD before uploading.

## Frequently asked questions

**Does EasyShiftHQ store my bank username and password?**
No. Bank connections are handled entirely by Stripe Financial Connections. EasyShiftHQ only receives read-only transaction data — your credentials are never stored in EasyShiftHQ.

**What is the difference between the Banking page and the Transactions page?**
Both pages show your bank transactions. The **Banking** page includes connected bank management, the statement upload tool, the reconciliation workflow, and tabs to separate transactions by status (For Review, Categorized, Excluded, Reconciliation, Deleted). The **Transactions** page is a simpler combined view across all accounts with the same search, filter, sort, categorize, and export tools — useful when you just want a quick overview or export.

**Can I connect more than one bank account?**
Yes. Click **Connect Bank** as many times as you need. Each institution appears as a separate card, and the total balance across all connected accounts is shown at the top of the Banking page.

**What happens to transactions if I disconnect a bank?**
When you disconnect, EasyShiftHQ asks whether you want to keep or delete the existing transaction data. If you choose to keep the data, the transactions remain in your records but will no longer be updated automatically.

**Why do some transactions appear in the Excluded tab?**
A transaction is in **Excluded** for one of these reasons:

- It is a transfer between your own accounts.
- Your bank canceled it, and you took it out, or a good copy took its place.
- A user excluded it from your profit and loss.

You can review the excluded transactions there at any time.

## Related articles

- [View and Export Financial Statements](/help/financial-statements)
- [Set Up the Chart of Accounts and View Financial Intelligence](/help/chart-of-accounts-and-intelligence)
- [Track Expenses, Upload Invoices, and Print Checks](/help/expenses-and-print-checks)
- [Roles and What Each One Can Access](/help/roles-and-permissions)
