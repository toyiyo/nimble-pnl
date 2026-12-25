----------------------------- MODULE MonthlyRun -----------------------------
(***************************************************************************)
(* The monthly run posts depreciation and amortization for ONE month.      *)
(* Runners: the cron job, a user click and a retry can run together.       *)
(* Other actors: a user who edits or posts one item, and a month close.    *)
(* SQL: supabase/migrations/20261226080100_monthly_entries.sql             *)
(*   ListItems  -> ledger_post_month: read the items with no entry         *)
(*   LockItem   -> SELECT ... FOR UPDATE of all items, in id order         *)
(*   PeriodLock -> ledger_assert_open_date (shared advisory lock)          *)
(*   Post       -> the check for an active entry, then post_journal_entry  *)
(*   Refresh    -> ledger_refresh_balances, one call at the end            *)
(*   Commit     -> COMMIT: the locks end and the entries become visible    *)
(* A blocked close stops new shared locks (the Postgres lock queue).       *)
(* An actor that already holds the shared lock can take it again.          *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Runners, MaxTries,
  LockAllFirst,     \* lock each source row before the first period lock
  SortItems,        \* lock the source rows in id order
  RecheckAfterLock, \* read the active entry after the row lock
  Savepoint,        \* one failed item does not stop the others
  RefreshOnce       \* lock the account rows one time, in id order

Items == 1..3
\* Item 3 always fails: for example, its account is inactive.
Bad == {3}
Good == Items \ Bad
\* Item 1 uses account 2 and item 2 uses account 1, so the order of the
\* items is not the order of the accounts.
AccountOf(i) == IF i = 1 THEN 2 ELSE 1
Accounts == 1..2

Editor == "editor"
Closer == "closer"
Actors == Runners \cup {Editor}

VARIABLES
  pc, tries, todo, order, pos, mine, failed, listed,
  rowOwner, acctOwner, periodHolders, closeState, closed,
  entries, lateCommit, doneRuns, wantAccts

vars == <<pc, tries, todo, order, pos, mine, failed, listed, rowOwner,
          acctOwner, periodHolders, closeState, closed, entries,
          lateCommit, doneRuns, wantAccts>>

\* entries[i] = number of committed active entries of item i in this month.
Init ==
  /\ pc = [a \in Actors |-> "idle"]
  /\ tries = [a \in Actors |-> 0]
  /\ todo = [a \in Actors |-> {}]
  /\ order = [a \in Actors |-> "up"]
  /\ pos = [a \in Actors |-> {}]
  /\ mine = [a \in Actors |-> {}]
  /\ failed = [a \in Actors |-> {}]
  /\ listed = [a \in Actors |-> {}]
  /\ rowOwner = [i \in Items |-> "none"]
  /\ acctOwner = [c \in Accounts |-> "none"]
  /\ periodHolders = {}
  /\ closeState = "idle"
  /\ closed = FALSE
  /\ entries = [i \in Items |-> 0]
  /\ lateCommit = FALSE
  /\ doneRuns = {}
  /\ wantAccts = [a \in Actors |-> {}]

Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Max(S) == CHOOSE x \in S : \A y \in S : x >= y
First(a, S) == IF order[a] = "up" THEN Min(S) ELSE Max(S)

Release(a) ==
  /\ rowOwner' = [i \in Items |-> IF rowOwner[i] = a THEN "none" ELSE rowOwner[i]]
  /\ acctOwner' = [c \in Accounts |-> IF acctOwner[c] = a THEN "none" ELSE acctOwner[c]]
  /\ periodHolders' = periodHolders \ {a}

\* ---- a runner ----
\* The list is a hint. Without the sort, each runner can use its own order.
ListItems(r) ==
  /\ pc[r] = "idle" /\ tries[r] < MaxTries
  /\ tries' = [tries EXCEPT ![r] = @ + 1]
  /\ todo' = [todo EXCEPT ![r] = {i \in Items : entries[i] = 0}]
  /\ listed' = [listed EXCEPT ![r] = {i \in Items : entries[i] = 0}]
  /\ \E o \in (IF SortItems THEN {"up"} ELSE {"up", "down"}) :
       order' = [order EXCEPT ![r] = o]
  /\ mine' = [mine EXCEPT ![r] = {}]
  /\ failed' = [failed EXCEPT ![r] = {}]
  /\ pos' = [pos EXCEPT ![r] = {}]
  /\ wantAccts' = [wantAccts EXCEPT ![r] = {}]
  /\ pc' = [pc EXCEPT ![r] = "lock"]
  /\ UNCHANGED <<rowOwner, acctOwner, periodHolders, closeState, closed, entries, lateCommit, doneRuns>>

\* pos[r] holds the items that r locked.
LockItem(r) ==
  /\ pc[r] = "lock" /\ todo[r] \ pos[r] # {}
  /\ LET i == First(r, todo[r] \ pos[r]) IN
       /\ rowOwner[i] = "none"
       /\ rowOwner' = [rowOwner EXCEPT ![i] = r]
       /\ pos' = [pos EXCEPT ![r] = @ \cup {i}]
  /\ pc' = [pc EXCEPT ![r] = IF LockAllFirst THEN "lock" ELSE "period"]
  /\ UNCHANGED <<tries, todo, order, mine, failed, listed, acctOwner, periodHolders,
                 closeState, closed, entries, lateCommit, doneRuns, wantAccts>>

LocksDone(r) ==
  /\ pc[r] = "lock" /\ todo[r] \ pos[r] = {}
  /\ pc' = [pc EXCEPT ![r] = IF LockAllFirst /\ todo[r] # {} THEN "period" ELSE "refresh"]
  /\ UNCHANGED <<tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner,
                 periodHolders, closeState, closed, entries, lateCommit, doneRuns, wantAccts>>

CanShare(a) == closeState \notin {"waiting", "holding"} \/ a \in periodHolders

PeriodLock(r) ==
  /\ pc[r] = "period" /\ CanShare(r)
  /\ periodHolders' = periodHolders \cup {r}
  /\ pc' = [pc EXCEPT ![r] = "post"]
  /\ UNCHANGED <<tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner,
                 closeState, closed, entries, lateCommit, doneRuns, wantAccts>>

Handled(r) == mine[r] \cup failed[r]
Turn(r) == First(r, pos[r] \ Handled(r))

Post(r) ==
  /\ pc[r] = "post" /\ pos[r] \ Handled(r) # {}
  /\ LET i == Turn(r)
         posted == IF RecheckAfterLock THEN entries[i] > 0 ELSE FALSE
         after == IF RefreshOnce THEN "next" ELSE "refresh"
     IN \/ \* The item has an entry, or the month is closed: list it, no entry.
           /\ posted \/ closed
           /\ failed' = [failed EXCEPT ![r] = @ \cup {i}]
           /\ pc' = [pc EXCEPT ![r] = "next"]
           /\ UNCHANGED <<mine, wantAccts, rowOwner, acctOwner, periodHolders>>
        \/ /\ ~posted /\ ~closed /\ i \in Bad /\ Savepoint
           /\ failed' = [failed EXCEPT ![r] = @ \cup {i}]
           /\ pc' = [pc EXCEPT ![r] = "next"]
           /\ UNCHANGED <<mine, wantAccts, rowOwner, acctOwner, periodHolders>>
        \/ \* No savepoint: the error ends the transaction. All work is lost.
           /\ ~posted /\ ~closed /\ i \in Bad /\ ~Savepoint
           /\ mine' = [mine EXCEPT ![r] = {}]
           /\ pc' = [pc EXCEPT ![r] = "idle"]
           /\ Release(r)
           /\ UNCHANGED <<failed, wantAccts>>
        \/ /\ ~posted /\ ~closed /\ i \in Good
           /\ mine' = [mine EXCEPT ![r] = @ \cup {i}]
           /\ wantAccts' = [wantAccts EXCEPT ![r] = @ \cup {AccountOf(i)}]
           /\ pc' = [pc EXCEPT ![r] = after]
           /\ UNCHANGED <<failed, rowOwner, acctOwner, periodHolders>>
  /\ doneRuns' = IF pc'[r] = "idle" THEN doneRuns \cup {<<r, listed[r], closed>>} ELSE doneRuns
  /\ UNCHANGED <<tries, todo, order, pos, listed, closeState, closed, entries, lateCommit>>

\* Go to the next item, or to the balance refresh.
NextItem(r) ==
  /\ pc[r] = "next"
  /\ pc' = [pc EXCEPT ![r] =
       IF pos[r] \ Handled(r) # {} THEN "post"
       ELSE IF todo[r] \ pos[r] # {} THEN "lock" ELSE "refresh"]
  /\ UNCHANGED <<tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner,
                 periodHolders, closeState, closed, entries, lateCommit, doneRuns, wantAccts>>

HeldAccts(a) == {c \in Accounts : acctOwner[c] = a}

\* One call locks its accounts in id order and holds them until COMMIT.
Refresh(a) ==
  /\ pc[a] = "refresh" /\ wantAccts[a] \ HeldAccts(a) # {}
  /\ LET c == Min(wantAccts[a] \ HeldAccts(a)) IN
       /\ acctOwner[c] = "none"
       /\ acctOwner' = [acctOwner EXCEPT ![c] = a]
  /\ UNCHANGED <<pc, tries, todo, order, pos, mine, failed, listed, rowOwner, periodHolders,
                 closeState, closed, entries, lateCommit, doneRuns, wantAccts>>

RefreshDone(a) ==
  /\ pc[a] = "refresh" /\ wantAccts[a] \ HeldAccts(a) = {}
  /\ pc' = [pc EXCEPT ![a] =
       IF a \in Runners /\ ~RefreshOnce /\ (todo[a] \ Handled(a)) # {} THEN "next" ELSE "commit"]
  /\ UNCHANGED <<tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner, periodHolders,
                 closeState, closed, entries, lateCommit, doneRuns, wantAccts>>

Commit(a) ==
  /\ pc[a] = "commit"
  /\ entries' = [i \in Items |-> entries[i] + (IF i \in mine[a] THEN 1 ELSE 0)]
  /\ lateCommit' = (lateCommit \/ (closed /\ mine[a] # {}))
  /\ doneRuns' = IF a \in Runners THEN doneRuns \cup {<<a, listed[a], closed>>} ELSE doneRuns
  /\ Release(a)
  /\ mine' = [mine EXCEPT ![a] = {}]
  /\ pc' = [pc EXCEPT ![a] = "idle"]
  /\ UNCHANGED <<tries, todo, order, pos, failed, listed, closeState, closed, wantAccts>>

\* ---- a user who posts one entry on both accounts ----
\* The user can hold one item row (a purchase link) or no item row (a bank line).
EditorLock ==
  /\ pc[Editor] = "idle" /\ tries[Editor] < 1
  /\ \/ \E i \in Good :
          /\ rowOwner[i] = "none"
          /\ rowOwner' = [rowOwner EXCEPT ![i] = Editor]
     \/ UNCHANGED rowOwner
  /\ tries' = [tries EXCEPT ![Editor] = 1]
  /\ pc' = [pc EXCEPT ![Editor] = "period"]
  /\ UNCHANGED <<todo, order, pos, mine, failed, listed, acctOwner, periodHolders, closeState,
                 closed, entries, lateCommit, doneRuns, wantAccts>>

EditorPeriod ==
  /\ pc[Editor] = "period" /\ CanShare(Editor)
  /\ periodHolders' = periodHolders \cup {Editor}
  /\ wantAccts' = [wantAccts EXCEPT ![Editor] = Accounts]
  /\ pc' = [pc EXCEPT ![Editor] = "refresh"]
  /\ UNCHANGED <<tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner, closeState,
                 closed, entries, lateCommit, doneRuns>>

\* ---- the close ----
CloseRequest ==
  /\ closeState = "idle" /\ closeState' = "waiting"
  /\ UNCHANGED <<pc, tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner,
                 periodHolders, closed, entries, lateCommit, doneRuns, wantAccts>>
CloseCommit ==
  /\ closeState = "waiting" /\ periodHolders = {}
  /\ closeState' = "done" /\ closed' = TRUE
  /\ UNCHANGED <<pc, tries, todo, order, pos, mine, failed, listed, rowOwner, acctOwner,
                 periodHolders, entries, lateCommit, doneRuns, wantAccts>>

Finished ==
  /\ \A r \in Runners : pc[r] = "idle" /\ tries[r] = MaxTries
  /\ pc[Editor] = "idle" /\ tries[Editor] = 1
  /\ closeState = "done"
  /\ UNCHANGED vars

Next ==
  \/ \E r \in Runners : ListItems(r) \/ LockItem(r) \/ LocksDone(r) \/ PeriodLock(r)
                        \/ Post(r) \/ NextItem(r)
  \/ \E a \in Actors : Refresh(a) \/ RefreshDone(a) \/ Commit(a)
  \/ EditorLock \/ EditorPeriod \/ CloseRequest \/ CloseCommit \/ Finished

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: one item has two entries for one month.
OneEntryPerMonth == \A i \in Items : entries[i] <= 1
\* Bad outcome 2: an entry commits into a month that is closed.
NoCommitAfterClose == ~lateCommit
\* Bad outcome 3: a run ends in an open month, and a good item that it listed
\* has no entry. One bad item stopped the others.
FailureIsLocal ==
  \A d \in doneRuns : ~d[3] => \A i \in d[2] \cap Good : entries[i] >= 1
\* Bad outcome 4 is a deadlock. TLC checks it in each config.
=============================================================================
