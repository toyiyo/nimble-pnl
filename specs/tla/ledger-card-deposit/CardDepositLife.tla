-------------------------- MODULE CardDepositLife --------------------------
(* The life of one card deposit after its sales day.
   SQL: supabase/migrations/20261226020400_card_deposit_posting.sql
     Refresh = refresh_deposit_matches (one transaction)
     Read, Lock, Commit = post_due_card_deposits and _post_card_deposit
     Sweep = apply_rules_to_bank_transactions_internal
     Held = bank_line_waits_for_deposit
     Listed = get_card_deposits_to_check
   The deposit pays sales day 1. A second day with almost the same amount can
   take its link. Amounts are abstract: "agree" is true while the expected amount
   of day 1 less the deposit is in the fee band. fee changes when a refund stays
   in the band. Each event of the world occurs one time at most. *)
EXTENDS Naturals

CONSTANTS
  KeepOfflineLinks,  \* the refresh keeps the links of a bank that is offline
  LinkAloneStays,    \* a link that is absent, alone, reverses nothing
  KeepPostedLinks,   \* the refresh keeps the link of a posted deposit that agrees
  ReadReconciled,    \* the poster reads is_reconciled under the row lock
  HoldRules,         \* a rule waits, and cron can replace the category of a rule
  RefreshRepost,     \* a sales day that posts again makes its match due
  MatchLock,         \* the refresh and the poster of one restaurant exclude each other
  FollowDayAccount,  \* the deposit uses the account of its sales day, not the setup of now
  ShowBeforeStart,   \* a deposit for days before the start does not wait, and shows
  HoldChanged,       \* a deposit that reversed stays away from the rules
  ReadSource,        \* the poster reads the choice of the register
  ResetStamp,        \* the refresh clears the stamp of the sweep when the wait ends
  PersonClearStays   \* cron does not post again after a person clears the category

VARIABLES
  online, outages, fee, agree, refunds,
  seenFee, seenAgree, \* what the match item says (the last refresh)
  link,               \* "none", "right", "wrong": the confirmed link of the deposit
  released,           \* the refresh deleted the link because the amounts do not agree
  matchDue,           \* a refresh of day 1 is due
  day2, before,       \* a second similar day; day 1 is before the start date
  setup, dayAcct,     \* the card account in the setup, and in the entry of day 1
  srcOn,              \* the register is on. Off: day 1 has no entry
  stamped,            \* the sweep already read the line
  cat,                \* none, sales (rule), person, ours
  changed, cleared,   \* status amount_changed; a person cleared our category
  entry,              \* [fee, link, acct] of our active entry
  reconciled, closed,
  pc, plan, bad

world  == <<online, outages, fee, agree, refunds, day2, before, setup, dayAcct, srcOn>>
match  == <<seenFee, seenAgree, link, released, matchDue>>
line   == <<stamped, cat, changed, cleared, entry>>
books  == <<reconciled, closed>>
poster == <<pc, plan, bad>>
vars   == <<world, match, line, books, poster>>
NoEntry == [fee |-> 99, link |-> "none", acct |-> "none"]
Posted == cat = "ours"

Init ==
  /\ online = TRUE /\ outages = 0 /\ fee = 1 /\ agree = TRUE /\ refunds = 0
  /\ seenFee = 1 /\ seenAgree = TRUE /\ link = "none" /\ released = FALSE /\ matchDue = TRUE
  /\ day2 = FALSE /\ before \in BOOLEAN /\ setup = "A" /\ dayAcct = "A" /\ srcOn = TRUE
  /\ stamped = FALSE /\ cat = "none" /\ changed = FALSE /\ cleared = FALSE /\ entry = NoEntry
  /\ reconciled = FALSE /\ closed = FALSE
  /\ pc = "idle" /\ plan = "none" /\ bad = {}

(* ---- the world ---- *)
Offline ==
  /\ online /\ outages < 1 /\ online' = FALSE /\ outages' = outages + 1
  /\ UNCHANGED <<fee, agree, refunds, day2, before, setup, dayAcct, srcOn, match, line, books, poster>>
