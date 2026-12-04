#!/usr/bin/env bash
# The gates of a lint slice (docs/LINT.md, "Checks for a lint slice").
#
# The `tsc` and `deno` modes compare the base commit with the working tree.
# dev-tools/type-diagnostics-diff.mjs does the compare. It has unit tests.
# This script runs the type checkers and checks their exit status.
#
# Usage:
#   dev-tools/lint-slice-gates.sh entries <slice paths...>
#       Fails when a key under a slice path is still in eslint-suppressions.json.
#       A slice path is a file or a folder, relative to the current folder.
#   dev-tools/lint-slice-gates.sh tsc <base>
#       Runs tsc on src + tests with noImplicitAny: true, on the base and on
#       the working tree. Fails on each new diagnostic.
#   dev-tools/lint-slice-gates.sh deno <base> [_shared files...]
#       Runs deno check on each supabase/functions/*/index.ts and on the given
#       _shared files (paths relative to supabase/functions), on the base and
#       on the working tree. Fails on each new diagnostic.
#
# Exit code: 0 pass, 1 fail, 2 a usage error or a type checker that did not run.
#
# Environment:
#   LINT_GATES_CACHE  Cache folder. Default: ${XDG_CACHE_HOME:-$HOME/.cache}/lint-slice-gates.
#                     It holds one copy of each base commit, the base tsc
#                     output, and the deno cache. Delete it to free space.
#   DENO              The deno command. Default: deno on PATH, else
#                     "npx --yes deno@2.9.6".
#   DENO_DIR          The deno cache. Default: $LINT_GATES_CACHE/deno.
#
# Run the tsc and deno modes with a Bash tool timeout of 600000 ms.
set -uo pipefail

die() {
  echo "lint-slice-gates: $*" >&2
  exit 2
}

