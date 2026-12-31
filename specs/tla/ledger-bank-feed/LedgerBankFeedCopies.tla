------------------------ MODULE LedgerBankFeedCopies ------------------------
(***************************************************************************)
(* The bank sends two or three copies of one payment, with different Stripe *)
(* IDs. An older cleanup kept one copy in the books and excluded the others *)
(* as copies. The bank then cancels a copy, and it can be the one in the    *)
(* books. A cancel must never take the payment out of the books alone.      *)
(*                                                                          *)
(* A swap exchanges the Stripe IDs of two rows. The row in the books keeps  *)
(* its entry, its split and all its links, so no entry changes.             *)
(*                                                                          *)
(* Actors: sync runs and the owner repair (the same code, bank_feed_apply_  *)
(* line), and users: keep | takeout | choose | restore | exclude.           *)
(* Each transaction finds its row by the Stripe ID, locks, reads again,     *)
(* then commits (apply_bank_feed_updates, apply_bank_feed_repair,           *)
(* accept_bank_feed_change). A last sync starts when all others are done.   *)
(* Design: docs/superpowers/specs/2026-12-30-bank-feed-good-copy-design.md  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Rows, Runs, Users,
          SearchCopy,    \* look for the good copy before a void
          LockCopies,    \* lock the possible copies together with the line
          FindAgain,     \* find the row of the Stripe ID again after the lock
          OnlyCopies,    \* match only a row with the reason "copy"
          AskWhenNone,   \* with no copy, a person decides
          AskWhenMany    \* with more than one copy, a person decides

Last  == "last"
Syncs == Runs \cup {Last}
Procs == Syncs \cup Users
Acts  == {"keep", "takeout", "choose", "restore", "exclude"}
Kept  == 1                    \* the row that the cleanup kept in the books

VARIABLES void,    \* the Stripe IDs that the bank canceled. ID i starts in row i.
          row,     \* [sid, known, excl]: ID, stored status, and the exclude reason
          review,  \* the rows with a cancel that waits for a person
          kept,    \* the rows that a person keeps
          pc, locked, copy, seen, act, target, want,
          lost,    \* the payment left the books with no person, or with a good copy
          chosen,  \* code selected one of more possible copies
          put      \* a person put a second row in the books

vars == <<void, row, review, kept, pc, locked, copy, seen, act, target, want, lost, chosen, put>>

InBooks(r) == {i \in Rows : r[i].excl = "none"}
\* The rows that can be the good copy, from the stored data.
Good(r) == {i \in Rows : r[i].known = "posted"
              /\ (r[i].excl = "copy" \/ (~OnlyCopies /\ r[i].excl = "user"))}
RowOf(r, sid) == CHOOSE i \in Rows : r[i].sid = sid

Init ==
  /\ void = {}
  /\ row \in {f \in [Rows -> [sid : Rows, known : {"posted"}, excl : {"none", "copy", "user"}]] :
        \A i \in Rows : f[i].sid = i /\ ((f[i].excl = "none") <=> (i = Kept))}
  /\ review = {} /\ kept = {}
  /\ pc = [p \in Procs |-> "fetch"]
  /\ locked = [p \in Procs |-> {}]
  /\ copy = [p \in Procs |-> [sid |-> Kept, void |-> FALSE]]
  /\ seen = [p \in Procs |-> Kept]
  /\ act \in [Users -> Acts]
  /\ target \in [Users -> Rows]
  /\ want = [p \in Procs |-> {}]
  /\ lost = FALSE /\ chosen = FALSE /\ put = FALSE

BankCancels ==
  /\ pc[Last] = "fetch"
  /\ \E s \in Rows \ void : void' = void \cup {s}
  /\ UNCHANGED <<row, review, kept, pc, locked, copy, seen, act, target, want, lost, chosen, put>>

\* A run reads one Stripe object. The last run repeats until no object differs.
Differs(s) == LET i == RowOf(row, s) IN s \in void /\ (row[i].known # "void" \/ (row[i].excl = "none" /\ i \notin review \cup kept))
Fetch(p) ==
  /\ p \in Syncs /\ pc[p] = "fetch"
  /\ p = Last => \A q \in Procs \ {Last} : pc[q] = "done"
  /\ \/ \E s \in Rows :
          /\ Differs(s)
          /\ copy' = [copy EXCEPT ![p] = [sid |-> s, void |-> s \in void]]
          /\ pc' = [pc EXCEPT ![p] = "find"]
     \/ /\ \A s \in Rows : ~Differs(s)
        /\ pc' = [pc EXCEPT ![p] = "done"] /\ UNCHANGED copy
  /\ UNCHANGED <<void, row, review, kept, locked, seen, act, target, want, lost, chosen, put>>

UserStart(u) ==
  /\ pc[u] = "fetch"
  /\ pc' = [pc EXCEPT ![u] = "find"]
  /\ UNCHANGED <<void, row, review, kept, locked, copy, seen, act, target, want, lost, chosen, put>>

\* Read the row and its possible copies before the lock.
Find(p) ==
  /\ pc[p] = "find"
  /\ LET i == IF p \in Users THEN target[p] ELSE RowOf(row, copy[p].sid)
     IN /\ seen' = [seen EXCEPT ![p] = i]
        /\ want' = [want EXCEPT ![p] = {i} \cup (IF LockCopies THEN Good(row) ELSE {})]
  /\ pc' = [pc EXCEPT ![p] = "lock"]
  /\ UNCHANGED <<void, row, review, kept, locked, copy, act, target, lost, chosen, put>>

\* All rows of one transaction, in id order. No deadlock, so one step.
Lock(p) ==
  /\ pc[p] = "lock"
  /\ \A q \in Procs \ {p} : locked[q] \cap want[p] = {}
  /\ locked' = [locked EXCEPT ![p] = want[p]]
  /\ pc' = [pc EXCEPT ![p] = "read"]
  /\ UNCHANGED <<void, row, review, kept, copy, seen, act, target, want, lost, chosen, put>>

\* The decision reads the rows under the lock. "want" now holds the copies that it found.
Read(p) ==
  /\ pc[p] = "read"
  /\ want' = [want EXCEPT ![p] = Good(row)]
  /\ seen' = [seen EXCEPT ![p] = IF p \in Syncs /\ FindAgain THEN RowOf(row, copy[p].sid) ELSE seen[p]]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<void, row, review, kept, locked, copy, act, target, lost, chosen, put>>

Finish(p, next) ==
  /\ pc' = [pc EXCEPT ![p] = next]
  /\ locked' = [locked EXCEPT ![p] = {}]

Swapped(i, j) ==
  [row EXCEPT ![i] = [sid |-> row[j].sid, known |-> "posted", excl |-> "none"],
              ![j] = [sid |-> row[i].sid, known |-> "void", excl |-> row[j].excl]]
TakeOut(i) == [row EXCEPT ![i].known = "void", ![i].excl = "void"]
\* The books lose the payment while the stored data has a good copy.
Loses(next) == InBooks(next) = {} /\ \E i \in Rows : row[i].excl = "copy" /\ row[i].known = "posted"

SyncCommit(p) ==
  /\ p \in Syncs /\ pc[p] = "commit"
  /\ LET i == seen[p]
         copies == want[p] \ {i}
         n == Cardinality(copies)
     IN IF i \notin locked[p] /\ FindAgain   \* a swap moved the ID: the run sends it again
          THEN UNCHANGED <<row, review, lost, chosen>>
        ELSE IF row[i].excl # "none"
          THEN /\ row' = [row EXCEPT ![i].known = "void"]
               /\ UNCHANGED <<review, lost, chosen>>
        ELSE IF i \in kept
          THEN UNCHANGED <<row, review, lost, chosen>>
        ELSE IF SearchCopy /\ (n = 1 \/ (n > 1 /\ ~AskWhenMany))
          THEN \E j \in copies :
               /\ (LockCopies => copies \subseteq locked[p])
               /\ row' = Swapped(i, j)
               /\ review' = review \ {i}
               /\ chosen' = (chosen \/ n > 1)
               /\ UNCHANGED lost
        ELSE IF SearchCopy /\ (n > 1 \/ AskWhenNone)
          THEN review' = review \cup {i} /\ UNCHANGED <<row, lost, chosen>>
        ELSE /\ row' = TakeOut(i)
             /\ review' = review \ {i}
             /\ lost' = TRUE
             /\ UNCHANGED chosen
  /\ Finish(p, IF p = Last \/ (seen[p] \notin locked[p] /\ FindAgain) THEN "fetch" ELSE "done")
  /\ UNCHANGED <<void, kept, copy, seen, act, target, want, put>>

\* A copy that came after the first read is not locked. The run stops with an error and starts again.
Retry(p) ==
  /\ p \in Syncs /\ pc[p] = "commit" /\ LockCopies
  /\ seen[p] \in locked[p] /\ row[seen[p]].excl = "none" /\ ~((want[p] \ {seen[p]}) \subseteq locked[p])
  /\ Finish(p, "fetch")
  /\ UNCHANGED <<void, row, review, kept, copy, seen, act, target, want, lost, chosen, put>>

UserCommit(u) ==
  /\ u \in Users /\ pc[u] = "commit"
  /\ LET i == target[u]
         copies == want[u] \ {i}
         open == i \in review /\ row[i].excl = "none"
     IN \/ /\ act[u] = "keep" /\ open
           /\ kept' = kept \cup {i} /\ review' = review \ {i} /\ UNCHANGED <<row, lost, put>>
        \/ /\ act[u] = "takeout" /\ open /\ (SearchCopy => copies = {})
           /\ row' = TakeOut(i) /\ review' = review \ {i}
           /\ lost' = (lost \/ Loses(row')) /\ UNCHANGED <<kept, put>>
        \/ /\ act[u] = "choose" /\ open
           /\ \E j \in copies : (LockCopies => j \in locked[u]) /\ row' = Swapped(i, j)
           /\ review' = review \ {i} /\ UNCHANGED <<kept, lost, put>>
        \/ /\ act[u] = "restore" /\ row[i].excl \in {"copy", "user"} /\ row[i].known = "posted"
           /\ row' = [row EXCEPT ![i].excl = "none"] /\ put' = TRUE /\ UNCHANGED <<review, kept, lost>>
        \* The menu of the line. The person takes the payment out.
        \/ /\ act[u] = "exclude" /\ row[i].excl = "none"
           /\ row' = [row EXCEPT ![i].excl = "user"] /\ review' = review \ {i} /\ UNCHANGED <<kept, lost, put>>
        \/ /\ UNCHANGED <<row, review, kept, lost, put>>
  /\ Finish(u, "done")
  /\ UNCHANGED <<void, copy, seen, act, target, want, chosen>>

