-------------------------- MODULE CardDepositLife --------------------------
(* The life of one card deposit after its sales day.
   SQL: supabase/migrations/20261226020400_card_deposit_posting.sql
     Refresh = refresh_deposit_matches (one transaction)
     Read, Lock, Commit = post_due_card_deposits and _post_card_deposit
     Sweep = apply_rules_to_bank_transactions_internal
     Held = bank_line_waits_for_deposit     Listed = get_card_deposits_to_check
   A posted deposit saves what it paid (column paid): here the version of its own
   sales. The match engine finds the first match. After the post it has no say.
   sales = the own sales of the deposit: "s0" at first, "s1" after a refund that
   stays in the fee band, "s2" after a refund that does not. A refund can go back.
   drift = the engine sees no match although the own sales did not change: a new
   limit, a deleted rule, a different range, or a second day that is similar. *)
EXTENDS Naturals

CONSTANTS
  ReadRegister,      \* the plan reads the register rows, not the match item
  PaidSnapshot,      \* only a change of the own sales changes a posted deposit
  ReadReconciled,    \* the poster reads is_reconciled under the row lock
  HoldRules,         \* a rule waits, and cron can replace the category of a rule
  MarkDue,           \* a sales day that posts again makes its deposit due
  MatchLock,         \* the refresh and the poster of one restaurant exclude each other
  FollowDayAccount,  \* the deposit uses the account of its sales day, not the setup of now
  FreeBeforeStart,   \* a deposit for days before the start does not wait
  ListFromWait,      \* the list has each line that waits
  HoldChanged,       \* a deposit that reversed stays away from the rules
  ReadSource,        \* the poster reads the choice of the register
  ResetStamp,        \* the refresh clears the stamp of the sweep when the wait ends
  PersonClearStays   \* cron does not post again after a person clears the category

VARIABLES
  online, outages, sales, refunds, drift, rival,
  ruleOn, offs,       \* the owner can turn the deposit rule off and on
  before,             \* the sales day is before the start date
  setup, dayAcct,     \* the card account in the setup, and in the entry of the day
  srcOn,              \* the register is on. Off: the day has no entry
  seen,               \* the sales that the match item has (the last refresh)
  link,               \* the deposit has a confirmed link
  released,           \* old design only: the refresh deleted the link of a posted deposit
  matchDue, chk,      \* a refresh is due; needs_check
  stamped, cat, changed, cleared,
  entry,              \* [sales, acct] of our active entry
  reconciled, closed, pc, plan, bad

rule   == <<ruleOn, offs>>
world  == <<rule, online, outages, sales, refunds, drift, rival, before, setup, dayAcct, srcOn>>
match  == <<seen, link, released, matchDue>>
line   == <<stamped, cat, changed, cleared, entry>>
books  == <<reconciled, closed>>
vars   == <<world, match, chk, line, books, pc, plan, bad>>
NoEntry == [sales |-> "none", acct |-> "none"]
NoPlan == [do |-> "none", entry |-> NoEntry]
Posted == cat = "ours"
Agrees(s) == s # "s2"

Init ==
  /\ online = TRUE /\ outages = 0 /\ sales = "s0" /\ refunds = 0 /\ drift = FALSE /\ rival = FALSE
  /\ ruleOn = TRUE /\ offs = 0 /\ before \in BOOLEAN /\ setup = "A" /\ dayAcct = "A" /\ srcOn = TRUE
  /\ seen = "s0" /\ link = FALSE /\ released = FALSE /\ matchDue = TRUE /\ chk = TRUE
  /\ stamped = FALSE /\ cat = "none" /\ changed = FALSE /\ cleared = FALSE /\ entry = NoEntry
  /\ reconciled = FALSE /\ closed = FALSE /\ pc = "idle" /\ plan = NoPlan /\ bad = {}

(* ---- the world ---- *)
Offline ==
  /\ online /\ outages < 1 /\ online' = FALSE /\ outages' = outages + 1
  /\ UNCHANGED <<rule, sales, refunds, drift, rival, before, setup, dayAcct, srcOn, match, chk, line, books, pc, plan, bad>>
Online ==
  /\ ~online /\ online' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<rule, outages, sales, refunds, drift, rival, before, setup, dayAcct, srcOn, seen, link, released, chk,
                 line, books, pc, plan, bad>>
\* A refund, or a refund that goes back. The day posts again and its match is due.
Change(s) ==
  /\ refunds < 2 /\ s # sales /\ sales' = s /\ refunds' = refunds + 1
  /\ matchDue' = (matchDue \/ MarkDue)
  /\ UNCHANGED <<rule, online, outages, drift, rival, before, setup, dayAcct, srcOn, seen, link, released, chk,
                 line, books, pc, plan, bad>>
Drift ==
  /\ ~drift /\ drift' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<rule, online, outages, sales, refunds, rival, before, setup, dayAcct, srcOn, seen, link, released, chk,
                 line, books, pc, plan, bad>>
