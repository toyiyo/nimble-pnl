---------------------------- MODULE LedgerPayroll ----------------------------
(***************************************************************************)
(* Four users import files for ONE payroll. A user matches ONE bank line   *)
(* to it, with two requests. Each caller can lose the reply and retry.     *)
(* SQL: supabase/migrations/20261226070000_payroll_ledger.sql              *)
(*   ILock   -> INSERT .. ON CONFLICT DO NOTHING, SELECT .. FOR UPDATE     *)
(*   ICommit -> compare, post or replace, COMMIT                           *)
(*   MLock   -> lock the payroll row, then the bank line; read             *)
(*   MCommit -> check the open amount, replace the match rows, COMMIT      *)
(* A file is its net pay: 1, 3 or 4. The bank line has the amount 2.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Importers, Matchers, MaxTries, Line,
          UseUniqueKey, UseRowLock, UseRevision, UseMatchKey, UseConfirm

\* a and d send the same file. b and c send two different corrections.
FileOf == [i \in Importers |-> CASE i = "b" -> 1 [] i = "c" -> 4 [] OTHER -> 3]

VARIABLES rows, owner, ipc, itries, iseen, confirmed, mpc, mtries, mseen,
          matches, nextId, blind, over
vars == <<rows, owner, ipc, itries, iseen, confirmed, mpc, mtries, mseen,
          matches, nextId, blind, over>>

\* rows: active payroll entries [id, file, rev]. The unique key permits one.
\* A caller reads (Read) under the row lock and writes at its commit.
Init ==
  /\ rows = {} /\ owner = "none"
  /\ ipc = [i \in Importers |-> "idle"] /\ itries = [i \in Importers |-> 0]
  /\ iseen = [i \in Importers |-> {}]
  /\ confirmed = [i \in Importers |-> [rev |-> 0, file |-> 0]]
  /\ mpc = [m \in Matchers |-> "idle"] /\ mtries = [m \in Matchers |-> 0]
  /\ mseen = [m \in Matchers |-> [open |-> 0]]
  /\ matches = {} /\ nextId = 1
  /\ blind = FALSE /\ over = FALSE

Free == ~UseRowLock \/ owner = "none"
Take(x) == owner' = IF UseRowLock THEN x ELSE owner
Release == owner' = IF UseRowLock THEN "none" ELSE owner
Cur(S) == CHOOSE r \in S : TRUE
Paid == 2 * Cardinality(matches)

ILock(i) ==
  /\ ipc[i] = "idle" /\ itries[i] < MaxTries /\ Free /\ Take(i)
  /\ itries' = [itries EXCEPT ![i] = @ + 1]
  /\ iseen' = [iseen EXCEPT ![i] = rows]
  /\ ipc' = [ipc EXCEPT ![i] = "commit"]
  /\ UNCHANGED <<rows, confirmed, mpc, mtries, mseen, matches, nextId, blind, over>>

ICommit(i) ==
  /\ ipc[i] = "commit" /\ Release
  /\ ipc' = [ipc EXCEPT ![i] = "idle"]
  /\ LET f == FileOf[i] IN
     IF iseen[i] = {} THEN
       \* First import. The unique key makes a second insert find the first row.
       /\ IF UseUniqueKey /\ rows # {}
            THEN UNCHANGED <<rows, nextId>>
            ELSE rows' = rows \cup {[id |-> nextId, file |-> f, rev |-> 1]} /\ nextId' = nextId + 1
       /\ UNCHANGED <<confirmed, blind>>
     ELSE LET r == Cur(iseen[i])
              live == {x \in rows : x.id = r.id}
              c == confirmed[i] IN
       IF r.file = f THEN UNCHANGED <<rows, confirmed, nextId, blind>>
       ELSE IF UseConfirm /\ (c.rev = 0 \/ (UseRevision /\ c.rev # r.rev))
         THEN \* needs_confirm: the user sees this revision and this content.
              /\ confirmed' = [confirmed EXCEPT ![i] = [rev |-> r.rev, file |-> r.file]]
              /\ UNCHANGED <<rows, nextId, blind>>
         ELSE /\ rows' = (rows \ live) \cup {[id |-> r.id, file |-> f, rev |-> r.rev + 1]}
              /\ blind' = (blind \/ \E x \in live : x.file # c.file)
              /\ UNCHANGED <<confirmed, nextId>>
  /\ UNCHANGED <<itries, iseen, mpc, mtries, mseen, matches, over>>

MLock(m) ==
  /\ mpc[m] = "idle" /\ mtries[m] < MaxTries /\ rows # {} /\ Free /\ Take(m)
  /\ mtries' = [mtries EXCEPT ![m] = @ + 1]
  \* The open amount does not count this line, so a retry sees the same amount.
  /\ mseen' = [mseen EXCEPT ![m] = [open |-> Cur(rows).file]]
  /\ mpc' = [mpc EXCEPT ![m] = "commit"]
  /\ UNCHANGED <<rows, ipc, itries, iseen, confirmed, matches, nextId, blind, over>>

MCommit(m) ==
  /\ mpc[m] = "commit" /\ Release
  /\ mpc' = [mpc EXCEPT ![m] = "idle"]
  /\ IF mseen[m].open >= 2
       THEN /\ matches' = IF UseMatchKey THEN {[line |-> Line, n |-> 1]}
                          ELSE matches \cup {[line |-> Line, n |-> Cardinality(matches) + 1]}
            /\ over' = (over \/ \A r \in rows : r.file < 2)
       ELSE UNCHANGED <<matches, over>>
  /\ UNCHANGED <<rows, ipc, itries, iseen, confirmed, mtries, mseen, nextId, blind>>

Done ==
  /\ \A i \in Importers : ipc[i] = "idle" /\ itries[i] = MaxTries
  /\ \A m \in Matchers : mpc[m] = "idle" /\ (mtries[m] = MaxTries \/ rows = {})
  /\ UNCHANGED vars

Next == \/ \E i \in Importers : ILock(i) \/ ICommit(i)
        \/ \E m \in Matchers : MLock(m) \/ MCommit(m)
        \/ Done
Spec == Init /\ [][Next]_vars

\* Bad outcome 1: one payroll has two active entries.
OneActiveEntry == Cardinality(rows) <= 1
\* Bad outcome 2: a change replaces content that its user did not see.
NoBlindReplace == ~blind
\* Bad outcome 3: a retry counts one bank line two times.
LineCountsOnce == Paid <= 2
\* Bad outcome 4: a match commits when the open amount is too small.
NoOverMatch == ~over
=============================================================================
