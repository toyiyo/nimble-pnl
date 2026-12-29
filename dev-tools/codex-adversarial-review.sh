#!/usr/bin/env bash
# Run Codex adversarial review on the current branch diff.
# Usage: codex-adversarial-review.sh [base-branch]
#
# Invoked by /dev workflow Phase 7a in parallel with four Claude
# code-review sub-agents. Brings a non-Claude model (via Codex CLI)
# into the review fan-out to defeat "Claude grading its own homework".
#
# Exits 0 with `::skip::` if the codex CLI is missing or its binary is
# unreachable — adversarial review is best-effort. The four Claude
# reviewers still run. Exits 1 if `codex exec` fails or gives no output.
#
# Output: dev-tools/codex-review-output.md (raw Codex stdout). The file exists
# only after a review with output. All other cases print `no review`.

set -euo pipefail

BASE="${1:-main}"

REPO_ROOT=$(git rev-parse --show-toplevel)
cd "$REPO_ROOT"

# The output file exists only after a review with output. A missing file means
# "no review", never "no findings". Remove the old file before each exit path.
OUTPUT="dev-tools/codex-review-output.md"
rm -f "$OUTPUT"

if ! command -v codex >/dev/null 2>&1; then
  echo "::skip:: codex CLI not on PATH — install with: brew install --cask codex && codex login"
  echo "no review"
  exit 0
fi

# Some Homebrew installs leave a dangling symlink at /opt/homebrew/bin/codex.
# Treat that as "missing" too rather than letting the script die mid-pipe.
if ! codex --version >/dev/null 2>&1; then
  echo "::skip:: codex CLI present on PATH but not executable — try: brew reinstall --cask codex"
  echo "no review"
  exit 0
fi

DIFF=$(git diff "origin/${BASE}...HEAD" 2>/dev/null || git diff "${BASE}...HEAD")

# Find the matching design doc for today, if any.
DESIGN_DOC=$(find docs/superpowers/specs -maxdepth 2 -name "$(date +%Y-%m-%d)-*-design.md" -print -quit 2>/dev/null || true)
DESIGN_CONTEXT=""
if [ -n "${DESIGN_DOC:-}" ] && [ -f "$DESIGN_DOC" ]; then
  DESIGN_CONTEXT=$(cat "$DESIGN_DOC")
fi

PROMPT=$(cat <<EOF
You are reviewing code written by Claude Sonnet, deployed into a
multi-tenant restaurant-management React/Supabase app. Find ONE concrete
bug, security issue, or correctness flaw a self-reviewing Claude would
miss.

Be specific: cite file:line and the failure mode. If you genuinely cannot
find a concrete issue, say "No adversarial finding." — do not invent
findings.

Output format (one per finding):
  ::finding:: severity=<critical|major|minor> file=<path> line=<n>
  <one-paragraph description of the bug and the trigger>

Design context:
${DESIGN_CONTEXT:-(none provided)}

---
Diff:
${DIFF}
EOF
)

TMP_OUTPUT=$(mktemp)
trap 'rm -f "$TMP_OUTPUT"' EXIT

if ! codex exec "$PROMPT" > "$TMP_OUTPUT"; then
  echo "no review: codex exec failed"
  exit 1
fi
if ! grep -q '[^[:space:]]' "$TMP_OUTPUT"; then
  echo "no review: codex gave no output"
  exit 1
fi

mkdir -p dev-tools
mv "$TMP_OUTPUT" "$OUTPUT"
echo "Codex adversarial review written to $OUTPUT"
