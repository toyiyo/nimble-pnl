------------------------ MODULE FocusOwnerBackfill ------------------------
(***************************************************************************)
(* Model of the one-time POS-login backfill for ONE Focus connection.      *)
(* Design: docs/superpowers/specs/2026-12-10-mcp-get-item-sales-design.md  *)
(*   D2 (separate cursor owner_backfill_cursor / owner_backfill_done).     *)
(*                                                                         *)
(* Days 1..N: day 1 = yesterday (cursor 0), day N = the oldest day.        *)
(* owner[d] = "filled" when every line of day d carries the POS login.     *)
(* Before the deploy, every stored line has no login ("missing").          *)
(*                                                                         *)
(* Actors:                                                                 *)
(*  - Workers: overlapping focus-backfill-sync ticks. Each one reads the   *)
(*    cursor, re-reads one day with the new parser, then writes the cursor *)
(*    with a compare-and-set (same CAS as focusBackfillSyncHandler.ts,     *)
(*    "CAS write: filter on (id, restaurant_id, sync_cursor=readCursor)"). *)
(*  - Old: an edge worker that started before the deploy and still runs.   *)
(*    It upserts a NEW line of yesterday with no login fields. An upsert   *)
(*    that omits the columns keeps the old values of existing lines, so    *)
(*    only a new line can be "missing". An edge worker lives at most a     *)
(*    few minutes. A worker tick is 5 minutes. So Old acts only while      *)
(*    ticks < OldLife.                                                     *)
(*  - Bulk: the new focus-bulk-sync. It re-reads today (not in 1..N) and   *)
(*    yesterday with the new parser.                                       *)
(*                                                                         *)
(* FinalPass = TRUE: when the cursor reaches N, a last step re-reads       *)
(* day 1 before it sets done. FinalPass = FALSE: done at cursor N.         *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS N, Workers, OldLife, FinalPass

VARIABLES owner, cursor, done, ticks, pc, rc

vars == <<owner, cursor, done, ticks, pc, rc>>

Days == 1..N
\* The last cursor value. FinalPass adds one step: cursor N re-reads day 1.
Last == IF FinalPass THEN N + 1 ELSE N
\* The day that a cursor value re-reads.
DayOf(c) == IF c < N THEN c + 1 ELSE 1

Init == /\ owner = [d \in Days |-> "missing"]
        /\ cursor = 0
        /\ done = FALSE
        /\ ticks = 0
        /\ pc = [w \in Workers |-> "idle"]
        /\ rc = [w \in Workers |-> 0]

\* The worker query: owner_backfill_done = false.
Read(w) == /\ pc[w] = "idle"
           /\ ~done
           /\ cursor < Last
           /\ pc' = [pc EXCEPT ![w] = "read"]
           /\ rc' = [rc EXCEPT ![w] = cursor]
           /\ UNCHANGED <<owner, cursor, done, ticks>>

\* processDayTransactions with the new parser: every line of the day gets its login.
Process(w) == /\ pc[w] = "read"
              /\ owner' = [owner EXCEPT ![DayOf(rc[w])] = "filled"]
              /\ pc' = [pc EXCEPT ![w] = "processed"]
              /\ UNCHANGED <<cursor, done, ticks, rc>>

\* CAS on owner_backfill_cursor. A lost CAS writes nothing.
Cas(w) == /\ pc[w] = "processed"
          /\ pc' = [pc EXCEPT ![w] = "idle"]
          /\ IF cursor = rc[w]
                THEN /\ cursor' = cursor + 1
                     /\ done' = (cursor + 1 = Last)
                     /\ ticks' = ticks + 1
                ELSE UNCHANGED <<cursor, done, ticks>>
          /\ UNCHANGED <<owner, rc>>

\* An old-code worker adds a new line of yesterday with no login.
OldWrite == /\ ticks < OldLife
            /\ owner' = [owner EXCEPT ![1] = "missing"]
            /\ UNCHANGED <<cursor, done, ticks, pc, rc>>

\* The new bulk sync re-reads yesterday.
BulkYesterday == /\ owner' = [owner EXCEPT ![1] = "filled"]
                 /\ UNCHANGED <<cursor, done, ticks, pc, rc>>

Next == \/ \E w \in Workers : Read(w) \/ Process(w) \/ Cas(w)
        \/ OldWrite
        \/ BulkYesterday

Spec == Init /\ [][Next]_vars

TypeOK == /\ owner \in [Days -> {"missing", "filled"}]
          /\ cursor \in 0..Last
          /\ done \in BOOLEAN
          /\ ticks \in 0..Last

\* The bad outcome: the backfill says done, but a day still has a line with no login.
DoneMeansFilled == done => \A d \in Days : owner[d] = "filled"

\* The cursor never passes the end.
CursorBounded == cursor <= Last
=============================================================================
