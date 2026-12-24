------------------------ MODULE LedgerBankTransfers ------------------------
(***************************************************************************)
(* One real transfer between two bank accounts has two bank lines.         *)
(*   Line "T" is in the books. Line "U" is the other side. The bank sync   *)
(*   inserts U at any time.                                                *)
(* Writers: two users, the bank sync, and the rules sweep (a cron job).    *)
(* Each user can lose the reply and send the request again.                *)
(* SQL: supabase/migrations/20261226040100_bank_transfers.sql              *)
(*   OneSided -> create_one_sided_transfer                                 *)
(*   Pair     -> accept_bank_transfer, which calls mark_as_transfer        *)
(*   Undo     -> undo_bank_transfer                                        *)
(*   Sync     -> INSERT + trigger bank_transactions_join_transfer          *)
(*   Sweep    -> apply_rules_to_bank_transactions_internal                 *)
(* A user request takes the transfer lock, then the row locks. It then     *)
(* reads the rows in a new statement (READ COMMITTED) and commits.         *)
(* The insert can be a part of an upsert that already holds the row of T.  *)
(* So the trigger does not wait. With no lock it holds U for a person:     *)
(* U has the flag is_transfer and no entry. The sweep skips a held line.   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Users, MaxOps,
  UseTransferLock,   \* one advisory lock for each restaurant
  UseRowLock,        \* FOR UPDATE on the bank lines
  JoinInInsert,      \* the join is in the transaction of the insert
  CheckOtherSide,    \* a one-sided transfer refuses when U is there
  TriggerWaits,      \* the trigger waits for a lock
  HoldOnFail,        \* the trigger holds the line when it gets no lock
  CheckTransfer      \* a pair looks for an active transfer of EITHER line

Lines == {"T", "U"}
Procs == Users \cup {"sync", "sweep"}
Nobody == "nobody"

VARIABLES
  present,   \* lines that are committed
  st,        \* line -> "open" | "cat" | "xfer" | "held"
  joined,    \* T and U are one pair
  xfer,      \* references of the active transfer entries
  cat,       \* lines with an active category entry
  lock,      \* owner of the transfer lock
  row,       \* line -> owner of the row lock
  pc, op, seen, ops

vars == <<present, st, joined, xfer, cat, lock, row, pc, op, seen, ops>>
books == <<present, st, joined, xfer, cat>>

Snapshot == [present |-> present, st |-> st, joined |-> joined]

Init ==
  /\ present = {"T"} /\ st = [l \in Lines |-> "open"]
  /\ joined = FALSE /\ xfer = {} /\ cat = {}
  /\ lock = Nobody /\ row = [l \in Lines |-> Nobody]
  /\ pc = [p \in Procs |-> "idle"]
  /\ op = [p \in Procs |-> "none"]
  /\ seen = [p \in Procs |-> Snapshot]
  /\ ops = [p \in Procs |-> 0]

Limit(p) == IF p = "sync" THEN 1 ELSE MaxOps
Kinds(p) == CASE p = "sync"  -> {"insert"}
              [] p = "sweep" -> {"catT", "catU"}
              [] OTHER       -> {"oneSided", "pair", "undo"}

Start(p) ==
  /\ pc[p] = "idle" /\ ops[p] < Limit(p)
  /\ \E k \in Kinds(p) : op' = [op EXCEPT ![p] = k]
  /\ ops' = [ops EXCEPT ![p] = @ + 1]
  /\ pc' = [pc EXCEPT ![p] = "lock"]
  /\ \/ UNCHANGED row
     \/ p = "sync" /\ UseRowLock /\ row["T"] = Nobody /\ row' = [row EXCEPT !["T"] = p]
  /\ UNCHANGED <<present, st, joined, xfer, cat, lock, seen>>

\* The sweep does not know the transfer lock.
Lock(p) ==
  /\ pc[p] = "lock"
  /\ IF UseTransferLock /\ p # "sweep"
       THEN \/ lock = Nobody /\ lock' = p /\ pc' = [pc EXCEPT ![p] = "rows"]
            \/ /\ p = "sync" /\ ~TriggerWaits /\ lock # Nobody
               /\ UNCHANGED lock /\ pc' = [pc EXCEPT ![p] = "noLock"]
       ELSE UNCHANGED lock /\ pc' = [pc EXCEPT ![p] = "rows"]
  /\ UNCHANGED <<present, st, joined, xfer, cat, row, op, seen, ops>>

Need(p) == CASE op[p] = "catT" -> {"T"}
             [] op[p] = "catU" -> {"U"}
             \* The trigger finds and locks only a line that waits for U.
             [] op[p] = "insert" ->
                  IF st["T"] = "xfer" /\ ~joined THEN {"T"} ELSE {}
             [] op[p] = "oneSided" -> {"T"}
             [] OTHER -> present

\* A row lock waits for the owner. The sorted order prevents a deadlock.
Rows(p) ==
  /\ pc[p] = "rows"
  /\ op[p] = "catU" => "U" \in present  \* a claim locks a row that exists
  /\ IF UseRowLock
       THEN \/ /\ \A l \in Need(p) : row[l] \in {Nobody, p}
               /\ row' = [l \in Lines |-> IF l \in Need(p) THEN p ELSE row[l]]
               /\ pc' = [pc EXCEPT ![p] = "read"]
            \/ /\ p = "sync" /\ ~TriggerWaits
               /\ \E l \in Need(p) : row[l] \notin {Nobody, p}
               /\ UNCHANGED row /\ pc' = [pc EXCEPT ![p] = "noLock"]
       ELSE UNCHANGED row /\ pc' = [pc EXCEPT ![p] = "read"]
  /\ UNCHANGED <<present, st, joined, xfer, cat, lock, op, seen, ops>>

Read(p) ==
  /\ pc[p] = "read"
  /\ seen' = [seen EXCEPT ![p] = Snapshot]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<present, st, joined, xfer, cat, lock, row, op, ops>>

Free(p) ==
  /\ lock' = IF lock = p THEN Nobody ELSE lock
  /\ row' = [l \in Lines |-> IF row[l] = p THEN Nobody ELSE row[l]]

Finish(p) ==
  /\ Free(p) /\ pc' = [pc EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<op, seen, ops>>

s(p) == seen[p]
WaitsForU(p) == s(p).st["T"] = "xfer" /\ ~s(p).joined

OneSided(p) ==
  /\ pc[p] = "commit" /\ op[p] = "oneSided"
  /\ IF \/ s(p).st["T"] = "xfer"
        \/ (CheckOtherSide /\ "U" \in s(p).present)
       THEN UNCHANGED books
       ELSE /\ st' = [st EXCEPT !["T"] = "xfer"]
            /\ cat' = cat \ {"T"}
            /\ xfer' = xfer \cup {"T"}
            /\ UNCHANGED <<present, joined>>
  /\ Finish(p)

\* The reference is the outflow. Here U is the outflow, which is the hard
\* case: the kernel then cannot see that T already has an entry.
Pair(p) ==
  /\ pc[p] = "commit" /\ op[p] = "pair"
  /\ CASE "U" \notin s(p).present -> UNCHANGED books
       [] "U" \in s(p).present /\ s(p).joined /\ CheckTransfer -> UNCHANGED books
       [] "U" \in s(p).present /\ ~s(p).joined /\ CheckTransfer /\ WaitsForU(p) ->
            /\ joined' = TRUE
            /\ st' = [l \in Lines |-> "xfer"]
            /\ cat' = cat \ {"U"}
            /\ UNCHANGED <<present, xfer>>
       [] OTHER ->
            /\ joined' = TRUE
            /\ st' = [l \in Lines |-> "xfer"]
            /\ cat' = {}
            /\ xfer' = xfer \cup {"U"}
            /\ UNCHANGED present
  /\ Finish(p)

Undo(p) ==
  /\ pc[p] = "commit" /\ op[p] = "undo"
  /\ IF s(p).st["T"] # "xfer"
       THEN UNCHANGED books
       ELSE /\ st' = [l \in Lines |-> IF l = "T" \/ s(p).joined THEN "open" ELSE st[l]]
            /\ joined' = FALSE /\ xfer' = {}
            /\ UNCHANGED <<present, cat>>
  /\ Finish(p)

\* The insert becomes visible at the commit. A retry finds the same bank id
\* and does nothing, so one insert is sufficient in the model.
Insert ==
  /\ pc["sync"] = "commit" /\ op["sync"] = "insert"
  /\ present' = present \cup {"U"}
  /\ IF JoinInInsert /\ WaitsForU("sync") /\ (UseRowLock => row["T"] = "sync")
       THEN joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"]
       ELSE UNCHANGED <<joined, st>>
  /\ UNCHANGED <<xfer, cat>>
  /\ IF JoinInInsert
       THEN Finish("sync")
       ELSE Free("sync") /\ pc' = [pc EXCEPT !["sync"] = "lateJoin"]
            /\ UNCHANGED <<op, seen, ops>>

\* The insert commits also when the trigger gets no lock.
InsertNoLock ==
  /\ pc["sync"] = "noLock"
  /\ present' = present \cup {"U"}
  /\ st' = [st EXCEPT !["U"] = IF HoldOnFail THEN "held" ELSE "open"]
  /\ UNCHANGED <<joined, xfer, cat>>
  /\ Finish("sync")

\* The variant: a second transaction joins the line after the insert.
LateJoin ==
  /\ pc["sync"] = "lateJoin"
  /\ IF st["T"] = "xfer" /\ ~joined /\ st["U"] = "open"
       THEN joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"]
       ELSE UNCHANGED <<joined, st>>
  /\ pc' = [pc EXCEPT !["sync"] = "idle"]
  /\ UNCHANGED <<present, xfer, cat, lock, row, op, seen, ops>>

Sweep(l, k) ==
  /\ pc["sweep"] = "commit" /\ op["sweep"] = k
  /\ IF l \in s("sweep").present /\ s("sweep").st[l] = "open"
       THEN /\ st' = [st EXCEPT ![l] = "cat"]
            /\ cat' = cat \cup {l}
            /\ UNCHANGED <<present, joined, xfer>>
       ELSE UNCHANGED books
  /\ Finish("sweep")

Done == /\ \A p \in Procs : pc[p] = "idle" /\ ops[p] = Limit(p)
        /\ UNCHANGED vars

Next == \/ \E p \in Procs : Start(p) \/ Lock(p) \/ Rows(p) \/ Read(p)
        \/ \E p \in Users : OneSided(p) \/ Pair(p) \/ Undo(p)
        \/ Insert \/ InsertNoLock \/ LateJoin \/ Sweep("T", "catT") \/ Sweep("U", "catU")
        \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: the money of one account counts two times. A transfer
\* entry changes both accounts. A category entry changes one account.
CountsOnce == \A l \in Lines :
  Cardinality(xfer) + Cardinality(cat \cap {l}) <= 1
\* Bad outcome 2: a line says it is a transfer, but no entry supports it.
FlagHasEntry == (\E l \in present : st[l] = "xfer") => xfer # {}
\* Bad outcome 3: an entry stays after the undo.
EntryHasFlag == xfer # {} => st["T"] = "xfer"
\* Bad outcome 4: the other side is in the list, but the transfer still
\* waits for it. A rule can then count it again. A held line is safe from rules.
NoLostOtherSide ==
  ("U" \in present /\ st["T"] = "xfer" /\ pc["sync"] = "idle")
    => joined \/ st["U"] = "held"
=============================================================================
