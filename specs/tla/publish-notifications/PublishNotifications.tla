------------------------ MODULE PublishNotifications ------------------------
(***************************************************************************)
(* Model of ONE restaurant week: publish, edits after publish, a second    *)
(* publish, and notifier runs that can fail, crash, and retry.             *)
(*                                                                         *)
(* Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-    *)
(*         design.md                                                       *)
(*                                                                         *)
(* Actors:                                                                 *)
(*   - A manager (UI or MCP). Publish, add a draft shift, edit a visible   *)
(*     shift. Each step is one database transaction.                       *)
(*   - Notifier runs (Workers). notify-schedule-published and              *)
(*     notify-shift-changed both claim through the same SQL function, so   *)
(*     the model has one kind of worker. A UI retry or a second publish    *)
(*     is one more worker run.                                             *)
(*   - The email/push provider. It drops a second send with the same       *)
(*     idempotency key (the notification row id).                          *)
(*                                                                         *)
(* A "change" is one schedule_change_logs row with one recipient employee. *)
(* A "notification row" is one schedule_notifications row: one employee,   *)
(* a set of change ids (schedule_notification_changes), and a status.      *)
(*                                                                         *)
(* Design flags (all TRUE in the planned design). Each counterfactual cfg  *)
(* turns off one flag.                                                     *)
(*   TriggerLog   - the shift write and the change-log row commit in one   *)
(*                  transaction (trigger log_shift_change).                *)
(*   ClaimLock    - claim_schedule_notifications() takes an advisory lock, *)
(*                  so its read and its insert are one step.               *)
(*   UniqueIndex  - UNIQUE (change_log_id, employee_id) on the links: an   *)
(*                  insert of a linked pair does nothing (ON CONFLICT).    *)
(*   SkipNoChannel - an employee that no channel can reach gets a final    *)
(*                  'skipped' row, not a retryable 'failed' row.           *)
(*   PendingOnly  - the publish notifier sends only to employees with a    *)
(*                  pending change. FALSE = the current notify-all.        *)
(*   IdemKey      - every send of a row uses the row id as the key.        *)
(*   RecordAfter  - status 'sent' is written only after the provider       *)
(*                  accepts. FALSE = mark sent at claim time.              *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Employees,   \* e.g. {"e1", "e2"}
          Workers,     \* notifier runs that can overlap, e.g. {"w1", "w2"}
          MaxChanges,  \* bound on change-log rows
          MaxRuns,     \* bound on notifier claims (retries included)
          MaxCrashes,  \* bound on notifier crashes
          MaxAttempts, \* a rejected row is taken back while attempts < this (5 in the SQL)
          NoChannel,   \* employees with no email and no device, e.g. {"e2"}
          TriggerLog, ClaimLock, UniqueIndex, PendingOnly, IdemKey, RecordAfter,
          SkipNoChannel

VARIABLES published,   \* TRUE after the first publish of the week
          drafts,      \* employees with a draft shift that is not visible
          chg,         \* chg[c] = recipient of change c (ground truth)
          logCount,    \* logCount[c] = number of change-log rows for change c
          unlogged,    \* changes written but not logged (ClientLog only)
          rows,        \* Seq of [emp, chgs, status, owner, attempts]
          pc,          \* pc[w] \in {"idle","reading","claimed","sent","sendfail","crashed"}
          snap,        \* snap[w] = [emp, chgs] that a claim read and did not write yet
          cur,         \* cur[w] = row index the worker holds (0 = none)
          received,    \* received[c][e] = notifications e got about c
          keysSeen,    \* row ids the provider accepted
          emptySends,  \* notifications delivered with no change in them
          runs, crashes

vars == <<published, drafts, chg, logCount, unlogged, rows, pc, snap, cur,
          received, keysSeen, emptySends, runs, crashes>>

ChangeIds == 1..MaxChanges
Statuses  == {"claimed", "sent", "failed", "skipped"}
NoSnap    == [emp |-> "none", chgs |-> {}]

Init == /\ published = FALSE
        /\ drafts = Employees           \* every employee has a draft shift
        /\ chg = <<>>
        /\ logCount = [c \in ChangeIds |-> 0]
        /\ unlogged = {}
        /\ rows = <<>>
        /\ pc = [w \in Workers |-> "idle"]
        /\ snap = [w \in Workers |-> NoSnap]
        /\ cur = [w \in Workers |-> 0]
        /\ received = [c \in ChangeIds |-> [e \in Employees |-> 0]]
        /\ keysSeen = {}
        /\ emptySends = 0
        /\ runs = 0
        /\ crashes = 0

Logged == {c \in 1..Len(chg) : logCount[c] > 0}

\* Change c for employee e is in a row with the given status set.
InRow(c, e, S) == \E i \in 1..Len(rows) :
                     /\ rows[i].emp = e
                     /\ c \in rows[i].chgs
                     /\ rows[i].status \in S

\* get_schedule_pending_notifications(): a logged change whose recipient has
\* no link row with status 'sent' or 'skipped'. A 'claimed' or 'failed' link still counts
\* as pending (state sending, retrying, failed, gave_up, or in_doubt in the
\* tool output). This is the query over the ledger, not the ground truth.
\*
\* Out of scope of this model (see the design, "Recipients" and "Reclaim"):
\*  - a void pair (an older row of the shift that a newer row replaces) is
\*    not pending and has no sent row: the newer row carries the change;
\*  - 'skipped' for no visible change (the model has only no-channel skips);
\*  - the 60-minute window of an uncertain row; MaxRuns bounds that Reclaim.
PendingQuery == {<<c, chg[c]>> : c \in {d \in Logged : ~InRow(d, chg[d], {"sent", "skipped"})}}

\* The provider accepted a send of a row that holds change c for its
\* recipient, and the record step did not run: the row is 'claimed' or
\* 'failed'. The ledger cannot know if the employee got it.
InDoubt(c) == \E i \in 1..Len(rows) :
                 /\ rows[i].emp = chg[c]
                 /\ c \in rows[i].chgs
                 /\ rows[i].status \in {"claimed", "failed"}
                 /\ i \in keysSeen

\* What the claim reads as free: a change of e with no link row. Without
\* ClaimLock, two runs can read the same free set before either one writes.
Free(e) == {c \in Logged : chg[c] = e /\ ~InRow(c, e, Statuses)}

\* The insert of the links. With UniqueIndex, a pair that another row links
\* now is dropped (ON CONFLICT DO NOTHING). Without it, the insert links it
\* again.
Insertable(e, S) == IF UniqueIndex THEN {c \in S : ~InRow(c, e, Statuses)} ELSE S

\* One change-log row per shift write. AppendChange is the shift write.
AppendChange(e) ==
    /\ chg' = Append(chg, e)
    /\ IF TriggerLog
          THEN /\ logCount' = [logCount EXCEPT ![Len(chg) + 1] = 1]
               /\ UNCHANGED unlogged
          ELSE /\ unlogged' = unlogged \cup {Len(chg) + 1}
               /\ UNCHANGED logCount

Untouched == <<rows, pc, snap, cur, received, keysSeen, emptySends, runs, crashes>>

-----------------------------------------------------------------------------
(* Manager actions *)

\* publish_schedule (20260729120000_publish_schedule_tz_bucketing.sql:93-102)
\* flips each draft to published. The new 'published' trigger branch logs
\* one row per flipped shift. A publish with no draft flips nothing.
\* Model: one draft per step, so the flip of N drafts is N steps; this is a
\* superset of the one-transaction behavior for the invariants below.
PublishFlip(e) ==
    /\ e \in drafts
    /\ Len(chg) < MaxChanges
    /\ published' = TRUE
    /\ drafts' = drafts \ {e}
    /\ AppendChange(e)
    /\ UNCHANGED Untouched

\* A publish with no drafts left: the second publish with no changes.
PublishNoChange ==
    /\ drafts = {}
    /\ published' = TRUE
    /\ UNCHANGED <<drafts, chg, logCount, unlogged>>
    /\ UNCHANGED Untouched

\* A new draft shift in the week (UI ShiftDialog or MCP shift write). Not
\* visible, so not logged until the next publish flips it
\* (20261128120200_log_shift_change_published.sql: the INSERT branch logs
\* only is_published = true).
AddDraft(e) ==
    /\ published
    /\ e \notin drafts
    /\ drafts' = drafts \cup {e}
    /\ UNCHANGED <<published, chg, logCount, unlogged>>
    /\ UNCHANGED Untouched

\* An UPDATE or DELETE of a published shift (trigger log_shift_change,
\* 20251123000000_schedule_publishing.sql:96-163).
EditVisible(e) ==
    /\ published
    /\ Len(chg) < MaxChanges
    /\ AppendChange(e)
    /\ UNCHANGED <<published, drafts>>
    /\ UNCHANGED Untouched

\* Counterfactual only: the client writes the log after the shift write. A
\* timeout and a retry can write it twice; a crash writes it zero times.
ClientLog(c) ==
    /\ ~TriggerLog
    /\ c \in 1..Len(chg)
    /\ logCount[c] < 2
    /\ logCount' = [logCount EXCEPT ![c] = @ + 1]
    /\ unlogged' = unlogged \ {c}
    /\ UNCHANGED <<published, drafts, chg>>
    /\ UNCHANGED Untouched

-----------------------------------------------------------------------------
(* Notifier actions *)

NotifierFixed == <<published, drafts, chg, logCount, unlogged>>

\* claim_schedule_notifications(): one statement under the advisory lock.
\* Makes one new row for employee e with every free change of e
\* (supabase/migrations/20261128120400_schedule_notification_claim.sql:173, step 2).
\* RecordAfter = FALSE marks the row 'sent' already at claim time.
NewRow(w, e, S) == [emp |-> e, chgs |-> S, owner |-> w, attempts |-> 1,
                    status |-> IF RecordAfter THEN "claimed" ELSE "sent"]

ClaimNew(w, e) ==
    /\ ClaimLock
    /\ pc[w] = "idle"
    /\ published
    /\ runs < MaxRuns
    /\ LET S == Free(e) IN
         /\ (PendingOnly => S # {})
         /\ rows' = Append(rows, NewRow(w, e, S))
    /\ cur' = [cur EXCEPT ![w] = Len(rows) + 1]
    /\ pc' = [pc EXCEPT ![w] = "claimed"]
    /\ runs' = runs + 1
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<snap, received, keysSeen, emptySends, crashes>>

\* Without the advisory lock, the read and the insert are two steps.
ClaimRead(w, e) ==
    /\ ~ClaimLock
    /\ pc[w] = "idle"
    /\ published
    /\ runs < MaxRuns
    /\ (PendingOnly => Free(e) # {})
    /\ snap' = [snap EXCEPT ![w] = [emp |-> e, chgs |-> Free(e)]]
    /\ pc' = [pc EXCEPT ![w] = "reading"]
    /\ runs' = runs + 1
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<rows, cur, received, keysSeen, emptySends, crashes>>

ClaimWrite(w) ==
    /\ pc[w] = "reading"
    /\ LET e == snap[w].emp
           S == Insertable(e, snap[w].chgs)
       IN IF PendingOnly /\ S = {}
             THEN \* every pair is linked now: the row is deleted (v_links = 0)
                  /\ pc' = [pc EXCEPT ![w] = "idle"]
                  /\ UNCHANGED <<rows, cur>>
             ELSE /\ rows' = Append(rows, NewRow(w, e, S))
                  /\ cur' = [cur EXCEPT ![w] = Len(rows) + 1]
                  /\ pc' = [pc EXCEPT ![w] = "claimed"]
    /\ snap' = [snap EXCEPT ![w] = NoSnap]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<received, keysSeen, emptySends, runs, crashes>>

\* The same function also takes back a 'failed' row, or a 'claimed' row
\* whose owner crashed (lease older than the edge function wall-clock
\* limit). The row keeps its id, so it keeps its idempotency key
\* (supabase/migrations/20261128120400_schedule_notification_claim.sql:140, step 1).
\* A rejected row stops at MaxAttempts (state gave_up in the tool). A
\* crashed claim has no cap: the SQL takes it back only inside 60 minutes and
\* marks it uncertain, so it ends as in_doubt, not gave_up.
Reclaim(w, i) ==
    /\ pc[w] = "idle"
    /\ runs < MaxRuns
    /\ i \in 1..Len(rows)
    /\ \/ rows[i].status = "failed" /\ rows[i].attempts < MaxAttempts
       \/ rows[i].status = "claimed" /\ pc[rows[i].owner] = "crashed"
    /\ rows' = [rows EXCEPT ![i].status = "claimed", ![i].owner = w,
                             ![i].attempts = @ + 1]
    /\ cur' = [cur EXCEPT ![w] = i]
    /\ pc' = [pc EXCEPT ![w] = "claimed"]
    /\ runs' = runs + 1
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<snap, received, keysSeen, emptySends, crashes>>

\* sendEmailResult / sendWebPushToUser. The provider accepts
\* (supabase/functions/_shared/scheduleNotificationSenders.ts:105, :126).
SendOk(w) ==
    /\ pc[w] = "claimed"
    /\ rows[cur[w]].emp \notin NoChannel
    /\ LET r == rows[cur[w]]
           dup == IdemKey /\ cur[w] \in keysSeen
       IN /\ received' = IF dup THEN received
                         ELSE [c \in ChangeIds |->
                                 [e \in Employees |->
                                    IF e = r.emp /\ c \in r.chgs
                                       THEN received[c][e] + 1
                                       ELSE received[c][e]]]
          /\ emptySends' = IF ~dup /\ r.chgs = {} THEN emptySends + 1 ELSE emptySends
    /\ keysSeen' = keysSeen \cup {cur[w]}
    /\ pc' = [pc EXCEPT ![w] = "sent"]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<rows, snap, cur, runs, crashes>>

\* The provider accepts, but the answer does not arrive (a timeout). The
\* worker records an uncertain failure. claim_schedule_notifications takes it
\* back only inside the idempotency window, so the resend reuses the key
\* (scheduleNotificationSenders.ts:111: status 0 or 5xx gives 'uncertain').
SendTimeout(w) ==
    /\ pc[w] = "claimed"
    /\ rows[cur[w]].emp \notin NoChannel
    /\ LET r == rows[cur[w]]
           dup == IdemKey /\ cur[w] \in keysSeen
       IN /\ received' = IF dup THEN received
                         ELSE [c \in ChangeIds |->
                                 [e \in Employees |->
                                    IF e = r.emp /\ c \in r.chgs
                                       THEN received[c][e] + 1
                                       ELSE received[c][e]]]
          /\ emptySends' = IF ~dup /\ r.chgs = {} THEN emptySends + 1 ELSE emptySends
    /\ keysSeen' = keysSeen \cup {cur[w]}
    /\ pc' = [pc EXCEPT ![w] = "sendfail"]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<rows, snap, cur, runs, crashes>>

\* The provider rejects the send. Nothing reaches the employee
\* (scheduleNotificationSenders.ts:111: a 4xx gives 'failed').
SendFail(w) ==
    /\ pc[w] = "claimed"
    /\ (SkipNoChannel => rows[cur[w]].emp \notin NoChannel)
    /\ pc' = [pc EXCEPT ![w] = "sendfail"]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<rows, snap, cur, received, keysSeen, emptySends, runs, crashes>>

\* No channel can reach the employee: the row is final 'skipped', with no
\* send (scheduleNotificationDelivery.ts, NO_CHANNEL_ERROR).
SkipUnreachable(w) ==
    /\ pc[w] = "claimed"
    /\ SkipNoChannel
    /\ rows[cur[w]].emp \in NoChannel
    /\ rows' = [rows EXCEPT ![cur[w]].status = "skipped"]
    /\ pc' = [pc EXCEPT ![w] = "idle"]
    /\ cur' = [cur EXCEPT ![w] = 0]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<snap, received, keysSeen, emptySends, runs, crashes>>

\* mark_schedule_notification(id, 'sent') (supabase/migrations/20261128120400_schedule_notification_claim.sql:218), called after the
\* send (supabase/functions/_shared/scheduleNotificationDelivery.ts:342).
RecordSent(w) ==
    /\ pc[w] = "sent"
    /\ rows' = [rows EXCEPT ![cur[w]].status = "sent"]
    /\ pc' = [pc EXCEPT ![w] = "idle"]
    /\ cur' = [cur EXCEPT ![w] = 0]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<snap, received, keysSeen, emptySends, runs, crashes>>

\* mark_schedule_notification(id, 'failed') (supabase/migrations/20261128120400_schedule_notification_claim.sql:218;
\* scheduleNotificationDelivery.ts:353). The pairs stay pending.
RecordFailed(w) ==
    /\ pc[w] = "sendfail"
    /\ rows' = [rows EXCEPT ![cur[w]].status =
                  IF RecordAfter THEN "failed" ELSE @]
    /\ pc' = [pc EXCEPT ![w] = "idle"]
    /\ cur' = [cur EXCEPT ![w] = 0]
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<snap, received, keysSeen, emptySends, runs, crashes>>

\* The edge function dies after the claim or after the send, before the
\* record step (between the send and scheduleNotificationDelivery.ts:342).
\* The row stays 'claimed' until a Reclaim.
Crash(w) ==
    /\ pc[w] \in {"claimed", "sent"}
    /\ crashes < MaxCrashes
    /\ pc' = [pc EXCEPT ![w] = "crashed"]
    /\ crashes' = crashes + 1
    /\ UNCHANGED NotifierFixed
    /\ UNCHANGED <<rows, snap, cur, received, keysSeen, emptySends, runs>>

Next ==
    \/ \E e \in Employees : PublishFlip(e) \/ AddDraft(e) \/ EditVisible(e)
    \/ PublishNoChange
    \/ \E c \in ChangeIds : ClientLog(c)
    \/ \E w \in Workers :
          \/ \E e \in Employees : ClaimNew(w, e) \/ ClaimRead(w, e)
          \/ ClaimWrite(w)
          \/ \E i \in 1..MaxRuns : Reclaim(w, i)
          \/ SendOk(w) \/ SendTimeout(w) \/ SendFail(w) \/ SkipUnreachable(w)
          \/ RecordSent(w) \/ RecordFailed(w)
          \/ Crash(w)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK == /\ published \in BOOLEAN
          /\ drafts \subseteq Employees
          /\ Len(chg) \in 0..MaxChanges
          /\ logCount \in [ChangeIds -> 0..2]
          /\ pc \in [Workers -> {"idle", "reading", "claimed", "sent", "sendfail", "crashed"}]
          /\ \A i \in 1..Len(rows) : rows[i].status \in Statuses
          /\ \A i \in 1..Len(rows) : rows[i].attempts \in 1..MaxRuns
          /\ runs \in 0..MaxRuns

\* Each change after publish appears exactly once in the change log.
LogExactlyOnce == \A c \in 1..Len(chg) : logCount[c] = 1

\* No employee gets two notifications for the same change.
NoDuplicateDelivery == \A c \in ChangeIds, e \in Employees : received[c][e] <= 1

\* A second publish with no changes sends no notification: no notification
\* goes out without a change in it.
NoEmptyNotification == emptySends = 0

\* A change is in get_pending_notifications if and only if it has no sent
\* notification. Two halves, against what the employee actually received:
\*  - a 'sent' record is true: the employee got it;
\*  - a change the employee did not get is always listed as pending.
\* The one gap is in_doubt: delivered, then a crash or a timeout before the
\* record step. The tool shows it as retrying, then in_doubt, until a Reclaim.
SentRecordIsTrue ==
    \A i \in 1..Len(rows) :
       rows[i].status = "sent" =>
          \A c \in rows[i].chgs : received[c][rows[i].emp] >= 1

\* A change that did not reach its employee is pending, unless the employee
\* has no channel and the row is final 'skipped' (nothing can reach them).
UndeliveredIsPending ==
    \A c \in Logged : received[c][chg[c]] = 0 =>
       \/ <<c, chg[c]>> \in PendingQuery
       \/ InRow(c, chg[c], {"skipped"})

\* The brief's rule, checked against the ground truth (received), not
\* against the ledger that the query reads:
\*  - a pending change did not reach the employee, or its send is in doubt;
\*  - a change that is not pending reached the employee.
PendingIffNotSent ==
    \A c \in Logged :
       IF <<c, chg[c]>> \in PendingQuery
          THEN received[c][chg[c]] = 0 \/ InDoubt(c)
          ELSE received[c][chg[c]] >= 1 \/ InRow(c, chg[c], {"skipped"})

\* An employee that no channel can reach never holds a retryable 'failed'
\* row: the row is final 'skipped', so it does not use attempts, end as
\* gave_up, and count as unresolved for the rest of the week.
UnreachableIsFinal ==
    \A i \in 1..Len(rows) : rows[i].emp \in NoChannel => rows[i].status # "failed"
=============================================================================
