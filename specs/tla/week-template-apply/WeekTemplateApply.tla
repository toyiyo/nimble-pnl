-------------------------- MODULE WeekTemplateApply --------------------------
(***************************************************************************)
(* Model of the week-template apply: one planner, one executor.            *)
(*                                                                         *)
(* Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-      *)
(*         design.md (revision 2, on top of PR #908).                      *)
(*                                                                         *)
(* DryRun  = planWeekTemplateApply (TypeScript, shared by the app and the  *)
(*           MCP). It reads the week and returns the operations, the       *)
(*           flags, the notify list, and the expected state.               *)
(* Check   = apply_week_template_plan, statement group 1: advisory locks,  *)
(*           SELECT ... FOR UPDATE of the read range, compare the state    *)
(*           with the expected state of the dry run.                       *)
(* Commit  = statement group 2: DELETE / UPDATE / INSERT exactly the dry-  *)
(*           run operations, then the post-check, then COMMIT. The         *)
(*           executor never plans: it runs the listed operations.          *)
(*                                                                         *)
(* A slot is one (employee, local day) pair. A row is a shift.             *)
(* READ COMMITTED: an INSERT by another session can commit between Check   *)
(* and Commit. Row locks block UPDATE and DELETE of locked rows only.      *)
(* The employee activity lock blocks a deactivation while checked.         *)
(*                                                                         *)
(* Guards (all TRUE in the design; each counterfactual turns one off):     *)
(*   CheckToken   - Check rejects a state that differs from the dry run.   *)
(*   PostCheck    - Commit aborts when a row appeared after Check.         *)
(*   FillGuard    - fill_gaps adds only to empty slots.                    *)
(*   DiffReplace  - replace keeps equal shifts and changes in place.       *)
(*   CountChanges - flags and notify list include changed rows.            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Slots, Vals, MaxEdits, MaxApplies,
          CheckToken, PostCheck, FillGuard, DiffReplace, CountChanges

None == 0      \* NULL. Vals start at 1, so 0 never collides.
Modes == {"replace", "fill_gaps"}

VARIABLES week,       \* committed shift rows of the week
          tmpl,       \* template: [Slots -> Vals \cup {None}]
          tver,       \* schedule_plan_templates.updated_at, as a counter
          off,        \* slots whose employee has approved time off
          active,     \* slots whose employee is active
          nextId,     \* id generator for new rows
          edits,      \* bound on the other actors
          applies,    \* bound on the manager loop
          mgr,        \* "idle" | "previewed" | "checked"
          mode,       \* mode of the current dry run
          token,      \* expected state that the dry run returned
          dryWeek,    \* week the dry run saw
          dryPlan,    \* operations the dry run returned
          dryFlags,   \* ids the dry run flags as "edited after last apply"
          dryNotify,  \* slots (employees) the dry run says get a notification
          chkWeek,    \* week that Check saw (rows locked from here)
          chkFp,      \* state that Check saw
          lastCommit  \* {} or {record of the latest commit}

vars == <<week, tmpl, tver, off, active, nextId, edits, applies, mgr, mode,
          token, dryWeek, dryPlan, dryFlags, dryNotify, chkWeek, chkFp,
          lastCommit>>

(* The expected state: the week rows (with every column the planner      *)
(* reads), the approved time off, and the active employees. The template *)
(* version is NOT in it: the executor never reads the template, so a      *)
(* template edit after the dry run cannot change the result.              *)
Fp == <<week, off, active>>

Ids(w) == {r.id : r \in w}
InSlot(w, s) == {r \in w : r.slot = s}
MinId(S) == CHOOSE r \in S : \A q \in S : r.id <= q.id
EmptyPlan == [add |-> {}, del |-> {}, chg |-> {}]
IsEmpty(p) == p.add = {} /\ p.del = {} /\ p.chg = {}
ChgIds(p) == {c.id : c \in p.chg}

(* time_off = "skip" is modelled. "trade" adds the same row plus a draft  *)
(* trade, so the row-level invariants are the same.                       *)
Want(t, o, a, s) == IF s \in o \/ s \notin a THEN None ELSE t[s]

ReplaceSlot(w, t, o, a, s) ==
  LET E == InSlot(w, s)
      U == {r \in E : ~r.locked}
      v == Want(t, o, a, s)
      Eq == {r \in E : r.val = v}
  IN  IF v = None
        THEN [add |-> {}, del |-> Ids(U), chg |-> {}]
      ELSE IF Eq # {}
        THEN [add |-> {}, del |-> Ids(U \ {MinId(Eq)}), chg |-> {}]
      ELSE IF \E r \in E : r.locked
        THEN [add |-> {}, del |-> Ids(U), chg |-> {}]        \* skip: locked
      ELSE IF U # {}
        THEN [add |-> {}, del |-> Ids(U \ {MinId(U)}),
              chg |-> {[id |-> MinId(U).id, val |-> v]}]
      ELSE [add |-> {[slot |-> s, val |-> v]}, del |-> {}, chg |-> {}]

FillSlot(w, t, o, a, s) ==
  LET E == InSlot(w, s)
      v == Want(t, o, a, s)
  IN  IF v = None THEN EmptyPlan
      ELSE IF E = {} THEN [add |-> {[slot |-> s, val |-> v]}, del |-> {}, chg |-> {}]
      ELSE IF ~FillGuard /\ (\E r \in E : ~r.locked /\ r.val # v)
        THEN [add |-> {}, del |-> {},                         \* counterfactual
              chg |-> {[id |-> MinId({r \in E : ~r.locked}).id, val |-> v]}]
      ELSE EmptyPlan

(* PR #908 replace: delete every unlocked row, insert every entry.        *)
OldReplaceSlot(w, t, o, a, s) ==
  LET E == InSlot(w, s)
      v == Want(t, o, a, s)
  IN  [add |-> IF v # None /\ ~(\E r \in E : r.locked)
                 THEN {[slot |-> s, val |-> v]} ELSE {},
       del |-> Ids({r \in E : ~r.locked}), chg |-> {}]

Slot(w, t, o, a, m, s) ==
  IF m = "fill_gaps" THEN FillSlot(w, t, o, a, s)
  ELSE IF DiffReplace THEN ReplaceSlot(w, t, o, a, s)
  ELSE OldReplaceSlot(w, t, o, a, s)

Plan(w, t, o, a, m) ==
  [add |-> UNION {Slot(w, t, o, a, m, s).add : s \in Slots},
   del |-> UNION {Slot(w, t, o, a, m, s).del : s \in Slots},
   chg |-> UNION {Slot(w, t, o, a, m, s).chg : s \in Slots}]

(* The rows that the plan deletes or changes ("lost" manual state).       *)
LostIds(p) == p.del \cup (IF CountChanges THEN ChgIds(p) ELSE {})
Flags(w, p)  == {r.id : r \in {q \in w : q.edited /\ q.id \in LostIds(p)}}
Notify(w, p) == {r.slot : r \in {q \in w : q.pub /\ q.id \in LostIds(p)}}

RECURSIVE AddRows(_, _)
AddRows(A, n) ==
  IF A = {} THEN {}
  ELSE LET a == CHOOSE x \in A : TRUE
       IN  {[id |-> n, slot |-> a.slot, val |-> a.val, locked |-> FALSE,
             pub |-> FALSE, edited |-> FALSE]}
           \cup AddRows(A \ {a}, n + 1)

Changed(p, r) == \E c \in p.chg : c.id = r.id
NewVal(p, r)  == (CHOOSE c \in p.chg : c.id = r.id).val

(* A changed row keeps its id and its publish state (the quiet live edit  *)
(* rule). The apply stamps it, so it is no longer "edited by hand".       *)
Kept(w, p) ==
  {IF Changed(p, r) THEN [r EXCEPT !.val = NewVal(p, r), !.edited = FALSE] ELSE r :
     r \in {q \in w : q.id \notin p.del}}

ApplyPlan(w, p, n) == Kept(w, p) \cup AddRows(p.add, n)

-----------------------------------------------------------------------------
R(i, s, v, lk, pb, ed) ==
  [id |-> i, slot |-> s, val |-> v, locked |-> lk, pub |-> pb, edited |-> ed]

Init ==
  /\ week \in { {},
                {R(1, "a", 1, FALSE, TRUE, FALSE)},
                {R(1, "a", 1, FALSE, FALSE, TRUE), R(2, "b", 2, TRUE, TRUE, FALSE)},
                {R(1, "a", 1, FALSE, TRUE, TRUE), R(2, "a", 2, FALSE, FALSE, FALSE)} }
  /\ tmpl \in [Slots -> Vals \cup {None}]
  /\ tver = 0
  /\ off = {}
  /\ active = Slots
  /\ nextId = 3
  /\ edits = 0
  /\ applies = 0
  /\ mgr = "idle"
  /\ mode = "replace"
  /\ token = None
  /\ dryWeek = {}
  /\ dryPlan = EmptyPlan
  /\ dryFlags = {}
  /\ dryNotify = {}
  /\ chkWeek = {}
  /\ chkFp = None
  /\ lastCommit = {}

MgrVars == <<mgr, mode, token, dryWeek, dryPlan, dryFlags, dryNotify,
             chkWeek, chkFp, lastCommit, applies>>
World   == <<week, tmpl, tver, off, active, nextId, edits>>

(* planWeekTemplateApply: read only.                                       *)
DryRun(m) ==
  /\ mgr \in {"idle", "previewed"}
  /\ applies < MaxApplies
  /\ LET p == Plan(week, tmpl, off, active, m)
     IN  /\ dryPlan' = p
         /\ dryFlags' = Flags(week, p)
         /\ dryNotify' = Notify(week, p)
  /\ mgr' = "previewed"
  /\ mode' = m
  /\ token' = Fp
  /\ dryWeek' = week
  /\ UNCHANGED <<chkWeek, chkFp, lastCommit, applies>> /\ UNCHANGED World

(* apply_week_template_plan, statement group 1.                            *)
Check ==
  /\ mgr = "previewed"
  /\ IF CheckToken /\ Fp # token
       THEN /\ mgr' = "idle"                                  \* PT409
            /\ UNCHANGED <<chkWeek, chkFp>>
       ELSE /\ mgr' = "checked"
            /\ chkWeek' = week
            /\ chkFp' = Fp
  /\ UNCHANGED <<mode, token, dryWeek, dryPlan, dryFlags, dryNotify,
                 lastCommit, applies>> /\ UNCHANGED World

(* apply_week_template_plan, statement group 2: run the dry-run operations *)
(* by id, post-check, commit.                                              *)
Commit ==
  /\ mgr = "checked"
  /\ LET live  == {r \in week : r.id \in Ids(dryWeek)}  \* ops target dry-run ids
         gone  == {r \in live : r.id \in dryPlan.del}
         touch == {r \in live : r.id \in dryPlan.del \cup ChgIds(dryPlan)}
         result == ApplyPlan(week, dryPlan, nextId)
         ok == ~PostCheck \/ (week = chkWeek /\ off = chkFp[2])
     IN  IF ok
           THEN /\ week' = result
                /\ nextId' = nextId + Cardinality(dryPlan.add)
                /\ lastCommit' = {[
                     mode        |-> mode,
                     token       |-> token,
                     fpCheck     |-> chkFp,
                     before      |-> week,
                     result      |-> result,
                     dryExpected |-> ApplyPlan(dryWeek, dryPlan, nextId),
                     dryPlan     |-> dryPlan,
                     dryFlags    |-> dryFlags,
                     dryNotify   |-> dryNotify,
                     lostEdited  |-> {r.id : r \in {q \in touch : q.edited}},
                     notified    |-> {r.slot : r \in {q \in touch : q.pub}}]}
           ELSE UNCHANGED <<week, nextId, lastCommit>>         \* RAISE: rollback
  /\ mgr' = "idle"
  /\ applies' = applies + 1
  /\ UNCHANGED <<tmpl, tver, off, active, edits, mode, token, dryWeek, dryPlan,
                 dryFlags, dryNotify, chkWeek, chkFp>>

Locked == IF mgr = "checked" THEN Ids(chkWeek) ELSE {}

\* --- Other actors -----------------------------------------------------------

EditInsert(s, v) ==                               \* create_shift: not blocked
  /\ edits < MaxEdits
  /\ week' = week \cup {R(nextId, s, v, FALSE, FALSE, TRUE)}
  /\ nextId' = nextId + 1
  /\ edits' = edits + 1
  /\ UNCHANGED <<tmpl, tver, off, active>> /\ UNCHANGED MgrVars

EditUpdate(r, v) ==                               \* update_shift: row lock
  /\ edits < MaxEdits
  /\ r \in week /\ r.id \notin Locked /\ r.val # v
  /\ week' = (week \ {r}) \cup {[r EXCEPT !.val = v, !.edited = TRUE]}
  /\ edits' = edits + 1
  /\ UNCHANGED <<tmpl, tver, off, active, nextId>> /\ UNCHANGED MgrVars

Publish(r) ==                                     \* publish_week: row lock
  /\ edits < MaxEdits
  /\ r \in week /\ r.id \notin Locked /\ ~r.pub
  /\ week' = (week \ {r}) \cup {[r EXCEPT !.pub = TRUE]}
  /\ edits' = edits + 1
  /\ UNCHANGED <<tmpl, tver, off, active, nextId>> /\ UNCHANGED MgrVars

EditDelete(r) ==                                  \* delete_shift: row lock
  /\ edits < MaxEdits
  /\ r \in week /\ r.id \notin Locked
  /\ week' = week \ {r}
  /\ edits' = edits + 1
  /\ UNCHANGED <<tmpl, tver, off, active, nextId>> /\ UNCHANGED MgrVars

EditTemplate(s, v) ==                             \* never blocked
  /\ edits < MaxEdits
  /\ tmpl[s] # v
  /\ tmpl' = [tmpl EXCEPT ![s] = v]
  /\ tver' = tver + 1
  /\ edits' = edits + 1
  /\ UNCHANGED <<week, off, active, nextId>> /\ UNCHANGED MgrVars

ApproveTimeOff(s) ==                              \* never blocked
  /\ edits < MaxEdits
  /\ s \notin off
  /\ off' = off \cup {s}
  /\ edits' = edits + 1
  /\ UNCHANGED <<week, tmpl, tver, active, nextId>> /\ UNCHANGED MgrVars

Deactivate(s) ==                                  \* activity lock
  /\ edits < MaxEdits
  /\ mgr # "checked"
  /\ s \in active
  /\ active' = active \ {s}
  /\ edits' = edits + 1
  /\ UNCHANGED <<week, tmpl, tver, off, nextId>> /\ UNCHANGED MgrVars

Next ==
  \/ \E m \in Modes : DryRun(m)
  \/ Check \/ Commit
  \/ \E s \in Slots, v \in Vals : EditInsert(s, v) \/ EditTemplate(s, v)
  \/ \E r \in week, v \in Vals : EditUpdate(r, v)
  \/ \E r \in week : EditDelete(r) \/ Publish(r)
  \/ \E s \in Slots : ApproveTimeOff(s) \/ Deactivate(s)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* Invariants. Each one states the bad outcome that the design must prevent.

\* 1. A stale dry run never commits.
NoStaleCommit == \A c \in lastCommit : c.fpCheck = c.token

\* 2. The commit result equals the dry-run operations applied to the week
\*    the dry run saw.
DryRunEqualsResult == \A c \in lastCommit : c.result = c.dryExpected

\* 3. fill_gaps never changes or deletes an existing shift.
FillGapsKeepsRows ==
  \A c \in lastCommit : c.mode = "fill_gaps" => c.before \subseteq c.result

\* 4. replace deletes only the shift ids that the dry run lists.
DeletesOnlyListed ==
  \A c \in lastCommit : (Ids(c.before) \ Ids(c.result)) \subseteq c.dryPlan.del

\* 5. Every hand-edited shift that the commit deletes or changes is flagged
\*    in the dry run, and no other shift is flagged.
LostEditsFlagged == \A c \in lastCommit : c.lostEdited = c.dryFlags

\* 6. The employees who get a notification are exactly the dry-run list.
NotifyListExact == \A c \in lastCommit : c.notified = c.dryNotify

\* 7. A second apply with the same input changes nothing.
Idempotent ==
  \A m \in Modes :
    IsEmpty(Plan(ApplyPlan(week, Plan(week, tmpl, off, active, m), nextId),
                 tmpl, off, active, m))
=============================================================================
