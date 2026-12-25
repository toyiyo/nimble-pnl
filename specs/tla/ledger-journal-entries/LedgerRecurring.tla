-------------------------- MODULE LedgerRecurring --------------------------
(***************************************************************************)
(* ONE occurrence of a recurring entry: one template and one date.         *)
(* Actors: two cron runs that never stop, one person who approves and can  *)
(* send the approval two times, one person who edits the template, one     *)
(* person who reverses the posted entry, and one who closes and opens the  *)
(* month.                                                                  *)
(* SQL: supabase/migrations/20261226050000_journal_entries.sql             *)
(*   Create      -> INSERT ... ON CONFLICT DO NOTHING                      *)
(*   LockRow     -> SELECT ... FOR UPDATE (cron: SKIP LOCKED)              *)
(*   CheckPeriod -> ledger_assert_open_date (shared advisory lock)         *)
(*   Commit      -> post_journal_entry + UPDATE status + COMMIT            *)
(* The kernel refuses a second ACTIVE entry. It permits a new entry after  *)
(* a reversal, so this model must prevent that with the row status.        *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Crons, Auto, UseRowLock, UseVersionCheck, UsePeriodLock, UseRetry

Approver == "approver"
Workers == Crons \cup {Approver}
Final == {"posted", "skipped"}

VARIABLES pc, status, content, approved, seen, readStatus, readContent,
          rowOwner, period, closes, holders, entries, active, lateCommit,
          postedContent, tries, edits, reversals

vars == <<pc, status, content, approved, seen, readStatus, readContent,
          rowOwner, period, closes, holders, entries, active, lateCommit,
          postedContent, tries, edits, reversals>>

Init ==
  /\ pc = [w \in Workers |-> "idle"]
  /\ status = "none" /\ content = 1
  /\ approved = 0             \* the content that a person approved
  /\ seen = 0                 \* the content on the screen of the approver
  /\ readStatus = [w \in Workers |-> "none"]
  /\ readContent = [w \in Workers |-> 0]
  /\ rowOwner = "none"
  /\ period = "open" /\ closes = 0 /\ holders = {}
  /\ entries = 0 /\ active = 0 /\ lateCommit = FALSE /\ postedContent = 0
  /\ tries = 0 /\ edits = 0 /\ reversals = 0

\* The unique key makes a second insert do nothing.
Create(c) ==
  /\ pc[c] = "idle" /\ status = "none"
  /\ status' = "pending"
  /\ UNCHANGED <<pc, content, approved, seen, readStatus, readContent, rowOwner, period,
                 closes, holders, entries, active, lateCommit, postedContent, tries, edits, reversals>>

CronWants == \/ Auto /\ status = "pending"
             \/ UseRetry /\ status = "blocked"

LockCron(c) ==
  /\ pc[c] = "idle" /\ CronWants
  /\ UseRowLock => rowOwner = "none"
  /\ rowOwner' = IF UseRowLock THEN c ELSE rowOwner
  /\ readStatus' = [readStatus EXCEPT ![c] = status]
  /\ readContent' = [readContent EXCEPT ![c] = content]
  /\ pc' = [pc EXCEPT ![c] = "period"]
  /\ UNCHANGED <<status, content, approved, seen, period, closes, holders, entries,
                 active, lateCommit, postedContent, tries, edits, reversals>>

\* The approver opens or refreshes the screen and reads the content.
Look ==
  /\ pc[Approver] \in {"idle", "looking"} /\ status \in {"pending", "blocked"} /\ tries < 2
  /\ seen' = content /\ pc' = [pc EXCEPT ![Approver] = "looking"]
  /\ UNCHANGED <<status, content, approved, readStatus, readContent, rowOwner, period, closes,
                 holders, entries, active, lateCommit, postedContent, tries, edits, reversals>>

\* A retry sends the same approval again: pc stays "looking" after a reply is lost.
LockApprove ==
  LET a == Approver IN
  /\ pc[a] = "looking" /\ tries < 2 /\ tries' = tries + 1
  /\ UseRowLock => rowOwner = "none"
  /\ readStatus' = [readStatus EXCEPT ![a] = status]
  /\ readContent' = [readContent EXCEPT ![a] = content]
  /\ IF status \in Final \/ (UseVersionCheck /\ content # seen)
       THEN pc' = [pc EXCEPT ![a] = "looking"] /\ rowOwner' = rowOwner
       ELSE pc' = [pc EXCEPT ![a] = "period"] /\ rowOwner' = IF UseRowLock THEN a ELSE rowOwner
  /\ UNCHANGED <<status, content, approved, seen, period, closes, holders, entries,
                 active, lateCommit, postedContent, edits, reversals>>

\* The shared lock waits for a close that holds the exclusive lock.
Back(w) == IF w = Approver THEN "looking" ELSE "idle"
Free(w) == IF rowOwner = w THEN "none" ELSE rowOwner
ApprovedBy(w) == IF w = Approver THEN seen ELSE approved

CheckPeriod(w) ==
  /\ pc[w] = "period"
  /\ UsePeriodLock => period # "closing"
  /\ IF period = "closed"
       THEN /\ status' = "blocked" /\ approved' = ApprovedBy(w)
            /\ rowOwner' = Free(w) /\ holders' = holders
            /\ pc' = [pc EXCEPT ![w] = Back(w)]
       ELSE /\ UNCHANGED <<status, approved, rowOwner>>
            /\ holders' = IF UsePeriodLock THEN holders \cup {w} ELSE holders
            /\ pc' = [pc EXCEPT ![w] = "commit"]
  /\ UNCHANGED <<content, seen, readStatus, readContent, period, closes, entries, active,
                 lateCommit, postedContent, tries, edits, reversals>>

Commit(w) ==
  /\ pc[w] = "commit"
  /\ IF active = 0
       THEN /\ entries' = entries + 1 /\ active' = 1
            /\ postedContent' = readContent[w]
            /\ lateCommit' = (lateCommit \/ period = "closed")
       ELSE UNCHANGED <<entries, active, postedContent, lateCommit>>
  /\ status' = "posted" /\ approved' = ApprovedBy(w)
  /\ rowOwner' = Free(w) /\ holders' = holders \ {w}
  /\ pc' = [pc EXCEPT ![w] = Back(w)]
  /\ UNCHANGED <<content, seen, readStatus, readContent, period, closes, tries, edits, reversals>>

\* A template edit changes the waiting row and deletes the approval.
Edit ==
  /\ edits = 0 /\ status \in {"pending", "blocked"}
  /\ UseRowLock => rowOwner = "none"
  /\ edits' = 1 /\ content' = 2 /\ status' = "pending" /\ approved' = 0
  /\ UNCHANGED <<pc, seen, readStatus, readContent, rowOwner, period, closes, holders,
                 entries, active, lateCommit, postedContent, tries, reversals>>

Reverse ==
  /\ active = 1 /\ reversals = 0
  /\ active' = 0 /\ reversals' = 1
  /\ UNCHANGED <<pc, status, content, approved, seen, readStatus, readContent, rowOwner, period,
                 closes, holders, entries, lateCommit, postedContent, tries, edits>>

CloseLock ==
  /\ period = "open" /\ closes = 0
  /\ UsePeriodLock => holders = {}
  /\ period' = "closing" /\ closes' = 1
  /\ UNCHANGED <<pc, status, content, approved, seen, readStatus, readContent, rowOwner,
                 holders, entries, active, lateCommit, postedContent, tries, edits, reversals>>

CloseCommit ==
  /\ period = "closing" /\ period' = "closed"
  /\ UNCHANGED <<pc, status, content, approved, seen, readStatus, readContent, rowOwner, closes,
                 holders, entries, active, lateCommit, postedContent, tries, edits, reversals>>

Reopen ==
  /\ period = "closed" /\ period' = "open"
  /\ UNCHANGED <<pc, status, content, approved, seen, readStatus, readContent, rowOwner, closes,
                 holders, entries, active, lateCommit, postedContent, tries, edits, reversals>>

Idle == UNCHANGED vars

Next == \/ \E c \in Crons : Create(c) \/ LockCron(c)
        \/ \E w \in Workers : CheckPeriod(w) \/ Commit(w)
        \/ Look \/ LockApprove \/ Edit \/ Reverse \/ CloseLock \/ CloseCommit \/ Reopen \/ Idle

Fairness == /\ \A c \in Crons : SF_vars(LockCron(c))
            /\ \A w \in Workers : WF_vars(CheckPeriod(w)) /\ WF_vars(Commit(w))
            /\ WF_vars(CloseCommit) /\ WF_vars(Reopen)

Spec == Init /\ [][Next]_vars /\ Fairness

\* Bad outcome 1: the period gets a second entry, also after a reversal.
OneEntryEver == entries <= 1
\* Bad outcome 2: content posts that no person approved.
ApprovedContentOnly == (~Auto /\ entries > 0) => postedContent = approved
\* Bad outcome 3: an entry commits into a closed month.
NoCommitAfterClose == ~lateCommit
\* Bad outcome 4: an approved occurrence waits for all time after the month opens.
BlockedRecovers == (status = "blocked") ~> (status # "blocked")
=============================================================================
