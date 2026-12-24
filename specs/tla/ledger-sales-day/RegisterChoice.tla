-------------------------- MODULE RegisterChoice --------------------------
(* The owner turns one register off while the daily poster runs.
   SQL: supabase/migrations/20261226020300_sales_day_posting.sql
     Poster = _post_pos_sales_day    Owner = save_sales_posting_source
   A poster writes the day row and deletes the queue row in its transaction. The
   owner sees neither of the two before the commit. *)
CONSTANTS
  ReadAfterDequeue,  \* the poster reads the choice after it deletes the queue row
  MarkFromSales      \* the owner queues each day with sales, not only each day row
VARIABLES pc, saw, marks, taken, dayRow, choice, posted
vars == <<pc, saw, marks, taken, dayRow, choice, posted>>

Init ==
  /\ pc = "idle" /\ saw = "none" /\ marks = {"sync"} /\ taken = {}
  /\ dayRow = FALSE /\ choice = "on" /\ posted = "none"
Start ==    \* the lock of the day row
  /\ pc = "idle" /\ marks # {} /\ pc' = "locked"
  /\ saw' = IF ReadAfterDequeue THEN saw ELSE choice
  /\ UNCHANGED <<marks, taken, dayRow, choice, posted>>
Dequeue ==
  /\ pc = "locked" /\ pc' = "dequeued" /\ taken' = marks
  /\ UNCHANGED <<saw, marks, dayRow, choice, posted>>
ReadChoice ==
  /\ pc = "dequeued" /\ pc' = "read"
  /\ saw' = IF ReadAfterDequeue THEN choice ELSE saw
  /\ UNCHANGED <<marks, taken, dayRow, choice, posted>>
Commit ==
  /\ pc = "read" /\ pc' = "idle" /\ posted' = saw /\ dayRow' = TRUE
  /\ marks' = marks \ taken /\ taken' = {}
  /\ UNCHANGED <<saw, choice>>
Owner ==
  /\ choice = "on" /\ choice' = "off"
  /\ marks' = IF MarkFromSales \/ dayRow THEN marks \union {"owner"} ELSE marks
  /\ UNCHANGED <<pc, saw, taken, dayRow, posted>>
Quiet == pc = "idle" /\ marks = {}
Rest == Quiet /\ UNCHANGED vars
Next == Start \/ Dequeue \/ ReadChoice \/ Commit \/ Owner \/ Rest
Spec == Init /\ [][Next]_vars
\* When nothing is due, the books follow the choice of the owner.
BooksFollowChoice == Quiet => posted = choice
=============================================================================
