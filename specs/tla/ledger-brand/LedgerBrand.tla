---------------------------- MODULE LedgerBrand ----------------------------
(***************************************************************************)
(* The brand of a posted bank line. Two bank lines (rows 1 and 2).        *)
(*   User   -> set_transaction_segment: stores the choice and posts again  *)
(*   Poster -> a categorize call of package 1: a new amount, and the brand *)
(*             from resolve_segment                                        *)
(*   Retag  -> retag_ledger_segments: applies the current rules to a batch *)
(*   Rules  -> the owner changes a brand rule at any time (no lock)        *)
(*   Closer -> ledger_lock_periods, then the close                         *)
(*   Report -> get_income_statement_by_segment                             *)
(* SQL: supabase/migrations/202612260900*.sql and the kernel               *)
(* (20261225100000_ledger_kernel.sql). Each statement takes a new snapshot *)
(* (READ COMMITTED). A write shows to other actors only at COMMIT.         *)
(* Postgres queues lock requests: a shared request waits behind an         *)
(* exclusive request that already waits.                                   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS ResolveAfterLock,  \* Poster and Retag read the choice under the row lock
          LockAllRowsFirst,  \* Retag locks the full batch before the period lock
          OneSnapshot        \* the report reads columns and total in one snapshot

Rows == {1, 2}
PosterRows == {1, 2}

VARIABLES choice, rule, entry, rowLock, shared, closer, closed,
          upc, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal

vars == <<choice, rule, entry, rowLock, shared, closer, closed,
          upc, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>

Free == <<"free">>
UserId == <<"user">>
RetagId == <<"retag">>
PosterId(r) == <<"poster", r>>

Resolve(r) == IF choice[r] # "none" THEN choice[r] ELSE rule
Total == entry[1].amount + entry[2].amount

Init ==
  /\ choice = [r \in Rows |-> "none"]
  /\ rule = "B"
  /\ entry = [r \in Rows |-> [brand |-> "Shared", amount |-> 1]]
  /\ rowLock = [r \in Rows |-> Free]
  /\ shared = {} /\ closer = "idle" /\ closed = FALSE
  /\ upc = "start"
  /\ ppc = [r \in PosterRows |-> "start"] /\ pseen = [r \in PosterRows |-> "none"]
  /\ tpc = "start" /\ trow = 1 /\ tseen = [r \in Rows |-> "none"]
  /\ rpc = "start" /\ rcols = 0 /\ rtotal = 0

\* The shared advisory lock of ledger_assert_open_date.
CanShare(w) == w \in shared \/ closer \notin {"waiting", "holding"}
Release(w) ==
  /\ rowLock' = [r \in Rows |-> IF rowLock[r] = w THEN Free ELSE rowLock[r]]
  /\ shared' = shared \ {w}

(* ---------------- the user picks brand A for row 1 ---------------- *)
UserLock ==
  /\ upc = "start" /\ rowLock[1] = Free
  /\ rowLock' = [rowLock EXCEPT ![1] = UserId] /\ upc' = "period"
  /\ UNCHANGED <<choice, rule, entry, shared, closer, closed, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>
UserPeriod ==
  /\ upc = "period" /\ CanShare(UserId)
  /\ shared' = shared \cup {UserId} /\ upc' = "commit"
  /\ UNCHANGED <<choice, rule, entry, rowLock, closer, closed, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>
\* A closed month raises LG002, and the choice rolls back too.
UserCommit ==
  /\ upc = "commit" /\ upc' = "done" /\ Release(UserId)
  /\ IF closed THEN UNCHANGED <<choice, entry>>
     ELSE choice' = [choice EXCEPT ![1] = "A"] /\ entry' = [entry EXCEPT ![1].brand = "A"]
  /\ UNCHANGED <<rule, closer, closed, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>

(* ---------------- package 1 posts a row again ---------------- *)
PosterEarlyResolve(r) ==
  /\ ~ResolveAfterLock /\ ppc[r] = "start"
  /\ pseen' = [pseen EXCEPT ![r] = Resolve(r)] /\ ppc' = [ppc EXCEPT ![r] = "lock"]
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closer, closed, upc, tpc, trow, tseen, rpc, rcols, rtotal>>
PosterLock(r) ==
  /\ ppc[r] = (IF ResolveAfterLock THEN "start" ELSE "lock") /\ rowLock[r] = Free
  /\ rowLock' = [rowLock EXCEPT ![r] = PosterId(r)]
  /\ ppc' = [ppc EXCEPT ![r] = IF ResolveAfterLock THEN "resolve" ELSE "period"]
  /\ UNCHANGED <<choice, rule, entry, shared, closer, closed, upc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>
PosterResolve(r) ==
  /\ ppc[r] = "resolve"
  /\ pseen' = [pseen EXCEPT ![r] = Resolve(r)] /\ ppc' = [ppc EXCEPT ![r] = "period"]
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closer, closed, upc, tpc, trow, tseen, rpc, rcols, rtotal>>
PosterPeriod(r) ==
  /\ ppc[r] = "period" /\ CanShare(PosterId(r))
  /\ shared' = shared \cup {PosterId(r)} /\ ppc' = [ppc EXCEPT ![r] = "commit"]
  /\ UNCHANGED <<choice, rule, entry, rowLock, closer, closed, upc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>
PosterCommit(r) ==
  /\ ppc[r] = "commit" /\ ppc' = [ppc EXCEPT ![r] = "done"] /\ Release(PosterId(r))
  /\ entry' = IF closed THEN entry ELSE [entry EXCEPT ![r] = [brand |-> pseen[r], amount |-> 2]]
  /\ UNCHANGED <<choice, rule, closer, closed, upc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>

(* ---------------- the retag job, rows in id order ---------------- *)
RetagLock ==
  /\ tpc = "start" /\ rowLock[trow] = Free
  /\ rowLock' = [rowLock EXCEPT ![trow] = RetagId]
  /\ IF LockAllRowsFirst /\ trow = 1
       THEN trow' = 2 /\ tpc' = "start"
       ELSE trow' = (IF LockAllRowsFirst THEN 1 ELSE trow) /\ tpc' = "resolve"
  /\ UNCHANGED <<choice, rule, entry, shared, closer, closed, upc, ppc, pseen, tseen, rpc, rcols, rtotal>>
RetagResolve ==
  /\ tpc = "resolve"
  /\ tseen' = [tseen EXCEPT ![trow] = Resolve(trow)] /\ tpc' = "period"
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closer, closed, upc, ppc, pseen, trow, rpc, rcols, rtotal>>
RetagPeriod ==
  /\ tpc = "period" /\ CanShare(RetagId)
  /\ shared' = shared \cup {RetagId}
  /\ IF trow = 1
       THEN trow' = 2 /\ tpc' = (IF LockAllRowsFirst THEN "resolve" ELSE "start")
       ELSE trow' = trow /\ tpc' = "commit"
  /\ UNCHANGED <<choice, rule, entry, rowLock, closer, closed, upc, ppc, pseen, tseen, rpc, rcols, rtotal>>
RetagCommit ==
  /\ tpc = "commit" /\ tpc' = "done" /\ Release(RetagId)
  /\ entry' = IF closed THEN entry ELSE [r \in Rows |-> [entry[r] EXCEPT !.brand = tseen[r]]]
  /\ UNCHANGED <<choice, rule, closer, closed, upc, ppc, pseen, trow, tseen, rpc, rcols, rtotal>>

RuleChange ==
  /\ rule = "B" /\ rule' = "C"
  /\ UNCHANGED <<choice, entry, rowLock, shared, closer, closed, upc, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>

(* ---------------- the month close ---------------- *)
CloseAsk ==
  /\ closer = "idle" /\ closer' = "waiting"
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closed, upc, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>
CloseGrant ==
  /\ closer = "waiting" /\ shared = {} /\ closer' = "holding"
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closed, upc, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>
CloseCommit ==
  /\ closer = "holding" /\ closer' = "done" /\ closed' = TRUE
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, upc, ppc, pseen, tpc, trow, tseen, rpc, rcols, rtotal>>

(* ---------------- the report ---------------- *)
ReportColumns ==
  /\ rpc = "start" /\ rcols' = Total
  /\ IF OneSnapshot THEN rtotal' = Total /\ rpc' = "done"
     ELSE rtotal' = rtotal /\ rpc' = "total"
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closer, closed, upc, ppc, pseen, tpc, trow, tseen>>
ReportTotal ==
  /\ rpc = "total" /\ rtotal' = Total /\ rpc' = "done"
  /\ UNCHANGED <<choice, rule, entry, rowLock, shared, closer, closed, upc, ppc, pseen, tpc, trow, tseen, rcols>>

Done ==
  /\ upc = "done" /\ tpc = "done" /\ closer = "done" /\ rpc = "done"
  /\ \A r \in PosterRows : ppc[r] = "done"
  /\ UNCHANGED vars

Next ==
  \/ UserLock \/ UserPeriod \/ UserCommit
  \/ \E r \in PosterRows : PosterEarlyResolve(r) \/ PosterLock(r) \/ PosterResolve(r)
                           \/ PosterPeriod(r) \/ PosterCommit(r)
  \/ RetagLock \/ RetagResolve \/ RetagPeriod \/ RetagCommit
  \/ RuleChange \/ CloseAsk \/ CloseGrant \/ CloseCommit
  \/ ReportColumns \/ ReportTotal \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: a later post or a retag replaces the brand that the user chose.
UserChoiceWins == \A r \in Rows : choice[r] # "none" => entry[r].brand = choice[r]
\* Bad outcome 2: the brand columns do not add up to the total.
ReportAddsUp == rpc = "done" => rcols = rtotal
\* Bad outcome 3: TLC also reports a deadlock (its default check). The Done
\* action is the only legal end, so each wait must end.
=============================================================================
