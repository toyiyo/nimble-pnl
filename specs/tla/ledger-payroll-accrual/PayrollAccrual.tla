--------------------------- MODULE PayrollAccrual ---------------------------
(***************************************************************************)
(* The month end payroll entry and the real payroll for the same days.     *)
(* A user opens the card, reads the estimate, and posts an amount or says  *)
(* that nothing is owed. A second user imports or undoes the real payroll  *)
(* between these steps. The user can also change the amount by hand.       *)
(* SQL: supabase/migrations/20261226070000_payroll_ledger.sql              *)
(*   Open   -> get_payroll_accrual                                         *)
(*   Post   -> post_payroll_accrual (p_estimate is the estimate that the   *)
(*             user saw)                                                   *)
(*   Import -> import_payroll, Undo -> reverse_payroll_import              *)
(*   Check  -> ledger_close_check_payroll                                  *)
(* The estimate is 1 when days are unpaid, and 0 when a payroll paid them. *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS MaxSteps, UseBaseline, UseSeenEstimate

VARIABLES paid, card, review, steps
vars == <<paid, card, review, steps>>

Estimate == IF paid THEN 0 ELSE 1
None == [is |-> "none", base |-> 9, seen |-> 9]

Init == paid = FALSE /\ card = 9 /\ review = None /\ steps = 0

Step == steps < MaxSteps /\ steps' = steps + 1

Import == Step /\ ~paid /\ paid' = TRUE /\ UNCHANGED <<card, review>>
Undo == Step /\ paid /\ paid' = FALSE /\ UNCHANGED <<card, review>>
Open == Step /\ card' = Estimate /\ UNCHANGED <<paid, review>>

\* `seen` is what the user decided on. `base` is what the database keeps.
Post(kind) ==
  /\ Step /\ card # 9
  /\ review' = [is |-> kind, seen |-> card, base |-> IF UseSeenEstimate THEN card ELSE Estimate]
  /\ card' = 9
  /\ UNCHANGED paid
Reverse == Step /\ review.is # "none" /\ review' = None /\ UNCHANGED <<paid, card>>

Next == Import \/ Undo \/ Open \/ Post("entry") \/ Post("nothing") \/ Reverse
        \/ (steps = MaxSteps /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

\* The close check.
IsOpen == IF review.is = "none" THEN Estimate > 0
          ELSE UseBaseline /\ review.base # Estimate

\* Bad outcome: the check says ok, and the user decided on a different estimate.
OkMeansCurrent == ~IsOpen /\ review.is # "none" => review.seen = Estimate
\* Bad outcome: the check stays open after a decision on the present estimate.
CurrentMeansOk == review.is # "none" /\ review.seen = Estimate => ~IsOpen
=============================================================================