AllDone == \A p \in Procs : pc[p] = "done"
Next == \/ BankCancels
        \/ \E p \in Procs : Fetch(p) \/ Find(p) \/ Lock(p) \/ Read(p) \/ SyncCommit(p) \/ Retry(p)
        \/ \E u \in Users : UserStart(u) \/ UserCommit(u)
        \/ (AllDone /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

\* --- Properties ---------------------------------------------------------
\* The payment leaves the books only by a person, and never while a good copy is stored.
PaymentStays == ~lost
PersonTookOut == \E i \in Rows : row[i].excl = "void" \/ (\E u \in Users : act[u] = "exclude")
NoSilentLoss == InBooks(row) = {} => PersonTookOut
\* Only a person who puts back an exclude can make a second row.
NotTwice == ~put => Cardinality(InBooks(row)) <= 1
\* A row with a stored cancel is never in the books. A person sees each cancel first.
NoVoidInBooks == \A i \in Rows : row[i].excl = "none" => row[i].known # "void"
\* Each Stripe ID is in one row.
OneRowPerId == \A i, j \in Rows : row[i].sid = row[j].sid => i = j
NoChoiceByCode == ~chosen
\* A swap never uses a line that a person excluded for a different reason.
UserLineStays == \A i \in Rows : (row[i].excl = "user" /\ \A u \in Users : act[u] # "exclude") => row[i].sid = i
\* The stored status is never wrong: "void" only for a canceled ID.
KnownIsTrue == \A i \in Rows : row[i].known = "void" => row[i].sid \in void
\* After the last run each cancel is stored, or a person decides.
Settled == AllDone => \A i \in Rows : row[i].sid \in void =>
             (row[i].known = "void" \/ i \in review \cup kept)
=============================================================================
