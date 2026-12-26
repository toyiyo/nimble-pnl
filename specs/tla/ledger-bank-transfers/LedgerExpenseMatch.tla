------------------------- MODULE LedgerExpenseMatch -------------------------
(***************************************************************************)
(* Two callers match one of two open expenses to one of two bank lines.    *)
(* The callers are a user, a second user, or the auto-link sweep.          *)
(* A caller can lose the reply and send the same request again.            *)
(* SQL: confirm_pending_outflow_match in                                   *)
(*   supabase/migrations/20261226040300_bank_review.sql                    *)
(*   Lock order: the expense row, then the bank row. This is the order of  *)
(*   auto_link_pending_outflows_internal and unlink_pending_outflow.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Callers, MaxTries, UseLocks, CheckLine

Expenses == {"e1", "e2"}
BankLines == {"b1", "b2"}
Nobody == "nobody"

VARIABLES links, owner, pc, want, seen, tries
vars == <<links, owner, pc, want, seen, tries>>

Init ==
  /\ links = {}
  /\ owner = [r \in Expenses \cup BankLines |-> Nobody]
  /\ pc = [c \in Callers |-> "idle"]
  /\ want \in [Callers -> Expenses \X BankLines]
  /\ seen = [c \in Callers |-> {}]
  /\ tries = [c \in Callers |-> 0]

Take(c, r, from, to) ==
  /\ pc[c] = from
  /\ IF UseLocks THEN owner[r] = Nobody /\ owner' = [owner EXCEPT ![r] = c]
                 ELSE UNCHANGED owner
  /\ pc' = [pc EXCEPT ![c] = to]

Start(c) ==
  /\ pc[c] = "idle" /\ tries[c] < MaxTries
  /\ tries' = [tries EXCEPT ![c] = @ + 1]
  /\ pc' = [pc EXCEPT ![c] = "lockExpense"]
  /\ UNCHANGED <<links, owner, want, seen>>
LockExpense(c) == Take(c, want[c][1], "lockExpense", "lockLine")
                  /\ UNCHANGED <<links, want, seen, tries>>
LockLine(c) == Take(c, want[c][2], "lockLine", "read")
               /\ UNCHANGED <<links, want, seen, tries>>
Read(c) ==
  /\ pc[c] = "read"
  /\ seen' = [seen EXCEPT ![c] = links]
  /\ pc' = [pc EXCEPT ![c] = "commit"]
  /\ UNCHANGED <<links, owner, want, tries>>
Busy(c) == \/ \E l \in seen[c] : l[1] = want[c][1]
           \/ CheckLine /\ \E l \in seen[c] : l[2] = want[c][2]
Commit(c) ==
  /\ pc[c] = "commit"
  /\ links' = IF Busy(c) THEN links ELSE links \cup {want[c]}
  /\ owner' = [r \in DOMAIN owner |-> IF owner[r] = c THEN Nobody ELSE owner[r]]
  /\ pc' = [pc EXCEPT ![c] = "idle"]
  /\ UNCHANGED <<want, seen, tries>>
Done == /\ \A c \in Callers : pc[c] = "idle" /\ tries[c] = MaxTries
        /\ UNCHANGED vars

Next == (\E c \in Callers : Start(c) \/ LockExpense(c) \/ LockLine(c) \/ Read(c) \/ Commit(c)) \/ Done
Spec == Init /\ [][Next]_vars

\* Bad outcome 1: two bank lines count one expense.
ExpenseOnce == \A a, b \in links : a[1] = b[1] => a = b
\* Bad outcome 2: one bank line closes two expenses.
LineOnce == \A a, b \in links : a[2] = b[2] => a = b
=============================================================================
