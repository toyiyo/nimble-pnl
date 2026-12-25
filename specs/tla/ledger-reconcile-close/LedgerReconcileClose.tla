------------------------ MODULE LedgerReconcileClose ------------------------
(***************************************************************************)
(* One card account and one month. The statement ends before the month, so *)
(* the books have two parts: `ledger` through the statement date, and      *)
(* `late` after it. The close needs a proof of `ledger` only. It saves the *)
(* count of `late` as a warning. A bank account has no `late` lines.       *)
(* Six actors change the same state:                                       *)
(*   posters    change a line of the account (post, reverse, replace)      *)
(*   finisher   finishes the reconciliation, again after an undo           *)
(*   undoer     undoes the reconciliation                                  *)
(*   closer     runs the checklist and closes the month, with retries      *)
(*   reopener   reopens the month                                          *)
(*   next       finishes the next statement, also when the month is closed *)
(* SQL: supabase/migrations/20261226060000_ledger_reconcile_close.sql      *)
(* Lock: the advisory lock 'ledger_period:<restaurant>' of                 *)
(*   supabase/migrations/20261225100000_ledger_kernel.sql                  *)
(*   shared = ledger_assert_open_date, exclusive = ledger_lock_periods     *)
(* Each statement takes a new snapshot (READ COMMITTED), so a read and a   *)
(* commit are different steps.                                             *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Posters, MaxRuns,
  PosterLock,       \* a poster holds the shared lock from the date check to the commit
  CheckAfterLock,   \* the close reads the checklist after the exclusive lock
  FinishLock,       \* the finish holds the exclusive lock
  UndoLock,         \* the undo holds the exclusive lock
  UndoGuard,        \* the undo refuses when a closed month depends on the statement
  NewLineCheck      \* the checklist also sees a line that no report holds

Exclusive == {"finisher", "undoer", "closer", "reopener", "next"}
Actors == Posters \cup Exclusive

VARIABLES pc, runs, shared, excl, period, ledger, recon, proven, seen, bad,
          late, lateCleared, lateSeen, newLines

vars == <<pc, runs, shared, excl, period, ledger, recon, proven, seen, bad, late, lateCleared, lateSeen, newLines>>
card == <<late, lateCleared, lateSeen, newLines>>

\* The statement agrees with the books: no line changed after the finish.
Proved == recon = "completed" /\ proven = ledger

Init ==
  /\ pc = [a \in Actors |-> "idle"]
  /\ runs = [a \in Actors |-> 0]
  /\ shared = {} /\ excl = "none"
  /\ period = "open" /\ ledger = 1
  /\ recon = "in_progress" /\ proven = 0
  /\ seen = [a \in Actors |-> 0]
  /\ bad = {}
  /\ late = 0 /\ lateCleared = 0 /\ lateSeen = 0 /\ newLines = 0

Begin(a, next) == /\ pc[a] = "idle" /\ runs[a] < MaxRuns
                  /\ runs' = [runs EXCEPT ![a] = @ + 1]
                  /\ pc' = [pc EXCEPT ![a] = next]
CanShare == excl = "none"
CanExcl  == excl = "none" /\ shared = {}
Free(a)  == excl' = IF excl = a THEN "none" ELSE excl
End(a)   == pc' = [pc EXCEPT ![a] = "idle"]

---------------------------------------------------------------- \* poster
PostLock(p) ==
  /\ Begin(p, "check") /\ (PosterLock => CanShare)
  /\ shared' = IF PosterLock THEN shared \cup {p} ELSE shared
  /\ UNCHANGED <<excl, period, ledger, recon, proven, seen, bad, card>>
PostCheck(p) ==
  /\ pc[p] = "check"
  /\ IF period = "open"
       THEN pc' = [pc EXCEPT ![p] = "commit"] /\ UNCHANGED shared
       ELSE End(p) /\ shared' = shared \ {p}
  /\ UNCHANGED <<runs, excl, period, ledger, recon, proven, seen, bad, card>>
PostCommit(p) ==
  /\ pc[p] = "commit" /\ End(p) /\ shared' = shared \ {p}
  \* Change an old line, add a line on or before the statement date, or add a
  \* line after it.
  /\ \/ ledger' = ledger + 1 /\ UNCHANGED <<late, newLines>>
     \/ ledger' = ledger + 1 /\ newLines' = newLines + 1 /\ late' = late
     \/ late' = late + 1 /\ UNCHANGED <<ledger, newLines>>
  /\ bad' = IF period = "closed" THEN bad \cup {"entryInClosedMonth"} ELSE bad
  /\ UNCHANGED <<runs, excl, period, recon, proven, seen, lateCleared, lateSeen>>

-------------------------------------------------------------- \* finisher
FinishLockStep ==
  /\ Begin("finisher", "read") /\ (FinishLock => CanExcl)
  /\ excl' = IF FinishLock THEN "finisher" ELSE excl
  /\ UNCHANGED <<shared, period, ledger, recon, proven, seen, bad, card>>
FinishRead ==
  /\ pc["finisher"] = "read"
  /\ seen' = [seen EXCEPT !["finisher"] = ledger]
  /\ IF recon = "in_progress" THEN pc' = [pc EXCEPT !["finisher"] = "commit"] /\ UNCHANGED excl
                              ELSE End("finisher") /\ Free("finisher")
  /\ UNCHANGED <<runs, shared, period, ledger, recon, proven, bad, card>>
FinishCommit ==
  /\ pc["finisher"] = "commit" /\ End("finisher") /\ Free("finisher")
  /\ recon' = "completed" /\ proven' = seen["finisher"] /\ newLines' = 0
  /\ bad' = IF seen["finisher"] # ledger THEN bad \cup {"finishOnOldLedger"} ELSE bad
  /\ UNCHANGED <<runs, shared, period, ledger, seen, late, lateCleared, lateSeen>>

---------------------------------------------------------------- \* undoer
UndoLockStep ==
  /\ Begin("undoer", "read") /\ (UndoLock => CanExcl)
  /\ excl' = IF UndoLock THEN "undoer" ELSE excl
  /\ UNCHANGED <<shared, period, ledger, recon, proven, seen, bad, card>>
UndoRead ==
  /\ pc["undoer"] = "read"
  /\ IF recon = "completed" /\ (UndoGuard => period = "open")
       THEN pc' = [pc EXCEPT !["undoer"] = "commit"] /\ UNCHANGED excl
       ELSE End("undoer") /\ Free("undoer")
  /\ UNCHANGED <<runs, shared, period, ledger, recon, proven, seen, bad, card>>
UndoCommit ==
  /\ pc["undoer"] = "commit" /\ End("undoer") /\ Free("undoer")
  /\ recon' = "in_progress" /\ proven' = 0
  /\ UNCHANGED <<runs, shared, period, ledger, seen, bad, card>>

---------------------------------------------------------------- \* closer
\* seen = 1: each checklist item is done.
\* Without the new line check, the checklist compares only the lines of the report.
Checklist == IF recon = "completed" /\ (proven = ledger \/ (~NewLineCheck /\ proven + newLines = ledger)) THEN 1 ELSE 0
CloseStart ==
  /\ Begin("closer", IF CheckAfterLock THEN "read" ELSE "lock")
  /\ (CheckAfterLock => CanExcl)
  /\ excl' = IF CheckAfterLock THEN "closer" ELSE excl
  /\ seen' = [seen EXCEPT !["closer"] = Checklist] /\ lateSeen' = late - lateCleared
  /\ UNCHANGED <<shared, period, ledger, recon, proven, bad, late, lateCleared, newLines>>
CloseLateLock ==
  /\ pc["closer"] = "lock" /\ CanExcl /\ excl' = "closer"
  /\ pc' = [pc EXCEPT !["closer"] = "commit"]
  /\ UNCHANGED <<runs, shared, period, ledger, recon, proven, seen, bad, card>>
CloseRead ==
  /\ pc["closer"] = "read"
  /\ seen' = [seen EXCEPT !["closer"] = Checklist] /\ lateSeen' = late - lateCleared
  /\ pc' = [pc EXCEPT !["closer"] = "commit"]
  /\ UNCHANGED <<runs, shared, excl, period, ledger, recon, proven, bad, late, lateCleared, newLines>>
CloseCommit ==
  /\ pc["closer"] = "commit" /\ End("closer") /\ Free("closer")
  /\ IF seen["closer"] = 1 /\ period = "open"
       THEN /\ period' = "closed"
            /\ bad' = bad \cup (IF Proved THEN {} ELSE {"staleChecklist"})
                          \cup (IF lateSeen = late - lateCleared THEN {} ELSE {"staleWarning"})
       ELSE UNCHANGED <<period, bad, card>>
  /\ UNCHANGED <<runs, shared, ledger, recon, proven, seen, card>>

-------------------------------------------------------------- \* reopener
ReopenLock ==
  /\ Begin("reopener", "commit") /\ CanExcl /\ excl' = "reopener"
  /\ UNCHANGED <<shared, period, ledger, recon, proven, seen, bad, card>>
ReopenCommit ==
  /\ pc["reopener"] = "commit" /\ End("reopener") /\ Free("reopener")
  /\ period' = "open"
  /\ UNCHANGED <<runs, shared, ledger, recon, proven, seen, bad, card>>

------------------------------------------------------------------ \* next
\* A clear mark is not a ledger entry, so a closed month does not refuse it.
NextLock ==
  /\ Begin("next", "commit") /\ CanExcl /\ excl' = "next"
  /\ UNCHANGED <<shared, period, ledger, recon, proven, seen, bad, card>>
NextCommit ==
  /\ pc["next"] = "commit" /\ End("next") /\ Free("next")
  /\ lateCleared' = IF Proved THEN late ELSE lateCleared
  /\ UNCHANGED <<runs, shared, period, ledger, recon, proven, seen, bad, late, lateSeen, newLines>>

Done == (\A a \in Actors : pc[a] = "idle" /\ runs[a] = MaxRuns) /\ UNCHANGED vars

Next == \/ \E p \in Posters : PostLock(p) \/ PostCheck(p) \/ PostCommit(p)
        \/ FinishLockStep \/ FinishRead \/ FinishCommit
        \/ UndoLockStep \/ UndoRead \/ UndoCommit
        \/ CloseStart \/ CloseLateLock \/ CloseRead \/ CloseCommit
        \/ ReopenLock \/ ReopenCommit \/ NextLock \/ NextCommit \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: an entry commits in a closed month.
NoEntryInClosedMonth == "entryInClosedMonth" \notin bad
\* Bad outcome 2: the month closes on a checklist that is no longer true.
NoStaleChecklist == "staleChecklist" \notin bad
\* Bad outcome 3: a reconciliation completes on a ledger that changed.
NoFinishOnOldLedger == "finishOnOldLedger" \notin bad
\* Bad outcome 4: a closed month has an account that is not proved.
ClosedMonthIsProved == period = "closed" => Proved
\* Bad outcome 5: the history has a wrong count of the card lines after the statement.
NoStaleWarning == "staleWarning" \notin bad
=============================================================================
