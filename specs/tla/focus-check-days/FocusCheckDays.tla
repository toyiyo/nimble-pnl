--------------------------- MODULE FocusCheckDays ---------------------------
(***************************************************************************)
(* ONE Focus check that opens on day 1 and can stay open for days.         *)
(* SQL: supabase/migrations/20261226020000_focus_check_status.sql          *)
(*                                                                         *)
(* The daily file of a day can hold the check also when the check does not *)
(* belong to that day: this is the repeated check error. Only one thing is *)
(* sure: after the close, the file of the correct business day holds it.   *)
(*                                                                         *)
(* Actors: the store (closes the check), the import of a day and the       *)
(* import of an old day again, the 5-minute rollup, the ledger posting.    *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS LastDay,
          UseCloseRule,   \* a check counts only near the day that it closes
          UseOneFileRule, \* two files with the same check: one of them counts
          UseNeighbors    \* the rollup of a day also reads the day on each side

Days == 1..LastDay

VARIABLES closed, closeDay, early, nightStore,  \* the store
          rows,                                 \* focus_orders, one for each file
          dirty, sales, due, ledger, freshAfterClose

vars == <<closed, closeDay, early, nightStore, rows, dirty, sales, due, ledger, freshAfterClose>>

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
  /\ freshAfterClose = {}

\* The business day of the close, as Focus sees it.
HomeDay == IF early /\ nightStore THEN closeDay - 1 ELSE closeDay

Close ==
  /\ ~closed /\ closed' = TRUE
  /\ UNCHANGED <<closeDay, early, nightStore, rows, dirty, sales, due, ledger, freshAfterClose>>

Import(d) ==
  \E inFile \in BOOLEAN :
    /\ (closed /\ d = HomeDay) => inFile
    /\ rows' = [rows EXCEPT ![d] = IF inFile THEN [present |-> TRUE, closed |-> closed] ELSE Absent]
    /\ dirty' = dirty \cup {d}
    /\ freshAfterClose' = IF closed THEN freshAfterClose \cup {d} ELSE freshAfterClose
    /\ UNCHANGED <<closed, closeDay, early, nightStore, sales, due, ledger>>

\* The close is on the day of the file, or in the early hours of the next day.
Eligible(d) ==
  /\ rows[d].present
  /\ UseCloseRule => /\ rows[d].closed
                     /\ d = closeDay \/ (early /\ d = closeDay - 1)

\* An early close can be in two files. The file of the day before wins.
Counts(d) ==
  /\ Eligible(d)
  /\ (UseOneFileRule /\ early /\ d = closeDay /\ d > 1) => ~Eligible(d - 1)

Rollup(d) ==
  /\ d \in dirty
  /\ LET scope == IF UseNeighbors THEN {x \in Days : x + 1 >= d /\ x <= d + 1} ELSE {d}
         new == (sales \ scope) \cup {x \in scope : Counts(x)}
     IN /\ sales' = new
        /\ due' = due \cup ((sales \ new) \cup (new \ sales))
  /\ dirty' = dirty \ {d}
  /\ UNCHANGED <<closed, closeDay, early, nightStore, rows, ledger, freshAfterClose>>

Post(d) ==
  /\ d \in due
  /\ ledger' = IF d \in sales THEN ledger \cup {d} ELSE ledger \ {d}
  /\ due' = due \ {d}
  /\ UNCHANGED <<closed, closeDay, early, nightStore, rows, dirty, sales, freshAfterClose>>

Next == Close \/ \E d \in Days : Import(d) \/ Rollup(d) \/ Post(d)
Spec == Init /\ [][Next]_vars

Quiet == dirty = {} /\ due = {}

\* Bad outcome 1: a check counts on two days.
AtMostOnce == dirty = {} => Cardinality(sales) <= 1
\* Bad outcome 2: a check counts before it closes.
OpenIsNoSale == ~closed => sales = {}
\* Bad outcome 3: a closed check is lost, or is on the wrong day.
NotLost == (Quiet /\ closed /\ HomeDay \in freshAfterClose)
             => \E d \in sales : d = HomeDay \/ (early /\ d = closeDay - 1)
\* Bad outcome 4: the books differ from the sales.
LedgerAgrees == Quiet => ledger = sales
=============================================================================