start=$(pwd -P)
root=$(git rev-parse --show-toplevel) || die "not in a git repository"
# tsc and deno print physical paths. Thus all roots are physical paths too.
root=$(cd "$root" && pwd -P)
# A short key for this checkout, for the names of its cached files.
checkout=$(printf '%s' "$root" | git hash-object --stdin | cut -c1-12)
mode=${1:-}
[ $# -gt 0 ] && shift

cache_dir() {
  local dir=${LINT_GATES_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lint-slice-gates}
  mkdir -p "$dir" || die "cannot make $dir"
  (cd "$dir" && pwd -P)
}

# Print the full SHA of a commit, or stop.
commit_of() {
  git -C "$root" rev-parse --verify --quiet "$1^{commit}" || die "not a commit: $1"
}

# Copy the tree of a commit one time for each checkout, into
# $cache/base-<sha>-<checkout>. The copy links to the node_modules of its
# checkout, and messages hold that path. Thus two checkouts do not share a copy.
# The copy goes to a temporary folder first. Thus a stopped run leaves no half
# copy. Two runs can make the copy at the same time. When the folder exists,
# `mv` puts the second copy inside it. The next line deletes that second copy.
base_tree() {
  local cache=$1 sha=$2
  local dir="$cache/base-$sha-$checkout"
  if [ ! -d "$dir" ]; then
    local tmp
    tmp=$(mktemp -d "$cache/tmp.XXXXXX") || die "mktemp failed"
    if ! git -C "$root" archive "$sha" | tar -x -C "$tmp"; then
      rm -rf "$tmp"
      die "git archive of $sha failed"
    fi
    mv "$tmp" "$dir" 2>/dev/null
    rm -rf "$dir/$(basename "$tmp")" "$tmp"
    [ -d "$dir" ] || die "cannot make the base copy $dir"
  fi
  # Delete the base copies, outputs and run folders of other commits after one day.
  find "$cache" -maxdepth 1 \( -name 'base-*' -o -name 'tsc-base-*' -o -name 'tmp.*' -o -name 'run.*' \) \
    ! -name "base-$sha-$checkout" ! -name "tsc-base-$sha-$checkout-*" -mtime +1 -exec rm -rf {} + 2>/dev/null
  echo "$dir"
}

# A folder for the configs and outputs of this run only. Two worktrees can run
# the gates at the same time. Thus no run writes a file that another run reads.
run_dir() {
  mktemp -d "$1/run.XXXXXX" || die "mktemp failed"
}

# A temporary config: src + tests, and noImplicitAny. A deleted annotation
# that infers `any` then shows as a new TS7xxx diagnostic.
write_tsconfig() {
  cat > "$2" <<EOF
{ "extends": "$1/tsconfig.app.json",
  "compilerOptions": { "noImplicitAny": true, "typeRoots": ["$1/node_modules/@types"], "types": ["node"],
                       "paths": { "@/*": ["$1/src/*"] } },
  "include": ["$1/src", "$1/tests"] }
EOF
}

# tsc exits 0 with no errors, and 1 or 2 with errors. Each other status (for
# example 134 for out of memory) means that tsc did not finish.
check_tsc_status() {
  local name=$1 status=$2 output=$3
  if [ "$status" -gt 2 ]; then
    tail -5 "$output" >&2
    die "the $name tsc run did not finish (exit $status)"
  fi
  if [ "$status" -ne 0 ] && ! grep -q 'error TS' "$output"; then
    tail -5 "$output" >&2
    die "the $name tsc run failed with no diagnostic (exit $status)"
  fi
}

# deno check exits 0 with no errors, and 1 with errors. Each run prints a
# "Check" line for each root. Without one, deno did not start the check.
check_deno_status() {
  local name=$1 status=$2 output=$3
  if [ "$status" -gt 1 ] || ! grep -q 'Check' "$output"; then
    tail -5 "$output" >&2
    die "the $name deno check did not run (exit $status)"
  fi
}

case "$mode" in
  entries)
    [ $# -gt 0 ] || die "usage: lint-slice-gates.sh entries <slice paths...>"
    (cd "$start" && node "$root/dev-tools/check-lint-suppressions.mjs" --left "$@")
    ;;

  tsc)
    [ $# -eq 1 ] || die "usage: lint-slice-gates.sh tsc <base>"
    sha=$(commit_of "$1") || exit 2
    cache=$(cache_dir) || exit 2
    base_root=$(base_tree "$cache" "$sha") || exit 2
    # The base copy uses the head's node_modules. Thus the base messages can
    # hold head paths. The diff gets both roots for the base run.
    [ -e "$base_root/node_modules" ] || ln -s "$root/node_modules" "$base_root/node_modules"
    # One tsc run needs about 2.5 GB of heap.
    export NODE_OPTIONS="--max-old-space-size=4096 ${NODE_OPTIONS:-}"
    tsc="$root/node_modules/.bin/tsc"
    [ -x "$tsc" ] || die "no $tsc. Run npm ci."

    # The base output depends only on the base commit, the checkout, the lock
    # file and this script. Thus the script keeps it and runs tsc on the base
    # one time.
    key="$sha-$checkout-$(git -C "$root" hash-object package-lock.json)-$(git -C "$root" hash-object dev-tools/lint-slice-gates.sh)"
    run=$(run_dir "$cache") || exit 2
    base_out="$cache/tsc-base-$key.txt"
    if [ ! -s "$base_out" ]; then
      write_tsconfig "$base_root" "$run/tsconfig.base.json"
      (cd "$base_root" && "$tsc" -p "$run/tsconfig.base.json" --noEmit > "$run/tsc-base.txt" 2>&1)
      check_tsc_status base $? "$run/tsc-base.txt"
      # A rename in one folder is atomic. A second run writes the same content.
      cp "$run/tsc-base.txt" "$base_out.$$" && mv -f "$base_out.$$" "$base_out"
    fi

    head_out="$run/tsc-head.txt"
    build_info="$cache/head-$checkout.tsbuildinfo"
    write_tsconfig "$root" "$run/tsconfig.head.json"
    # tsc prints paths relative to the current folder. Thus each run starts in its own root.
    (cd "$root" && "$tsc" -p "$run/tsconfig.head.json" --noEmit --incremental --tsBuildInfoFile "$build_info" > "$head_out" 2>&1)
    check_tsc_status head $? "$head_out"

    echo "outputs: $base_out $head_out"
    node "$root/dev-tools/type-diagnostics-diff.mjs" "$base_out" "$head_out" \
      --base-root "$base_root" --base-root "$root" --head-root "$root"
    ;;

  deno)
    [ $# -ge 1 ] || die "usage: lint-slice-gates.sh deno <base> [_shared files...]"
    sha=$(commit_of "$1") || exit 2
    shift
    # deno check reports a missing root as a normal TS2307 diagnostic, on the
    # base and on the head. Then the gate does not see that file.
    for file in "$@"; do
      [ -f "$root/supabase/functions/$file" ] || die "not a file under supabase/functions: $file"
    done
    if [ -z "${DENO:-}" ]; then
      if command -v deno > /dev/null; then DENO=deno; else DENO="npx --yes deno@2.9.6"; fi
    fi
    cache=$(cache_dir) || exit 2
    export DENO_DIR=${DENO_DIR:-$cache/deno}
    base_root=$(base_tree "$cache" "$sha") || exit 2
    run=$(run_dir "$cache") || exit 2
    base_out="$run/deno-base.txt"
    head_out="$run/deno-head.txt"
    # $DENO has no quotes, so that "npx --yes deno@2.9.6" splits into words.
    # deno check writes its diagnostics to stderr. The base run fills the
    # cache. The head run uses --cached-only. Thus it uses the same remote
    # versions (for example supabase-js@2), and it cannot fetch a new module.
    (cd "$base_root/supabase/functions" && $DENO check --no-lock ./*/index.ts "$@" > "$base_out" 2>&1)
    check_deno_status base $? "$base_out"
    (cd "$root/supabase/functions" && $DENO check --no-lock --cached-only ./*/index.ts "$@" > "$head_out" 2>&1)
    check_deno_status head $? "$head_out"

    echo "outputs: $base_out $head_out"
    node "$root/dev-tools/type-diagnostics-diff.mjs" "$base_out" "$head_out" \
      --base-root "$base_root/supabase/functions" --head-root "$root/supabase/functions"
    ;;

  *)
    die "usage: lint-slice-gates.sh <entries|tsc|deno> ..."
    ;;
esac
