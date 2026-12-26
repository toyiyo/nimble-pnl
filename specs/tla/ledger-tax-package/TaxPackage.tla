------------------------------ MODULE TaxPackage ------------------------------
(***************************************************************************)
(* The year-end tax package: posters write the ledger while one user makes *)
(* a package and a browser downloads it page by page.                      *)
(* Design: docs/accounting/packages/11-tax-package.md.                     *)
(*                                                                         *)
(* Poster   post_journal_entry (20261225100000_ledger_kernel.sql). The     *)
(*          history id comes at the insert. The commit comes later, so two *)
(*          entries can commit in the opposite order of their ids.         *)
(* Builder  create_tax_package (20261226110400_tax_package.sql).           *)
(* Reader   downloadTaxPackage (src/lib/taxPackage/download.ts).           *)
(*                                                                         *)
(* A trial balance stands for the set of entries that it adds up. The      *)
(* general ledger has the same entries on two pages. The files agree when  *)
(* both sections hold the same set.                                        *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  MaxEntries,    \* entries that posters can write
  MaxPackages,   \* packages that users can make
  OneStatement,  \* TRUE: one INSERT ... SELECT reads all sections
  StoredPages,   \* TRUE: the browser reads stored pages. FALSE: live reports
  CheckPages,    \* TRUE: the browser compares the pages with the manifest
  CountMark      \* TRUE: the mark counts the events. FALSE: it is the max id

VARIABLES
  open,          \* entries with an id and no commit
  ledger,        \* committed entries
  nextId,
  build,         \* the build that runs now
  pkgs,          \* number of packages that exist or existed
  store,         \* package number -> stored content, for packages not pruned
  file           \* the download

vars == <<open, ledger, nextId, build, pkgs, store, file>>

Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Page1(S) == IF S = {} THEN {} ELSE {Min(S)}
Page2(S) == S \ Page1(S)
Mark(S) == IF CountMark THEN Cardinality(S) ELSE Max(S)

NoBuild == [pc |-> "idle", tb |-> {}, mark |-> 0]
NoFile  == [pc |-> "idle", pkg |-> 0, tb |-> {}, p1 |-> {}, p2 |-> {}]

Init ==
  /\ open = {} /\ ledger = {} /\ nextId = 1
  /\ build = NoBuild /\ pkgs = 0
  /\ store = [n \in {} |-> 0]
  /\ file = NoFile

(* Poster *)
Insert ==
  /\ nextId <= MaxEntries
  /\ open' = open \cup {nextId}
  /\ nextId' = nextId + 1
  /\ UNCHANGED <<ledger, build, pkgs, store, file>>

Commit(e) ==
  /\ e \in open
  /\ open' = open \ {e}
  /\ ledger' = ledger \cup {e}
  /\ UNCHANGED <<nextId, build, pkgs, store, file>>

(* Builder. A save also deletes the older package (the real limit is 5). *)
Save(tb, gl, mark) ==
  /\ pkgs' = pkgs + 1
  /\ store' = [n \in {pkgs + 1} |-> [tb |-> tb, gl |-> gl, mark |-> mark]]

BuildOneStatement ==
  /\ OneStatement /\ pkgs < MaxPackages
  /\ Save(ledger, ledger, Mark(ledger))
  /\ UNCHANGED <<open, ledger, nextId, build, file>>

\* A VOLATILE function under READ COMMITTED takes a new snapshot for each
\* statement. Other transactions can commit between the two reads.
BuildFirstRead ==
  /\ ~OneStatement /\ pkgs < MaxPackages /\ build.pc = "idle"
  /\ build' = [pc |-> "tb", tb |-> ledger, mark |-> Mark(ledger)]
  /\ UNCHANGED <<open, ledger, nextId, pkgs, store, file>>

BuildSecondRead ==
  /\ build.pc = "tb"
  /\ Save(build.tb, ledger, build.mark)
  /\ build' = NoBuild
  /\ UNCHANGED <<open, ledger, nextId, file>>

(* Browser: one request for each page *)
Content(n) == IF StoredPages
              THEN (IF n \in DOMAIN store THEN store[n] ELSE [tb |-> {}, gl |-> {}, mark |-> 0])
              ELSE [tb |-> ledger, gl |-> ledger, mark |-> 0]
Missing(n) == StoredPages /\ n \notin DOMAIN store

Start ==
  /\ file.pc = "idle" /\ pkgs > 0 /\ pkgs \in DOMAIN store
  /\ file' = [NoFile EXCEPT !.pc = "p1", !.pkg = pkgs, !.tb = Content(pkgs).tb]
  /\ UNCHANGED <<open, ledger, nextId, build, pkgs, store>>

ReadPage1 ==
  /\ file.pc = "p1"
  /\ file' = IF CheckPages /\ Missing(file.pkg) THEN [NoFile EXCEPT !.pc = "error"]
             ELSE [file EXCEPT !.pc = "p2", !.p1 = Page1(Content(file.pkg).gl)]
  /\ UNCHANGED <<open, ledger, nextId, build, pkgs, store>>

ReadPage2 ==
  /\ file.pc = "p2"
  /\ file' = IF CheckPages /\ Missing(file.pkg) THEN [NoFile EXCEPT !.pc = "error"]
             ELSE [file EXCEPT !.pc = "done", !.p2 = Page2(Content(file.pkg).gl)]
  /\ UNCHANGED <<open, ledger, nextId, build, pkgs, store>>

Next ==
  \/ Insert \/ (\E e \in open : Commit(e))
  \/ BuildOneStatement \/ BuildFirstRead \/ BuildSecondRead
  \/ Start \/ ReadPage1 \/ ReadPage2

Spec == Init /\ [][Next]_vars

(* A file that the user gets has the same entries in each section. *)
FilesAgree == file.pc = "done" => file.tb = file.p1 \cup file.p2

(* "The books did not change after this package" is true when the page says it. *)
FreshIsTrue ==
  \A n \in DOMAIN store : store[n].mark = Mark(ledger) => store[n].tb = ledger
===============================================================================
