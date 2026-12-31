--------------------------- MODULE LedgerBankFeed ---------------------------
(***************************************************************************)
(* One stored bank line follows its Stripe transaction. Stripe changes the *)
(* transaction in place: pending, then posted (the amount can change) or   *)
(* void. Each sync run reads Stripe, then runs one database transaction    *)
(* (apply_bank_feed_updates). Two runs can hold different Stripe copies.   *)
(* Users run their own transactions on the same line:                      *)
(*   split | exclude | reconcile | delete                                  *)
(* Each transaction locks the row, reads it, then commits its writes       *)
(* (ledger_lock_bank_lines, 20261226010000_ledger_bank_entries.sql).       *)
(* A last run starts when all others are complete. It is the next sync.    *)
(* Design: docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md    *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Syncs, Users,
          UseRowLock,     \* lock the row before the read
          UseStaleGuard,  \* refuse a Stripe copy that is older than the row
          CheckBlockers,  \* a split or reconciled line goes to the review
          KeepExcluded,   \* a line that a user excluded stays excluded
          PlanReviews,    \* the planner also sends a line that has a review row
          LockOnClear     \* the "clear" mark of a reconciliation locks the row

Last  == "last"
Runs  == Syncs \cup {Last}
Procs == Runs \cup Users
Acts  == {"split", "exclude", "reconcile", "delete"}

VARIABLES stripe,  \* [ver, status, amt]: the current Stripe object
          row,     \* [kind, excl, rec, amt, status, ver]
          entry,   \* the amount of the active ledger entry; 0 = no entry
          review,  \* the Stripe version that waits for a person; 0 = none
          pc, owner,
          copy,    \* the Stripe object that each run read
          seen,    \* the row that each transaction read
          act,     \* the action of each user
          userOut, \* a user excluded the line
          silent,  \* a run changed the books of a blocked line
          back     \* a run replaced newer Stripe data with older data

vars == <<stripe, row, entry, review, pc, owner, copy, seen, act, userOut, silent, back>>

Init ==
  /\ stripe = [ver |-> 1, status |-> "pending", amt |-> 1]
  /\ row = [kind |-> "cat", excl |-> "none", rec |-> FALSE,
            amt |-> 1, status |-> "pending", ver |-> 1]
  /\ entry = 1
  /\ review = 0
  /\ pc = [p \in Procs |-> IF p \in Runs THEN "fetch" ELSE "lock"]
  /\ owner = "none"
  /\ copy = [s \in Runs |-> stripe]
  /\ seen = [p \in Procs |-> [row |-> row, entry |-> entry]]
  /\ act \in [Users -> Acts]
  /\ userOut = FALSE
  /\ silent = FALSE
  /\ back = FALSE

\* The bank changes the hold, posts it with the same or a new amount, or
\* cancels it. A posted transaction can also become void. The amount can go
\* back to its first value.
StripeStep ==
  /\ stripe.ver < 3 /\ stripe.status # "void" /\ pc[Last] = "fetch"
  /\ \E next \in {[status |-> "pending", amt |-> 3 - stripe.amt],
                  [status |-> "posted", amt |-> 1], [status |-> "posted", amt |-> 2],
                  [status |-> "void", amt |-> stripe.amt]} :
       /\ (stripe.status = "posted" => next.status = "void")
       /\ stripe' = [ver |-> stripe.ver + 1, status |-> next.status, amt |-> next.amt]
  /\ UNCHANGED <<row, entry, review, pc, owner, copy, seen, act, userOut, silent, back>>

\* A run reads Stripe long before it writes. The planner then skips a
\* transaction that is equal to the line and has no review row.
Same(c, r) == c.status = r.status /\ c.amt = r.amt
Fetch(s) ==
  /\ pc[s] = "fetch"
  /\ s = Last => \A p \in Procs \ {Last} : pc[p] = "done"
  /\ copy' = [copy EXCEPT ![s] = stripe]
  /\ pc' = [pc EXCEPT ![s] =
       IF Same(stripe, row) /\ (review = 0 \/ ~PlanReviews) THEN "done" ELSE "lock"]
  /\ UNCHANGED <<stripe, row, entry, review, owner, seen, act, userOut, silent, back>>

