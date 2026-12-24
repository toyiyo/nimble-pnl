-------------------------- MODULE CardDepositLife --------------------------
(* The life of one card deposit after its sales day.
   SQL: supabase/migrations/20261226020400_card_deposit_posting.sql
     Refresh = refresh_deposit_matches (one transaction)
     Read, Commit = post_due_card_deposits and _post_card_deposit
     Rule = apply_rules_to_bank_transactions_internal
   Deposit "own" pays sales day 1. Deposit "other" pays day 2 and has almost the
   same amount, so the match engine can exchange the two links.
   Amounts are abstract: "agree" is true while the expected amount of day 1 less
   the deposit is in the fee band. fee changes when a refund stays in the band. *)
EXTENDS Naturals

CONSTANTS
  KeepOfflineLinks,  \* the refresh keeps the links of a bank that is offline
  LinkAloneStays,    \* a link that is absent, alone, reverses nothing
  KeepPostedLinks,   \* the refresh keeps the link of a posted deposit that agrees
  ReadReconciled,    \* the poster reads is_reconciled under the row lock
  HoldRules,         \* a rule waits, and cron can replace the category of a rule
  RefreshRepost,     \* a sales day that posts again makes its match due
  MatchLock          \* the refresh and the poster of one restaurant exclude each other

VARIABLES
  online, outages,    \* the bank feed
  fee, agree, refunds,\* what the register says for day 1 now
  seenFee, seenAgree, \* what the match item says (the last refresh)
  link,               \* "none", "right", "wrong": the confirmed link of the deposit
  released,           \* the refresh deleted the link because the amounts do not agree
  matchDue,           \* a refresh of day 1 is due
  day2,               \* the second sales day and its deposit exist
  cat,                \* the category of the bank line: none, sales (rule), person, ours
  entryFee,           \* the fee in our active entry, or 99
  entryLink,          \* the link that our active entry used
  reconciled, closed,
  pc, plan,           \* the poster
  bad                 \* the set of bad outcomes that occurred

vars == <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2,
          cat, entryFee, entryLink, reconciled, closed, pc, plan, bad>>
NoFee == 99

Init ==
  /\ online = TRUE /\ outages = 0
  /\ fee = 1 /\ agree = TRUE /\ refunds = 0
  /\ seenFee = 1 /\ seenAgree = TRUE
  /\ link = "none" /\ released = FALSE /\ matchDue = TRUE /\ day2 = FALSE
  /\ cat = "none" /\ entryFee = NoFee /\ entryLink = "none"
  /\ reconciled = FALSE /\ closed = FALSE
  /\ pc = "idle" /\ plan = "none" /\ bad = {}

(* ---- the world ---- *)
Offline ==
  /\ online /\ outages < 1 /\ online' = FALSE /\ outages' = outages + 1
  /\ UNCHANGED <<fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2, cat, entryFee,
                 entryLink, reconciled, closed, pc, plan, bad>>
Online ==
  /\ ~online /\ online' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<outages, fee, agree, refunds, seenFee, seenAgree, link, released, day2, cat, entryFee,
                 entryLink, reconciled, closed, pc, plan, bad>>
\* The refund has no date, so it changes day 1. A dated refund changes its own day only.
Refund(inBand) ==
  /\ refunds < 1 /\ refunds' = refunds + 1
  /\ fee' = IF inBand THEN 0 ELSE fee
  /\ agree' = inBand
  /\ matchDue' = (matchDue \/ RefreshRepost)
  /\ UNCHANGED <<online, outages, seenFee, seenAgree, link, released, day2, cat, entryFee, entryLink,
                 reconciled, closed, pc, plan, bad>>
SecondDay ==
  /\ ~day2 /\ day2' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, cat, entryFee,
                 entryLink, reconciled, closed, pc, plan, bad>>

(* ---- the match refresh, one transaction ---- *)
Posted == cat = "ours"
Keep ==
  \/ ~online /\ KeepOfflineLinks
  \/ KeepPostedLinks /\ Posted /\ link # "none" /\ (agree \/ reconciled)
\* With two similar days the engine can give this deposit to either day.
Fresh == IF ~online \/ ~agree THEN {"none"} ELSE IF day2 THEN {"right", "wrong"} ELSE {"right"}
Refresh ==
  /\ matchDue
  /\ MatchLock => pc # "locked"
  /\ \E new \in (IF Keep THEN {link} ELSE Fresh) :
       /\ link' = new
       /\ released' = (~Keep /\ Posted /\ ~agree /\ new = "none")
  /\ seenFee' = fee /\ seenAgree' = agree
  /\ matchDue' = FALSE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, day2, cat, entryFee, entryLink, reconciled, closed, pc, plan, bad>>

