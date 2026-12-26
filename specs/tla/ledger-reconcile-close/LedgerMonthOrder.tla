-------------------------- MODULE LedgerMonthOrder --------------------------
(***************************************************************************)
(* Months close in order and reopen in the opposite order. An entry in an  *)
(* earlier month changes the balance sheet of each later month, so a       *)
(* closed month needs each earlier month closed.                           *)
(* SQL: supabase/migrations/20261226060000_ledger_reconcile_close.sql      *)
(*   closer m   -> close_fiscal_month   (exclusive period lock)            *)
(*   reopener m -> reopen_fiscal_month  (exclusive period lock)            *)
(*   poster     -> ledger_assert_open_date (shared period lock)            *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Posters, LastMonth, MaxRuns,
  CloseOrderCheck,   \* a close needs each earlier month closed
  ReopenOrderCheck,  \* a reopen needs each later month open
  CheckAfterLock     \* close and reopen read the periods after the lock

Months == 1..LastMonth
Changers == {"closer", "reopener"}
Actors == Posters \cup Changers

VARIABLES pc, runs, month, okSeen, shared, excl, closed, bad
vars == <<pc, runs, month, okSeen, shared, excl, closed, bad>>

Init ==
  /\ pc = [a \in Actors |-> "idle"] /\ runs = [a \in Actors |-> 0]
  /\ month = [a \in Actors |-> 1] /\ okSeen = [c \in Changers |-> FALSE]
  /\ shared = {} /\ excl = "none"
  /\ closed = [m \in Months |-> FALSE] /\ bad = FALSE

Allowed(c, m) ==
  IF c = "closer" THEN CloseOrderCheck => \A e \in Months : e < m => closed[e]
                  ELSE ReopenOrderCheck => \A l \in Months : l > m => ~closed[l]

PostStart(p, m) ==
  /\ pc[p] = "idle" /\ runs[p] < MaxRuns /\ excl = "none"
  /\ runs' = [runs EXCEPT ![p] = @ + 1] /\ month' = [month EXCEPT ![p] = m]
  /\ shared' = shared \cup {p} /\ pc' = [pc EXCEPT ![p] = "check"]
  /\ UNCHANGED <<okSeen, excl, closed, bad>>
PostCheck(p) ==
  /\ pc[p] = "check"
  /\ IF closed[month[p]] THEN pc' = [pc EXCEPT ![p] = "idle"] /\ shared' = shared \ {p}
                         ELSE pc' = [pc EXCEPT ![p] = "commit"] /\ UNCHANGED shared
  /\ UNCHANGED <<runs, month, okSeen, excl, closed, bad>>
PostCommit(p) ==
  /\ pc[p] = "commit" /\ pc' = [pc EXCEPT ![p] = "idle"] /\ shared' = shared \ {p}
  /\ bad' = (bad \/ \E m \in Months : m >= month[p] /\ closed[m])
  /\ UNCHANGED <<runs, month, okSeen, excl, closed>>

ChangeStart(c, m) ==
  /\ pc[c] = "idle" /\ runs[c] < MaxRuns
  /\ CheckAfterLock => (excl = "none" /\ shared = {})
  /\ excl' = IF CheckAfterLock THEN c ELSE excl
  /\ runs' = [runs EXCEPT ![c] = @ + 1] /\ month' = [month EXCEPT ![c] = m]
  /\ okSeen' = [okSeen EXCEPT ![c] = Allowed(c, m)]
  /\ pc' = [pc EXCEPT ![c] = IF CheckAfterLock THEN "read" ELSE "lock"]
  /\ UNCHANGED <<shared, closed, bad>>
ChangeLateLock(c) ==
  /\ pc[c] = "lock" /\ excl = "none" /\ shared = {} /\ excl' = c
  /\ pc' = [pc EXCEPT ![c] = "commit"]
  /\ UNCHANGED <<runs, month, okSeen, shared, closed, bad>>
ChangeRead(c) ==
  /\ pc[c] = "read" /\ okSeen' = [okSeen EXCEPT ![c] = Allowed(c, month[c])]
  /\ pc' = [pc EXCEPT ![c] = "commit"]
  /\ UNCHANGED <<runs, month, shared, excl, closed, bad>>
ChangeCommit(c) ==
  /\ pc[c] = "commit" /\ pc' = [pc EXCEPT ![c] = "idle"] /\ excl' = "none"
  /\ closed' = IF okSeen[c] THEN [closed EXCEPT ![month[c]] = (c = "closer")] ELSE closed
  /\ UNCHANGED <<runs, month, okSeen, shared, bad>>

Done == (\A a \in Actors : pc[a] = "idle" /\ runs[a] = MaxRuns) /\ UNCHANGED vars

Next == \/ \E p \in Posters : (\E m \in Months : PostStart(p, m)) \/ PostCheck(p) \/ PostCommit(p)
        \/ \E c \in Changers : (\E m \in Months : ChangeStart(c, m)) \/ ChangeLateLock(c)
                               \/ ChangeRead(c) \/ ChangeCommit(c)
        \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: a closed month comes after an open month.
ClosedInOrder == \A e, l \in Months : (e < l /\ closed[l]) => closed[e]
\* Bad outcome 2: an entry commits on or before a closed month.
NoEntryBeforeClosedMonth == ~bad
=============================================================================