\* A second deposit fits the same day. The engine suggests only one of the two.
Rival ==
  /\ ~rival /\ ~link /\ rival' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<rule, online, outages, sales, refunds, drift, before, setup, dayAcct, srcOn, seen, link, released, chk,
                 line, books, pc, plan, bad>>
NewAccount ==
  /\ setup = "A" /\ setup' = "B"
  /\ UNCHANGED <<rule, online, outages, sales, refunds, drift, rival, before, dayAcct, srcOn, match, chk, line, books, pc, plan, bad>>
SourceOff ==
  /\ srcOn /\ ~closed /\ srcOn' = FALSE /\ matchDue' = TRUE
  /\ UNCHANGED <<rule, online, outages, sales, refunds, drift, rival, before, setup, dayAcct, seen, link, released, chk,
                 line, books, pc, plan, bad>>

\* Rule off: the refresh skips the item. The bank rules get the lines that waited.
RuleOff ==
  /\ ruleOn /\ offs < 1 /\ ruleOn' = FALSE /\ offs' = offs + 1 /\ stamped' = FALSE
  /\ UNCHANGED <<online, outages, sales, refunds, drift, rival, before, setup, dayAcct, srcOn, match, chk,
                 cat, changed, cleared, entry, books, pc, plan, bad>>
RuleOn ==
  /\ ~ruleOn /\ ruleOn' = TRUE /\ matchDue' = TRUE
  /\ UNCHANGED <<offs, online, outages, sales, refunds, drift, rival, before, setup, dayAcct, srcOn, seen, link, released, chk,
                 line, books, pc, plan, bad>>

(* ---- does the line wait, and does the owner see it ---- *)
Fits == Agrees(sales) /\ ~drift /\ ~before
HeldBy(l, unread, chg) ==
  \/ (ruleOn /\ (unread \/ (~l /\ Fits) \/ (l /\ ~(before /\ FreeBeforeStart)))) \/ (HoldChanged /\ (chg \/ cleared))
Held   == HeldBy(link, matchDue, changed)
Listed == IF ListFromWait THEN Held \/ before
          ELSE changed \/ (cleared /\ link) \/ (link /\ (~Agrees(seen) \/ ~srcOn \/ closed \/ before))

(* ---- the match refresh, one transaction ---- *)
Fresh == online /\ Agrees(sales) /\ ~drift /\ ~rival
Refresh ==
  /\ matchDue
  /\ MatchLock => pc # "locked"
  /\ LET keep == Posted /\ PaidSnapshot
         new  == IF keep THEN link ELSE IF ~online \/ ~ruleOn THEN link ELSE Fresh IN
       /\ link' = new
       /\ released' = (released \/ (~PaidSnapshot /\ Posted /\ ~new))
       /\ stamped' = (stamped /\ ~(ResetStamp /\ Held /\ ~HeldBy(new, FALSE, changed)))
  /\ seen' = (IF ruleOn THEN sales ELSE seen) /\ matchDue' = FALSE /\ chk' = TRUE
  /\ UNCHANGED <<world, cat, changed, cleared, entry, books, pc, plan, bad>>

(* ---- the rule sweep and the person ---- *)
Sweep ==
  /\ cat = "none" /\ ~closed /\ ~stamped /\ stamped' = TRUE
  /\ cat' = IF HoldRules /\ Held THEN cat ELSE "sales"
  /\ UNCHANGED <<world, match, chk, changed, cleared, entry, books, pc, plan, bad>>
Person ==
  /\ cat \in {"none", "sales"} /\ ~closed /\ pc # "locked" /\ cat' = "person"
  /\ changed' = FALSE /\ cleared' = FALSE
  /\ UNCHANGED <<world, match, chk, stamped, entry, books, pc, plan, bad>>
Clear ==
  /\ Posted /\ ~cleared /\ ~closed /\ ~reconciled /\ pc # "locked"
  /\ cat' = "none" /\ cleared' = TRUE /\ entry' = NoEntry /\ stamped' = FALSE /\ chk' = TRUE
  /\ UNCHANGED <<world, match, changed, books, pc, plan, bad>>

(* ---- the poster ---- *)
Acct == IF FollowDayAccount THEN dayAcct ELSE setup
\* The amounts that the plan reads.
Now  == IF ReadRegister THEN sales ELSE seen
New  == [sales |-> Now, acct |-> Acct]
WantPosted ==
  IF ReadSource /\ ~srcOn THEN "reverse"
  ELSE IF PaidSnapshot
    THEN IF entry = New THEN "none" ELSE IF Agrees(Now) THEN "post" ELSE "reverse"
    ELSE IF link /\ Agrees(seen) THEN (IF entry = New THEN "none" ELSE "post")
         ELSE IF online /\ (released \/ link) THEN "reverse" ELSE "none"