Locks(p) == UseRowLock /\ (LockOnClear \/ p \in Runs \/ act[p] # "reconcile")
LockRead(p) ==
  /\ pc[p] = "lock"
  /\ Locks(p) => owner = "none"
  /\ owner' = IF Locks(p) THEN p ELSE owner
  /\ seen' = [seen EXCEPT ![p] = [row |-> row, entry |-> entry]]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<stripe, row, entry, review, copy, act, userOut, silent, back>>

Finish(p) ==
  /\ pc' = [pc EXCEPT ![p] = "done"]
  /\ owner' = IF owner = p THEN "none" ELSE owner

Blocked(r) == r.kind = "split" \/ r.rec
\* This model has no second copy of the payment, so a cancel of a line in the books
\* always waits for a person. LedgerBankFeedCopies.tla has the copies.
NeedsPerson(r, c) == Blocked(r) \/ (c.status = "void" /\ r.excl = "none")

SyncCommit(s) ==
  /\ pc[s] = "commit"
  /\ LET r == seen[s].row
         c == copy[s]
         facts == [r EXCEPT !.amt = c.amt, !.status = c.status, !.ver = c.ver]
         effect == c.status = "void" \/ c.amt # r.amt
         stale == IF UseStaleGuard THEN c.ver <= r.ver ELSE c.ver = r.ver
     IN IF r.kind = "gone" \/ stale \/ (UseStaleGuard /\ c.ver < review)
          THEN UNCHANGED <<row, entry, review, silent, back>>
        ELSE IF Same(c, r)
          THEN review' = 0 /\ UNCHANGED <<row, entry, silent, back>>
        ELSE IF r.excl = "user" /\ KeepExcluded
          THEN /\ row' = facts /\ review' = 0
               /\ back' = (back \/ c.ver < row.ver)
               /\ UNCHANGED <<entry, silent>>
        ELSE IF effect /\ NeedsPerson(r, c) /\ CheckBlockers
          THEN /\ review' = c.ver
               /\ UNCHANGED <<row, entry, silent, back>>
        ELSE /\ row' = [facts EXCEPT !.excl = IF c.status = "void" THEN "void" ELSE "none"]
             /\ entry' = IF c.status = "void" THEN 0 ELSE c.amt
             /\ review' = 0
             /\ silent' = (silent \/ (effect /\ NeedsPerson(row, c)))
             /\ back' = (back \/ c.ver < row.ver)
  /\ Finish(s)
  /\ UNCHANGED <<stripe, copy, seen, act, userOut>>

\* The functions that exist refuse the action when the line does not permit it.
UserCommit(u) ==
  /\ pc[u] = "commit"
  /\ LET r == seen[u].row IN
     CASE r.kind = "gone" -> UNCHANGED <<row, entry, userOut>>
       [] act[u] = "split" /\ r.excl = "none" /\ ~r.rec /\ r.kind # "gone" ->
            /\ row' = [r EXCEPT !.kind = "split"] /\ entry' = r.amt /\ UNCHANGED userOut
       [] act[u] = "exclude" /\ r.excl = "none" /\ ~r.rec /\ r.kind # "gone" ->
            /\ row' = [r EXCEPT !.excl = "user"] /\ entry' = 0 /\ userOut' = TRUE
       [] act[u] = "reconcile" /\ r.excl = "none" /\ r.kind # "gone" ->
            /\ row' = [row EXCEPT !.rec = TRUE] /\ UNCHANGED <<entry, userOut>>
       [] act[u] = "delete" /\ ~r.rec /\ r.kind # "gone" ->
            /\ row' = [r EXCEPT !.kind = "gone"] /\ entry' = 0 /\ UNCHANGED userOut
       [] OTHER -> UNCHANGED <<row, entry, userOut>>
  /\ review' = IF row'.kind = "gone" THEN 0 ELSE review
  /\ Finish(u)
  /\ UNCHANGED <<stripe, copy, seen, act, silent, back>>

AllDone == \A p \in Procs : pc[p] = "done"
Done == AllDone /\ UNCHANGED vars

Next == \/ StripeStep
        \/ \E s \in Runs : Fetch(s) \/ SyncCommit(s)
        \/ \E p \in Procs : LockRead(p)
        \/ \E u \in Users : UserCommit(u)
        \/ Done

Spec == Init /\ [][Next]_vars

\* --- Properties --------------------------------------------------------
\* The books hold the amount of the line, or nothing when the line is out.
EntryMatchesLine ==
  entry = (IF row.kind = "gone" \/ row.excl # "none" THEN 0 ELSE row.amt)
UserExcludeStays == userOut => (row.excl = "user" \/ row.kind = "gone")
NoSilentChange == ~silent
NoOldData == ~back
\* After the last run the line is equal to Stripe, or the newest change waits
\* for a person. No old change waits.
Settled ==
  AllDone => (row.kind = "gone"
              \/ (Same(stripe, row) /\ review = 0)
              \/ review = stripe.ver)
=============================================================================
