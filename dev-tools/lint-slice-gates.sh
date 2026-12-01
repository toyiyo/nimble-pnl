#!/usr/bin/env bash
# The type gates of a lint slice (docs/LINT.md, "Checks for a lint slice").
#
# Run it from the root of the slice worktree. Each mode compares the base
# commit with the working tree. The logic of the compare is in
# dev-tools/type-diagnostics-diff.mjs, which has unit tests.
#
# Usage:
#   dev-tools/lint-slice-gates.sh entries <slice files...>
#       Fails when a slice file still has an entry in eslint-suppressions.json.
#   dev-tools/lint-slice-gates.sh tsc <base-sha>
#       Runs tsc on src + tests with noImplicitAny: true, on the base and on
#       the working tree. Fails on each new diagnostic.
#   dev-tools/lint-slice-gates.sh deno <base-sha> [changed _shared files...]
#       Runs deno check on each supabase/functions/*/index.ts and on the given
#       _shared files (paths relative to supabase/functions), on the base and
#       on the working tree. Fails on each new diagnostic.
#
# Environment:
#   LINT_GATES_DIR  Output folder. Default: a new temporary folder.
#   DENO            The deno command. Default: deno on PATH, else
#                   "npx --yes deno@2.9.6".
#   DENO_DIR        The deno cache. Default: $LINT_GATES_DIR/deno-cache.
set -uo pipefail

mode=${1:-}
shift || true
root=$(pwd)
out=${LINT_GATES_DIR:-$(mktemp -d)}
mkdir -p "$out"

if [ ! -f "$root/eslint-suppressions.json" ] && [ "$mode" = entries ]; then
  echo "eslint-suppressions.json does not exist. No entry is left."
  exit 0
fi

case "$mode" in
  entries)
    node -e '
      const s = require(process.argv[1]);
      const left = process.argv.slice(2).filter((f) => s[f]);
      for (const f of left) console.log(`entry left: ${f}`);
      console.log(`${process.argv.length - 2} slice file(s), ${left.length} with an entry.`);
      process.exit(left.length === 0 ? 0 : 1);
    ' "$root/eslint-suppressions.json" "$@"
    ;;

  tsc)
    base_sha=${1:?usage: lint-slice-gates.sh tsc <base-sha>}
    base_root=$out/base
    # A temporary config: src + tests, and noImplicitAny, so that a deleted
    # annotation that infers `any` shows as a new TS7xxx diagnostic.
    write_config() {
      cat > "$2" <<EOF
{ "extends": "$1/tsconfig.app.json",
  "compilerOptions": { "noImplicitAny": true, "typeRoots": ["$1/node_modules/@types"], "types": ["node"],
                       "paths": { "@/*": ["$1/src/*"] } },
  "include": ["$1/src", "$1/tests"] }
EOF
    }
    git worktree add -q --detach "$base_root" "$base_sha" || exit 2
    # The base checkout uses the head's node_modules. Thus base messages can
    # hold head paths, and the diff gets both roots for the base run.
    ln -s "$root/node_modules" "$base_root/node_modules"
    write_config "$base_root" "$out/tsconfig.base.json"
    write_config "$root" "$out/tsconfig.head.json"
    # tsc prints paths relative to the current folder, so each run starts in its own root.
    (cd "$base_root" && "$root/node_modules/.bin/tsc" -p "$out/tsconfig.base.json" --noEmit > "$out/tsc-base.txt" 2>&1)
    (cd "$root" && "$root/node_modules/.bin/tsc" -p "$out/tsconfig.head.json" --noEmit > "$out/tsc-head.txt" 2>&1)
    git worktree remove --force "$base_root"
    echo "outputs: $out/tsc-base.txt $out/tsc-head.txt"
    node "$root/dev-tools/type-diagnostics-diff.mjs" "$out/tsc-base.txt" "$out/tsc-head.txt" \
      --base-root "$base_root" --base-root "$root" --head-root "$root"
    ;;

  deno)
    base_sha=${1:?usage: lint-slice-gates.sh deno <base-sha> [changed _shared files...]}
    shift
    if [ -z "${DENO:-}" ]; then
      if command -v deno > /dev/null; then DENO=deno; else DENO="npx --yes deno@2.9.6"; fi
    fi
    export DENO_DIR=${DENO_DIR:-$out/deno-cache}
    base_root=$out/deno-base
    mkdir -p "$base_root"
    git archive "$base_sha" supabase/functions | tar -x -C "$base_root"
    # deno check writes its diagnostics to stderr. The base run fills the
    # cache. The head run uses --cached-only, so it resolves the same remote
    # versions (for example supabase-js@2) and cannot fetch a new module.
    (cd "$base_root/supabase/functions" && $DENO check --no-lock ./*/index.ts "$@" > "$out/deno-base.txt" 2>&1)
    (cd "$root/supabase/functions" && $DENO check --no-lock --cached-only ./*/index.ts "$@" > "$out/deno-head.txt" 2>&1)
    echo "outputs: $out/deno-base.txt $out/deno-head.txt"
    node "$root/dev-tools/type-diagnostics-diff.mjs" "$out/deno-base.txt" "$out/deno-head.txt" \
      --base-root "$base_root/supabase/functions" --head-root "$root/supabase/functions"
    ;;

  *)
    echo "usage: lint-slice-gates.sh <entries|tsc|deno> ..." >&2
    exit 2
    ;;
esac
