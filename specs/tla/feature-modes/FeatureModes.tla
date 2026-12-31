---------------------------- MODULE FeatureModes ----------------------------
(* The release modes of one install.                                         *)
(* Source: supabase/migrations/20270101110000_feature_modes_per_install.sql. *)
(* Two operators change modes. The job writes records, and some are wrong.   *)
(* An operator reads the gate in one step and writes the mode in a second    *)
(* step. The lock of the feature is the guard between them.                  *)
(* The operator can also choose a new first restaurant. It has no row, so the *)
(* record for all restaurants is its proof.                                  *)
(* Not in the model: the counts, the health value and the demo.              *)
EXTENDS Integers

CONSTANTS Operators, MaxTime, MinAge,
  UseLock,        \* lock_feature_modes in set_feature_mode
  KeepStart,      \* trigger feature_releases_keep_start
  CheckStop,      \* feature_gate reads the log for a stop after the proof
  CheckNewRecord  \* feature_gate refuses a record that is newer than the step first

VARIABLES
  now,
  first, firstSince,   \* the row of the first restaurant, or "none"
  all, allSince,       \* the row for all restaurants
  lastWrong,           \* the time of the last wrong record, or -1
  lastStop,            \* the time of the last change of a row from on, or -1
  lastRecord,          \* the time of the last start of a record for all, or -1
  lock,                \* the operator that holds the lock, or "free"
  plan,                \* for each operator: the change that its gate permitted
  restarted,           \* ghost: a write of the same mode moved a start time
  badFirst, badAll     \* ghosts: a mode on without a good proof

vars == <<now, first, firstSince, all, allSince, lastWrong, lastStop, lastRecord, lock, plan, restarted, badFirst, badAll>>
Never == -1
None == [target |-> "none", start |-> Never]

Init ==
  /\ now = 0 /\ first = "off" /\ firstSince = 0 /\ all = "off" /\ allSince = 0
  /\ lastWrong = Never /\ lastStop = Never /\ lastRecord = Never /\ lock = "free"
  /\ plan = [o \in Operators |-> None]
  /\ restarted = FALSE /\ badFirst = FALSE /\ badAll = FALSE

\* No SQL: the time goes on. Each function takes its time after the lock (clock_timestamp),
\* so the times of two changes have the order of the lock.
Tick == now < MaxTime /\ now' = now + 1
        /\ UNCHANGED <<first, firstSince, all, allSince, lastWrong, lastStop, lastRecord, lock, plan, restarted, badFirst, badAll>>

