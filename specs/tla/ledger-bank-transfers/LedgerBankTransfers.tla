------------------------ MODULE LedgerBankTransfers ------------------------
(***************************************************************************)
(* One real transfer between two bank accounts has two bank lines.         *)
(*   Line "T" is in the books. Line "U" is the other side. The bank sync   *)
(*   inserts U at any time.                                                *)
(* Writers: two users, the bank sync, and the rules sweep (a cron job).    *)
(* A job looks again at each held line.                                    *)
(* Each user can lose the reply and send the request again.                *)
(* SQL: supabase/migrations/20261226040100_bank_transfers.sql              *)
(*   OneSided -> create_one_sided_transfer                                 *)
(*   Pair     -> accept_bank_transfer, which calls mark_as_transfer        *)
(*   Undo     -> undo_bank_transfer                                        *)
(*   Sync     -> INSERT + trigger bank_transactions_join_transfer          *)
(*   Exclude  -> exclude_bank_transaction (no transfer lock)               *)
(*   UndoExcl -> undo_exclude_bank_transaction                             *)
(*   Link     -> link_bank_ledger_account + connected_banks_join_after_link*)
(*   Job      -> resolve_pending_transfer_checks                           *)
(*   Sweep    -> apply_rules_to_bank_transactions_internal                 *)
(* A user request takes the transfer lock, then the row locks. It then     *)
(* reads the rows in a new statement (READ COMMITTED) and commits.         *)
(* The insert can be a part of an upsert that already holds the row of T.  *)
(* So the trigger does not wait. With no lock it holds U for a person:     *)
(* U has the flag is_transfer and no entry. The sweep skips a held line.   *)
(* LIMIT: the model posts no category on U before the link. The database   *)
(* cannot know that such a line belongs to the transfer. The list of open  *)
(* transfers shows it to a person.                                         *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Users, MaxOps,
  UseTransferLock,   \* one advisory lock for each restaurant
  UseRowLock,        \* FOR UPDATE on the bank lines
  JoinInInsert,      \* the join is in the transaction of the insert
  CheckOtherSide,    \* a one-sided transfer refuses when U is there
  TriggerWaits,      \* the trigger waits for a lock
  HoldOnFail,        \* the trigger holds the line when it gets no lock
  CheckOnUndo,       \* the undo of an exclude looks for a waiting transfer
  JoinOnLink,        \* a new link looks for a waiting transfer
  JobChecks,         \* the job looks for a waiting transfer
  CheckTransfer      \* a pair looks for an active transfer of EITHER line

Lines == {"T", "U"}
Procs == Users \cup {"sync", "sweep", "job"}
Nobody == "nobody"

VARIABLES
  present,   \* lines that are committed
  st,        \* line -> "open" | "cat" | "xfer" | "held" | "excl"
  linked,    \* the bank row of U has the ledger account that T waits for
  joined,    \* T and U are one pair
  xfer,      \* references of the active transfer entries
  cat,       \* lines with an active category entry
  lock,      \* owner of the transfer lock
  row,       \* line -> owner of the row lock
  pc, op, seen, ops

vars == <<linked, present, st, joined, xfer, cat, lock, row, pc, op, seen, ops>>
books == <<linked, present, st, joined, xfer, cat>>

Snapshot == [present |-> present, st |-> st, joined |-> joined,
             linked |-> linked]

Blank == [present |-> {}, st |-> [l \in Lines |-> "open"], joined |-> FALSE, linked |-> FALSE]

Init ==
  /\ linked \in BOOLEAN
  /\ present = {"T"} /\ st = [l \in Lines |-> "open"]
  /\ joined = FALSE /\ xfer = {} /\ cat = {}
  /\ lock = Nobody /\ row = [l \in Lines |-> Nobody]
  /\ pc = [p \in Procs |-> "idle"]
  /\ op = [p \in Procs |-> "none"]
  /\ seen = [p \in Procs |-> Blank]
  /\ ops = [p \in Procs |-> 0]

Limit(p) == IF p = "sync" THEN 1 ELSE MaxOps
Kinds(p) == CASE p = "sync"  -> {"insert"}
              [] p = "sweep" -> {"catT", "catU"}
              [] OTHER       -> {"oneSided", "pair", "undo", "exclude", "undoExcl", "link"}

Start(p) ==
  /\ p # "job" /\ pc[p] = "idle" /\ ops[p] < Limit(p)
  \* A user can select U only when it is in the list.
  /\ \E k \in Kinds(p) :
       /\ k \in {"pair", "exclude", "undoExcl"} => "U" \in present
       /\ k = "catU" => "U" \in present /\ linked   \* see LIMIT
       /\ op' = [op EXCEPT ![p] = k]
  /\ ops' = [ops EXCEPT ![p] = @ + 1]
  /\ pc' = [pc EXCEPT ![p] = "lock"]
  /\ \/ UNCHANGED row
     \/ p = "sync" /\ UseRowLock /\ row["T"] = Nobody /\ row' = [row EXCEPT !["T"] = p]
  /\ UNCHANGED <<books, lock, seen>>

\* The sweep and the exclude do not know the transfer lock.
Lock(p) ==
  /\ pc[p] = "lock"
  /\ IF UseTransferLock /\ p # "sweep" /\ op[p] # "exclude"
       THEN \/ lock = Nobody /\ lock' = p /\ pc' = [pc EXCEPT ![p] = "rows"]
            \/ /\ p = "sync" /\ ~TriggerWaits /\ lock # Nobody
               /\ UNCHANGED lock /\ pc' = [pc EXCEPT ![p] = "noLock"]
       ELSE UNCHANGED lock /\ pc' = [pc EXCEPT ![p] = "rows"]
  /\ UNCHANGED <<linked, present, st, joined, xfer, cat, row, op, seen, ops>>

Need(p) == CASE op[p] = "catT" -> {"T"}
             [] op[p] = "catU" -> {"U"}
             \* The trigger finds and locks only a line that waits for U.
             [] op[p] = "insert" ->
                  IF st["T"] = "xfer" /\ ~joined THEN {"T"} ELSE {}
             [] op[p] = "oneSided" -> {"T"}
             [] op[p] \in {"exclude", "link"} -> present \cap {"U"}
             [] OTHER -> present

\* A row lock waits for the owner. The sorted order prevents a deadlock.
Rows(p) ==
  /\ pc[p] = "rows"
  /\ IF UseRowLock
       THEN \/ /\ \A l \in Need(p) : row[l] \in {Nobody, p}
               /\ row' = [l \in Lines |-> IF l \in Need(p) THEN p ELSE row[l]]
               /\ pc' = [pc EXCEPT ![p] = "read"]
            \/ /\ p = "sync" /\ ~TriggerWaits
               /\ \E l \in Need(p) : row[l] \notin {Nobody, p}
               /\ UNCHANGED row /\ pc' = [pc EXCEPT ![p] = "noLock"]
       ELSE UNCHANGED row /\ pc' = [pc EXCEPT ![p] = "read"]
  /\ UNCHANGED <<linked, present, st, joined, xfer, cat, lock, op, seen, ops>>

Read(p) ==
  /\ pc[p] = "read"
  /\ seen' = [seen EXCEPT ![p] = Snapshot]
  /\ pc' = [pc EXCEPT ![p] = "commit"]
  /\ UNCHANGED <<linked, present, st, joined, xfer, cat, lock, row, op, ops>>

Free(p) ==
  /\ lock' = IF lock = p THEN Nobody ELSE lock
  /\ row' = [l \in Lines |-> IF row[l] = p THEN Nobody ELSE row[l]]

Finish(p) ==
  /\ Free(p) /\ pc' = [pc EXCEPT ![p] = "idle"]
  \* Forget the request. Old values only add states.
  /\ op' = [op EXCEPT ![p] = "none"] /\ seen' = [seen EXCEPT ![p] = Blank]
  /\ UNCHANGED ops

s(p) == seen[p]
WaitsForU(p) == s(p).st["T"] = "xfer" /\ ~s(p).joined

OneSided(p) ==
  /\ pc[p] = "commit" /\ op[p] = "oneSided"
  /\ IF \/ s(p).st["T"] = "xfer"
        \/ (CheckOtherSide /\ "U" \in s(p).present /\ s(p).linked /\ s(p).st["U"] # "excl")
       THEN UNCHANGED books
       ELSE /\ st' = [st EXCEPT !["T"] = "xfer"]
            /\ cat' = cat \ {"T"}
            /\ xfer' = xfer \cup {"T"}
            /\ UNCHANGED <<linked, present, joined>>
  /\ Finish(p)

\* The reference is the outflow. Here U is the outflow, which is the hard
\* case: the kernel then cannot see that T already has an entry.
Pair(p) ==
  /\ pc[p] = "commit" /\ op[p] = "pair"
  /\ CASE \/ "U" \notin s(p).present
          \/ ~s(p).linked \/ s(p).st["U"] = "excl" -> UNCHANGED books
       [] "U" \in s(p).present /\ s(p).joined /\ CheckTransfer -> UNCHANGED books
       [] "U" \in s(p).present /\ ~s(p).joined /\ CheckTransfer /\ WaitsForU(p) ->
            /\ joined' = TRUE
            /\ st' = [l \in Lines |-> "xfer"]
            /\ cat' = cat \ {"U"}
            /\ UNCHANGED <<linked, present, xfer>>
       [] OTHER ->
            /\ joined' = TRUE
            /\ st' = [l \in Lines |-> "xfer"]
            /\ cat' = {}
            /\ xfer' = xfer \cup {"U"}
            /\ UNCHANGED <<linked, present>>
  /\ Finish(p)

Undo(p) ==
  /\ pc[p] = "commit" /\ op[p] = "undo"
  /\ IF s(p).st["T"] # "xfer"
       THEN UNCHANGED books
       ELSE /\ st' = [l \in Lines |-> IF l = "T" \/ s(p).joined THEN "open" ELSE st[l]]
            /\ joined' = FALSE /\ xfer' = {}
            /\ UNCHANGED <<linked, present, cat>>
  /\ Finish(p)

\* The insert becomes visible at the commit. A retry finds the same bank id
\* and does nothing, so one insert is sufficient in the model.
Insert ==
  /\ pc["sync"] = "commit" /\ op["sync"] = "insert"
  /\ present' = present \cup {"U"}
  /\ IF JoinInInsert /\ WaitsForU("sync") /\ s("sync").linked /\ (UseRowLock => row["T"] = "sync")
       THEN joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"]
       ELSE UNCHANGED <<joined, st>>
  /\ UNCHANGED <<linked, xfer, cat>>
  /\ IF JoinInInsert
       THEN Finish("sync")
       ELSE Free("sync") /\ pc' = [pc EXCEPT !["sync"] = "lateJoin"]
            /\ UNCHANGED <<op, seen, ops>>

\* The insert commits also when the trigger gets no lock.
InsertNoLock ==
  /\ pc["sync"] = "noLock"
  /\ present' = present \cup {"U"}
  /\ st' = [st EXCEPT !["U"] = IF HoldOnFail THEN "held" ELSE "open"]
  /\ UNCHANGED <<linked, joined, xfer, cat>>
  /\ Finish("sync")

\* The variant: a second transaction joins the line after the insert.
LateJoin ==
  /\ pc["sync"] = "lateJoin"
  /\ IF st["T"] = "xfer" /\ ~joined /\ st["U"] = "open" /\ linked
       THEN joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"]
       ELSE UNCHANGED <<joined, st>>
  /\ pc' = [pc EXCEPT !["sync"] = "idle"]
  /\ UNCHANGED <<linked, present, xfer, cat, lock, row, op, seen, ops>>

Exclude(p) ==
  /\ pc[p] = "commit" /\ op[p] = "exclude"
  /\ IF "U" \in s(p).present /\ s(p).st["U"] \in {"open", "cat", "held"}
       THEN st' = [st EXCEPT !["U"] = "excl"] /\ cat' = cat \ {"U"}
       ELSE UNCHANGED <<st, cat>>
  /\ UNCHANGED <<linked, present, joined, xfer>>
  /\ Finish(p)

\* The hard case: the line had a category before the exclude, so the undo
\* posts that category again when no transfer waits.
UndoExcl(p) ==
  /\ pc[p] = "commit" /\ op[p] = "undoExcl"
  /\ CASE s(p).st["U"] # "excl" \/ ~s(p).linked -> UNCHANGED <<st, cat, joined>>
       [] s(p).st["U"] = "excl" /\ s(p).linked /\ CheckOnUndo /\ WaitsForU(p) ->
            joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"] /\ UNCHANGED cat
       [] OTHER -> st' = [st EXCEPT !["U"] = "cat"] /\ cat' = cat \cup {"U"} /\ UNCHANGED joined
  /\ UNCHANGED <<linked, present, xfer>>
  /\ Finish(p)

\* The link locks U. It does not wait for the row of T.
Link(p) ==
  /\ pc[p] = "commit" /\ op[p] = "link"
  /\ linked' = TRUE
  /\ IF /\ JoinOnLink /\ ~s(p).linked /\ WaitsForU(p)
        /\ "U" \in s(p).present /\ s(p).st["U"] = "open"
       THEN IF row["T"] = Nobody
              THEN joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"]
              ELSE st' = [st EXCEPT !["U"] = "held"] /\ UNCHANGED joined
       ELSE UNCHANGED <<joined, st>>
  /\ UNCHANGED <<present, xfer, cat>>
  /\ Finish(p)

\* FOR UPDATE SKIP LOCKED on the held line, then the transfer lock with no wait.
JobTake ==
  /\ pc["job"] = "idle" /\ ops["job"] < MaxOps
  /\ "U" \in present /\ st["U"] = "held" /\ row["U"] = Nobody
  /\ row' = [row EXCEPT !["U"] = "job"]
  /\ ops' = [ops EXCEPT !["job"] = @ + 1]
  /\ pc' = [pc EXCEPT !["job"] = "tryLock"]
  /\ UNCHANGED <<books, lock, op, seen>>

JobLock ==
  /\ pc["job"] = "tryLock"
  /\ IF lock = Nobody
       THEN /\ lock' = "job" /\ seen' = [seen EXCEPT !["job"] = Snapshot]
            /\ pc' = [pc EXCEPT !["job"] = "commit"] /\ UNCHANGED <<row, op, ops>>
       ELSE Finish("job")
  /\ UNCHANGED books

JobCommit ==
  /\ pc["job"] = "commit"
  /\ CASE JobChecks /\ WaitsForU("job") /\ s("job").linked /\ row["T"] = Nobody ->
            joined' = TRUE /\ st' = [st EXCEPT !["U"] = "xfer"]
       [] JobChecks /\ WaitsForU("job") /\ s("job").linked /\ row["T"] # Nobody ->
            UNCHANGED <<joined, st>>
       [] OTHER -> st' = [st EXCEPT !["U"] = "open"] /\ UNCHANGED joined
  /\ UNCHANGED <<linked, present, xfer, cat>>
  /\ Finish("job")

Sweep(l, k) ==
  /\ pc["sweep"] = "commit" /\ op["sweep"] = k
  /\ IF l \in s("sweep").present /\ s("sweep").st[l] = "open"
       THEN /\ st' = [st EXCEPT ![l] = "cat"]
            /\ cat' = cat \cup {l}
            /\ UNCHANGED <<linked, present, joined, xfer>>
       ELSE UNCHANGED books
  /\ Finish("sweep")

Done == /\ \A p \in Procs : pc[p] = "idle" /\ (ops[p] = Limit(p) \/ p = "job")
        /\ UNCHANGED vars

Next == \/ \E p \in Procs : Start(p) \/ Lock(p) \/ Rows(p) \/ Read(p)
        \/ \E p \in Users : OneSided(p) \/ Pair(p) \/ Undo(p)
                           \/ Exclude(p) \/ UndoExcl(p) \/ Link(p)
        \/ JobTake \/ JobLock \/ JobCommit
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
  ("U" \in present /\ linked /\ st["T"] = "xfer" /\ pc["sync"] = "idle")
    => joined \/ st["U"] \in {"held", "excl"}
=============================================================================
