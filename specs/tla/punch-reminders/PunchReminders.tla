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
(*                                                                         *)
(* The worker takes the time p_now and then sends the claim.  A punch can  *)
(* arrive between the two.  LiveCutoff = TRUE is the design: the claim     *)
(* sees each punch that is visible when its statement runs.                *)
(* LiveCutoff = FALSE sees only the punches that were visible at p_now.    *)
(* It is wrong.                                                            *)
(*                                                                         *)
(* The model has no due window: each reminder can be due at all times.     *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Workers,     \* the overlapped worker runs
          ClaimFirst,  \* TRUE = claim before send (the design)
          LiveCutoff   \* TRUE = the claim sees all visible punches (the design)

VARIABLES mode,        \* release mode: "off", "record" or "on"
          clockedIn,   \* last punch of each employee: "none", "in" or "out"
          holder,      \* the employee who has the shift now
          ledger,      \* ledger row of each key: "none", "recorded", "claimed", "sent"
          pc,          \* step of each worker
          key,         \* the key that each worker read
          seen,        \* the punches that were visible when each worker took p_now
          sends,       \* number of messages sent for each key
          badClaim,    \* TRUE after a claim that the visible punches forbid
          badSend      \* TRUE after a send without a claim in mode "on"

vars == <<mode, clockedIn, holder, ledger, pc, key, seen, sends, badClaim, badSend>>

Employees == {"a", "b"}
Kinds     == {"clock_in", "clock_out"}
Keys      == Employees \X Kinds
Modes     == {"off", "record", "on"}

(* These punches allow this reminder. *)
Allows(punches, k) == punches[k[1]] = IF k[2] = "clock_in" THEN "none" ELSE "in"

DueWith(punches, k) == mode # "off" /\ holder = k[1] /\ Allows(punches, k)

(* The rules with the punches that are visible now. *)
Due(k) == DueWith(clockedIn, k)

Init == /\ mode = "off"
        /\ clockedIn = [e \in Employees |-> "none"]
        /\ holder = "a"
        /\ ledger = [k \in Keys |-> "none"]
        /\ pc = [w \in Workers |-> "idle"]
        /\ key = [w \in Workers |-> <<"a", "clock_in">>]
        /\ seen = [w \in Workers |-> [e \in Employees |-> "none"]]
        /\ sends = [k \in Keys |-> 0]
        /\ badClaim = FALSE
        /\ badSend = FALSE

(* Candidate read.  The result can be old when the worker uses it. *)
Read(w) == /\ pc[w] = "idle"
           /\ \E k \in Keys : /\ Due(k)
                              /\ ledger[k] = "none"
                              /\ key' = [key EXCEPT ![w] = k]
           /\ pc' = [pc EXCEPT ![w] = "read"]
           /\ UNCHANGED <<mode, clockedIn, holder, ledger, seen, sends, badClaim, badSend>>

(* The worker takes p_now.  The claim statement runs later. *)
TakeTime(w) == /\ ClaimFirst
               /\ pc[w] = "read"
               /\ seen' = [seen EXCEPT ![w] = clockedIn]
               /\ pc' = [pc EXCEPT ![w] = "timed"]
               /\ UNCHANGED <<mode, clockedIn, holder, ledger, key, sends, badClaim, badSend>>

(* One atomic statement: check all rules again, then insert the row. *)
Claim(w) == /\ ClaimFirst
            /\ pc[w] = "timed"
            /\ IF /\ DueWith(IF LiveCutoff THEN clockedIn ELSE seen[w], key[w])
                  /\ ledger[key[w]] = "none"
                  THEN /\ ledger' = [ledger EXCEPT ![key[w]] =
                                       IF mode = "on" THEN "claimed" ELSE "recorded"]
                       /\ pc' = [pc EXCEPT ![w] = IF mode = "on" THEN "claimed" ELSE "idle"]
                       /\ badClaim' = (badClaim \/ ~Allows(clockedIn, key[w]))
                  ELSE /\ pc' = [pc EXCEPT ![w] = "idle"]
                       /\ UNCHANGED <<ledger, badClaim>>
            /\ UNCHANGED <<mode, clockedIn, holder, key, seen, sends, badSend>>

Send(w) == /\ pc[w] = IF ClaimFirst THEN "claimed" ELSE "read"
           /\ sends' = [sends EXCEPT ![key[w]] = @ + 1]
           /\ badSend' = (badSend \/ ledger[key[w]] # "claimed")
           /\ pc' = [pc EXCEPT ![w] = "sent"]
           /\ UNCHANGED <<mode, clockedIn, holder, ledger, key, seen, badClaim>>

Finish(w) == /\ pc[w] = "sent"
             /\ ledger' = [ledger EXCEPT ![key[w]] = "sent"]
             /\ pc' = [pc EXCEPT ![w] = "idle"]
             /\ UNCHANGED <<mode, clockedIn, holder, key, seen, sends, badClaim, badSend>>

(* The run stops at this step.  The next cron run starts from "idle". *)
Crash(w) == /\ pc[w] # "idle"
            /\ pc' = [pc EXCEPT ![w] = "idle"]
            /\ UNCHANGED <<mode, clockedIn, holder, ledger, key, seen, sends, badClaim, badSend>>

ClockIn == /\ \E e \in Employees : /\ clockedIn[e] = "none"
                                   /\ clockedIn' = [clockedIn EXCEPT ![e] = "in"]
           /\ UNCHANGED <<mode, holder, ledger, pc, key, seen, sends, badClaim, badSend>>

ClockOut == /\ \E e \in Employees : /\ clockedIn[e] = "in"
                                    /\ clockedIn' = [clockedIn EXCEPT ![e] = "out"]
            /\ UNCHANGED <<mode, holder, ledger, pc, key, seen, sends, badClaim, badSend>>

Trade == /\ \E e \in Employees \ {holder} : holder' = e
         /\ UNCHANGED <<mode, clockedIn, ledger, pc, key, seen, sends, badClaim, badSend>>

ChangeMode == /\ \E m \in Modes \ {mode} : mode' = m
              /\ UNCHANGED <<clockedIn, holder, ledger, pc, key, seen, sends, badClaim, badSend>>

Next == \/ \E w \in Workers : \/ Read(w) \/ TakeTime(w) \/ Claim(w)
                              \/ Send(w) \/ Finish(w) \/ Crash(w)
        \/ ClockIn \/ ClockOut \/ Trade \/ ChangeMode

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK == /\ mode \in Modes
          /\ clockedIn \in [Employees -> {"none", "in", "out"}]
          /\ holder \in Employees
          /\ ledger \in [Keys -> {"none", "recorded", "claimed", "sent"}]
          /\ pc \in [Workers -> {"idle", "read", "timed", "claimed", "sent"}]
          /\ key \in [Workers -> Keys]
          /\ seen \in [Workers -> [Employees -> {"none", "in", "out"}]]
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
