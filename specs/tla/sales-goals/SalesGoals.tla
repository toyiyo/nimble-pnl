----------------------------- MODULE SalesGoals -----------------------------
(***************************************************************************)
(* Model of item sales goals for ONE goal row and ONE restaurant.          *)
(*                                                                         *)
(* Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md         *)
(*                                                                         *)
(* Actors:                                                                 *)
(*   - Two managers. Each can open the edit dialog (reads the goal and its *)
(*     updated_at), then save (one UPDATE statement). Each can archive the *)
(*     goal from the card menu (one UPDATE statement, is_active = false).  *)
(*     Design 8.2 (useSaveSalesGoal, useArchiveSalesGoal).                 *)
(*   - A POS sync. It commits new unified_sales rows: rows of the goal     *)
(*     item, and rows of other items (they count only in total_units).     *)
(*   - The progress read, get_sales_goal_progress (design 7.1). Statement  *)
(*     1 is the "no active goals" check (step 2). The rest is ONE SQL      *)
(*     statement (steps 3-8): it reads the goal, sets the scan window from *)
(*     the goal period, and sums units and total_units from one scan.      *)
(*     Under READ COMMITTED, each statement has its own snapshot.          *)
(*                                                                         *)
(* The guard trigger sets updated_at := now() on each UPDATE (design 5.1), *)
(* so an archive also changes the version.                                 *)
(*                                                                         *)
(* Planned design (all three flags TRUE):                                  *)
(*   VersionCheck   - the save UPDATE has WHERE updated_at = <loaded       *)
(*                    value>. Zero rows => the dialog shows a conflict.    *)
(*   ActiveFilter   - the save UPDATE has WHERE is_active. Zero rows =>    *)
(*                    the dialog shows "this goal was archived".           *)
(*   SingleStatement - steps 3-8 of the read are one statement.            *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Managers,       \* e.g. {"a", "b"}
          MaxSyncRows,    \* bound on rows the sync commits of each kind
          VersionCheck,   \* TRUE in the planned design
          ActiveFilter,   \* TRUE in the planned design
          SingleStatement \* TRUE in the planned design

Periods == {"week", "month"}
NONE == "none"

VARIABLES active,       \* sales_goals.is_active
          ver,          \* sales_goals.updated_at, as a counter
          period,       \* sales_goals.period
          mPc,          \* mPc[m] \in {"idle", "editing", "done"}
          base,         \* base[m] = updated_at that the dialog of m loaded
          archived,     \* archived[m] = TRUE after m used Archive
          itemRows,     \* committed unified_sales rows of the goal item
          otherRows,    \* committed unified_sales rows of other items
          rPc,          \* read pc: "idle", "checked", "window", "units", "done"
          rWindow,      \* scan window period that the read uses
          rGoalPeriod,  \* goal period that the read returns
          rTotal,       \* total_units that the read returns
          rUnits,       \* units that the read returns
          rEmpty,       \* TRUE when the read returns goals: []
          lostUpdate,   \* TRUE when a save wrote over a version it did not load
          editArchived  \* TRUE when a save changed an archived goal

vars == <<active, ver, period, mPc, base, archived, itemRows, otherRows,
          rPc, rWindow, rGoalPeriod, rTotal, rUnits, rEmpty,
          lostUpdate, editArchived>>

Init == /\ active = TRUE
        /\ ver = 1
        /\ period = "week"
        /\ mPc = [m \in Managers |-> "idle"]
        /\ base = [m \in Managers |-> 0]
        /\ archived = [m \in Managers |-> FALSE]
        /\ itemRows = 0
        /\ otherRows = 0
        /\ rPc = "idle"
        /\ rWindow = NONE
        /\ rGoalPeriod = NONE
        /\ rTotal = 0
        /\ rUnits = 0
        /\ rEmpty = FALSE
        /\ lostUpdate = FALSE
        /\ editArchived = FALSE

ManagerVars == <<active, ver, period, mPc, base, archived, lostUpdate, editArchived>>
SyncVars    == <<itemRows, otherRows>>
ReadVars    == <<rPc, rWindow, rGoalPeriod, rTotal, rUnits, rEmpty>>

-----------------------------------------------------------------------------
(* Managers. Design 8.5: the form loads the goal one time when it opens.   *)

\* Goals.tsx opens GoalFormDialog for a goal on the page. The page shows
\* only active goals (design 8.3), so the goal is active when it opens.
OpenEdit(m) == /\ mPc[m] = "idle"
               /\ active
               /\ mPc' = [mPc EXCEPT ![m] = "editing"]
               /\ base' = [base EXCEPT ![m] = ver]
               /\ UNCHANGED <<active, ver, period, archived, lostUpdate, editArchived>>
               /\ UNCHANGED SyncVars
               /\ UNCHANGED ReadVars

\* useSaveSalesGoal: ONE UPDATE statement. The payload has no is_active.
\* The user can change the period (or any field) in the dialog.
Save(m, p) == /\ mPc[m] = "editing"
              /\ mPc' = [mPc EXCEPT ![m] = "done"]
              /\ LET match == /\ (VersionCheck => ver = base[m])
                              /\ (ActiveFilter => active)
                 IN IF match
                      THEN /\ period' = p
                           /\ ver' = ver + 1
                           /\ lostUpdate' = (lostUpdate \/ ver # base[m])
                           /\ editArchived' = (editArchived \/ ~active)
                      ELSE \* zero rows: the dialog shows a conflict, no write
                           UNCHANGED <<period, ver, lostUpdate, editArchived>>
              /\ UNCHANGED <<active, base, archived>>
              /\ UNCHANGED SyncVars
              /\ UNCHANGED ReadVars

\* useArchiveSalesGoal: UPDATE ... SET is_active = false. The trigger moves
\* updated_at. The card can be stale, so the archive has no version check.
Archive(m) == /\ ~archived[m]
              /\ archived' = [archived EXCEPT ![m] = TRUE]
              /\ active' = FALSE
              /\ ver' = ver + 1
              /\ UNCHANGED <<period, mPc, base, lostUpdate, editArchived>>
              /\ UNCHANGED SyncVars
              /\ UNCHANGED ReadVars

-----------------------------------------------------------------------------
(* POS sync. Each insert is its own committed statement.                   *)

SyncItem  == /\ itemRows < MaxSyncRows
             /\ itemRows' = itemRows + 1
             /\ UNCHANGED <<otherRows>>
             /\ UNCHANGED ManagerVars
             /\ UNCHANGED ReadVars

SyncOther == /\ otherRows < MaxSyncRows
             /\ otherRows' = otherRows + 1
             /\ UNCHANGED <<itemRows>>
             /\ UNCHANGED ManagerVars
             /\ UNCHANGED ReadVars

-----------------------------------------------------------------------------
(* Progress read, get_sales_goal_progress (design 7.1).                    *)

\* Step 2, its own statement: return goals: [] when no goal is active.
ReadCheck == /\ rPc = "idle"
             /\ IF active
                  THEN /\ rPc' = "checked"
                       /\ UNCHANGED rEmpty
                  ELSE /\ rPc' = "done"
                       /\ rEmpty' = TRUE
             /\ UNCHANGED <<rWindow, rGoalPeriod, rTotal, rUnits>>
             /\ UNCHANGED ManagerVars
             /\ UNCHANGED SyncVars

\* Planned design: steps 3-8 in ONE statement, so one snapshot. The window
\* comes from the goal rows of the same statement. units and total_units
\* come from the same scan.
ReadAll == /\ SingleStatement
           /\ rPc = "checked"
           /\ rPc' = "done"
           /\ IF active
                THEN /\ rEmpty' = FALSE
                     /\ rWindow' = period
                     /\ rGoalPeriod' = period
                     /\ rUnits' = itemRows
                     /\ rTotal' = itemRows + otherRows
                ELSE /\ rEmpty' = TRUE
                     /\ UNCHANGED <<rWindow, rGoalPeriod, rUnits, rTotal>>
           /\ UNCHANGED ManagerVars
           /\ UNCHANGED SyncVars

\* Counterfactual: three statements. (a) the window from the goal periods
\* into a variable, (b) total_units, (c) the goal rows and their units.
ReadWindow == /\ ~SingleStatement
              /\ rPc = "checked"
              /\ rPc' = "window"
              /\ rWindow' = period
              /\ UNCHANGED <<rGoalPeriod, rTotal, rUnits, rEmpty>>
              /\ UNCHANGED ManagerVars
              /\ UNCHANGED SyncVars

ReadTotals == /\ ~SingleStatement
              /\ rPc = "window"
              /\ rPc' = "units"
              /\ rTotal' = itemRows + otherRows
              /\ UNCHANGED <<rWindow, rGoalPeriod, rUnits, rEmpty>>
              /\ UNCHANGED ManagerVars
              /\ UNCHANGED SyncVars

ReadUnits == /\ ~SingleStatement
             /\ rPc = "units"
             /\ rPc' = "done"
             /\ IF active
                  THEN /\ rEmpty' = FALSE
                       /\ rGoalPeriod' = period
                       /\ rUnits' = itemRows
                  ELSE /\ rEmpty' = TRUE
                       /\ UNCHANGED <<rGoalPeriod, rUnits>>
             /\ UNCHANGED <<rWindow, rTotal>>
             /\ UNCHANGED ManagerVars
             /\ UNCHANGED SyncVars

-----------------------------------------------------------------------------
\* All actors finished. Stutter here, so TLC does not report this end state
\* as a deadlock. Any other state with no enabled step is still a deadlock.
Done == /\ \A m \in Managers : mPc[m] # "editing" /\ archived[m]
        /\ itemRows = MaxSyncRows
        /\ otherRows = MaxSyncRows
        /\ rPc = "done"
        /\ UNCHANGED vars

Next == \/ Done
        \/ \E m \in Managers : \/ OpenEdit(m)
                               \/ Archive(m)
                               \/ \E p \in Periods : Save(m, p)
        \/ SyncItem \/ SyncOther
        \/ ReadCheck \/ ReadAll \/ ReadWindow \/ ReadTotals \/ ReadUnits

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK == /\ active \in BOOLEAN
          /\ ver \in Nat
          /\ period \in Periods
          /\ mPc \in [Managers -> {"idle", "editing", "done"}]
          /\ base \in [Managers -> Nat]
          /\ archived \in [Managers -> BOOLEAN]
          /\ itemRows \in 0..MaxSyncRows
          /\ otherRows \in 0..MaxSyncRows
          /\ rPc \in {"idle", "checked", "window", "units", "done"}
          /\ rWindow \in Periods \cup {NONE}
          /\ rGoalPeriod \in Periods \cup {NONE}
          /\ rEmpty \in BOOLEAN

\* A save must never overwrite an edit that its dialog did not load.
NoLostUpdate == ~lostUpdate

\* A save must never change a goal that someone archived.
NoEditOfArchived == ~editArchived

\* One read result must be self-consistent:
\*  - units <= total_units, so share_pct is at most 100;
\*  - a month window covers week periods too, but a week window does not
\*    cover month periods. A short window under-counts earlier periods.
ReadConsistent ==
    (rPc = "done" /\ ~rEmpty) =>
        /\ rUnits <= rTotal
        /\ (rGoalPeriod = "month" => rWindow = "month")
=============================================================================
