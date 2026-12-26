--------------------------- MODULE PunchReminders ---------------------------
(***************************************************************************)
(* One published shift and its clock-in and clock-out reminders.           *)
(* Design: docs/superpowers/specs/2026-12-24-punch-reminders-design.md     *)
(*                                                                         *)
(* Two worker runs can overlap, and a run can crash at each step.  At the  *)
(* same time the employee punches, the shift moves to a different person,  *)
(* and the release mode changes.                                           *)
(*                                                                         *)
(* ClaimFirst = TRUE is the design.  The claim is one SQL statement.  It   *)
(* reads the mode, the holder and the punches again, then inserts the      *)
(* unique ledger row.  The worker sends only after that.                   *)
(* ClaimFirst = FALSE sends first and writes the row after.  It is wrong.  *)
(*                                                                         *)
(* A mode change after the claim does not stop that one send.              *)
(* The model has no clock: each reminder can be due at all times.          *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Workers,     \* the overlapped worker runs
          ClaimFirst   \* TRUE = claim before send (the design)

VARIABLES mode,        \* release mode: "off", "record" or "on"
          clockedIn,   \* last punch of each employee: "none", "in" or "out"
          holder,      \* the employee who has the shift now
          ledger,      \* ledger row of each key: "none", "recorded", "claimed", "sent"
          pc,          \* step of each worker
          key,         \* the key that each worker read
          sends,       \* number of messages sent for each key
          badClaim,    \* TRUE after a claim that the visible punches forbid
          badSend      \* TRUE after a send without a claim in mode "on"

vars == <<mode, clockedIn, holder, ledger, pc, key, sends, badClaim, badSend>>

Employees == {"a", "b"}
Kinds     == {"clock_in", "clock_out"}
Keys      == Employees \X Kinds
Modes     == {"off", "record", "on"}

(* The punches allow this reminder. *)
PunchesAllow(k) == clockedIn[k[1]] = IF k[2] = "clock_in" THEN "none" ELSE "in"

Due(k) == mode # "off" /\ holder = k[1] /\ PunchesAllow(k)

Init == /\ mode = "off"
        /\ clockedIn = [e \in Employees |-> "none"]
        /\ holder = "a"
        /\ ledger = [k \in Keys |-> "none"]
        /\ pc = [w \in Workers |-> "idle"]
        /\ key = [w \in Workers |-> <<"a", "clock_in">>]
        /\ sends = [k \in Keys |-> 0]
        /\ badClaim = FALSE
        /\ badSend = FALSE

(* Candidate read.  The result can be old when the worker uses it. *)
Read(w) == /\ pc[w] = "idle"
           /\ \E k \in Keys : /\ Due(k)
                              /\ ledger[k] = "none"
                              /\ key' = [key EXCEPT ![w] = k]
           /\ pc' = [pc EXCEPT ![w] = "read"]
           /\ UNCHANGED <<mode, clockedIn, holder, ledger, sends, badClaim, badSend>>

(* One atomic statement: check all rules again, then insert the row. *)
Claim(w) == /\ ClaimFirst
            /\ pc[w] = "read"
            /\ IF Due(key[w]) /\ ledger[key[w]] = "none"
                  THEN /\ ledger' = [ledger EXCEPT ![key[w]] =
                                       IF mode = "on" THEN "claimed" ELSE "recorded"]
                       /\ pc' = [pc EXCEPT ![w] = IF mode = "on" THEN "claimed" ELSE "idle"]
                       /\ badClaim' = (badClaim \/ ~PunchesAllow(key[w]))
                  ELSE /\ pc' = [pc EXCEPT ![w] = "idle"]
                       /\ UNCHANGED <<ledger, badClaim>>
            /\ UNCHANGED <<mode, clockedIn, holder, key, sends, badSend>>

Send(w) == /\ pc[w] = IF ClaimFirst THEN "claimed" ELSE "read"
           /\ sends' = [sends EXCEPT ![key[w]] = @ + 1]
           /\ badSend' = (badSend \/ ledger[key[w]] # "claimed")
           /\ pc' = [pc EXCEPT ![w] = "sent"]
           /\ UNCHANGED <<mode, clockedIn, holder, ledger, key, badClaim>>

Finish(w) == /\ pc[w] = "sent"
             /\ ledger' = [ledger EXCEPT ![key[w]] = "sent"]
             /\ pc' = [pc EXCEPT ![w] = "idle"]
             /\ UNCHANGED <<mode, clockedIn, holder, key, sends, badClaim, badSend>>

(* The run stops at this step.  The next cron run starts from "idle". *)
Crash(w) == /\ pc[w] # "idle"
            /\ pc' = [pc EXCEPT ![w] = "idle"]
            /\ UNCHANGED <<mode, clockedIn, holder, ledger, key, sends, badClaim, badSend>>

ClockIn == /\ \E e \in Employees : /\ clockedIn[e] = "none"
                                   /\ clockedIn' = [clockedIn EXCEPT ![e] = "in"]
           /\ UNCHANGED <<mode, holder, ledger, pc, key, sends, badClaim, badSend>>

ClockOut == /\ \E e \in Employees : /\ clockedIn[e] = "in"
                                    /\ clockedIn' = [clockedIn EXCEPT ![e] = "out"]
            /\ UNCHANGED <<mode, holder, ledger, pc, key, sends, badClaim, badSend>>

Trade == /\ \E e \in Employees \ {holder} : holder' = e
         /\ UNCHANGED <<mode, clockedIn, ledger, pc, key, sends, badClaim, badSend>>

ChangeMode == /\ \E m \in Modes \ {mode} : mode' = m
              /\ UNCHANGED <<clockedIn, holder, ledger, pc, key, sends, badClaim, badSend>>

Next == \/ \E w \in Workers : Read(w) \/ Claim(w) \/ Send(w) \/ Finish(w) \/ Crash(w)
        \/ ClockIn \/ ClockOut \/ Trade \/ ChangeMode

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK == /\ mode \in Modes
          /\ clockedIn \in [Employees -> {"none", "in", "out"}]
          /\ holder \in Employees
          /\ ledger \in [Keys -> {"none", "recorded", "claimed", "sent"}]
          /\ pc \in [Workers -> {"idle", "read", "claimed", "sent"}]
          /\ key \in [Workers -> Keys]
          /\ sends \in [Keys -> 0..2]
          /\ badClaim \in BOOLEAN
          /\ badSend \in BOOLEAN

(* One message at most for each (shift, employee, kind). *)
AtMostOneSendPerKey == \A k \in Keys : sends[k] <= 1

(* A send always follows a claim that saw mode "on". *)
NoSendUnlessOnAtClaim == ~badSend

(* No claim after a punch that the database can see. *)
NoClaimAfterVisiblePunch == ~badClaim
=============================================================================
