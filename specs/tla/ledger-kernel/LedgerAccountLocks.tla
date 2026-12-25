------------------------- MODULE LedgerAccountLocks -------------------------
(***************************************************************************)
(* Each writer changes the category of its own bank line, so the source    *)
(* and reference locks do not order the writers. Only the account row      *)
(* locks are shared.                                                       *)
(* SQL: replace_journal_entry and ledger_refresh_balances in               *)
(*   supabase/migrations/20261225100000_ledger_kernel.sql                  *)
(* OneRefresh = TRUE:  one sorted refresh of all the accounts.             *)
(* OneRefresh = FALSE: a refresh for the reversal, then one for the new    *)
(*                     entry. Each one is sorted, but the pair is not.     *)
(* A row lock stays until COMMIT. TLC finds a deadlock as a state with no  *)
(* next step.                                                              *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Writers, Categories, Cash, OneRefresh

Accounts == Categories \cup {Cash}

VARIABLES plan, owner, done
vars == <<plan, owner, done>>

RECURSIVE Sorted(_)
Sorted(S) ==
  IF S = {} THEN <<>>
  ELSE LET m == CHOOSE x \in S : \A y \in S : x <= y
       IN <<m>> \o Sorted(S \ {m})

LockPlan(old, new) ==
  IF OneRefresh THEN Sorted({old, new, Cash})
  ELSE Sorted({old, Cash}) \o Sorted({new, Cash})

Init ==
  /\ \E old, new \in [Writers -> Categories] :
       /\ \A w \in Writers : old[w] /= new[w]
       /\ plan = [w \in Writers |-> LockPlan(old[w], new[w])]
  /\ owner = [a \in Accounts |-> "none"]
  /\ done = {}

Lock(w) ==
  /\ plan[w] /= <<>>
  /\ owner[Head(plan[w])] \in {"none", w}
  /\ owner' = [owner EXCEPT ![Head(plan[w])] = w]
  /\ plan' = [plan EXCEPT ![w] = Tail(@)]
  /\ UNCHANGED done

Commit(w) ==
  /\ plan[w] = <<>>
  /\ w \notin done
  /\ done' = done \cup {w}
  /\ owner' = [a \in Accounts |-> IF owner[a] = w THEN "none" ELSE owner[a]]
  /\ UNCHANGED plan

Finished == done = Writers /\ UNCHANGED vars

Next == (\E w \in Writers : Lock(w) \/ Commit(w)) \/ Finished
Spec == Init /\ [][Next]_vars

\* Two writers that wait for each other. The check names the fault, so it does
\* not depend on the deadlock option of TLC.
Waits(a, b) == plan[a] /= <<>> /\ owner[Head(plan[a])] = b
NoDeadlock == \A a, b \in Writers : a /= b => ~(Waits(a, b) /\ Waits(b, a))
=============================================================================