(* The job finds a pair that a person does in a different way. *)
\* Source: the job of the feature writes the record. feature_gate counts it (supabase/migrations/20270101110000_feature_modes_per_install.sql:174).
WrongRecord == (first \notin {"off", "none"} \/ (first = "none" /\ all # "off")) /\ lastWrong' = now
        /\ UNCHANGED <<now, first, firstSince, all, allSince, lastStop, lastRecord, lock, plan, restarted, badFirst, badAll>>

Free(o) == ~UseLock \/ lock = "free"
Good(since) == now - since >= MinAge /\ lastWrong < since /\ (CheckStop => lastStop <= since)

(* The row that gives the record: its own row, or the row for all. *)
HasRecord == first = "record" \/ (first = "none" /\ all = "record")
RecordSince == IF first = "record" THEN firstSince ELSE allSince
NewerRecord == lastRecord > firstSince

(* The gate for the first restaurant, then for all. *)
\* Source: feature_gate, step record (supabase/migrations/20270101110000_feature_modes_per_install.sql:160-203),
\* called by set_feature_mode (supabase/migrations/20270101110000_feature_modes_per_install.sql:357-358).
GateFirst(o) == /\ plan[o] = None /\ Free(o) /\ HasRecord /\ Good(RecordSince)
                /\ plan' = [plan EXCEPT ![o] = [target |-> "first", start |-> RecordSince]]
\* Source: feature_gate, step first (supabase/migrations/20270101110000_feature_modes_per_install.sql:160-213),
\* called by set_feature_mode (supabase/migrations/20270101110000_feature_modes_per_install.sql:355-356).
GateAll(o) == /\ plan[o] = None /\ Free(o) /\ first = "on" /\ all # "on" /\ Good(firstSince)
              /\ (CheckNewRecord => ~NewerRecord)
              /\ plan' = [plan EXCEPT ![o] = [target |-> "all", start |-> firstSince]]
\* Source: set_feature_mode takes the lock (supabase/migrations/20270101110000_feature_modes_per_install.sql:329).
Gate(o) == /\ GateFirst(o) \/ GateAll(o)
           /\ lock' = IF UseLock THEN o ELSE lock
           /\ UNCHANGED <<now, first, firstSince, all, allSince, lastWrong, lastStop, lastRecord, restarted, badFirst, badAll>>

(* The proof is good when the row did not change after the gate read it. *)
\* Source: set_feature_mode writes the row of the restaurant (supabase/migrations/20270101110000_feature_modes_per_install.sql:379-384).
WriteFirst(o) == /\ plan[o].target = "first"
                 /\ first' = "on" /\ firstSince' = now
                 /\ badFirst' = (badFirst \/ ~HasRecord \/ RecordSince # plan[o].start \/ lastStop > plan[o].start)
                 /\ UNCHANGED <<all, allSince, badAll>>
\* Source: set_feature_mode writes the row for all (supabase/migrations/20270101110000_feature_modes_per_install.sql:379-387).
WriteAll(o) == /\ plan[o].target = "all"
               /\ all' = "on" /\ allSince' = now
               /\ badAll' = (badAll \/ first # "on" \/ firstSince # plan[o].start \/ lastStop > plan[o].start \/ NewerRecord)
               /\ UNCHANGED <<first, firstSince, badFirst>>
\* Source: the lock ends with the transaction (supabase/migrations/20270101110000_feature_modes_per_install.sql:234-237).
Write(o) == /\ WriteFirst(o) \/ WriteAll(o)
            /\ plan' = [plan EXCEPT ![o] = None]
            /\ lock' = IF UseLock THEN "free" ELSE lock
            /\ UNCHANGED <<now, lastWrong, lastStop, lastRecord, restarted>>

(* Changes with no gate. The same mode again keeps the start. *)
\* Source: set_feature_mode with off or record (supabase/migrations/20270101110000_feature_modes_per_install.sql:345-384),
\* the start time (supabase/migrations/20270101110000_feature_modes_per_install.sql:71-75) and the log of a stop (supabase/migrations/20270101110000_feature_modes_per_install.sql:103-110).
SetFirst(o, m) == /\ plan[o] = None /\ Free(o)
                  /\ first' = m
                  /\ firstSince' = IF first = m /\ KeepStart THEN firstSince ELSE now
                  /\ restarted' = (restarted \/ (first = m /\ firstSince' # firstSince))
                  /\ lastStop' = IF first = "on" THEN now ELSE lastStop
                  /\ UNCHANGED <<now, all, allSince, lastWrong, lastRecord, lock, plan, badFirst, badAll>>
\* Source: set_feature_mode with a null restaurant (supabase/migrations/20270101110000_feature_modes_per_install.sql:345-384),
\* and the log (supabase/migrations/20270101110000_feature_modes_per_install.sql:103-110).
SetAll(o, m) == /\ plan[o] = None /\ Free(o) /\ all # m
                /\ all' = m /\ allSince' = now
                /\ lastStop' = IF all = "on" THEN now ELSE lastStop
                /\ lastRecord' = IF m = "record" THEN now ELSE lastRecord
                /\ UNCHANGED <<now, first, firstSince, lastWrong, lock, plan, restarted, badFirst, badAll>>
(* set_feature_trial needs off in the old first restaurant. *)
\* Source: set_feature_trial (supabase/migrations/20270101110000_feature_modes_per_install.sql:247-254).
NewFirst(o) == /\ plan[o] = None /\ Free(o) /\ first = "off"
               /\ first' = "none" /\ firstSince' = now /\ lastWrong' = Never
               /\ UNCHANGED <<now, all, allSince, lastStop, lastRecord, lock, plan, restarted, badFirst, badAll>>

Next == Tick \/ WrongRecord
        \/ \E o \in Operators : Gate(o) \/ Write(o) \/ NewFirst(o)
                                   \/ \E m \in {"off", "record"} : SetFirst(o, m) \/ SetAll(o, m)
Spec == Init /\ [][Next]_vars

(* A wrong record or an off after the proof cannot be skipped by a second operator. *)
FirstNeedsProof == ~badFirst
AllNeedsProof == ~badAll
SameModeKeepsStart == ~restarted
=============================================================================
