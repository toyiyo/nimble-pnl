-------------------------- MODULE LedgerAiTransfer --------------------------
(***************************************************************************)
(* A transfer proposal has two bank lines: "own" (the proposal is for this *)
(* line) and "other". Writers:                                             *)
(*   accept: a user accepts the transfer that the screen shows             *)
(*   person: a user picks an account for the other line, or for the own    *)
(*           line. This also ends an accepted transfer.                    *)
(*   undo:   a user undoes the accepted transfer                           *)
(*   sync:   the bank changes the other line                               *)
(* Design: docs/accounting/packages/10-ai.md, section "Concurrency".       *)
(*   Lock    -> the transfer lock, then both bank lines by id              *)
(*   Commit  -> the checks, the ledger calls, the row updates, COMMIT      *)
(* LedgerAiProposals.tla covers a proposal with one line.                  *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS MaxTries,
          UseRowLock,        \* both lines are locked before the checks
          UseOtherOpen,      \* accept requires that the other line is open
          UseOtherVersion,   \* accept compares the fingerprint of the other line
          UseTransferCheck   \* undo requires that the transfer entry is active

Writers == {"accept", "person", "undo"}
Lines == {"own", "other"}
None == "none"

VARIABLES pc, tries, seen, owner,
          line,      \* for each line: "open", "user" (a person posted it) or "transfer"
          version,   \* the version of the other line
          status,    \* the proposal
          bad

vars == <<pc, tries, seen, owner, line, version, status, bad>>

Init ==
  /\ pc = [w \in Writers |-> "idle"]
  /\ tries = [w \in Writers |-> 0]
  /\ seen = [w \in Writers |-> [line |-> [l \in Lines |-> "open"], version |-> 1]]
  /\ owner = None
  /\ line = [l \in Lines |-> "open"]
  /\ version = 1
  /\ status = "pending"
  /\ bad = {}

Lock(w) ==
  /\ pc[w] = "idle" /\ tries[w] < MaxTries
  /\ UseRowLock => owner = None
  /\ owner' = IF UseRowLock THEN w ELSE owner
  /\ seen' = [seen EXCEPT ![w] = [line |-> line, version |-> version]]
  /\ tries' = [tries EXCEPT ![w] = @ + 1]
  /\ pc' = [pc EXCEPT ![w] = "commit"]
  /\ UNCHANGED <<line, version, status, bad>>

Finish(w) ==
  /\ owner' = IF owner = w THEN None ELSE owner
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<tries, seen, version>>

Refuse(w) == Finish(w) /\ UNCHANGED <<line, status, bad>>

\* The event when a write replaces the entry of a person.
Lost == IF \E l \in Lines : line[l] = "user" THEN {"personLost"} ELSE {}

Accept ==
  LET s == seen["accept"] IN
  /\ pc["accept"] = "commit"
  /\ IF status # "pending" \/ s.line["own"] # "open"
        \/ (UseOtherOpen /\ s.line["other"] # "open")
        \/ (UseOtherVersion /\ s.version # 1)
       THEN Refuse("accept")
       ELSE /\ line' = [l \in Lines |-> "transfer"]
            /\ status' = "posted"
            /\ bad' = bad \cup Lost \cup (IF version # 1 THEN {"staleAccept"} ELSE {})
            /\ Finish("accept")

\* A choice for one line of a transfer reverses the transfer entry. The second
\* line has no entry then. The proposal of the own line can stay 'posted'.
Person ==
  /\ pc["person"] = "commit"
  /\ \E l \in Lines :
       /\ line' = [k \in Lines |-> IF k = l THEN "user"
                                   ELSE IF line[k] = "transfer" THEN "open" ELSE line[k]]
       /\ \/ status' = IF l = "own" THEN "corrected" ELSE status
          \/ UNCHANGED status
  /\ UNCHANGED bad
  /\ Finish("person")

Undo ==
  LET s == seen["undo"] IN
  /\ pc["undo"] = "commit"
  /\ IF status # "posted" \/ (UseTransferCheck /\ \E l \in Lines : s.line[l] # "transfer")
       THEN Refuse("undo")
       ELSE /\ line' = [l \in Lines |-> "open"]
            /\ status' = "undone"
            /\ bad' = bad \cup Lost
            /\ Finish("undo")

\* The bank changes the other line. It is one UPDATE, so it waits for the lock.
Sync ==
  /\ UseRowLock => owner = None
  /\ version = 1 /\ line["other"] = "open"
  /\ version' = 2
  /\ UNCHANGED <<pc, tries, seen, owner, line, status, bad>>

Done == (\A w \in Writers : pc[w] = "idle") /\ UNCHANGED vars

Next == (\E w \in Writers : Lock(w)) \/ Accept \/ Person \/ Undo \/ Sync \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: accept or undo reverses the entry of a person on one of the lines.
PersonWins == "personLost" \notin bad
\* Bad outcome 2: the user accepts a transfer to a line that changed after it.
NoStaleAccept == "staleAccept" \notin bad
\* Bad outcome 3: only one line shows the transfer.
BothOrNone == (line["own"] = "transfer") <=> (line["other"] = "transfer")
=============================================================================
