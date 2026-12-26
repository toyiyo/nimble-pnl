--------------------------- MODULE FocusCheckDays ---------------------------
(***************************************************************************)
(* ONE Focus check that opens on day 1 and can stay open for days.         *)
(* SQL: supabase/migrations/20261227010000_focus_late_checks.sql           *)
(*                                                                         *)
(* The daily file of a day can hold the check also when the check does not *)
(* belong to that day: this is the repeated check error. The file of the   *)
(* correct day can also NOT hold it: then it comes in a later file. So the *)
(* rule can expect nothing about which file holds a closed check.          *)
(*                                                                         *)
(* Actors: the store (closes the check), the import of a day and the       *)
(* import of an old day again, the 5-minute rollup, the ledger posting.    *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS LastDay,
          UseCloseRule,   \* an open check does not count
          UseOneFileRule, \* of all files with the same check, one counts
          UseLateFiles,   \* a file that is not near the day of the close can count
          UseCopies       \* the rollup of a day also reads each other copy of the check

Days == 1..LastDay

VARIABLES closed, closeDay, early, nightStore,  \* the store
          rows,                                 \* focus_orders, one for each file
          dirty, sales, due, ledger

vars == <<closed, closeDay, early, nightStore, rows, dirty, sales, due, ledger>>

Absent == [present |-> FALSE, closed |-> FALSE]

Init ==
  /\ closed = FALSE
  /\ closeDay \in Days /\ early \in BOOLEAN
  /\ early => closeDay > 1           \* it opens on day 1
  /\ nightStore \in BOOLEAN          \* the business day ends after midnight
  /\ rows = [d \in Days |-> Absent]
  /\ dirty = {} /\ due = {}
  /\ sales = {}                      \* the days that count the check
  /\ ledger = {}

\* The business day of the close, as Focus sees it.
HomeDay == IF early /\ nightStore THEN closeDay - 1 ELSE closeDay

Close ==
  /\ ~closed /\ closed' = TRUE
  /\ UNCHANGED <<closeDay, early, nightStore, rows, dirty, sales, due, ledger>>

\* Any file can hold the check, or not hold it.
Import(d) ==
  \E inFile \in BOOLEAN :
    /\ rows' = [rows EXCEPT ![d] = IF inFile THEN [present |-> TRUE, closed |-> closed] ELSE Absent]
    /\ dirty' = dirty \cup {d}
    /\ UNCHANGED <<closed, closeDay, early, nightStore, sales, due, ledger>>

\* The lowest rank counts. The day is the second key: see Better.
Rank(d) ==
  IF early /\ d = closeDay - 1 THEN 1
  ELSE IF d = closeDay THEN 2
  ELSE IF d = closeDay - 1 THEN 3
  ELSE IF d > closeDay THEN 4 ELSE 5

Eligible(d) ==
  /\ rows[d].present
  /\ UseCloseRule => rows[d].closed
  /\ UseLateFiles \/ ~UseCloseRule \/ Rank(d) <= 3

\* A later file: the first one. An earlier file: the last one.
Better(x, d) ==
  \/ Rank(x) < Rank(d)
  \/ Rank(x) = Rank(d) /\ IF Rank(d) = 4 THEN x < d ELSE x > d

Counts(d) ==
  /\ Eligible(d)
  /\ (UseOneFileRule /\ rows[d].closed) => \A x \in Days : Eligible(x) /\ rows[x].closed => ~Better(x, d)

Rollup(d) ==
  /\ d \in dirty
  /\ LET scope == {d} \cup (IF UseCopies THEN {x \in Days : rows[x].present /\ rows[x].closed} ELSE {})
         new == (sales \ scope) \cup {x \in scope : Counts(x)}
     IN /\ sales' = new
        /\ due' = due \cup ((sales \ new) \cup (new \ sales))
  /\ dirty' = dirty \ {d}
  /\ UNCHANGED <<closed, closeDay, early, nightStore, rows, ledger>>

Post(d) ==
  /\ d \in due
  /\ ledger' = IF d \in sales THEN ledger \cup {d} ELSE ledger \ {d}
  /\ due' = due \ {d}
  /\ UNCHANGED <<closed, closeDay, early, nightStore, rows, dirty, sales>>

Next == Close \/ \E d \in Days : Import(d) \/ Rollup(d) \/ Post(d)
Spec == Init /\ [][Next]_vars

Quiet == dirty = {} /\ due = {}

\* Bad outcome 1: a check counts on two days.
AtMostOnce == dirty = {} => Cardinality(sales) <= 1
\* Bad outcome 2: a check counts before it closes.
OpenIsNoSale == ~closed => sales = {}
\* Bad outcome 3: a file holds the closed check, but no day counts it.
InFiles == {d \in Days : rows[d].present /\ rows[d].closed}
NotLost == (Quiet /\ InFiles /= {}) => sales /= {}
\* Bad outcome 5: the file of the correct day holds it, and a different day counts it.
RightDay == (Quiet /\ HomeDay \in InFiles)
              => \A d \in sales : d = HomeDay \/ (early /\ d = closeDay - 1)
\* Bad outcome 4: the books differ from the sales.
LedgerAgrees == Quiet => ledger = sales
=============================================================================
