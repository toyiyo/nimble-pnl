--------------------------- MODULE TrialEmailSchedule ---------------------------
\* Model of the trial lifecycle emails for ONE restaurant owner.
\* Design: docs/superpowers/specs/2026-12-01-first-month-free-trial-design.md
\*
\* Actors:
\*   - Tick:    the UTC date goes forward by one day.
\*   - Fetch:   the edge function calls users_in_trial_email_window()
\*              (supabase/functions/_shared/trialExpiryEmailsHandler.ts:97).
\*   - Claim:   INSERT ... ON CONFLICT DO NOTHING RETURNING id into
\*              trial_emails_sent (runTrialExpiryEmails in
\*              supabase/functions/_shared/trialExpiryEmailsHandler.ts).
\*              A conflict means that a different run owns the email: skip it.
\*   - SendOk:      Resend sends the email. markSent writes the message id.
\*   - SendReject:  Resend rejects the email for certain (4xx). The handler
\*                  deletes the claim, so a later run can try again.
\*   - SendUnknown: timeout, 5xx or crash. The email can be out or not.
\*                  The handler keeps the claim.
\*   With ClaimFirst = FALSE, the model uses the old order: Send, then Record
\*   (the insert). If Failures, the insert can fail.
\*   - Extend:  an admin adds ExtDays to trial_ends_at (the "1-week extension"
\*              offer in supabase/functions/_shared/trialEmailTemplates.ts).
\*
\* Days are UTC dates. created_at is day 0. endDay is the UTC date of trial_ends_at.
EXTENDS Integers, FiniteSets

CONSTANTS
    TrialLen,     \* 30 for the new trial, 14 for a trial made before the change
    MaxDay,       \* last day that TLC explores
    ExtDays,      \* days that one admin extension adds
    MaxExt,       \* number of admin extensions
    Runners,      \* edge function runs that can overlap on one day
    Primary,      \* the pg_cron run (20260507120300_schedule_trial_expiry_emails.sql)
    UseNewKey,    \* TRUE: days left to trial_ends_at. FALSE: days since created_at.
    ClaimFirst,   \* TRUE: claim, then send. FALSE: send, then record (old order).
    Failures      \* TRUE: a send or an insert can fail.

Types == {"halfway", "3_days", "tomorrow", "expired"}

\* New key: days left until trial_ends_at (design section A).
Offset == [t \in Types |->
             CASE t = "halfway"  -> 15
               [] t = "3_days"   -> 3
               [] t = "tomorrow" -> 1
               [] t = "expired"  -> -1]

\* Old key: days since created_at
\* (20260507120200_users_in_trial_email_window_rpc.sql:37-40).
OldDay == [t \in Types |->
             CASE t = "halfway"  -> 7
               [] t = "3_days"   -> 11
               [] t = "tomorrow" -> 13
               [] t = "expired"  -> 15]

VARIABLES
    day,          \* current UTC date
    endDay,       \* UTC date of trial_ends_at
    ext,          \* number of extensions so far
    sent,         \* email types with a row (claim or send) in trial_emails_sent
    sendCount,    \* number of emails that Resend sent, per type
    badCopy,      \* TRUE if an email was chosen when its text was false
    tomorrowFor,  \* endDay at the time the "tomorrow" email was chosen
    pc,           \* runner state: "idle", "fetched", "claimed", "sending"
    batch,        \* rows that the runner fetched and did not process yet
    cur,          \* the row that the runner claimed (or sent) and did not finish
    lastRun,      \* last day on which the runner fetched
    failed        \* TRUE after a send or an insert failed

vars == <<day, endDay, ext, sent, sendCount, badCopy, tomorrowFor, pc, batch, cur, lastRun, failed>>

DaysLeft == endDay - day

Matches(t) == IF UseNewKey THEN Offset[t] = DaysLeft ELSE OldDay[t] = day

\* The RPC excludes types that already have a trial_emails_sent row.
Window == {t \in Types : Matches(t) /\ t \notin sent}

Init ==
    /\ day = 0
    /\ endDay = TrialLen
    /\ ext = 0
    /\ sent = {}
    /\ sendCount = [t \in Types |-> 0]
    /\ badCopy = FALSE
    /\ tomorrowFor = -100
    /\ pc = [r \in Runners |-> "idle"]
    /\ batch = [r \in Runners |-> {}]
    /\ cur = [r \in Runners |-> "none"]
    /\ lastRun = [r \in Runners |-> -1]
    /\ failed = FALSE

AllIdle == \A r \in Runners : pc[r] = "idle"

\* The date moves only after the daily cron run is complete.
Tick ==
    /\ day < MaxDay
    /\ lastRun[Primary] = day
    /\ AllIdle
    /\ day' = day + 1
    /\ UNCHANGED <<endDay, ext, sent, sendCount, badCopy, tomorrowFor, pc, batch, cur, lastRun, failed>>

\* The text of each email is checked against the snapshot that the RPC reads.
Fetch(r) ==
    /\ pc[r] = "idle"
    /\ lastRun[r] < day
    /\ batch' = [batch EXCEPT ![r] = Window]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ lastRun' = [lastRun EXCEPT ![r] = day]
    /\ badCopy' = (badCopy \/ \E t \in Window : Offset[t] # DaysLeft)
    /\ tomorrowFor' = IF "tomorrow" \in Window THEN endDay ELSE tomorrowFor
    /\ UNCHANGED <<day, endDay, ext, sent, sendCount, cur, failed>>

