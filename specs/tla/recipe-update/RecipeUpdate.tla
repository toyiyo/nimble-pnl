---------------------------- MODULE RecipeUpdate ----------------------------
(***************************************************************************)
(* Model of the MCP update_recipe confirm against one app edit of the     *)
(* ingredients of the same recipe.                                         *)
(*                                                                         *)
(* Design: docs/superpowers/specs/2026-12-22-mcp-recipe-inventory-prep-   *)
(*         design.md, section D6.                                          *)
(*                                                                         *)
(* Actors:                                                                 *)
(*   - The MCP connector. update_recipe preview reads recipes.updated_at   *)
(*     (the token stamp). The confirm is ONE transaction in the RPC        *)
(*     mcp_save_recipe: it locks rows, checks the stamp, and writes.       *)
(*   - The app. useRecipes.updateRecipeIngredients replaces the            *)
(*     ingredients with TWO requests (src/hooks/useRecipes.tsx:832-850):   *)
(*     a DELETE of every row of the recipe, then an INSERT of the new rows.*)
(*     Each request is its own transaction.                                *)
(*                                                                         *)
(* Locks: ingLock is the row locks on the ingredient rows of the recipe.   *)
(* recipeLock is the row lock on the recipes row. A DELETE takes the       *)
(* ingredient row locks first (Postgres locks the target rows before the   *)
(* row triggers and the statement triggers run).                           *)
(*                                                                         *)
(* Flags (both TRUE in the planned design):                                *)
(*   TouchTrigger - an AFTER statement trigger on recipe_ingredients sets  *)
(*                  recipes.updated_at = now(). It needs recipeLock.       *)
(*   IngFirst     - the RPC locks the ingredient rows, then the recipe     *)
(*                  row. FALSE: the RPC locks the recipe row first.        *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS TouchTrigger, IngFirst

NOBODY == "none"

VARIABLES ver,         \* recipes.updated_at, as a counter
          recipeLock,  \* holder of the recipes row lock
          ingLock,     \* holder of the ingredient row locks
          mPc,         \* MCP: idle, previewed, lock1, locked, done, stale
          base,        \* the stamp in the preview token
          aPc,         \* app: idle, delLocked, delDone, insRows, done
          appSince,    \* app commits after the MCP preview
          lostUpdate   \* TRUE when the MCP wrote over a later app commit

vars == <<ver, recipeLock, ingLock, mPc, base, aPc, appSince, lostUpdate>>

Init == /\ ver = 1
        /\ recipeLock = NOBODY
        /\ ingLock = NOBODY
        /\ mPc = "idle"
        /\ base = 0
        /\ aPc = "idle"
        /\ appSince = 0
        /\ lostUpdate = FALSE

-----------------------------------------------------------------------------
(* MCP connector                                                           *)

\* update_recipe preview: reads the recipe and its updated_at.
Preview == /\ mPc = "idle"
           /\ mPc' = "previewed"
           /\ base' = ver
           /\ appSince' = 0
           /\ UNCHANGED <<ver, recipeLock, ingLock, aPc, lostUpdate>>

FirstLock  == IF IngFirst THEN "ing" ELSE "recipe"
SecondLock == IF IngFirst THEN "recipe" ELSE "ing"

Free(l) == IF l = "ing" THEN ingLock = NOBODY ELSE recipeLock = NOBODY
Take(l, who) == IF l = "ing"
                  THEN /\ ingLock' = who /\ UNCHANGED recipeLock
                  ELSE /\ recipeLock' = who /\ UNCHANGED ingLock

\* mcp_save_recipe statement 1: SELECT ... FOR UPDATE on the first resource.
Lock1 == /\ mPc = "previewed"
         /\ Free(FirstLock)
         /\ Take(FirstLock, "mcp")
         /\ mPc' = "lock1"
         /\ UNCHANGED <<ver, base, aPc, appSince, lostUpdate>>

\* mcp_save_recipe statement 2: SELECT ... FOR UPDATE on the second resource.
Lock2 == /\ mPc = "lock1"
         /\ Free(SecondLock)
         /\ Take(SecondLock, "mcp")
         /\ mPc' = "locked"
         /\ UNCHANGED <<ver, base, aPc, appSince, lostUpdate>>

\* Stamp check, then UPDATE recipes, DELETE + INSERT ingredients, COMMIT.
\* A stamp mismatch raises PT409 (STALE_PREVIEW) and rolls back.
Commit == /\ mPc = "locked"
          /\ IF ver = base
               THEN /\ mPc' = "done"
                    /\ ver' = ver + 1
                    /\ lostUpdate' = (lostUpdate \/ appSince > 0)
               ELSE /\ mPc' = "stale"
                    /\ UNCHANGED <<ver, lostUpdate>>
          /\ recipeLock' = NOBODY
          /\ ingLock' = NOBODY
          /\ UNCHANGED <<base, aPc, appSince>>

-----------------------------------------------------------------------------
(* App: request 1 is the DELETE, request 2 is the INSERT.                  *)

AppCommitted == appSince' = IF mPc \in {"previewed", "lock1", "locked"}
                              THEN appSince + 1 ELSE appSince

\* DELETE FROM recipe_ingredients WHERE recipe_id = ...: row locks first.
AppDelLock == /\ aPc = "idle"
              /\ ingLock = NOBODY
              /\ ingLock' = "app"
              /\ aPc' = "delLocked"
              /\ UNCHANGED <<ver, recipeLock, mPc, base, appSince, lostUpdate>>

\* The statement trigger (when on) updates the recipes row, then COMMIT.
AppDelCommit == /\ aPc = "delLocked"
                /\ TouchTrigger => recipeLock = NOBODY
                /\ ver' = IF TouchTrigger THEN ver + 1 ELSE ver
                /\ ingLock' = NOBODY
                /\ aPc' = "delDone"
                /\ AppCommitted
                /\ UNCHANGED <<recipeLock, mPc, base, lostUpdate>>

\* INSERT of new rows: new rows need no lock of the old rows.
AppInsRows == /\ aPc = "delDone"
              /\ aPc' = "insRows"
              /\ UNCHANGED <<ver, recipeLock, ingLock, mPc, base, appSince, lostUpdate>>

AppInsCommit == /\ aPc = "insRows"
                /\ TouchTrigger => recipeLock = NOBODY
                /\ ver' = IF TouchTrigger THEN ver + 1 ELSE ver
                /\ aPc' = "done"
                /\ AppCommitted
                /\ UNCHANGED <<recipeLock, ingLock, mPc, base, lostUpdate>>

-----------------------------------------------------------------------------

Next == \/ Preview \/ Lock1 \/ Lock2 \/ Commit
        \/ AppDelLock \/ AppDelCommit \/ AppInsRows \/ AppInsCommit
        \/ (/\ mPc \in {"done", "stale"} /\ aPc = "done" /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

TypeOK == /\ ver \in Nat
          /\ recipeLock \in {NOBODY, "mcp", "app"}
          /\ ingLock \in {NOBODY, "mcp", "app"}
          /\ mPc \in {"idle", "previewed", "lock1", "locked", "done", "stale"}
          /\ aPc \in {"idle", "delLocked", "delDone", "insRows", "done"}

\* The bad outcome: the MCP confirm writes over an app change that
\* committed after the MCP preview.
NoLostUpdate == ~lostUpdate
=============================================================================