(* ---- a bank rule puts the line in sales ---- *)
Rule ==
  /\ cat = "none" /\ ~closed
  /\ ~HoldRules \/ (link = "none" /\ ~matchDue /\ ~agree)
  /\ cat' = "sales"
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2,
                 entryFee, entryLink, reconciled, closed, pc, plan, bad>>
Person ==
  /\ cat \in {"none", "sales"} /\ ~closed /\ pc # "locked"
  /\ cat' = "person"
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2,
                 entryFee, entryLink, reconciled, closed, pc, plan, bad>>

(* ---- the poster ---- *)
\* What the poster must do now, from the match item and the bank line.
Want ==
  IF closed \/ (ReadReconciled /\ reconciled) THEN "none"
  ELSE IF cat = "person" \/ (cat = "sales" /\ ~HoldRules) THEN "none"
  ELSE IF link # "none" /\ seenAgree THEN
         IF Posted /\ entryFee = seenFee /\ entryLink = link THEN "none" ELSE "post"
  ELSE IF Posted /\ online /\ (released \/ (link # "none" /\ ~seenAgree) \/ ~LinkAloneStays) THEN "reverse"
  ELSE "none"
Read ==   \* the list of candidates, before the lock
  /\ pc = "idle" /\ Want # "none" /\ pc' = "read"
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2, cat,
                 entryFee, entryLink, reconciled, closed, plan, bad>>
Lock ==   \* the row lock, then the plan again
  /\ pc = "read" /\ pc' = "locked"
  /\ plan' = Want
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2, cat,
                 entryFee, entryLink, reconciled, closed, bad>>
Commit ==
  /\ pc = "locked" /\ pc' = "idle" /\ plan' = "none"
  /\ LET changes == plan # "none" /\ Posted IN
     bad' = bad
       \union (IF changes /\ reconciled THEN {"reconciled"} ELSE {})
       \union (IF plan = "reverse" /\ agree THEN {"correct"} ELSE {})
       \union (IF plan = "post" /\ Posted /\ agree /\ entryFee = fee THEN {"correct"} ELSE {})
       \union (IF plan # "none" /\ cat = "person" THEN {"person"} ELSE {})
       \union (IF plan # "none" /\ closed THEN {"closed"} ELSE {})
  /\ cat'       = CASE plan = "post" -> "ours" [] plan = "reverse" -> "none" [] OTHER -> cat
  /\ entryFee'  = CASE plan = "post" -> seenFee [] plan = "reverse" -> NoFee [] OTHER -> entryFee
  /\ entryLink' = CASE plan = "post" -> link [] plan = "reverse" -> "none" [] OTHER -> entryLink
  /\ released'  = IF plan = "none" THEN released ELSE FALSE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, matchDue, day2, reconciled, closed>>

(* ---- reconcile and close: both wait for the lock of the poster ---- *)
Reconcile ==
  /\ Posted /\ ~reconciled /\ pc # "locked" /\ reconciled' = TRUE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2, cat,
                 entryFee, entryLink, closed, pc, plan, bad>>
Close ==
  /\ ~closed /\ pc # "locked" /\ closed' = TRUE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, seenFee, seenAgree, link, released, matchDue, day2, cat,
                 entryFee, entryLink, reconciled, pc, plan, bad>>

Quiet == online /\ ~matchDue /\ pc = "idle" /\ Want = "none"
Rest == Quiet /\ UNCHANGED vars

Next ==
  \/ Offline \/ Online \/ Refund(TRUE) \/ Refund(FALSE) \/ SecondDay
  \/ Refresh \/ Rule \/ Person \/ Read \/ Lock \/ Commit \/ Reconcile \/ Close \/ Rest
Spec == Init /\ [][Next]_vars

\* A reconciled deposit never changes.
ReconciledStays == "reconciled" \notin bad
\* The system never reverses or replaces an entry whose amounts agree.
CorrectStays == "correct" \notin bad
\* The system never changes the choice of a person, or a closed month.
PersonAndCloseStay == bad \intersect {"person", "closed"} = {}
\* When nothing is due, no rule holds a matched deposit in sales.
NoDoubleSales == (Quiet /\ ~closed) => ~(cat = "sales" /\ link # "none")
\* When nothing is due, an open deposit shows what the register says now.
NoSilentBalance ==
  (Quiet /\ Posted /\ ~closed /\ ~reconciled) => (agree /\ entryFee = fee)
=============================================================================
