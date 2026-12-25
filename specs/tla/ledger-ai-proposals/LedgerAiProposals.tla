------------------------- MODULE LedgerAiProposals -------------------------
(***************************************************************************)
(* One bank line. Seven writers change it at the same time:                *)
(*   accept: a user accepts the proposal that the screen shows             *)
(*   sweep:  the cron job posts the line with a rule (auto_apply is on)    *)
(*   manual: a user picks an account, splits the line or records a loan    *)
(*           payment. Some of these writes leave the proposal 'posted'.    *)
(*   clear:  a user clears the line                                        *)
(*   repost: a brand change or a bank repair posts the same accounts again *)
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
          UseEntryCheck,  \* undo compares the active entry with the stored one
          UseMustPost     \* accept refuses a match that posts no entry

Writers == {"accept", "sweep", "manual", "undo", "clear", "repost"}
None == "none"

VARIABLES pc, tries, seen, owner,
          row,       \* [cat, version, hold]
          entry,     \* the active entry: [id, root, cat, source], id 0 = none.
                     \* A repost of the same accounts keeps the root.
          proposal,  \* [id, version, status, root]. root: the entry that it posted
          canPost,   \* FALSE: the expense of the match has no category
          nextId,
          person,    \* the last choice of a person that is still in force
          bad        \* names of the bad events that occurred

vars == <<pc, tries, seen, owner, row, entry, proposal, canPost, nextId, person, bad>>

NoEntry == [id |-> 0, root |-> 0, cat |-> None, source |-> None]

\* What an idle writer knows. The reset keeps the state space small.
Nothing == [row |-> [cat |-> None, version |-> 1, hold |-> FALSE], screenId |-> 0]
Tries(w) == IF w \in {"clear", "repost"} THEN 1 ELSE MaxTries

Init ==
  /\ pc = [w \in Writers |-> "idle"]
  /\ tries = [w \in Writers |-> 0]
  /\ seen = [w \in Writers |-> Nothing]
  /\ owner = None
  /\ row = [cat |-> None, version |-> 1, hold |-> FALSE]
  /\ entry = NoEntry
  /\ proposal = [id |-> 1, version |-> 1, status |-> "pending", root |-> 0]
  /\ canPost \in BOOLEAN
  /\ nextId = 1
  /\ person = None
  /\ bad = {}

\* The screen loads. Time passes before the user presses the button.
See(w) ==
  /\ pc[w] = "idle" /\ tries[w] < Tries(w)
  /\ w = "undo" => proposal.status = "posted"
  /\ w = "accept" => proposal.status = "pending"
  /\ seen' = [seen EXCEPT ![w].screenId = proposal.id]
  /\ tries' = [tries EXCEPT ![w] = @ + 1]
  /\ pc' = [pc EXCEPT ![w] = "lock"]
  /\ UNCHANGED <<owner, row, entry, proposal, canPost, nextId, person, bad>>

\* The transaction reads the line. With the row lock, nobody writes until it ends.
Lock(w) ==
  /\ pc[w] = "lock"
  /\ UseRowLock => owner = None
  /\ owner' = IF UseRowLock THEN w ELSE owner
  /\ seen' = [seen EXCEPT ![w].row = row]
  /\ pc' = [pc EXCEPT ![w] = "commit"]
  /\ UNCHANGED <<tries, row, entry, proposal, canPost, nextId, person, bad>>

Finish(w) ==
  /\ owner' = IF owner = w THEN None ELSE owner
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ seen' = [seen EXCEPT ![w] = Nothing]
  /\ UNCHANGED <<tries, canPost>>

Refuse(w) == Finish(w) /\ UNCHANGED <<row, entry, proposal, nextId, person, bad>>

Post(cat, source) ==
  /\ entry' = [id |-> nextId, root |-> nextId, cat |-> cat, source |-> source]
  /\ nextId' = nextId + 1

