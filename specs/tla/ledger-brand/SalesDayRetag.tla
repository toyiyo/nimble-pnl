--------------------------- MODULE SalesDayRetag ---------------------------
(***************************************************************************)
(* The change of the brand on one posted register day.                     *)
(*   Retag  -> retag_sales_days: list, lock, post                          *)
(*             (20261229010000_segment_sources_and_setup.sql)              *)
(*   Cron   -> post_due_pos_sales_days: posts a day with a queue row       *)
(*             (20261226020300_sales_day_posting.sql)                      *)
(*   Sync   -> a register sync: new sales and a queue row in one commit    *)
(*   Closer -> the month close. It waits for the shared period lock.       *)
(* Both writers call _post_pos_sales_day: delete the queue rows, read the  *)
(* sales and the brand, take the shared period lock, then post or set      *)
(* 'waiting'. Each statement takes a new snapshot (READ COMMITTED).        *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS RollbackOnWait,   \* the retag rolls back a day that did not post
          PostAfterLock,    \* the retag reads the day again under the lock
          BrandOnly         \* the retag rolls back a day with different sales

VARIABLES sales, queue, entry, status, waitedBy, closed, lock, period, rpc, rseen, rtook, cpc, cseen, spc

vars == <<sales, queue, entry, status, waitedBy, closed, lock, period, rpc, rseen, rtook, cpc, cseen, spc>>

Init ==
  /\ sales = 0 /\ queue = 0 /\ entry = [sales |-> 0, brand |-> "Shared"]
  /\ status = "posted" /\ waitedBy = "none" /\ closed = FALSE /\ lock = "free" /\ period = {}
  /\ rpc = "start" /\ rseen = 0 /\ rtook = 0 /\ cpc = "idle" /\ cseen = 0 /\ spc = "start"

(* ---------------- the register sync ---------------- *)
Sync ==
  /\ spc = "start" /\ spc' = "done" /\ sales' = 1 /\ queue' = 1
  /\ UNCHANGED <<entry, status, waitedBy, closed, lock, period, rpc, rseen, rtook, cpc, cseen>>

(* ---------------- the month close ---------------- *)
Close ==
  /\ ~closed /\ period = {} /\ closed' = TRUE
  /\ UNCHANGED <<sales, queue, entry, status, waitedBy, lock, period, rpc, rseen, rtook, cpc, cseen, spc>>

(* ---------------- the retag ---------------- *)
\* The list: an open day where the brand is the only difference.
RetagList ==
  /\ rpc = "start"
  /\ rpc' = (IF ~closed /\ entry.sales = sales /\ status = "posted" THEN "lock" ELSE "done")
  /\ rseen' = sales
  /\ UNCHANGED <<sales, queue, entry, status, waitedBy, closed, lock, period, rtook, cpc, cseen, spc>>
RetagLock ==
  /\ rpc = "lock" /\ lock = "free" /\ lock' = "retag" /\ rpc' = "dequeue"
  /\ UNCHANGED <<sales, queue, entry, status, waitedBy, closed, period, rseen, rtook, cpc, cseen, spc>>
\* The delete is not committed. rtook keeps it for the commit or the rollback.
RetagDequeue ==
  /\ rpc = "dequeue" /\ rtook' = queue /\ rpc' = "read"
  /\ UNCHANGED <<sales, queue, entry, status, waitedBy, closed, lock, period, rseen, cpc, cseen, spc>>
RetagRead ==
  /\ rpc = "read" /\ rseen' = (IF PostAfterLock THEN sales ELSE rseen) /\ rpc' = "period"
  /\ UNCHANGED <<sales, queue, entry, status, waitedBy, closed, lock, period, rtook, cpc, cseen, spc>>
RetagPeriod ==
  /\ rpc = "period" /\ period' = period \cup {"retag"} /\ rpc' = "commit"
  /\ UNCHANGED <<sales, queue, entry, status, waitedBy, closed, lock, rseen, rtook, cpc, cseen, spc>>
RetagCommit ==
  /\ rpc = "commit" /\ rpc' = "done" /\ lock' = "free" /\ period' = period \ {"retag"}
  /\ IF BrandOnly /\ rseen # entry.sales THEN UNCHANGED <<entry, status, waitedBy, queue>>
     ELSE IF ~closed
       THEN /\ entry' = [sales |-> rseen, brand |-> "A"] /\ status' = "posted" /\ queue' = (IF rtook = 1 THEN 0 ELSE queue)
            /\ waitedBy' = (IF rseen # entry.sales THEN "retagSale" ELSE waitedBy)
       ELSE IF RollbackOnWait
         THEN UNCHANGED <<entry, status, waitedBy, queue>>
         ELSE /\ status' = "waiting" /\ waitedBy' = "retag" /\ queue' = (IF rtook = 1 THEN 0 ELSE queue)
              /\ UNCHANGED entry
  /\ UNCHANGED <<sales, closed, rseen, rtook, cpc, cseen, spc>>

(* ---------------- the cron job ---------------- *)
\* It skips a locked day. The delete and the commit are one step here, because
\* SalesDayPosting.tla already checks their order.
CronLock ==
  /\ cpc = "idle" /\ queue = 1 /\ lock = "free" /\ lock' = "cron" /\ cpc' = "post"
  /\ cseen' = sales /\ queue' = 0
  /\ UNCHANGED <<sales, entry, status, waitedBy, closed, period, rpc, rseen, rtook, spc>>
CronPost ==
  /\ cpc = "post" /\ cpc' = "idle" /\ lock' = "free"
  /\ IF closed THEN status' = "waiting" /\ waitedBy' = "cron" /\ UNCHANGED entry
     ELSE entry' = [sales |-> cseen, brand |-> "A"] /\ status' = "posted" /\ UNCHANGED waitedBy
  /\ UNCHANGED <<sales, queue, closed, period, rpc, rseen, rtook, cseen, spc>>

Done == rpc = "done" /\ cpc = "idle" /\ spc = "done" /\ queue = 0 /\ closed /\ UNCHANGED vars

Next == Sync \/ Close \/ RetagList \/ RetagLock \/ RetagDequeue \/ RetagRead \/ RetagPeriod \/ RetagCommit
        \/ CronLock \/ CronPost \/ Done
Spec == Init /\ [][Next]_vars

\* Bad outcome 1: a brand change makes a correct day wait for a person.
RetagNeverWaits == waitedBy # "retag"
\* Bad outcome 2: the books miss a sale, and nothing posts it later.
NoLostSale == (rpc = "done" /\ cpc = "idle" /\ queue = 0 /\ status = "posted") => entry.sales = sales
\* Bad outcome 3: the change of the brand posts a new sale, which the owner did not see.
RetagKeepsSales == waitedBy # "retagSale"
=============================================================================
