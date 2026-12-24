---------------------------- MODULE BankPosting ----------------------------
(***************************************************************************)
(* Bank lines and their ledger entries. Two lines, A and B, can be one     *)
(* transfer pair. Each process runs one database transaction:              *)
(*   cat   categorize or split line A   (post_bank_transaction_entry)      *)
(*   catB  the same for line B                                             *)
(*   del   delete line A                (reverse, free the partner, delete)*)
(*   xfer  mark A and B as a transfer   (one entry for the pair)           *)
(*   bulk  categorize B, then A         (one transaction, two lines)       *)
(* A closer closes the month. It takes the exclusive period lock, which    *)
(* waits for all shared holders. New shared requests queue behind it.      *)
(* SQL: supabase/migrations/20261226010000_ledger_bank_entries.sql         *)
(* Lock order in the SQL: ALL bank rows in id order, then the period.      *)
(* Locks end at commit. A failed transaction leaves no writes.             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS Procs, Kind,
          UseRowLock,       \* lock the bank rows before the read
          SortRows,         \* lock both rows of a pair in one fixed order
          RowsBeforePeriod, \* a batch locks all its rows before the period
          CoverTransfer,    \* a write on one side also reverses the transfer
          ReverseOnDelete   \* a delete reverses the entry

Lines == {"A", "B"}
\* An entry covers one line, or both lines when it is a transfer.
\* rows[l]: "new" | "cat" | "xfer" | "gone"

VARIABLES pc, todo, rowOwner, rows, entries, nextId, seen,
          shared, closer, period, late

vars == <<pc, todo, rowOwner, rows, entries, nextId, seen, shared, closer, period, late>>

ASSUME /\ Procs \subseteq {"p1", "p2", "p3"}
       /\ Kind \in {"catDel", "xferCat", "xferDel", "bulkCat", "xferXfer"}

\* The job of each process, for each scenario.
Job(p) ==
  CASE Kind = "catDel"   -> (IF p = "p1" THEN "cat"  ELSE IF p = "p2" THEN "del" ELSE "cat")
    [] Kind = "xferCat"  -> (IF p = "p1" THEN "xfer" ELSE IF p = "p2" THEN "cat" ELSE "catB")
    [] Kind = "xferDel"  -> (IF p = "p1" THEN "xfer" ELSE IF p = "p2" THEN "del" ELSE "catB")
    [] Kind = "bulkCat"  -> (IF p = "p1" THEN "bulk" ELSE IF p = "p2" THEN "cat" ELSE "catB")
    [] Kind = "xferXfer" -> (IF p = "p1" THEN "xfer" ELSE IF p = "p2" THEN "xfer2" ELSE "del")

\* The rows that a job locks, in order. A single-line job also locks the
\* partner, because it can reverse a transfer. "xfer2" receives the pair in the
\* opposite order from the caller.
Want(p) ==
  \* In "bulkCat" the lines are not a pair, so a single job locks one row.
  CASE Kind = "bulkCat" /\ Job(p) = "cat"  -> <<"A">>
    [] Kind = "bulkCat" /\ Job(p) = "catB" -> <<"B">>
    [] Job(p) \in {"cat", "del"}  -> <<"A", "B">>
    [] Job(p) = "catB"            -> IF SortRows THEN <<"A", "B">> ELSE <<"B", "A">>
    [] Job(p) = "xfer"            -> <<"A", "B">>
    [] Job(p) = "xfer2"           -> IF SortRows THEN <<"A", "B">> ELSE <<"B", "A">>
    [] Job(p) = "bulk"            -> <<"A", "B">>

Init ==
  /\ pc = [p \in Procs |-> "rows"]
  /\ todo = [p \in Procs |-> Want(p)]
  /\ rowOwner = [l \in Lines |-> "none"]
  /\ rows = [l \in Lines |-> "new"]
  /\ entries = {}
  /\ nextId = 1
  /\ seen = [p \in Procs |-> [rows |-> rows, active |-> {}]]
  /\ shared = {}
  /\ closer = "idle"
  /\ period = "open"
  /\ late = FALSE

Active == {e \in entries : e.active}

\* --- Locks -------------------------------------------------------------
LockRow(p) ==
  /\ pc[p] = "rows" /\ todo[p] # <<>>
  /\ LET l == Head(todo[p]) IN
       /\ UseRowLock => rowOwner[l] \in {"none", p}
       /\ rowOwner' = IF UseRowLock THEN [rowOwner EXCEPT ![l] = p] ELSE rowOwner
  /\ todo' = [todo EXCEPT ![p] = Tail(@)]
  \* The wrong batch order takes the period after its first row.
  /\ pc' = [pc EXCEPT ![p] =
       IF ~RowsBeforePeriod /\ Job(p) = "bulk" /\ p \notin shared
         THEN "period"
         ELSE IF Tail(todo[p]) = <<>>
                THEN (IF p \in shared THEN "read" ELSE "period")
                ELSE "rows"]
  /\ UNCHANGED <<rows, entries, nextId, seen, shared, closer, period, late>>