Online ==
  /\ ~online /\ online' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<outages, fee, agree, refunds, day2, before, setup, dayAcct, srcOn,
                 seenFee, seenAgree, link, released, line, books, poster>>
\* The refund has no date, so it changes day 1 and day 1 posts again.
Refund(inBand) ==
  /\ refunds < 1 /\ refunds' = refunds + 1
  /\ fee' = IF inBand THEN 0 ELSE fee
  /\ agree' = inBand
  /\ matchDue' = (matchDue \/ RefreshRepost)
  /\ UNCHANGED <<online, outages, day2, before, setup, dayAcct, srcOn, seenFee, seenAgree, link, released,
                 line, books, poster>>
SecondDay ==
  /\ ~day2 /\ day2' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, before, setup, dayAcct, srcOn,
                 seenFee, seenAgree, link, released, line, books, poster>>
\* Day 1 is posted, so it keeps its account.
NewAccount ==
  /\ setup = "A" /\ setup' = "B"
  /\ UNCHANGED <<online, outages, fee, agree, refunds, day2, before, dayAcct, srcOn, match, line, books, poster>>
\* The day entry reverses, and the match of the day is due.
SourceOff ==
  /\ srcOn /\ ~closed /\ srcOn' = FALSE /\ matchDue' = TRUE
  /\ UNCHANGED <<online, outages, fee, agree, refunds, day2, before, setup, dayAcct,
                 seenFee, seenAgree, link, released, line, books, poster>>

(* ---- does the line wait for its match, and does the owner see it ---- *)
HeldBy(l, unread, chg) ==
  \/ unread
  \/ l = "none" /\ agree /\ ~before   \* it fits an open sales day
  \/ l # "none" /\ ~(before /\ ShowBeforeStart)
  \/ HoldChanged /\ chg
