#!/bin/sh
# Docs hygiene checks that prose alone cannot enforce:
# - ADR form: every docs/adr/NNNN-*.md carries Status/Date and the
#   Context/Decision/Alternatives/Consequences headings. There is no
#   ADR index to keep in sync: the directory listing indexes in-tree
#   files (unlike the research index, whose entries are deleted).
# - Research links: no living doc links to archived research files
#   (they survive only as history-blob links in docs/research/README.md),
#   and every active research file is linked from the research index.
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

failures=0
note_failure() {
    printf 'docs-check: %s\n' "$1" >&2
    failures=$((failures + 1))
}

if [ ! -d docs/adr ]; then
    note_failure "docs/adr directory missing"
else
    for adr in docs/adr/[0-9][0-9][0-9][0-9]-*.md; do
        [ -e "$adr" ] || continue
        base=$(basename "$adr")
        for required in "Status:" "Date:" "Provenance:" "## Context" "## Decision" "## Alternatives considered" "## Consequences"; do
            if ! grep -qF "$required" "$adr"; then
                note_failure "$base is missing required line: $required"
            fi
        done
        if ! grep -qE '^Provenance: (not recorded|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})( [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*$' "$adr"; then
            note_failure "$base has a malformed Provenance line (session ids or 'not recorded')"
        fi
    done
fi

# Archived research files must not be linked from living docs. The
# research index itself links them as historical blobs, and ADRs may
# cite them as provenance, so both are exempt.
archived='agent-primitive-poc\.md|replace-advisor-exploration\.md|subagent-attachments-spec\.md'
stale=$(grep -rnE "$archived" \
    CONTRIBUTING.md TODO.md docs/architecture.md docs/glossary.md \
    docs/guides docs/personas.md docs/philosophy.md docs/malleability-slope.md \
    AGENTS.md pi/AGENTS.md agents 2>/dev/null || true)
if [ -n "$stale" ]; then
    note_failure "living docs link archived research files (link the research index or an ADR instead): $stale"
fi

# Every active (not archived) research file must be reachable from the
# research index, so the index stays a complete landing page.
for research in docs/research/*.md; do
    [ -e "$research" ] || continue
    base=$(basename "$research")
    [ "$base" = "README.md" ] && continue
    if ! grep -q "$base" docs/research/README.md; then
        note_failure "$base is not linked from docs/research/README.md"
    fi
done

if [ "$failures" -gt 0 ]; then
    printf 'docs-check: %s failure(s)\n' "$failures" >&2
    exit 1
fi
printf 'docs-check: ok\n'