\* A shared request waits behind a closer that waits or holds.
LockPeriod(p) ==
  /\ pc[p] = "period"
  /\ closer \notin {"waiting", "holding"}
  /\ shared' = shared \cup {p}
  /\ pc' = [pc EXCEPT ![p] = IF todo[p] # <<>> THEN "rows" ELSE "read"]
  /\ UNCHANGED <<todo, rowOwner, rows, entries, nextId, seen, closer, period, late>>

Read(p) ==
  /\ pc[p] = "read"
  /\ seen' = [seen EXCEPT ![p] = [rows |-> rows, active |-> Active]]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<todo, rowOwner, rows, entries, nextId, shared, closer, period, late>>

\* --- Writes ------------------------------------------------------------
Targets(p) ==
  CASE Job(p) \in {"cat", "del"}    -> {"A"}
    [] Job(p) = "catB"              -> {"B"}
    [] OTHER                        -> {"A", "B"}

\* The entries that a job reverses: its own, and a transfer that covers it.
Old(p) == {e \in seen[p].active :
             /\ e.lines \cap Targets(p) # {}
             /\ (CoverTransfer \/ Cardinality(e.lines) = 1 \/ Cardinality(Targets(p)) = 2)}

\* A reversed transfer frees both lines. The job then sets its own lines.
Freed(p) == UNION {e.lines : e \in {x \in Old(p) : Cardinality(x.lines) = 2}}

NewEntries(p) ==
  CASE Job(p) = "del" -> {}
    [] Job(p) \in {"xfer", "xfer2"} ->
         {[id |-> nextId, lines |-> Lines, active |-> TRUE]}
    [] OTHER -> {[id |-> nextId + (IF l = "A" THEN 0 ELSE 1), lines |-> {l}, active |-> TRUE]
                 : l \in Targets(p)}

NewState(p) ==
  CASE Job(p) = "del" -> "gone" [] Job(p) \in {"xfer", "xfer2"} -> "xfer" [] OTHER -> "cat"

\* The function finds no line, or the month is closed: nothing changes.
Refused(p) ==
  \/ \E l \in Targets(p) : seen[p].rows[l] = "gone"
  \* mark_as_transfer refuses a line of an active transfer (LG042).
  \/ Job(p) \in {"xfer", "xfer2"} /\ \E l \in Lines : seen[p].rows[l] = "xfer"
  \/ (period = "closed" /\ p \in shared)

Finish(p) ==
  /\ pc' = [pc EXCEPT ![p] = "done"]
  /\ rowOwner' = [l \in Lines |-> IF rowOwner[l] = p THEN "none" ELSE rowOwner[l]]
  /\ shared' = shared \ {p}

Commit(p) ==
  /\ pc[p] = "commit"
  /\ IF Refused(p)
       THEN UNCHANGED <<rows, entries, nextId, late>>
       ELSE LET rev == IF Job(p) = "del" /\ ~ReverseOnDelete THEN {} ELSE Old(p) IN
            /\ entries' = {IF \E o \in rev : o.id = e.id THEN [e EXCEPT !.active = FALSE] ELSE e
                           : e \in entries} \cup NewEntries(p)
            /\ rows' = [l \in Lines |->
                 IF rows[l] = "gone" THEN "gone"
                 ELSE IF l \in Targets(p) THEN NewState(p)
                 ELSE IF l \in Freed(p) THEN "new" ELSE rows[l]]
            /\ nextId' = nextId + 2
            /\ late' = (late \/ period = "closed")
  /\ Finish(p)
  /\ UNCHANGED <<todo, seen, closer, period>>

\* --- Close -------------------------------------------------------------
CloseAsk  == closer = "idle" /\ closer' = "waiting"
             /\ UNCHANGED <<pc, todo, rowOwner, rows, entries, nextId, seen, shared, period, late>>
CloseHold == closer = "waiting" /\ shared = {} /\ closer' = "holding"
             /\ UNCHANGED <<pc, todo, rowOwner, rows, entries, nextId, seen, shared, period, late>>
CloseDone == closer = "holding" /\ closer' = "done" /\ period' = "closed"
             /\ UNCHANGED <<pc, todo, rowOwner, rows, entries, nextId, seen, shared, late>>

Done == (\A p \in Procs : pc[p] = "done") /\ closer = "done" /\ UNCHANGED vars

Next == \/ \E p \in Procs : LockRow(p) \/ LockPeriod(p) \/ Read(p) \/ Commit(p)
        \/ CloseAsk \/ CloseHold \/ CloseDone \/ Done

Spec == Init /\ [][Next]_vars

\* --- Properties. TLC also reports each deadlock. -----------------------
Covering(l) == {e \in Active : l \in e.lines}
\* A categorized line or a transfer line has one active entry.
\* A new line and a deleted line have none.
OneEntryPerLine ==
  \A l \in Lines : Cardinality(Covering(l)) = (IF rows[l] \in {"cat", "xfer"} THEN 1 ELSE 0)
\* A transfer has both lines or no line.
PairIsWhole == (rows["A"] = "xfer") = (rows["B"] = "xfer")
NoLateCommit == ~late
=============================================================================
