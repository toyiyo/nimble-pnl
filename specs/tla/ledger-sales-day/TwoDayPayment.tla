--------------------------- MODULE TwoDayPayment ---------------------------
(* A Toast order that the customer pays on a day (P) that is not the order day (D).
   SQL: supabase/migrations/20261228010000_sales_day_change_and_deposits.sql
     PayStart, PayCommit = mark_changed_toast_payments
     VoidStart, VoidCommit = mark_changed_toast_orders. A new order day is not in the model.
     Poster = _post_pos_sales_day, one day at a time
   Each day has a line for the other day while the order is paid and not void. A
   change of the payment or of the order must make both entries due. The two
   writers are different transactions: one does not see the other before its commit. *)
CONSTANTS
  MarkOrderDay,   \* a payment change also queues the order day
  WatchOrders,    \* an order change queues the payment day
  LockOrder       \* the payment change locks the order row until its commit
VARIABLES paid, void, pc, seenPaid, lock, marks, poster, day, read, booked
vars == <<paid, void, pc, seenPaid, lock, marks, poster, day, read, booked>>

Days == {"P", "D"}
Moved == paid /\ ~void

Init ==
  /\ paid = FALSE /\ void = FALSE /\ pc = [w \in {"pay", "void"} |-> "idle"]
  /\ seenPaid = FALSE /\ lock = "free" /\ marks = Days
  /\ poster = "idle" /\ day = "P" /\ read = FALSE /\ booked = [d \in Days |-> FALSE]

PayStart ==     \* The insert of the payment and its trigger
  /\ pc["pay"] = "idle" /\ pc' = [pc EXCEPT !["pay"] = "open"]
  /\ IF LockOrder THEN lock = "free" /\ lock' = "pay" ELSE UNCHANGED lock
  /\ UNCHANGED <<paid, void, seenPaid, marks, poster, day, read, booked>>
PayCommit ==
  /\ pc["pay"] = "open" /\ pc' = [pc EXCEPT !["pay"] = "done"] /\ paid' = TRUE
  /\ marks' = marks \union {"P"} \union (IF MarkOrderDay THEN {"D"} ELSE {})
  /\ lock' = IF lock = "pay" THEN "free" ELSE lock
  /\ UNCHANGED <<void, seenPaid, poster, day, read, booked>>
VoidStart ==    \* The update of the order row. Its trigger then reads the payments.
  /\ pc["void"] = "idle" /\ lock = "free" /\ lock' = "void"
  /\ pc' = [pc EXCEPT !["void"] = "open"] /\ seenPaid' = paid
  /\ UNCHANGED <<paid, void, marks, poster, day, read, booked>>
VoidCommit ==   \* The sales rows of the order go away, so its own day is always due
  /\ pc["void"] = "open" /\ pc' = [pc EXCEPT !["void"] = "done"] /\ void' = TRUE
  /\ marks' = marks \union {"D"} \union (IF WatchOrders /\ seenPaid THEN {"P"} ELSE {})
  /\ lock' = "free"
  /\ UNCHANGED <<paid, seenPaid, poster, day, read, booked>>

Dequeue ==      \* A mark that commits after this step stays in the queue
  /\ poster = "idle" /\ \E d \in marks : day' = d /\ marks' = marks \ {d}
  /\ poster' = "dequeued" /\ UNCHANGED <<paid, void, pc, seenPaid, lock, read, booked>>
Read ==
  /\ poster = "dequeued" /\ poster' = "read" /\ read' = Moved
  /\ UNCHANGED <<paid, void, pc, seenPaid, lock, marks, day, booked>>
Post ==
  /\ poster = "read" /\ poster' = "idle" /\ booked' = [booked EXCEPT ![day] = read]
  /\ UNCHANGED <<paid, void, pc, seenPaid, lock, marks, day, read>>

Quiet == marks = {} /\ poster = "idle" /\ \A w \in DOMAIN pc : pc[w] # "open"
Rest == Quiet /\ UNCHANGED vars
Next == PayStart \/ PayCommit \/ VoidStart \/ VoidCommit \/ Dequeue \/ Read \/ Post \/ Rest
Spec == Init /\ [][Next]_vars
\* When nothing is due, the two days have the same line, and it is the correct one.
\* Then the customer deposits account goes back to zero.
BothDaysAgree == Quiet => \A d \in Days : booked[d] = Moved
=============================================================================
