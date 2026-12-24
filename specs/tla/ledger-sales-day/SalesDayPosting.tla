------------------------- MODULE SalesDayPosting -------------------------
(***************************************************************************)
(* The daily sales entry for ONE restaurant, day and register source.      *)
(* SQL: supabase/migrations/20261226020100_sales_day_posting.sql           *)
(*                                                                         *)
(* Actors that run at the same time:                                       *)
(*   Syncs   - register syncs. Each changes the source rows and writes one *)
(*             change mark in the same transaction (trigger).              *)
(*   Posters - the cron job and the user action (_post_pos_sales_day).     *)
(*   Setup   - the owner sets the start date and marks the days that       *)
(*             already have sales (save_sales_posting_settings).           *)
(*   Closer  - closes the month, then opens it again.                      *)
(*                                                                         *)
(* Each statement takes a new snapshot (READ COMMITTED). The kernel is not *)
(* modelled again: specs/tla/ledger-kernel proves one active entry.        *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Syncs, Posters,
          DequeueFirst,    \* delete the marks BEFORE the read of the source
          UseDayLock,      \* lock the pos_sales_days row
          UseSetupLock,    \* syncs share a lock that the setup takes alone
          UsePeriodLock,   \* the kernel period lock
          RetryOnReopen    \* a waiting day is due when its month is open

VARIABLES syncPc, syncSees, src, marks, enabled, setupPc, setupSees,
          pc, deq, seen, sawOpen, dayOwner, periodHolders,
          period, closerPc, posted, waiting, lateCommit

vars == <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees,
          pc, deq, seen, sawOpen, dayOwner, periodHolders,
          period, closerPc, posted, waiting, lateCommit>>

Init ==
  /\ syncPc = [s \in Syncs |-> "idle"]
  /\ syncSees = [s \in Syncs |-> FALSE]
  /\ src = {}                 \* the syncs whose rows are committed
  /\ marks = {}               \* pos_sales_day_changes
  /\ enabled = FALSE          \* a sales_posting_settings row exists
  /\ setupPc = "idle"
  /\ setupSees = {}
  /\ pc = [p \in Posters |-> "idle"]
  /\ deq = [p \in Posters |-> {}]
  /\ seen = [p \in Posters |-> {}]
  /\ sawOpen = [p \in Posters |-> TRUE]
  /\ dayOwner = "none"
  /\ periodHolders = {}
  /\ period = "open"
  /\ closerPc = "idle"
  /\ posted = {}              \* the content of the active entry
  /\ waiting = FALSE          \* status waiting_closed_month
  /\ lateCommit = FALSE

InSync == {s \in Syncs : syncPc[s] = "open"}

(* ---- register sync ---- *)
SyncWrite(s) ==
  /\ syncPc[s] = "idle"
  /\ UseSetupLock => setupPc # "holding"
  /\ syncPc' = [syncPc EXCEPT ![s] = "open"]
  /\ syncSees' = [syncSees EXCEPT ![s] = enabled]
  /\ UNCHANGED <<src, marks, enabled, setupPc, setupSees, pc, deq, seen, sawOpen,
                 dayOwner, periodHolders, period, closerPc, posted, waiting, lateCommit>>

\* The rows and the mark become visible together.
SyncCommit(s) ==
  /\ syncPc[s] = "open"
  /\ syncPc' = [syncPc EXCEPT ![s] = "done"]
  /\ src' = src \cup {s}
  /\ marks' = IF syncSees[s] THEN marks \cup {s} ELSE marks
  /\ UNCHANGED <<syncSees, enabled, setupPc, setupSees, pc, deq, seen, sawOpen,
                 dayOwner, periodHolders, period, closerPc, posted, waiting, lateCommit>>

(* ---- the owner sets the start date ---- *)
SetupRead ==
  /\ setupPc = "idle"
  /\ UseSetupLock => InSync = {}
  /\ setupPc' = "holding"
  /\ setupSees' = src
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, pc, deq, seen, sawOpen,
                 dayOwner, periodHolders, period, closerPc, posted, waiting, lateCommit>>

SetupCommit ==
  /\ setupPc = "holding"
  /\ setupPc' = "done"
  /\ enabled' = TRUE
  /\ marks' = IF setupSees # {} THEN marks \cup {"backfill"} ELSE marks
  /\ UNCHANGED <<syncPc, syncSees, src, setupSees, pc, deq, seen, sawOpen,
                 dayOwner, periodHolders, period, closerPc, posted, waiting, lateCommit>>

(* ---- cron job and user action ---- *)
Due == marks # {} \/ (RetryOnReopen /\ waiting /\ period = "open")

\* The cron job skips a locked day. The user action waits for the lock. Both
\* can start only when the day is free, so one action is enough.
LockDay(p) ==
  /\ pc[p] = "idle" /\ enabled /\ Due
  /\ UseDayLock => dayOwner = "none"
  /\ dayOwner' = IF UseDayLock THEN p ELSE dayOwner
  /\ pc' = [pc EXCEPT ![p] = "first"]
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees, deq, seen,
                 sawOpen, periodHolders, period, closerPc, posted, waiting, lateCommit>>

First(p) ==
  /\ pc[p] = "first"
  /\ IF DequeueFirst
       THEN deq' = [deq EXCEPT ![p] = marks] /\ seen' = seen
       ELSE seen' = [seen EXCEPT ![p] = src] /\ deq' = deq
  /\ pc' = [pc EXCEPT ![p] = "second"]
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees, sawOpen,
                 dayOwner, periodHolders, period, closerPc, posted, waiting, lateCommit>>

Second(p) ==
  /\ pc[p] = "second"
  /\ IF DequeueFirst
       THEN seen' = [seen EXCEPT ![p] = src] /\ deq' = deq
       ELSE deq' = [deq EXCEPT ![p] = marks] /\ seen' = seen
  /\ pc' = [pc EXCEPT ![p] = "period"]
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees, sawOpen,
                 dayOwner, periodHolders, period, closerPc, posted, waiting, lateCommit>>

CheckPeriod(p) ==
  /\ pc[p] = "period"
  /\ UsePeriodLock => closerPc # "holding"
  /\ periodHolders' = IF UsePeriodLock THEN periodHolders \cup {p} ELSE periodHolders
  /\ sawOpen' = [sawOpen EXCEPT ![p] = (period = "open")]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees, deq, seen,
                 dayOwner, period, closerPc, posted, waiting, lateCommit>>

Release(p) ==
  /\ pc' = [pc EXCEPT ![p] = "idle"]
  /\ deq' = [deq EXCEPT ![p] = {}]
  /\ seen' = [seen EXCEPT ![p] = {}]
  /\ sawOpen' = [sawOpen EXCEPT ![p] = TRUE]
  /\ dayOwner' = IF dayOwner = p THEN "none" ELSE dayOwner
  /\ periodHolders' = periodHolders \ {p}

Commit(p) ==
  /\ pc[p] = "commit"
  /\ marks' = marks \ deq[p]
  /\ IF sawOpen[p] \/ seen[p] = posted
       THEN /\ posted' = seen[p] /\ waiting' = FALSE
            /\ lateCommit' = (lateCommit \/ (period = "closed" /\ seen[p] # posted))
       ELSE posted' = posted /\ waiting' = TRUE /\ lateCommit' = lateCommit
  /\ Release(p)
  /\ UNCHANGED <<syncPc, syncSees, src, enabled, setupPc, setupSees, period, closerPc>>

\* A timeout or an error. The marks come back, because the delete rolls back.
Abort(p) ==
  /\ pc[p] \in {"second", "commit"}
  /\ Release(p)
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees,
                 period, closerPc, posted, waiting, lateCommit>>

(* ---- month close, then reopen ---- *)
CloseLock ==
  /\ closerPc \in {"idle", "closed"}
  /\ UsePeriodLock => periodHolders = {}
  /\ closerPc' = "holding"
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees, pc, deq, seen,
                 sawOpen, dayOwner, periodHolders, period, posted, waiting, lateCommit>>

CloseCommit ==
  /\ closerPc = "holding"
  /\ period' = IF period = "open" THEN "closed" ELSE "open"
  /\ closerPc' = IF period = "open" THEN "closed" ELSE "done"
  /\ UNCHANGED <<syncPc, syncSees, src, marks, enabled, setupPc, setupSees, pc, deq, seen,
                 sawOpen, dayOwner, periodHolders, posted, waiting, lateCommit>>

Quiet ==
  /\ \A s \in Syncs : syncPc[s] = "done"
  /\ \A p \in Posters : pc[p] = "idle"
  /\ setupPc = "done"
  /\ closerPc # "holding"
  /\ ~Due

Rest == Quiet /\ UNCHANGED vars

Next ==
  \/ \E s \in Syncs : SyncWrite(s) \/ SyncCommit(s)
  \/ SetupRead \/ SetupCommit
  \/ \E p \in Posters : LockDay(p) \/ First(p) \/ Second(p) \/ CheckPeriod(p)
                        \/ Commit(p) \/ Abort(p)
  \/ CloseLock \/ CloseCommit \/ Rest

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: nothing is due, and the books do not show the register.
NoLostChange ==
  Quiet => (posted = src \/ (period = "closed" /\ waiting))
\* Bad outcome 2: new sales commit into a month that is already closed.
NoCommitAfterClose == ~lateCommit
=============================================================================
