--------------------------- MODULE LedgerReports ---------------------------
(***************************************************************************)
(* Two readers read the ledger while posters add entries.                  *)
(*   The page shows the income statement, the balance sheet and the cash   *)
(*   flow next to each other. The export reads the general ledger in pages.*)
(* SQL: supabase/migrations/20261226030000_ledger_reports.sql              *)
(*   Post         -> post_journal_entry or reverse_journal_entry, COMMIT.  *)
(*                   One entry becomes visible in one step. Rows are only  *)
(*                   added: LEDGER_RULES.md, rule 4.                       *)
(*   ReadIncome, ReadAssets, ReadEquity, ReadCash                          *)
(*                -> the queries inside get_financial_statements. It is    *)
(*                   STABLE, so all its queries use one snapshot.          *)
(*   ExportPage   -> one get_general_ledger call with p_limit = 1          *)
(*                   (fetchGeneralLedger in ledgerReports.ts)              *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
  Days,          \* one entry can post on each day, in any order
  OneCall,       \* TRUE: the page calls one function for all statements
  StableFn,      \* TRUE: the queries of one function use one snapshot
  UseCountCheck  \* TRUE: the export starts again when total_count changes

VARIABLES ledger,                      \* the days that have an entry
          pc, income, assets, equity, cash,   \* the page
          xpc, xoffset, xcount, xrows, xtorn  \* the export

page == <<pc, income, assets, equity, cash>>
export == <<xpc, xoffset, xcount, xrows, xtorn>>
vars == <<ledger, page, export>>

\* An odd day is a sale of 2. An even day is a cost of 1. Each entry balances:
\* the bank account changes by the same amount as the income.
Amount(d) == IF d % 2 = 1 THEN 2 ELSE -1
RECURSIVE Sum(_)
Sum(S) == IF S = {} THEN 0 ELSE LET d == CHOOSE d \in S : TRUE IN Amount(d) + Sum(S \ {d})
Books == Sum(ledger)

Init ==
  /\ ledger = {}
  /\ pc = "income" /\ income = 0 /\ assets = 0 /\ equity = 0 /\ cash = 0
  /\ xpc = "read" /\ xoffset = 0 /\ xcount = 0 /\ xrows = {} /\ xtorn = FALSE

Post == \E d \in Days \ ledger :
  /\ ledger' = ledger \cup {d}
  /\ UNCHANGED <<page, export>>

\* One call, one snapshot: all four figures read in one step.
ReadAll ==
  /\ OneCall /\ StableFn /\ pc = "income"
  /\ income' = Books /\ assets' = Books /\ equity' = Books /\ cash' = Books
  /\ pc' = "done" /\ UNCHANGED <<ledger, export>>

\* Separate calls: the balance sheet is still one step when it is STABLE.
ReadIncome ==
  /\ ~(OneCall /\ StableFn) /\ pc = "income"
  /\ income' = Books /\ pc' = "assets"
  /\ UNCHANGED <<assets, equity, cash, ledger, export>>
ReadAssets ==
  /\ pc = "assets" /\ assets' = Books
  /\ IF StableFn THEN equity' = Books /\ pc' = "cash" ELSE equity' = equity /\ pc' = "equity"
  /\ UNCHANGED <<income, cash, ledger, export>>
ReadEquity ==
  /\ pc = "equity" /\ equity' = Books /\ pc' = "cash"
  /\ UNCHANGED <<income, assets, cash, ledger, export>>
ReadCash ==
  /\ pc = "cash" /\ cash' = Books /\ pc' = "done"
  /\ UNCHANGED <<income, assets, equity, ledger, export>>

\* The row at offset n, in date order.
RowAt(n) == CHOOSE d \in ledger : Cardinality({e \in ledger : e < d}) = n

ExportPage ==
  /\ xpc = "read"
  /\ LET n == Cardinality(ledger) IN
     IF xoffset > 0 /\ UseCountCheck /\ n # xcount
       THEN xoffset' = 0 /\ xrows' = {} /\ xcount' = 0 /\ UNCHANGED <<xpc, xtorn>>
     ELSE IF xoffset >= n
       THEN /\ xpc' = "done"
            /\ xtorn' = (Cardinality(xrows) # xoffset \/ xrows # ledger)
            /\ UNCHANGED <<xoffset, xcount, xrows>>
     ELSE /\ xrows' = xrows \cup {RowAt(xoffset)}
          /\ xoffset' = xoffset + 1
          /\ xcount' = n
          /\ UNCHANGED <<xpc, xtorn>>
  /\ UNCHANGED <<ledger, page>>

Done == pc = "done" /\ xpc = "done" /\ ledger = Days /\ UNCHANGED vars

Next == Post \/ ReadAll \/ ReadIncome \/ ReadAssets \/ ReadEquity \/ ReadCash \/ ExportPage \/ Done
Spec == Init /\ [][Next]_vars

\* Bad outcome 1: a balance sheet that does not balance, from correct books.
SheetBalances == pc = "done" => assets = equity
\* Bad outcome 2: the statements on one page do not agree with each other.
PageAgrees == pc = "done" => income = equity /\ cash = assets
\* Bad outcome 3: an export has a duplicate row or a missing row.
ExportComplete == ~xtorn
=============================================================================
