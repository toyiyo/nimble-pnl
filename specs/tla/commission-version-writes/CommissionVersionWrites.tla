---------------------- MODULE CommissionVersionWrites ----------------------
(***************************************************************************)
(* Model of two managers who edit the dated versions of ONE commission     *)
(* rule (commission_rules) or ONE POS login match (pos_employee_links).    *)
(*                                                                         *)
(* Both tables keep one row for each (key, effective_from). A manager      *)
(* reads the versions (useCommissionRules, list_pos_logins), changes one   *)
(* in a dialog, then saves. The read and the save are two requests, so the *)
(* other manager can save between them (READ COMMITTED, no lock).          *)
(*                                                                         *)
(* Guarded = FALSE is the first PR #916 save: one upsert with              *)
(*   ON CONFLICT DO UPDATE (src/hooks/useCommissions.ts, useSave-          *)
(*   CommissionRules and useSavePosLink, before the fix). TLC finds a      *)
(*   version that a manager overwrites without having seen it.             *)
(* Guarded = TRUE is the fixed save (a compare-and-swap):                  *)
(*   - a version the manager did not see: INSERT ... ON CONFLICT DO        *)
(*     NOTHING. No row back means that another manager saved first.       *)
(*   - a version the manager saw: UPDATE ... WHERE the row still has the   *)
(*     values that the manager saw. No row back means a conflict.          *)
(*   Each of these is one statement. Postgres re-checks the WHERE on the   *)
(*   newest row version after a row lock wait, so each save is one atomic  *)
(*   step here.                                                            *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Editors,   \* the managers, e.g. {"a", "b"}
          Dates,     \* effective_from values of the versions, e.g. {1, 2}
          Values,    \* version contents: a rate, or an employee match
          Guarded    \* TRUE = compare-and-swap save; FALSE = blind upsert

None == "none"   \* no row on this date

VARIABLES table,  \* table[d] = the content of the version on date d, or None
          pc,     \* pc[e] \in {"idle", "read", "done", "conflict"}
          seen,   \* seen[e] = the copy of table that manager e read
          lost    \* ghost: TRUE once a save overwrote a version its writer did not see

vars == <<table, pc, seen, lost>>

TypeOK == /\ table \in [Dates -> Values \cup {None}]
          /\ pc \in [Editors -> {"idle", "read", "done", "conflict"}]
          /\ seen \in [Editors -> [Dates -> Values \cup {None}]]
          /\ lost \in BOOLEAN

Init == /\ table = [d \in Dates |-> None]
        /\ pc = [e \in Editors |-> "idle"]
        /\ seen = [e \in Editors |-> [d \in Dates |-> None]]
        /\ lost = FALSE

\* The page reads the versions. A refetch (window focus, staleTime 30 s)
\* can read again before the save.
Read(e) == /\ pc[e] \in {"idle", "read"}
           /\ seen' = [seen EXCEPT ![e] = table]
           /\ pc' = [pc EXCEPT ![e] = "read"]
           /\ UNCHANGED <<table, lost>>

\* The manager saves content v on date d. The dialog sends a change only.
Save(e, d, v) ==
  /\ pc[e] = "read"
  /\ v # seen[e][d]
  /\ LET swap == table[d] = seen[e][d]   \* the row still holds what e saw
     IN IF Guarded /\ ~swap
          THEN /\ pc' = [pc EXCEPT ![e] = "conflict"]
               /\ UNCHANGED <<table, lost>>
          ELSE /\ table' = [table EXCEPT ![d] = v]
               /\ pc' = [pc EXCEPT ![e] = "done"]
               /\ lost' = (lost \/ ~swap)
  /\ UNCHANGED seen

\* The conflict toast refreshes the list. The manager can then try again.
Retry(e) == /\ pc[e] = "conflict"
            /\ pc' = [pc EXCEPT ![e] = "idle"]
            /\ UNCHANGED <<table, seen, lost>>

\* A manager can edit again after a save.
Again(e) == /\ pc[e] = "done"
            /\ pc' = [pc EXCEPT ![e] = "idle"]
            /\ UNCHANGED <<table, seen, lost>>

Next == \E e \in Editors :
          \/ Read(e)
          \/ Retry(e)
          \/ Again(e)
          \/ \E d \in Dates, v \in Values : Save(e, d, v)

Spec == Init /\ [][Next]_vars

\* The bad outcome: a saved version disappears, and the manager who replaced
\* it never saw it. Payroll then pays a rate or a person that nobody chose
\* with full knowledge, and the UI shows no message.
NoBlindOverwrite == ~lost
=============================================================================