Want ==
  IF ~chk \/ closed \/ (ReadReconciled /\ reconciled) THEN "none"
  ELSE IF cat = "person" \/ (cat = "sales" /\ ~HoldRules) \/ (PersonClearStays /\ cleared) THEN "none"
  ELSE IF Posted THEN WantPosted
  ELSE IF link /\ Agrees(Now) /\ ~before /\ (srcOn \/ ~ReadSource) THEN "post" ELSE "none"
Read ==   \* the list of candidates, before the lock
  /\ pc = "idle" /\ Want # "none" /\ pc' = "read"
  /\ UNCHANGED <<world, match, chk, line, books, plan, bad>>
Lock ==   \* the row lock, then the plan again
  /\ pc = "read" /\ pc' = "locked" /\ plan' = [do |-> Want, entry |-> New]
  /\ bad' = bad \union (IF Want # "none" /\ Posted /\ entry.sales = sales /\ srcOn THEN {"foreign"} ELSE {})
  /\ UNCHANGED <<world, match, chk, line, books>>
Commit ==
  /\ pc = "locked" /\ pc' = "idle" /\ plan' = NoPlan
  /\ bad' = bad
       \union (IF plan.do # "none" /\ Posted /\ reconciled THEN {"reconciled"} ELSE {})
       \union (IF plan.do # "none" /\ (cat = "person" \/ cleared) THEN {"person"} ELSE {})
       \union (IF plan.do # "none" /\ closed THEN {"closed"} ELSE {})
  /\ cat'      = CASE plan.do = "post" -> "ours" [] plan.do = "reverse" -> "none" [] OTHER -> cat
  /\ entry'    = CASE plan.do = "post" -> plan.entry [] plan.do = "reverse" -> NoEntry [] OTHER -> entry
  /\ changed'  = CASE plan.do = "post" -> FALSE [] plan.do = "reverse" -> TRUE [] OTHER -> changed
  /\ released' = IF plan.do = "none" THEN released ELSE FALSE
  /\ stamped'  = IF plan.do = "reverse" THEN FALSE ELSE stamped
  \* The first post can use an old match item. Then the refresh that is due marks it.
  /\ chk' = FALSE
  /\ UNCHANGED <<world, seen, link, matchDue, cleared, books>>
Idle ==    \* a run that finds nothing to do clears the mark
  /\ pc = "idle" /\ chk /\ Want = "none" /\ ~closed /\ chk' = FALSE
  /\ UNCHANGED <<world, match, line, books, pc, plan, bad>>

(* ---- reconcile and close: both wait for the lock of the poster ---- *)
Reconcile ==
  /\ Posted /\ ~reconciled /\ pc # "locked" /\ reconciled' = TRUE
  /\ UNCHANGED <<world, match, chk, line, closed, pc, plan, bad>>
Close ==
  /\ ~closed /\ pc # "locked" /\ closed' = TRUE
  /\ UNCHANGED <<world, match, chk, line, reconciled, pc, plan, bad>>

Quiet == online /\ ~matchDue /\ pc = "idle" /\ Want = "none"
Rest == Quiet /\ UNCHANGED vars
Next ==
  \/ Offline \/ Online \/ Change("s0") \/ Change("s1") \/ Change("s2") \/ Drift \/ Rival \/ NewAccount \/ SourceOff \/ RuleOff \/ RuleOn
  \/ Refresh \/ Sweep \/ Person \/ Clear \/ Read \/ Lock \/ Commit \/ Idle \/ Reconcile \/ Close \/ Rest
Spec == Init /\ [][Next]_vars

\* The class of faults: only a change of its own sales changes a posted deposit.
OwnChangeOnly == "foreign" \notin bad
\* A reconciled deposit never changes.
ReconciledStays == "reconciled" \notin bad
\* The system never changes the choice of a person, or a closed month.
PersonAndCloseStay == bad \intersect {"person", "closed"} = {}
\* When nothing is due, no rule holds a deposit in sales whose sales day is in the books.
NoDoubleSales == (Quiet /\ ~closed) => ~(cat = "sales" /\ link /\ Agrees(sales) /\ ~before /\ srcOn)
\* A deposit that reversed never becomes a sale by a rule.
ChangedIsNoSale == ~(cat = "sales" /\ changed)
\* When nothing is due, an open deposit shows what the register says now.
NoSilentBalance == (Quiet /\ Posted /\ ~closed /\ ~reconciled) => (entry.sales = sales /\ Agrees(sales) /\ srcOn)
\* The deposit clears the account that its sales day used.
SameAccount == Posted => entry.acct = dayAcct
\* When nothing is due, a line that waits is on the list of the owner.
NoSilentWait == (Quiet /\ cat = "none" /\ Held) => Listed
\* A deposit for days before the start does not wait: no sales day can take it.
NoEndlessWait == (Quiet /\ before /\ cat = "none" /\ ~changed /\ ~cleared) => ~Held
\* When nothing is due, the sweep can still read a line that does not wait.
NoLostLine == (Quiet /\ cat = "none" /\ ~Held /\ ~closed) => ~stamped
=============================================================================
