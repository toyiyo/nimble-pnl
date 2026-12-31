---------------------------- MODULE LedgerPayroll ----------------------------
(***************************************************************************)
(* Five users import files for ONE payroll. A user matches ONE bank line   *)
(* to it, with two requests. Each caller can lose the reply and retry.     *)
(* SQL: supabase/migrations/20270101090000_payroll_any_provider.sql        *)
(*   ILock   -> the import lock of the restaurant, find the row,           *)
(*              SELECT .. FOR UPDATE                                       *)
(*   ICommit -> compare, post or replace, COMMIT                           *)
(*   MLock   -> lock the payroll row, then the bank line; read             *)
(*   MCommit -> check the open amount, replace the match rows, COMMIT      *)
(* a and b come from a file. c and d come with the id of the source.      *)
(* e sends the file of a, but selects the wrong payroll provider.          *)
(* The unique keys do not see that a file and an id are one payroll. They  *)
(* also do not see it when the providers are different.                    *)
(* A file is its net pay: 1, 3 or 4. The bank line has the amount 2.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Importers, Matchers, MaxTries, Line,
          UseImportLock, UseRowLock, UseRevision, UseMatchKey, UseConfirm,
          UseContentMatch, UseProviderMatch

\* a, d and e send the same file. b and c send two different corrections.
FileOf == [i \in Importers |-> CASE i = "b" -> 1 [] i = "c" -> 4 [] OTHER -> 3]

HasId(i) == i \in {"c", "d"}
Prov(i) == IF i = "e" THEN 2 ELSE 1

VARIABLES rows, owner, ilock, ipc, itries, iseen, confirmed, mpc, mtries, mseen,
          matches, nextId, blind, over, posted
vars == <<rows, owner, ilock, ipc, itries, iseen, confirmed, mpc, mtries, mseen,
          matches, nextId, blind, over, posted>>

\* rows: active payroll entries [id, file, rev, hasId, prov]. The unique key permits one.
\* A caller reads (Read) under the row lock and writes at its commit.
Init ==
  /\ rows = {} /\ owner = "none" /\ ilock = "none"
  /\ ipc = [i \in Importers |-> "idle"] /\ itries = [i \in Importers |-> 0]
  /\ iseen = [i \in Importers |-> {}]
  /\ confirmed = [i \in Importers |-> [rev |-> 0, file |-> 0, prov |-> 0]]
  /\ mpc = [m \in Matchers |-> "idle"] /\ mtries = [m \in Matchers |-> 0]
  /\ mseen = [m \in Matchers |-> [open |-> 0]]
  /\ matches = {} /\ nextId = 1
  /\ blind = FALSE /\ over = FALSE /\ posted = FALSE

Free == ~UseRowLock \/ owner = "none"
Take(x) == owner' = IF UseRowLock THEN x ELSE owner
Release == owner' = IF UseRowLock THEN "none" ELSE owner
Cur(S) == CHOOSE r \in S : TRUE
Paid == 2 * Cardinality(matches)

\* 20270101090000_payroll_any_provider.sql:455 the import lock, :196 the lookup of the row, :493 the row lock.
ILock(i) ==
  /\ ipc[i] = "idle" /\ itries[i] < MaxTries
  /\ UseImportLock => ilock = "none"
  /\ ilock' = IF UseImportLock THEN i ELSE ilock
  /\ IF rows = {} THEN UNCHANGED owner ELSE Free /\ Take(i)
  /\ itries' = [itries EXCEPT ![i] = @ + 1]
  /\ iseen' = [iseen EXCEPT ![i] = IF UseProviderMatch THEN rows ELSE {r \in rows : r.prov = Prov(i)}]
  /\ ipc' = [ipc EXCEPT ![i] = "commit"]
  /\ UNCHANGED <<rows, confirmed, mpc, mtries, mseen, matches, nextId, blind, over, posted>>

\* 20270101090000_payroll_any_provider.sql:562 the check of the revision and of the payroll in the preview, :649 the write.
ICommit(i) ==
  /\ ipc[i] = "commit"
  /\ owner' = IF owner = i THEN "none" ELSE owner
  /\ ilock' = IF ilock = i THEN "none" ELSE ilock
  /\ ipc' = [ipc EXCEPT ![i] = "idle"]
  /\ LET f == FileOf[i] IN
     IF iseen[i] = {} THEN
       \* First import. A unique key stops a second row of the same kind.
       /\ IF \E x \in rows : x.hasId = HasId(i) /\ x.prov = Prov(i)
            THEN UNCHANGED <<rows, nextId>>
            ELSE rows' = rows \cup {[id |-> nextId, file |-> f, rev |-> 1, hasId |-> HasId(i), prov |-> Prov(i)]} /\ nextId' = nextId + 1
       /\ UNCHANGED <<confirmed, blind>>
     ELSE LET r == Cur(iseen[i])
              live == {x \in rows : x.id = r.id}
              c == confirmed[i] IN
       IF r.file = f /\ r.prov = Prov(i)
         THEN \* The same content. The row takes the id of the source.
              /\ rows' = (rows \ live) \cup {[x EXCEPT !.hasId = @ \/ HasId(i)] : x \in live}
              /\ UNCHANGED <<confirmed, nextId, blind>>
       ELSE IF UseConfirm /\ (c.rev = 0 \/ (UseRevision /\ c.rev # r.rev))
         THEN \* needs_confirm: the user sees this revision and this content.
              /\ confirmed' = [confirmed EXCEPT ![i] = [rev |-> r.rev, file |-> r.file, prov |-> r.prov]]
              /\ UNCHANGED <<rows, nextId, blind>>
         ELSE /\ rows' = (rows \ live) \cup {[id |-> r.id, file |-> f, rev |-> r.rev + 1, 
                                         hasId |-> HasId(i) \/ (r.hasId /\ r.prov = Prov(i)), prov |-> Prov(i)]}
              /\ blind' = (blind \/ \E x \in live : x.file # c.file \/ x.prov # c.prov)
              /\ UNCHANGED <<confirmed, nextId>>
  /\ UNCHANGED <<itries, iseen, mpc, mtries, mseen, matches, over, posted>>

\* 20270101090000_payroll_any_provider.sql:812 the lock of the payroll rows.
MLock(m) ==
  /\ mpc[m] = "idle" /\ mtries[m] < MaxTries /\ rows # {} /\ Free /\ Take(m)
  /\ mtries' = [mtries EXCEPT ![m] = @ + 1] /\ UNCHANGED ilock
  \* The open amount does not count this line, so a retry sees the same amount.
  /\ mseen' = [mseen EXCEPT ![m] = [open |-> Cur(rows).file]]
  /\ mpc' = [mpc EXCEPT ![m] = "commit"]
  /\ UNCHANGED <<rows, ipc, itries, iseen, confirmed, matches, nextId, blind, over, posted>>

\* 20270101090000_payroll_any_provider.sql:869 the new match rows replace the old ones.
MCommit(m) ==
  /\ mpc[m] = "commit" /\ Release /\ UNCHANGED ilock
  /\ mpc' = [mpc EXCEPT ![m] = "idle"]
  /\ IF mseen[m].open >= 2
       THEN /\ matches' = IF UseMatchKey THEN {[line |-> Line, n |-> 1]}
                          ELSE matches \cup {[line |-> Line, n |-> Cardinality(matches) + 1]}
            /\ posted' = TRUE
            /\ over' = (over \/ \A r \in rows : r.file < 2)
       ELSE UNCHANGED <<matches, over, posted>>
  /\ UNCHANGED <<rows, ipc, itries, iseen, confirmed, mtries, mseen, nextId, blind>>

\* A repair, the undo of an exclude or the move of an upload posts the bank line
\* again. The entry has a new id and the same debit of the payable account.
\* A match that keeps the old id is lost.
Repost ==
  /\ posted /\ Free
  /\ matches' = IF UseContentMatch THEN matches ELSE {}
  /\ UNCHANGED <<rows, owner, ilock, ipc, itries, iseen, confirmed, mpc, mtries, mseen, nextId, blind, over, posted>>

Done ==
  /\ \A i \in Importers : ipc[i] = "idle" /\ itries[i] = MaxTries
  /\ \A m \in Matchers : mpc[m] = "idle" /\ (mtries[m] = MaxTries \/ rows = {})
  /\ UNCHANGED vars

Next == \/ \E i \in Importers : ILock(i) \/ ICommit(i)
        \/ \E m \in Matchers : MLock(m) \/ MCommit(m)
        \/ Repost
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
\* Bad outcome 5: the bank paid, and the amount is open again.
PaymentStaysMatched == posted => matches # {}
=============================================================================