Accept ==
  LET s == seen["accept"] IN
  /\ pc["accept"] = "commit"
  /\ IF s.row.cat # None \/ proposal.status # "pending" \/ proposal.id # s.screenId
        \/ (UseStaleCheck /\ s.row.version # proposal.version)
        \/ (UseMustPost /\ ~canPost)
       THEN Refuse("accept")
       ELSE /\ IF canPost
                 THEN /\ Post("A", "ai")
                      /\ row' = [row EXCEPT !.cat = "A"]
                      /\ proposal' = [proposal EXCEPT !.status = "posted", !.root = nextId]
                 ELSE /\ UNCHANGED <<entry, nextId, row>>
                      /\ proposal' = [proposal EXCEPT !.status = "posted"]
            /\ bad' = bad \cup (IF row.version # proposal.version THEN {"staleAccept"} ELSE {})
                          \cup (IF person # None THEN {"personLost"} ELSE {})
            /\ UNCHANGED person
            /\ Finish("accept")

\* The rule makes its own proposal. The old one becomes 'superseded'.
Sweep ==
  LET s == seen["sweep"] IN
  /\ pc["sweep"] = "commit"
  /\ IF s.row.cat # None \/ (UseHold /\ s.row.hold)
       THEN Refuse("sweep")
       ELSE /\ Post("R", "rule")
            /\ row' = [row EXCEPT !.cat = "R"]
            /\ proposal' = [id |-> proposal.id + 1, version |-> row.version, status |-> "posted", root |-> nextId]
            /\ bad' = bad \cup (IF person # None THEN {"personLost"} ELSE {})
            /\ UNCHANGED person
            /\ Finish("sweep")

\* A manual change replaces the active entry, also an automatic one. A write that
\* does not change the category of the line leaves the status as it is.
Manual ==
  /\ pc["manual"] = "commit"
  /\ Post("M", "user")
  /\ row' = [row EXCEPT !.cat = "M"]
  /\ \/ proposal' = [proposal EXCEPT !.status = "corrected"]
     \/ proposal.status = "posted" /\ UNCHANGED proposal
  /\ person' = "M"
  /\ UNCHANGED bad
  /\ Finish("manual")

\* A person clears the line. The hold does not depend on a live proposal.
Clear ==
  /\ pc["clear"] = "commit"
  /\ IF seen["clear"].row.cat = None
       THEN Refuse("clear")
       ELSE /\ entry' = NoEntry
            /\ row' = [row EXCEPT !.cat = None, !.hold = TRUE]
            /\ proposal' = [proposal EXCEPT !.status = IF @ = "posted" THEN "undone" ELSE @]
            /\ person' = "undone"
            /\ UNCHANGED <<nextId, bad>>
            /\ Finish("clear")

\* The same accounts, a different brand: a new entry id with the same root.
Repost ==
  /\ pc["repost"] = "commit"
  /\ IF entry.id = 0
       THEN Refuse("repost")
       ELSE /\ entry' = [entry EXCEPT !.id = nextId]
            /\ nextId' = nextId + 1
            /\ UNCHANGED <<row, proposal, person, bad>>
            /\ Finish("repost")

\* Undo reverses the entry and restores the line. "undone" is a choice of a
\* person: no automation posts this line again.
Undo ==
  LET s == seen["undo"] IN
  /\ pc["undo"] = "commit"
  /\ IF proposal.status # "posted" \/ proposal.id # s.screenId
        \/ (UseEntryCheck /\ entry.root # proposal.root)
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
  /\ UNCHANGED <<pc, tries, seen, owner, entry, proposal, canPost, nextId, person, bad>>

Done ==
  /\ \A w \in Writers : pc[w] = "idle"
  /\ UNCHANGED vars

Next == \/ \E w \in Writers : See(w) \/ Lock(w)
        \/ Accept \/ Sweep \/ Manual \/ Clear \/ Repost \/ Undo \/ Sync \/ Done

Spec == Init /\ [][Next]_vars

\* Bad outcome 1: the line shows one account and the ledger has a different one.
LedgerMatchesRow == entry.cat = row.cat
\* Bad outcome 2: the user accepts a proposal for a line that changed after it.
NoStaleAccept == "staleAccept" \notin bad
\* Bad outcome 3: automation or undo deletes the choice of a person.
PersonWins == "personLost" \notin bad
\* Bad outcome 4: a live 'posted' proposal has no entry. It blocks each later save.
PostedHasEntry == proposal.status = "posted" => entry.id # 0
=============================================================================
