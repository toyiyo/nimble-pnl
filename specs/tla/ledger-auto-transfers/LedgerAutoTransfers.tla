------------------------- MODULE LedgerAutoTransfers -------------------------
(***************************************************************************)
(* The job records a clear bank transfer. "O" is the outflow and "I" is    *)
(* the inflow. A third line that also fits can arrive at any time.         *)
(* Design: docs/superpowers/specs/2026-12-31-auto-bank-transfers-design.md *)
(* Source lines, in supabase/migrations:                                   *)
(*   AUTO  = 20261231020000_auto_bank_transfers.sql                        *)
(*   BANK  = 20261226040100_bank_transfers.sql                             *)
(*   WRITE = 20261226011000_ledger_writers.sql                             *)
(*   FEED  = 20261228030000_bank_feed_follow.sql                           *)
(*   CLOSE = 20261226060000_ledger_reconcile_close.sql                     *)
(* The job:                                                                *)
(*   JobStart  -> AUTO:353, one run for each restaurant                    *)
(*   JobLock   -> AUTO:254. A busy lock ends the run.                      *)
(*   JobFind   -> AUTO:259-272, the mode, the setting and the pairs        *)
(*   JobRows   -> AUTO:278, SKIP LOCKED. A busy row ends the run.          *)
(*   JobCheck  -> AUTO:293, clear_bank_transfers again after the locks     *)
(*   JobPeriod -> AUTO:286 and CLOSE:158 (kernel, shared period lock)      *)
(*   JobCommit -> AUTO:296-307 and the commit at AUTO:340-365              *)
(* A person:                                                               *)
(*   UserLock  -> BANK:446 (accept), BANK:520 (undo), AUTO:388 (setting)   *)
(*   UserRows  -> BANK:447, BANK:521, WRITE:220, WRITE:542                 *)
(*   UserRead  -> BANK:448, BANK:522, WRITE:221, WRITE:543                 *)
(*   UserCommit:                                                           *)
(*     accept     -> BANK:430 accept_bank_transfer                         *)
(*     undo       -> BANK:505 undo_bank_transfer. AUTO:66 marks both       *)
(*                   lines (transfer_undone), also with no user.           *)
(*     category   -> WRITE:207 categorize_bank_transaction                 *)
(*     clear      -> WRITE:532 uncategorize_bank_transaction               *)
(*                   (these two take no transfer lock)                     *)
(*     setOff     -> AUTO:381 set_auto_transfer_setting                    *)
(* Other writers:                                                          *)
(*   Arrive -> supabase/functions/stripe-sync-transactions/index.ts:370    *)
(*   Leave  -> the third line gets a category (WRITE:95) or an exclude     *)
(*             (WRITE:602)                                                 *)
(*   Cancel -> FEED:387 apply_bank_feed_updates, row lock at FEED:407      *)
(*             (no transfer lock). It excludes the line at FEED:318, or    *)
(*             it holds the change for a person at FEED:162. PR 951        *)
(*             changes which one occurs, so the model permits both.        *)
(*   Close  -> CLOSE:1328 (period lock alone), CLOSE:1363                  *)
(* Each step is one statement under READ COMMITTED.                        *)
(* The job takes the shared period lock before JobCheck in SQL. The kernel *)
(* reads the closed month again at the post, and JobPeriod is that read.   *)
(* LIMIT: the third line can arrive after JobCheck. An insert does not     *)
(* wait for the job, so the job cannot see it. The invariant is about the  *)
(* lines that were there when the job had its locks.                       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Jobs, Users, MaxRuns, MaxOps,
  UseTransferLock,  \* the job takes the transfer lock
  UseRowLock,       \* the job locks both lines
  CheckAgain,       \* the job finds the pairs again after the row locks
  ReadAfterLock,    \* the job reads the setting after the transfer lock
  CheckSetting, CheckMode, CheckText, CheckOneMatch, CheckHold, CheckRow,
  CheckReversed,    \* no line has a reversed transfer entry
  CheckExcluded,    \* the line has no exclude and the status is posted
  CheckHeldChange,  \* no change of the bank waits for a person
  CheckPeriod       \* the posting reads the closed month after its lock

Lines == {"O", "I"}
Procs == Jobs \cup Users
Nobody == "nobody"

VARIABLES
  mode,      \* "record" | "on"
  named,     \* both bank texts name a transfer
  st,        \* line -> "open" | "cat" | "xfer" | "excl"
  heldChg,   \* a cancel of the bank for "O" waits for a person
  hold,      \* automation_hold on both lines
  third,     \* an open third line fits
  setting,   \* "Record clear transfers automatically"
  closed,    \* the month is closed
  entries,   \* number of active transfer entries of the pair
  cat,       \* lines with an active category entry
  rows,      \* number of rows in auto_bank_transfers for this pair and mode
  undone,    \* a transfer of this pair was undone (mark and reversed entry)
  cleared,   \* a person cleared the category of a line
  bad,       \* bad outcomes of a commit of the job
  lock, row, shared, pc, op, seen, thirdAtLock, runs

world == <<mode, named, st, heldChg, hold, third, setting, closed, entries, cat, rows, undone, cleared, bad>>
vars == <<world, lock, row, shared, pc, op, seen, thirdAtLock, runs>>

Now == [st |-> st, heldChg |-> heldChg, hold |-> hold, third |-> third, rows |-> rows, undone |-> undone]
Blank == [st |-> [l \in Lines |-> "open"], heldChg |-> FALSE, hold |-> FALSE, third |-> FALSE, rows |-> 0, undone |-> FALSE]

Init ==
  /\ mode \in {"record", "on"} /\ named \in BOOLEAN
  /\ st = [l \in Lines |-> "open"] /\ heldChg = FALSE /\ hold = FALSE /\ third = FALSE
  /\ setting = TRUE /\ closed = FALSE /\ entries = 0 /\ cat = {} /\ rows = 0
  /\ undone = FALSE /\ cleared = FALSE /\ bad = {}
  /\ lock = Nobody /\ row = [l \in Lines |-> Nobody] /\ shared = {}
  /\ pc = [p \in Procs |-> "idle"] /\ op = [p \in Procs |-> "none"]
  /\ seen = [p \in Procs |-> Blank] /\ thirdAtLock = [p \in Procs |-> FALSE]
  /\ runs = [p \in Procs |-> 0]

Release(p) ==
  /\ lock' = IF lock = p THEN Nobody ELSE lock
  /\ row' = [l \in Lines |-> IF row[l] = p THEN Nobody ELSE row[l]]
  /\ shared' = shared \ {p}
Finish(p) ==
  /\ Release(p)
  /\ pc' = [pc EXCEPT ![p] = "idle"] /\ op' = [op EXCEPT ![p] = "none"]
  /\ seen' = [seen EXCEPT ![p] = Blank] /\ thirdAtLock' = [thirdAtLock EXCEPT ![p] = FALSE]
  /\ UNCHANGED runs
Go(p, to) == pc' = [pc EXCEPT ![p] = to]

(* ---------------------------- The job ---------------------------------- *)
Clear(s) ==
  /\ (CheckText => named)
  /\ \A l \in Lines : s.st[l] = "open" \/ (~CheckExcluded /\ s.st[l] = "excl")
  /\ (CheckHeldChange => ~s.heldChg)
  /\ (CheckHold => ~s.hold)
  /\ (CheckOneMatch => ~s.third)
  /\ (CheckRow => s.rows = 0)
  /\ (CheckReversed => ~s.undone)
SettingPermits == CheckSetting => setting

JobStart(j) ==
  /\ pc[j] = "idle" /\ runs[j] < MaxRuns
  /\ runs' = [runs EXCEPT ![j] = @ + 1]
  \* The variant reads the setting before the lock.
  /\ IF ~ReadAfterLock /\ ~SettingPermits THEN UNCHANGED pc ELSE Go(j, "lock")
  /\ UNCHANGED <<world, lock, row, shared, op, seen, thirdAtLock>>

JobLock(j) ==
  /\ pc[j] = "lock"
  /\ IF UseTransferLock
       THEN IF lock = Nobody
              THEN lock' = j /\ Go(j, "find") /\ UNCHANGED <<row, shared, op, seen, thirdAtLock, runs>>
              ELSE Finish(j)
       ELSE Go(j, "find") /\ UNCHANGED <<lock, row, shared, op, seen, thirdAtLock, runs>>
  /\ UNCHANGED world

JobFind(j) ==
  /\ pc[j] = "find"
  /\ IF Clear(Now) /\ (ReadAfterLock => SettingPermits)
       THEN Go(j, "rows") /\ seen' = [seen EXCEPT ![j] = Now] /\ UNCHANGED <<lock, row, shared, op, thirdAtLock, runs>>
       ELSE Finish(j)
  /\ UNCHANGED world

JobRows(j) ==
  /\ pc[j] = "rows"
  /\ IF UseRowLock /\ \E l \in Lines : row[l] \notin {Nobody, j}
       THEN Finish(j)
       ELSE /\ row' = IF UseRowLock THEN [l \in Lines |-> j] ELSE row
            /\ thirdAtLock' = [thirdAtLock EXCEPT ![j] = third]
            /\ Go(j, IF CheckAgain THEN "check" ELSE "period")
            /\ UNCHANGED <<lock, shared, op, seen, runs>>
  /\ UNCHANGED world

JobCheck(j) ==
  /\ pc[j] = "check"
  /\ IF Clear(Now)
       THEN Go(j, "period") /\ seen' = [seen EXCEPT ![j] = Now] /\ UNCHANGED <<lock, row, shared, op, thirdAtLock, runs>>
       ELSE Finish(j)
  /\ UNCHANGED world

Posts == mode = "on" \/ ~CheckMode

\* The shared lock waits for a close. The read comes after the lock.
JobPeriod(j) ==
  /\ pc[j] = "period"
  /\ IF CheckPeriod /\ Posts
       THEN IF closed THEN Finish(j)
            ELSE shared' = shared \cup {j} /\ Go(j, "commit") /\ UNCHANGED <<lock, row, op, seen, thirdAtLock, runs>>
       ELSE Go(j, "commit") /\ UNCHANGED <<lock, row, shared, op, seen, thirdAtLock, runs>>
  /\ UNCHANGED world

JobCommit(j) ==
  /\ pc[j] = "commit"
  /\ rows' = rows + 1
  /\ bad' = bad \cup
       (IF ~named THEN {"no transfer text"} ELSE {}) \cup
       (IF thirdAtLock[j] THEN {"more than one match"} ELSE {}) \cup
       (IF ~setting THEN {"the setting is off"} ELSE {}) \cup
       (IF undone THEN {"again after an undo"} ELSE {}) \cup
       (IF cleared THEN {"a line that a person cleared"} ELSE {}) \cup
       (IF heldChg \/ \E l \in Lines : st[l] = "excl" THEN {"a canceled line"} ELSE {}) \cup
       (IF \E l \in Lines : st[l] = "cat" THEN {"the work of a person"} ELSE {}) \cup
       (IF closed /\ Posts THEN {"a closed month"} ELSE {}) \cup
       (IF mode = "record" /\ Posts THEN {"a transfer in the mode record"} ELSE {})
  /\ IF Posts THEN entries' = entries + 1 /\ st' = [l \in Lines |-> "xfer"] ELSE UNCHANGED <<entries, st>>
  /\ UNCHANGED <<mode, named, heldChg, hold, third, setting, closed, cat, undone, cleared>>
  /\ Finish(j)

(* --------------------------- A person ----------------------------------- *)
UserStart(u) ==
  /\ pc[u] = "idle" /\ runs[u] < MaxOps
  /\ \E k \in {"accept", "undo", "undoNoUser", "category", "clear", "setOff"} : op' = [op EXCEPT ![u] = k]
  /\ runs' = [runs EXCEPT ![u] = @ + 1] /\ Go(u, "lock")
  /\ UNCHANGED <<world, lock, row, shared, seen, thirdAtLock>>
UserLock(u) ==
  /\ pc[u] = "lock"
  /\ IF op[u] \in {"category", "clear"} THEN UNCHANGED lock ELSE lock = Nobody /\ lock' = u
  /\ Go(u, IF op[u] = "setOff" THEN "commit" ELSE "rows")
  /\ UNCHANGED <<world, row, shared, op, seen, thirdAtLock, runs>>
Need(u) == IF op[u] \in {"category", "clear"} THEN {"O"} ELSE Lines
UserRows(u) ==
  /\ pc[u] = "rows" /\ \A l \in Need(u) : row[l] \in {Nobody, u}
  /\ row' = [l \in Lines |-> IF l \in Need(u) THEN u ELSE row[l]]
  /\ Go(u, "read")
  /\ UNCHANGED <<world, lock, shared, op, seen, thirdAtLock, runs>>
UserRead(u) ==
  /\ pc[u] = "read" /\ seen' = [seen EXCEPT ![u] = Now] /\ Go(u, "commit")
  /\ UNCHANGED <<world, lock, row, shared, op, thirdAtLock, runs>>
UserCommit(u) ==
  /\ pc[u] = "commit"
  /\ LET s == seen[u] IN
     CASE op[u] = "setOff" ->
            setting' = FALSE /\ UNCHANGED <<st, entries, cat, hold, undone, cleared>>
       [] op[u] = "accept" /\ ~closed /\ \A l \in Lines : s.st[l] \in {"open", "cat"} ->
            /\ st' = [l \in Lines |-> "xfer"] /\ entries' = entries + 1 /\ cat' = {}
            /\ UNCHANGED <<setting, hold, undone, cleared>>
       [] op[u] \in {"undo", "undoNoUser"} /\ ~closed /\ s.st["O"] = "xfer" ->
            /\ st' = [l \in Lines |-> "open"] /\ entries' = 0 /\ undone' = TRUE
            /\ hold' = (hold \/ op[u] = "undo")
            /\ UNCHANGED <<setting, cat, cleared>>
       [] op[u] = "category" /\ ~closed /\ s.st["O"] = "open" ->
            st' = [st EXCEPT !["O"] = "cat"] /\ cat' = {"O"} /\ UNCHANGED <<setting, entries, hold, undone, cleared>>
       [] op[u] = "clear" /\ ~closed /\ s.st["O"] = "cat" ->
            /\ st' = [st EXCEPT !["O"] = "open"] /\ cat' = {} /\ hold' = TRUE /\ cleared' = TRUE
            /\ UNCHANGED <<setting, entries, undone>>
       [] OTHER -> UNCHANGED <<setting, st, entries, cat, hold, undone, cleared>>
  /\ UNCHANGED <<mode, named, heldChg, third, closed, rows, bad>>
  /\ Finish(u)

(* ------------------------ One-step writers ------------------------------ *)
Other == <<lock, row, shared, pc, op, seen, thirdAtLock, runs>>
Arrive == ~third /\ third' = TRUE
  /\ UNCHANGED <<mode, named, st, heldChg, hold, setting, closed, entries, cat, rows, undone, cleared, bad, Other>>
\* The third line gets a category or an exclude. The pair is then clear.
Leave == third /\ third' = FALSE /\ \A j \in Jobs : pc[j] = "idle"
  /\ UNCHANGED <<mode, named, st, heldChg, hold, setting, closed, entries, cat, rows, undone, cleared, bad, Other>>
\* The sync locks the row. A line in a transfer always waits for a person.
Cancel == ~heldChg /\ st["O"] # "excl" /\ row["O"] = Nobody
  /\ \/ st["O"] = "open" /\ st' = [st EXCEPT !["O"] = "excl"] /\ UNCHANGED heldChg
     \/ heldChg' = TRUE /\ UNCHANGED st
  /\ UNCHANGED <<mode, named, hold, third, setting, closed, entries, cat, rows, undone, cleared, bad, Other>>
Close == ~closed /\ shared = {} /\ closed' = TRUE
  /\ UNCHANGED <<mode, named, st, heldChg, hold, third, setting, entries, cat, rows, undone, cleared, bad, Other>>

Next ==
  \/ \E j \in Jobs : JobStart(j) \/ JobLock(j) \/ JobFind(j) \/ JobRows(j) \/ JobCheck(j) \/ JobPeriod(j) \/ JobCommit(j)
  \/ \E u \in Users : UserStart(u) \/ UserLock(u) \/ UserRows(u) \/ UserRead(u) \/ UserCommit(u)
  \/ Arrive \/ Leave \/ Cancel \/ Close
Spec == Init /\ [][Next]_vars

\* No line counts two times.
CountsOnce == \A l \in Lines : entries + Cardinality(cat \cap {l}) <= 1
\* No commit of the job had a bad outcome.
NoBadCommit == bad = {}
\* The job writes one row for each pair and mode.
OneRow == rows <= 1
\* A transfer has an entry, and an entry has a transfer.
FlagHasEntry == (st["O"] = "xfer") = (entries > 0)
=============================================================================
