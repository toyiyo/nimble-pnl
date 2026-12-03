--------------------------- MODULE TrialEmailSchedule ---------------------------
\* Model of the trial lifecycle emails for ONE restaurant owner.
\* Design: docs/superpowers/specs/2026-12-01-first-month-free-trial-design.md
\*
\* Actors:
\*   - Tick:    the UTC date goes forward by one day.
\*   - Fetch:   the edge function calls users_in_trial_email_window()
\*              (supabase/functions/_shared/trialExpiryEmailsHandler.ts:97).
\*   - Send:    Resend sends one email (trialExpiryEmailsHandler.ts:117).
\*   - Record:  the insert into trial_emails_sent (trialExpiryEmailsHandler.ts:137).
\*              The handler sends BEFORE it records.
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
    UseNewKey     \* TRUE: days left to trial_ends_at. FALSE: days since created_at.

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
    sent,         \* email types with a row in trial_emails_sent
    sendCount,    \* number of emails that Resend sent, per type
    badCopy,      \* TRUE if an email was chosen when its text was false
    tomorrowFor,  \* endDay at the time the "tomorrow" email was chosen
    pc,           \* runner state: "idle", "fetched", "sending"
    batch,        \* rows that the runner fetched and did not send yet
    cur,          \* the row that the runner sent and did not record yet
    lastRun       \* last day on which the runner fetched

vars == <<day, endDay, ext, sent, sendCount, badCopy, tomorrowFor, pc, batch, cur, lastRun>>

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

AllIdle == \A r \in Runners : pc[r] = "idle"

\* The date moves only after the daily cron run is complete.
Tick ==
    /\ day < MaxDay
    /\ lastRun[Primary] = day
    /\ AllIdle
    /\ day' = day + 1
    /\ UNCHANGED <<endDay, ext, sent, sendCount, badCopy, tomorrowFor, pc, batch, cur, lastRun>>

\* The text of each email is checked against the snapshot that the RPC reads.
Fetch(r) ==
    /\ pc[r] = "idle"
    /\ lastRun[r] < day
    /\ batch' = [batch EXCEPT ![r] = Window]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ lastRun' = [lastRun EXCEPT ![r] = day]
    /\ badCopy' = (badCopy \/ \E t \in Window : Offset[t] # DaysLeft)
    /\ tomorrowFor' = IF "tomorrow" \in Window THEN endDay ELSE tomorrowFor
    /\ UNCHANGED <<day, endDay, ext, sent, sendCount, cur>>

Send(r) ==
    /\ pc[r] = "fetched"
    /\ \E t \in batch[r] :
        /\ sendCount' = [sendCount EXCEPT ![t] = @ + 1]
        /\ batch' = [batch EXCEPT ![r] = @ \ {t}]
        /\ cur' = [cur EXCEPT ![r] = t]
        /\ pc' = [pc EXCEPT ![r] = "sending"]
    /\ UNCHANGED <<day, endDay, ext, sent, badCopy, tomorrowFor, lastRun>>

Record(r) ==
    /\ pc[r] = "sending"
    /\ sent' = sent \cup {cur[r]}
    /\ cur' = [cur EXCEPT ![r] = "none"]
    /\ pc' = [pc EXCEPT ![r] = "fetched"]
    /\ UNCHANGED <<day, endDay, ext, sendCount, badCopy, tomorrowFor, batch, lastRun>>

Finish(r) ==
    /\ pc[r] = "fetched"
    /\ batch[r] = {}
    /\ pc' = [pc EXCEPT ![r] = "idle"]
    /\ UNCHANGED <<day, endDay, ext, sent, sendCount, badCopy, tomorrowFor, batch, cur, lastRun>>

\* Admin extension. It can happen at any time, also after the trial ends.
Extend ==
    /\ ext < MaxExt
    /\ ext' = ext + 1
    /\ endDay' = endDay + ExtDays
    /\ UNCHANGED <<day, sent, sendCount, badCopy, tomorrowFor, pc, batch, cur, lastRun>>

Next ==
    \/ Tick
    \/ Extend
    \/ \E r \in Runners : Fetch(r) \/ Send(r) \/ Record(r) \/ Finish(r)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ day \in 0..MaxDay
    /\ sent \subseteq Types
    /\ \A r \in Runners : pc[r] \in {"idle", "fetched", "sending"}

\* Bad outcome 1: the owner gets the same email two times.
NoDuplicate == \A t \in Types : sendCount[t] <= 1

\* Bad outcome 2: the email text is false ("3 days left" with 19 days left).
CopyTrue == ~badCopy

\* Bad outcome 3: a trial with no extension ends and an email never went out.
AllSentIfNoExtension ==
    (ext = 0 /\ day > endDay + 1) => sent = Types

\* Bad outcome 4: the trial ends and the last "tomorrow" email was for an
\* older end date.
WarnedBeforeEnd ==
    (day > endDay) => tomorrowFor = endDay
================================================================================
