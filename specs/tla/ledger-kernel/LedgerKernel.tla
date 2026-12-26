---------------------------- MODULE LedgerKernel ----------------------------
(***************************************************************************)
(* Two callers replace the entry of ONE source record. A third actor       *)
(* closes the month. Each caller can lose its reply and retry.             *)
(* SQL: supabase/migrations/20261225100000_ledger_kernel.sql               *)
(*   LockPeriod  -> ledger_assert_open_date (shared advisory lock)         *)
(*   LockRef     -> ledger_lock_reference (exclusive advisory lock)        *)
(*   Read        -> the SELECT of the active entry                         *)
(*   Commit      -> reversal + new entry + COMMIT (locks end here)         *)
(* Each statement takes a new snapshot (READ COMMITTED).                   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Posters, MaxTries, UsePeriodLock, UseRefLock, UseNoOpCheck

VARIABLES pc, tries, seenActive, period, holders, closerPc,
          refOwner, entries, nextId, lateCommit

vars == <<pc, tries, seenActive, period, holders, closerPc,
          refOwner, entries, nextId, lateCommit>>

\* Each poster sends its own payload. A retry sends the same payload.
Active == {e \in entries : e.active}

Init ==
  /\ pc = [p \in Posters |-> "idle"]
  /\ tries = [p \in Posters |-> 0]
  /\ seenActive = [p \in Posters |-> {}]
  /\ period = "open"
  /\ holders = {}
  /\ closerPc = "idle"
  /\ refOwner = "none"
  /\ entries = {}
  /\ nextId = 1
  /\ lateCommit = FALSE

LockPeriod(p) ==
  /\ pc[p] = "idle" /\ tries[p] < MaxTries
  /\ UsePeriodLock => closerPc # "holding"
  /\ holders' = IF UsePeriodLock THEN holders \cup {p} ELSE holders
  /\ tries' = [tries EXCEPT ![p] = @ + 1]
  /\ pc' = [pc EXCEPT ![p] = "checkPeriod"]
  /\ UNCHANGED <<seenActive, period, closerPc, refOwner, entries, nextId, lateCommit>>

CheckPeriod(p) ==
  /\ pc[p] = "checkPeriod"
  /\ IF period = "open"
       THEN pc' = [pc EXCEPT ![p] = "lockRef"] /\ holders' = holders
       ELSE pc' = [pc EXCEPT ![p] = "idle"] /\ holders' = holders \ {p}
  /\ UNCHANGED <<tries, seenActive, period, closerPc, refOwner, entries, nextId, lateCommit>>

LockRef(p) ==
  /\ pc[p] = "lockRef"
  /\ UseRefLock => refOwner = "none"
  /\ refOwner' = IF UseRefLock THEN p ELSE refOwner
  /\ pc' = [pc EXCEPT ![p] = "read"]
  /\ UNCHANGED <<tries, seenActive, period, holders, closerPc, entries, nextId, lateCommit>>

Read(p) ==
  /\ pc[p] = "read"
  /\ seenActive' = [seenActive EXCEPT ![p] = Active]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<tries, period, holders, closerPc, refOwner, entries, nextId, lateCommit>>

Same(p) == UseNoOpCheck /\ \E e \in seenActive[p] : e.payload = p

Commit(p) ==
  /\ pc[p] = "commit"
  /\ IF Same(p)
       THEN UNCHANGED <<entries, nextId, lateCommit>>
       ELSE /\ entries' = {IF e \in seenActive[p] THEN [e EXCEPT !.active = FALSE] ELSE e : e \in entries}
                           \cup {[id |-> nextId, payload |-> p, active |-> TRUE,
                                  replaced |-> {e.payload : e \in seenActive[p]}]}
            /\ nextId' = nextId + 1
            /\ lateCommit' = (lateCommit \/ period = "closed")
  /\ holders' = holders \ {p}
  /\ refOwner' = IF refOwner = p THEN "none" ELSE refOwner
  /\ pc' = [pc EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<tries, seenActive, period, closerPc>>

\* The close takes the exclusive lock, so it waits for each open poster.
CloseLock ==
  /\ closerPc = "idle" /\ period = "open"
  /\ UsePeriodLock => holders = {}
  /\ closerPc' = "holding"
  /\ UNCHANGED <<pc, tries, seenActive, period, holders, refOwner, entries, nextId, lateCommit>>

CloseCommit ==
  /\ closerPc = "holding"
  /\ period' = "closed" /\ closerPc' = "done"
  /\ UNCHANGED <<pc, tries, seenActive, holders, refOwner, entries, nextId, lateCommit>>

Done ==
  /\ \A p \in Posters : pc[p] = "idle" /\ tries[p] = MaxTries
  /\ closerPc = "done"
  /\ UNCHANGED vars

Next == \/ \E p \in Posters : LockPeriod(p) \/ CheckPeriod(p) \/ LockRef(p) \/ Read(p) \/ Commit(p)
        \/ CloseLock \/ CloseCommit \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: one source record has two active entries.
OneActiveEntry == Cardinality(Active) <= 1
\* Bad outcome 2: an entry commits into a month that is already closed.
NoCommitAfterClose == ~lateCommit
\* Bad outcome 3: a retry with the same payload replaces its own entry.
RetryAddsNothing == \A e \in entries : e.payload \notin e.replaced
=============================================================================
