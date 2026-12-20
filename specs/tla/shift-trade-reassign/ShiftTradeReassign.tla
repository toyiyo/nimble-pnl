------------------------ MODULE ShiftTradeReassign ------------------------
(***************************************************************************)
(* Model of ONE shift and ONE trade on it, offered by employee e1.         *)
(*                                                                         *)
(* Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md    *)
(*                                                                         *)
(* Actors (each one is one transaction with row locks):                    *)
(*   R  - a reassign of the shift (update_shift, batch_update_shifts,      *)
(*        swap_shifts, the Scheduling page). The UPDATE of                 *)
(*        shifts.employee_id fires the new AFTER trigger                   *)
(*        cancel_trades_of_previous_holder, which cancels the open or      *)
(*        pending trade that the previous holder offered.                  *)
(*   A  - accept_shift_trade by employee e2.                               *)
(*   P  - approve_shift_trade by a manager.                                *)
(*   M  - manager_cancel_shift_trade (status 'open' only).                 *)
(*   C  - the trade create (create_shift_trade_for_employee, or a direct   *)
(*        INSERT under the employee policy). It reads the holder and       *)
(*        inserts a trade from that holder.                                *)
(*                                                                         *)
(* A row lock is exclusive in this model. accept takes the shift row with  *)
(* FOR SHARE in the design; FOR SHARE also conflicts with the UPDATE of R  *)
(* and with the FOR UPDATE of P, so an exclusive lock is a fair model.     *)
(*                                                                         *)
(* Switches (TRUE = the planned design):                                   *)
(*   Trigger      - the reassign trigger exists.                           *)
(*   HolderCheck  - accept and approve refuse when the shift holder is     *)
(*                  not the offerer.                                       *)
(*   StatusFirst  - approve sets the trade 'approved' before it moves the  *)
(*                  shift, so the trigger skips the trade it approves.     *)
(*   ShiftLockFirst - accept and approve lock the shift row before the     *)
(*                  trade row, in the same order as the reassign.          *)
(*   CreateLocks  - the create holds the shift row (FOR SHARE) from the    *)
(*                  holder read to the INSERT. Without it, the INSERT      *)
(*                  takes only the FK KEY SHARE lock, which does not wait  *)
(*                  for the reassign (FOR NO KEY UPDATE).                  *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Trigger, HolderCheck, StatusFirst, ShiftLockFirst, CreateLocks

Emps == {"e1", "e2", "e3"}
Txns == {"R", "A", "P", "M", "C"}
None == "none"

VARIABLES holder,        \* shifts.employee_id
          status,        \* shift_trades.status
          acceptedBy,    \* shift_trades.accepted_by_employee_id
          cancelReason,  \* shift_trades.cancel_reason
          approvedFrom,  \* the holder that approve moved the shift away from
          shiftLock,     \* the txn that holds the shift row lock, or None
          tradeLock,     \* the txn that holds the trade row lock, or None
          pc,            \* program counter of each txn
          prevHolder,    \* the OLD.employee_id that the trigger sees
          offeredBy,     \* shift_trades.offered_by_employee_id
          readHolder     \* the holder that the create read

vars == <<holder, status, acceptedBy, cancelReason, approvedFrom,
          shiftLock, tradeLock, pc, prevHolder, offeredBy, readHolder>>

Init == /\ holder = "e1"
        /\ status = "none"
        /\ acceptedBy = None
        /\ cancelReason = None
        /\ approvedFrom = None
        /\ shiftLock = None
        /\ tradeLock = None
        /\ pc = [t \in Txns |-> "start"]
        /\ prevHolder = None
        /\ offeredBy = None
        /\ readHolder = None

TypeOK == /\ holder \in Emps
          /\ status \in {"none", "open", "pending_approval", "approved", "cancelled"}
          /\ acceptedBy \in Emps \cup {None}
          /\ cancelReason \in {None, "manager", "shift_reassigned"}
          /\ approvedFrom \in Emps \cup {None}
          /\ shiftLock \in Txns \cup {None}
          /\ tradeLock \in Txns \cup {None}

\* The lock helpers. A lock is free or held by the same txn.
CanLock(l, t) == l = None \/ l = t

ReleaseAll(t) == /\ shiftLock' = IF shiftLock = t THEN None ELSE shiftLock
                 /\ tradeLock' = IF tradeLock = t THEN None ELSE tradeLock

\* The trigger body as one function of the state: it cancels the trade
\* when it is open or pending and the previous holder offered it.
TriggerCancels(old) == Trigger
                       /\ status \in {"open", "pending_approval"}
                       /\ offeredBy = old

-----------------------------------------------------------------------------
(* R: UPDATE shifts SET employee_id = new. The row lock comes first. *)
RLockShift == /\ pc["R"] = "start"
              /\ CanLock(shiftLock, "R")
              /\ shiftLock' = "R"
              /\ pc' = [pc EXCEPT !["R"] = "locked"]
              /\ UNCHANGED <<holder, status, acceptedBy, cancelReason,
                             approvedFrom, tradeLock, prevHolder, offeredBy,
                             readHolder>>

RUpdate == /\ pc["R"] = "locked"
           /\ \E e \in {"e2", "e3"} \ {holder}:
                /\ prevHolder' = holder
                /\ holder' = e
           /\ pc' = [pc EXCEPT !["R"] = "updated"]
           /\ UNCHANGED <<status, acceptedBy, cancelReason, approvedFrom,
                          shiftLock, tradeLock, offeredBy, readHolder>>

\* The AFTER trigger UPDATEs shift_trades, so it waits for the trade lock.
RTrigger == /\ pc["R"] = "updated"
            /\ IF Trigger
                  THEN /\ CanLock(tradeLock, "R")
                       /\ IF TriggerCancels(prevHolder)
                             THEN /\ status' = "cancelled"
                                  /\ cancelReason' = "shift_reassigned"
                             ELSE UNCHANGED <<status, cancelReason>>
                  ELSE UNCHANGED <<status, cancelReason>>
            /\ ReleaseAll("R")
            /\ pc' = [pc EXCEPT !["R"] = "done"]
            /\ UNCHANGED <<holder, acceptedBy, approvedFrom, prevHolder,
                           offeredBy, readHolder>>

-----------------------------------------------------------------------------
(* A and P take two locks. FirstLock/SecondLock follow ShiftLockFirst. *)
TakeFirst(t) ==
  /\ pc[t] = "start"
  /\ IF ShiftLockFirst
        THEN /\ CanLock(shiftLock, t) /\ shiftLock' = t /\ UNCHANGED tradeLock
        ELSE /\ CanLock(tradeLock, t) /\ tradeLock' = t /\ UNCHANGED shiftLock
  /\ pc' = [pc EXCEPT ![t] = "first"]
  /\ UNCHANGED <<holder, status, acceptedBy, cancelReason, approvedFrom,
                 prevHolder, offeredBy, readHolder>>

TakeSecond(t) ==
  /\ pc[t] = "first"
  /\ IF ShiftLockFirst
        THEN /\ CanLock(tradeLock, t) /\ tradeLock' = t /\ UNCHANGED shiftLock
        ELSE /\ CanLock(shiftLock, t) /\ shiftLock' = t /\ UNCHANGED tradeLock
  /\ pc' = [pc EXCEPT ![t] = "both"]
  /\ UNCHANGED <<holder, status, acceptedBy, cancelReason, approvedFrom,
                 prevHolder, offeredBy, readHolder>>

HolderOK == ~HolderCheck \/ holder = offeredBy

(* A: accept_shift_trade by e2. *)
ABody == /\ pc["A"] = "both"
         /\ IF status = "open" /\ HolderOK /\ holder # "e2"
               THEN /\ status' = "pending_approval"
                    /\ acceptedBy' = "e2"
               ELSE UNCHANGED <<status, acceptedBy>>
         /\ ReleaseAll("A")
         /\ pc' = [pc EXCEPT !["A"] = "done"]
         /\ UNCHANGED <<holder, cancelReason, approvedFrom, prevHolder,
                        offeredBy, readHolder>>

(* P: approve_shift_trade. Two orders of the two writes. The trigger
   fires on the shift write, inside the same transaction. *)
PBody == /\ pc["P"] = "both"
         /\ IF status = "pending_approval" /\ HolderOK
               THEN /\ approvedFrom' = holder
                    /\ holder' = acceptedBy
                    /\ IF StatusFirst
                          THEN \* status is 'approved' when the trigger runs
                               /\ status' = "approved"
                               /\ UNCHANGED cancelReason
                          ELSE \* the trigger sees 'pending_approval'
                               /\ status' = "approved"
                               /\ cancelReason' =
                                    IF TriggerCancels(holder)
                                       THEN "shift_reassigned"
                                       ELSE cancelReason
               ELSE UNCHANGED <<holder, status, cancelReason, approvedFrom>>
         /\ ReleaseAll("P")
         /\ pc' = [pc EXCEPT !["P"] = "done"]
         /\ UNCHANGED <<acceptedBy, prevHolder, offeredBy, readHolder>>

(* M: manager_cancel_shift_trade. It locks the trade row only. *)
MBody == /\ pc["M"] = "start"
         /\ CanLock(tradeLock, "M")
         /\ IF status = "open"
               THEN /\ status' = "cancelled"
                    /\ cancelReason' = "manager"
               ELSE UNCHANGED <<status, cancelReason>>
         /\ pc' = [pc EXCEPT !["M"] = "done"]
         /\ UNCHANGED <<holder, acceptedBy, approvedFrom, shiftLock,
                        tradeLock, prevHolder, offeredBy, readHolder>>

(* C: read the holder, then INSERT the trade from that holder. With
   CreateLocks, the shift row lock covers both steps. *)
CRead == /\ pc["C"] = "start"
         /\ IF CreateLocks
               THEN /\ CanLock(shiftLock, "C") /\ shiftLock' = "C"
               ELSE UNCHANGED shiftLock
         /\ readHolder' = holder
         /\ pc' = [pc EXCEPT !["C"] = "read"]
         /\ UNCHANGED <<holder, status, acceptedBy, cancelReason,
                        approvedFrom, tradeLock, prevHolder, offeredBy>>

CInsert == /\ pc["C"] = "read"
           /\ status' = "open"
           /\ offeredBy' = readHolder
           /\ ReleaseAll("C")
           /\ pc' = [pc EXCEPT !["C"] = "done"]
           /\ UNCHANGED <<holder, acceptedBy, cancelReason, approvedFrom,
                          prevHolder, readHolder>>

Done == /\ \A t \in Txns: pc[t] = "done"
        /\ UNCHANGED vars

Next == \/ RLockShift \/ RUpdate \/ RTrigger
        \/ \E t \in {"A", "P"}: TakeFirst(t) \/ TakeSecond(t)
        \/ ABody \/ PBody \/ MBody \/ CRead \/ CInsert
        \/ Done

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Invariants: each one is the bad outcome that the design prevents. *)

Quiet == shiftLock = None /\ tradeLock = None

\* After each commit, an open or pending trade belongs to the holder.
NoStrandedTrade == Quiet => (status \in {"open", "pending_approval"}
                             => holder = offeredBy)

\* An approval moves the shift away from the offerer, never from another
\* employee who got the shift later.
ApproveMovesOffererShift == status = "approved" => approvedFrom = offeredBy

\* An approved trade has no cancel reason.
ApprovedIsNotCancelled == status = "approved" => cancelReason = None
=============================================================================