Held   == HeldBy(link, matchDue, changed)
Listed == changed \/ cleared \/ (link # "none" /\ (~seenAgree \/ ~srcOn \/ closed)) \/ (before /\ ShowBeforeStart)

(* ---- the match refresh, one transaction ---- *)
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
       /\ stamped' = (stamped /\ ~(ResetStamp /\ Held /\ ~HeldBy(new, FALSE, changed)))
  /\ seenFee' = fee /\ seenAgree' = agree /\ matchDue' = FALSE
  /\ UNCHANGED <<world, cat, changed, cleared, entry, books, poster>>

(* ---- the rule sweep and the person ---- *)
Sweep ==
  /\ cat = "none" /\ ~closed /\ ~stamped /\ stamped' = TRUE
  /\ cat' = IF HoldRules /\ Held THEN cat ELSE "sales"
  /\ UNCHANGED <<world, match, changed, cleared, entry, books, poster>>
Person ==
  /\ cat \in {"none", "sales"} /\ ~closed /\ pc # "locked" /\ cat' = "person"
  /\ changed' = FALSE /\ cleared' = FALSE
  /\ UNCHANGED <<world, match, stamped, entry, books, poster>>
Clear ==
  /\ Posted /\ ~cleared /\ ~closed /\ ~reconciled /\ pc # "locked"
  /\ cat' = "none" /\ cleared' = TRUE /\ entry' = NoEntry /\ stamped' = FALSE
  /\ UNCHANGED <<world, match, changed, books, poster>>

(* ---- the poster ---- *)
Acct == IF FollowDayAccount THEN dayAcct ELSE setup
New  == [fee |-> seenFee, link |-> link, acct |-> Acct]
\* What the poster must do now, from the match item and the bank line.
Want ==
  IF closed \/ (ReadReconciled /\ reconciled) THEN "none"
  ELSE IF cat = "person" \/ (cat = "sales" /\ ~HoldRules) \/ (PersonClearStays /\ cleared) THEN "none"
  ELSE IF ReadSource /\ ~srcOn THEN IF Posted THEN "reverse" ELSE "none"
  ELSE IF link # "none" /\ seenAgree THEN
         IF before \/ (Posted /\ entry = New) THEN "none" ELSE "post"
  ELSE IF Posted /\ online /\ (released \/ (link # "none" /\ ~seenAgree) \/ ~LinkAloneStays) THEN "reverse"
  ELSE "none"
Read ==   \* the list of candidates, before the lock
  /\ pc = "idle" /\ Want # "none" /\ pc' = "read"
  /\ UNCHANGED <<world, match, line, books, plan, bad>>
Lock ==   \* the row lock, then the plan again
  /\ pc = "read" /\ pc' = "locked" /\ plan' = Want
  /\ UNCHANGED <<world, match, line, books, bad>>
Commit ==
  /\ pc = "locked" /\ pc' = "idle" /\ plan' = "none"
  /\ bad' = bad
       \union (IF plan # "none" /\ Posted /\ reconciled THEN {"reconciled"} ELSE {})
       \union (IF plan = "reverse" /\ agree /\ srcOn THEN {"correct"} ELSE {})
       \union (IF plan = "post" /\ Posted /\ agree /\ entry.fee = fee THEN {"correct"} ELSE {})
       \union (IF plan # "none" /\ (cat = "person" \/ cleared) THEN {"person"} ELSE {})
       \union (IF plan # "none" /\ closed THEN {"closed"} ELSE {})
  /\ cat'      = CASE plan = "post" -> "ours" [] plan = "reverse" -> "none" [] OTHER -> cat
  /\ entry'    = CASE plan = "post" -> New [] plan = "reverse" -> NoEntry [] OTHER -> entry
  /\ changed'  = CASE plan = "post" -> FALSE [] plan = "reverse" -> TRUE [] OTHER -> changed
  /\ released' = IF plan = "none" THEN released ELSE FALSE
  \* The reversal gives the line back to the sweep.
  /\ stamped'  = IF plan = "reverse" THEN FALSE ELSE stamped
  /\ UNCHANGED <<world, seenFee, seenAgree, link, matchDue, cleared, books>>

(* ---- reconcile and close: both wait for the lock of the poster ---- *)
Reconcile ==
  /\ Posted /\ ~reconciled /\ pc # "locked" /\ reconciled' = TRUE
  /\ UNCHANGED <<world, match, line, closed, poster>>
Close ==
  /\ ~closed /\ pc # "locked" /\ closed' = TRUE
  /\ UNCHANGED <<world, match, line, reconciled, poster>>

Quiet == online /\ ~matchDue /\ pc = "idle" /\ Want = "none"
Rest == Quiet /\ UNCHANGED vars

Next ==
  \/ Offline \/ Online \/ Refund(TRUE) \/ Refund(FALSE) \/ SecondDay \/ NewAccount \/ SourceOff
  \/ Refresh \/ Sweep \/ Person \/ Clear \/ Read \/ Lock \/ Commit \/ Reconcile \/ Close \/ Rest
Spec == Init /\ [][Next]_vars

\* A reconciled deposit never changes.
ReconciledStays == "reconciled" \notin bad
\* The system never reverses or replaces an entry whose amounts agree.
CorrectStays == "correct" \notin bad
\* The system never changes the choice of a person, or a closed month.
PersonAndCloseStay == bad \intersect {"person", "closed"} = {}
\* When nothing is due, no rule holds a deposit in sales whose sales day is in the books.
NoDoubleSales == (Quiet /\ ~closed) => ~(cat = "sales" /\ link # "none" /\ ~before)
\* A deposit that reversed never becomes a sale by a rule.
ChangedIsNoSale == ~(cat = "sales" /\ changed)
\* When nothing is due, an open deposit shows what the register says now.
NoSilentBalance ==
  (Quiet /\ Posted /\ ~closed /\ ~reconciled) => (agree /\ entry.fee = fee /\ srcOn)
\* The deposit clears the account that its sales day used.
SameAccount == Posted => entry.acct = dayAcct
\* When nothing is due, a line that waits is on the list of the owner.
NoSilentWait == (Quiet /\ cat = "none" /\ Held) => Listed
\* When nothing is due, the sweep can still read a line that does not wait.
NoLostLine == (Quiet /\ cat = "none" /\ ~Held /\ ~closed) => ~stamped
=============================================================================
