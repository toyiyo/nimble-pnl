------------------------- MODULE LedgerManualEntry -------------------------
(***************************************************************************)
(* ONE request id. The connector or the browser can lose the reply and     *)
(* send the same request again, also at the same time. A second user can   *)
(* reverse the entry between two sends. The entry can be a pair: the entry *)
(* and its automatic reversal on the first day of the next month.          *)
(* SQL: create_manual_journal_entry and reverse_user_journal_entry in      *)
(* supabase/migrations/20261226050000_journal_entries.sql                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Senders, Reversers, UseRefLock, UseAnyEntryCheck, UsePairReverse

VARIABLES pc, refOwner, found, firsts, firstActive, secondActive, revSaw

vars == <<pc, refOwner, found, firsts, firstActive, secondActive, revSaw>>

Procs == Senders \cup Reversers

Init ==
  /\ pc = [p \in Procs |-> "start"]
  /\ refOwner = "none"
  /\ found = [s \in Senders |-> FALSE]
  /\ firsts = 0                      \* how many times the pair was posted
  /\ firstActive = FALSE /\ secondActive = FALSE
  /\ revSaw = [r \in Reversers |-> FALSE]

LockRef(s) ==
  /\ pc[s] = "start" /\ (UseRefLock => refOwner = "none")
  /\ refOwner' = IF UseRefLock THEN s ELSE refOwner
  /\ pc' = [pc EXCEPT ![s] = "check"]
  /\ UNCHANGED <<found, firsts, firstActive, secondActive, revSaw>>

\* With the guard, the check also finds a reversed entry.
Check(s) ==
  /\ pc[s] = "check"
  /\ found' = [found EXCEPT ![s] = IF UseAnyEntryCheck THEN firsts > 0 ELSE firstActive]
  /\ pc' = [pc EXCEPT ![s] = "commit"]
  /\ UNCHANGED <<refOwner, firsts, firstActive, secondActive, revSaw>>

\* The two entries post in one transaction. The kernel index refuses a
\* second active entry, so a sender that lost the race posts nothing.
Commit(s) ==
  /\ pc[s] = "commit"
  /\ IF found[s] \/ firstActive
       THEN UNCHANGED <<firsts, firstActive, secondActive>>
       ELSE firsts' = firsts + 1 /\ firstActive' = TRUE /\ secondActive' = TRUE
  /\ refOwner' = IF refOwner = s THEN "none" ELSE refOwner
  /\ pc' = [pc EXCEPT ![s] = "done"]
  /\ UNCHANGED <<found, revSaw>>

RevRead(r) ==
  /\ pc[r] = "start" /\ firsts > 0
  /\ revSaw' = [revSaw EXCEPT ![r] = firstActive]
  /\ pc' = [pc EXCEPT ![r] = "commit"]
  /\ UNCHANGED <<refOwner, found, firsts, firstActive, secondActive>>

\* The kernel locks each entry row and returns the first reversal on a repeat.
RevCommit(r) ==
  /\ pc[r] = "commit"
  /\ firstActive' = IF revSaw[r] THEN FALSE ELSE firstActive
  /\ secondActive' = IF revSaw[r] /\ UsePairReverse THEN FALSE ELSE secondActive
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<refOwner, found, firsts, revSaw>>

Next == \/ \E s \in Senders : LockRef(s) \/ Check(s) \/ Commit(s)
        \/ \E r \in Reversers : RevRead(r) \/ RevCommit(r)
        \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: a retry posts again, also after a reversal.
NoRepost == firsts <= 1
\* Bad outcome 2: one month has the entry and the other month does not.
PairTogether == firstActive = secondActive
=============================================================================