\* ---- New order: claim, then send ----

\* The UNIQUE key makes the insert atomic: one run gets the row.
Claim(r) ==
    /\ ClaimFirst
    /\ pc[r] = "fetched"
    /\ \E t \in batch[r] :
        /\ batch' = [batch EXCEPT ![r] = @ \ {t}]
        /\ IF t \in sent
             THEN UNCHANGED <<sent, cur, pc>>          \* conflict: skip
             ELSE /\ sent' = sent \cup {t}
                  /\ cur' = [cur EXCEPT ![r] = t]
                  /\ pc' = [pc EXCEPT ![r] = "claimed"]
    /\ UNCHANGED <<day, endDay, ext, sendCount, badCopy, tomorrowFor, lastRun, failed>>

SendOk(r) ==
    /\ pc[r] = "claimed"
    /\ sendCount' = [sendCount EXCEPT ![cur[r]] = @ + 1]
    /\ cur' = [cur EXCEPT ![r] = "none"]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ UNCHANGED <<day, endDay, ext, sent, badCopy, tomorrowFor, batch, lastRun, failed>>

\* Release: delete the claim. The email did not go out.
SendReject(r) ==
    /\ Failures
    /\ pc[r] = "claimed"
    /\ sent' = sent \ {cur[r]}
    /\ failed' = TRUE
    /\ cur' = [cur EXCEPT ![r] = "none"]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ UNCHANGED <<day, endDay, ext, sendCount, badCopy, tomorrowFor, batch, lastRun>>

\* The email can be out or not. The claim stays.
SendUnknown(r) ==
    /\ Failures
    /\ pc[r] = "claimed"
    /\ \E n \in {0, 1} : sendCount' = [sendCount EXCEPT ![cur[r]] = @ + n]
    /\ failed' = TRUE
    /\ cur' = [cur EXCEPT ![r] = "none"]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ UNCHANGED <<day, endDay, ext, sent, badCopy, tomorrowFor, batch, lastRun>>

\* ---- Old order: send, then record ----

Send(r) ==
    /\ ~ClaimFirst
    /\ pc[r] = "fetched"
    /\ \E t \in batch[r] :
        /\ sendCount' = [sendCount EXCEPT ![t] = @ + 1]
        /\ batch' = [batch EXCEPT ![r] = @ \ {t}]
        /\ cur' = [cur EXCEPT ![r] = t]
        /\ pc' = [pc EXCEPT ![r] = "sending"]
    /\ UNCHANGED <<day, endDay, ext, sent, badCopy, tomorrowFor, lastRun, failed>>

Record(r) ==
    /\ pc[r] = "sending"
    /\ \/ sent' = sent \cup {cur[r]} /\ UNCHANGED failed
       \/ Failures /\ failed' = TRUE /\ UNCHANGED sent   \* the insert fails
    /\ cur' = [cur EXCEPT ![r] = "none"]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ UNCHANGED <<day, endDay, ext, sendCount, badCopy, tomorrowFor, batch, lastRun>>

Finish(r) ==
    /\ pc[r] = "fetched"
    /\ batch[r] = {}
    /\ pc' = [pc EXCEPT ![r] = "idle"]
    /\ UNCHANGED <<day, endDay, ext, sent, sendCount, badCopy, tomorrowFor, batch, cur, lastRun, failed>>

\* Admin extension. It can happen at any time, also after the trial ends.
Extend ==
    /\ ext < MaxExt
    /\ ext' = ext + 1
    /\ endDay' = endDay + ExtDays
    /\ UNCHANGED <<day, sent, sendCount, badCopy, tomorrowFor, pc, batch, cur, lastRun, failed>>

Next ==
    \/ Tick
    \/ Extend
    \/ \E r \in Runners :
          \/ Fetch(r) \/ Finish(r)
          \/ Claim(r) \/ SendOk(r) \/ SendReject(r) \/ SendUnknown(r)
          \/ Send(r) \/ Record(r)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ day \in 0..MaxDay
    /\ sent \subseteq Types
    /\ \A r \in Runners : pc[r] \in {"idle", "fetched", "claimed", "sending"}
    /\ failed \in BOOLEAN

\* Bad outcome 1: the owner gets the same email two times.
NoDuplicate == \A t \in Types : sendCount[t] <= 1

\* Bad outcome 2: the email text is false ("3 days left" with 19 days left).
CopyTrue == ~badCopy

\* Bad outcome 3: a trial with no extension and no failure ends and an
\* email never went out.
AllSentIfNoExtension ==
    (ext = 0 /\ ~failed /\ day > endDay + 1) => sent = Types

\* Bad outcome 5: an email went out, all runs are done, and the ledger has
\* no row for it. The next run that matches the type sends it again.
LedgerCoversSends ==
    AllIdle => \A t \in Types : sendCount[t] > 0 => t \in sent

\* Bad outcome 4: the trial ends and the last "tomorrow" email was for an
\* older end date.
WarnedBeforeEnd ==
    (day > endDay) => tomorrowFor = endDay
================================================================================
