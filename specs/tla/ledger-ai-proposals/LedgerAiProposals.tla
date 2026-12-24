------------------------- MODULE LedgerAiProposals -------------------------
(***************************************************************************)
(* One bank line. Five writers change it at the same time:                 *)
(*   accept: a user accepts the proposal that the screen shows             *)
(*   sweep:  the cron job posts the line with a rule (auto_apply is on)    *)
(*   manual: a user picks an account                                       *)
(*   undo:   a user undoes the automatic posting that the screen shows     *)
(*   sync:   the bank changes the amount or the description                *)
(* Design: docs/accounting/packages/10-ai.md, section "Concurrency".       *)
(*   See     -> the screen loads the proposal id or the posting id         *)
(*   Lock    -> SELECT ... FROM bank_transactions ... FOR UPDATE           *)
(*   Commit  -> the checks, the ledger call, the row update, COMMIT        *)
(* The kernel (LedgerKernel.tla) already proves one active entry for each  *)
(* source record. This model proves the row, the proposal and the entry    *)
(* agree, and that automation never changes the choice of a person.        *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS MaxTries,       \* tries of each writer
          UseRowLock,     \* FOR UPDATE on the bank line
          UseStaleCheck,  \* accept compares the fingerprint of the line
          UseHold,        \* undo sets automation_hold, the sweep reads it
          UseEntryCheck   \* undo compares the posting that the user saw

Writers == {"accept", "sweep", "manual", "undo"}
None == "none"

VARIABLES pc, tries, seen, owner,
          row,       \* [cat, version, hold]
          entry,     \* the active entry: [id, cat, source, version], id 0 = none
          proposal,  \* [version, status]
          nextId,
          person,    \* the last choice of a person that is still in force
          bad        \* names of the bad events that occurred

vars == <<pc, tries, seen, owner, row, entry, proposal, nextId, person, bad>>

NoEntry == [id |-> 0, cat |-> None, source |-> None, version |-> 0]

Init ==
  /\ pc = [w \in Writers |-> "idle"]
  /\ tries = [w \in Writers |-> 0]
  /\ seen = [w \in Writers |-> [row |-> [cat |-> None, version |-> 1, hold |-> FALSE],
                                entry |-> NoEntry, screenId |-> 0]]
  /\ owner = None
  /\ row = [cat |-> None, version |-> 1, hold |-> FALSE]
  /\ entry = NoEntry
  /\ proposal = [version |-> 1, status |-> "pending"]
  /\ nextId = 1
  /\ person = None
  /\ bad = {}

\* The screen loads. Time passes before the user presses the button.
See(w) ==
  /\ pc[w] = "idle" /\ tries[w] < MaxTries
  /\ w = "undo" => entry.source \in {"ai", "rule"}
  /\ w = "accept" => proposal.status = "pending"
  /\ seen' = [seen EXCEPT ![w].screenId = entry.id]
  /\ tries' = [tries EXCEPT ![w] = @ + 1]
  /\ pc' = [pc EXCEPT ![w] = "lock"]
  /\ UNCHANGED <<owner, row, entry, proposal, nextId, person, bad>>

\* The transaction reads the line. With the row lock, nobody writes until it ends.
Lock(w) ==
  /\ pc[w] = "lock"
  /\ UseRowLock => owner = None
  /\ owner' = IF UseRowLock THEN w ELSE owner
  /\ seen' = [seen EXCEPT ![w].row = row, ![w].entry = entry]
  /\ pc' = [pc EXCEPT ![w] = "commit"]
  /\ UNCHANGED <<tries, row, entry, proposal, nextId, person, bad>>

Finish(w) ==
  /\ owner' = IF owner = w THEN None ELSE owner
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<tries, seen>>

Refuse(w) == Finish(w) /\ UNCHANGED <<row, entry, proposal, nextId, person, bad>>

Post(cat, source) ==
  /\ entry' = [id |-> nextId, cat |-> cat, source |-> source, version |-> row.version]
  /\ nextId' = nextId + 1

Accept ==
  LET s == seen["accept"] IN
  /\ pc["accept"] = "commit"
  /\ IF s.row.cat # None \/ proposal.status # "pending"
        \/ (UseStaleCheck /\ s.row.version # proposal.version)
       THEN Refuse("accept")
       ELSE /\ Post("A", "ai")
            /\ row' = [row EXCEPT !.cat = "A"]
            /\ proposal' = [proposal EXCEPT !.status = "posted"]
            /\ bad' = bad \cup (IF row.version # proposal.version THEN {"staleAccept"} ELSE {})
                          \cup (IF person # None THEN {"personLost"} ELSE {})
            /\ UNCHANGED person
            /\ Finish("accept")

Sweep ==
  LET s == seen["sweep"] IN
  /\ pc["sweep"] = "commit"
  /\ IF s.row.cat # None \/ (UseHold /\ s.row.hold)
       THEN Refuse("sweep")
       ELSE /\ Post("R", "rule")
            /\ row' = [row EXCEPT !.cat = "R"]
            /\ proposal' = [proposal EXCEPT !.status = "superseded"]
            /\ bad' = bad \cup (IF person # None THEN {"personLost"} ELSE {})
            /\ UNCHANGED person
            /\ Finish("sweep")

\* A manual change replaces the active entry, also an automatic one.
Manual ==
  /\ pc["manual"] = "commit"
  /\ Post("M", "user")
  /\ row' = [row EXCEPT !.cat = "M"]
  /\ proposal' = [proposal EXCEPT !.status = "corrected"]
  /\ person' = "M"
  /\ UNCHANGED bad
  /\ Finish("manual")

\* Undo reverses the entry and restores the line. "undone" is a choice of a
\* person: no automation posts this line again.
Undo ==
  LET s == seen["undo"] IN
  /\ pc["undo"] = "commit"
  /\ IF s.entry.id = 0 \/ (UseEntryCheck /\ s.entry.id # s.screenId)
       THEN Refuse("undo")
       ELSE /\ entry' = NoEntry
            /\ row' = [row EXCEPT !.cat = None, !.hold = TRUE]
            /\ proposal' = [proposal EXCEPT !.status = "undone"]
            /\ bad' = bad \cup (IF person = "M" THEN {"personLost"} ELSE {})
            /\ person' = "undone"
            /\ UNCHANGED nextId
            /\ Finish("undo")

\* The bank sync is one UPDATE statement, so it also waits for the row lock.
Sync ==
  /\ UseRowLock => owner = None
  /\ row.version = 1 /\ row.cat = None
  /\ row' = [row EXCEPT !.version = 2]
  /\ UNCHANGED <<pc, tries, seen, owner, entry, proposal, nextId, person, bad>>

Done ==
  /\ \A w \in Writers : pc[w] = "idle"
  /\ UNCHANGED vars

Next == \/ \E w \in Writers : See(w) \/ Lock(w)
        \/ Accept \/ Sweep \/ Manual \/ Undo \/ Sync \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: the line shows one account and the ledger has a different one.
LedgerMatchesRow == entry.cat = row.cat
\* Bad outcome 2: the user accepts a proposal for a line that changed after it.
NoStaleAccept == "staleAccept" \notin bad
\* Bad outcome 3: automation or undo deletes the choice of a person.
PersonWins == "personLost" \notin bad
=============================================================================
