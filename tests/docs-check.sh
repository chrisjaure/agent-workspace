#!/bin/sh
# Docs hygiene checks that prose alone cannot enforce:
# - ADR form: every docs/adr/NNNN-*.md carries Status/Date and the
#   Context/Decision/Alternatives/Consequences headings. There is no
#   ADR index to keep in sync: the directory listing indexes in-tree
#   files (unlike the research index, whose entries are deleted).
# - Research links: no living doc links to archived research files
#   (they survive only as history-blob links in docs/research/README.md),
#   and every active research file is linked from the research index.
# - Documentation drift: hand-maintained lists (README bench table,
#   pi/README.md packages, guides index) match their primary sources.
#   Each check compares the doc claim with the source itself, not just
#   the source's behavior.
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

tmp_help_desc=$(mktemp)
tmp_readme_desc=$(mktemp)
tmp_pkg_settings=$(mktemp)
tmp_pkg_readme=$(mktemp)
trap 'rm -f "$tmp_help_desc" "$tmp_readme_desc" "$tmp_pkg_settings" "$tmp_pkg_readme"' EXIT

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
archived='agent-primitive-poc\.md|replace-advisor-exploration\.md|subagent-attachments-spec\.md|peer-agents-a2a\.md'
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

if bench_help=$(env WORKSPACE_PROVIDER=path ./bin/bench --help); then
    help_names=$(printf '%s\n' "$bench_help" |
        awk '/^Available commands:/ { f=1; next } f && NF { print $1 }')
    readme_names=$(sed -n 's/^| `bench \([a-z][a-z-]*\).*/\1/p' README.md)
    # shellcheck disable=SC2013 # command names are one token per line
    for name in $help_names; do
        case $name in
            -*) continue ;;
            *) ;;
        esac
        if ! printf '%s\n' "$readme_names" | grep -qx "$name"; then
            note_failure "README command table is missing bench command: $name"
        fi
    done
    # shellcheck disable=SC2013 # command names are one token per line
    for name in $readme_names; do
        if ! printf '%s\n' "$help_names" | grep -qx "$name"; then
            note_failure "README command table lists a command bench --help lacks: $name"
        fi
    done
    # Descriptions must match --help verbatim, not just names: a stale
    # paraphrase would otherwise drift silently (see P1 in the audit).
    printf '%s\n' "$bench_help" | awk '/^Available commands:/ { f=1; next } f && NF { desc=$0; sub(/^[ ]*[^ ]+[ ]+/, "", desc); print $1 "\t" desc }' >"$tmp_help_desc"
    # shellcheck disable=SC2016 # \t is sed's tab escape, not a shell expansion
    sed -n 's/^| `bench \([a-z][a-z-]*\)[^`]*` | \(.*\) |$/\1\t\2/p' README.md >"$tmp_readme_desc"
    while IFS="$(printf '\t')" read -r name desc; do
        [ -n "$name" ] || continue
        case $name in -*) continue ;; esac
        want=$(printf '%s\n' "$desc")
        got=$(awk -F '\t' -v n="$name" '$1==n {print substr($0, index($0, "\t")+1)}' "$tmp_readme_desc")
        if [ "$got" != "$want" ]; then
            note_failure "README command table description for bench $name differs from bench --help: README '$got' vs help '$want'"
        fi
    done <"$tmp_help_desc"
else
    note_failure "bench --help failed for the documentation drift check"
fi

# Extension versions live only in pi/settings.json; the README lists
# package names, so compare names (strip the @x.y.z pin, keeping any @scope/).
packages=$(awk '/"packages"[[:space:]]*:/ { f=1; next } f && /^[[:space:]]*\]/ { f=0 } f' pi/settings.json |
    sed -n 's/.*"npm:\([^"]*\)".*/\1/p' | sed 's/@[0-9][0-9.]*$//')
# shellcheck disable=SC2013 # package names are one token per line
for pkg in $packages; do
    if ! grep -qF "$pkg" pi/README.md; then
        note_failure "pi/README.md does not list the settings.json package: $pkg"
    fi
done
printf '%s\n' "$packages" | sort >"$tmp_pkg_settings"
sed -n 's/.*\[\([^]]*\)\](https:\/\/pi\.dev\/packages\/[^)]*).*/\1/p' pi/README.md | sort >"$tmp_pkg_readme"
if ! cmp -s "$tmp_pkg_settings" "$tmp_pkg_readme"; then
    note_failure "pi/README.md package list differs from settings.json packages (stale or missing package): settings=$(tr '\n' ' ' <"$tmp_pkg_settings") readme=$(tr '\n' ' ' <"$tmp_pkg_readme")"
fi

for guide in docs/guides/*.md; do
    base=$(basename "$guide")
    [ "$base" = "README.md" ] && continue
    if ! grep -qF "./$base" docs/guides/README.md; then
        note_failure "guides index does not link: $base"
    fi
done
# shellcheck disable=SC2013 # linked filenames are one token per line
for link in $(sed -n 's/.*](\.\/\([A-Za-z0-9._-]*\.md\)).*/\1/p' docs/guides/README.md); do
    if [ ! -f "docs/guides/$link" ]; then
        note_failure "guides index links a missing file: $link"
    fi
done

if [ "$failures" -gt 0 ]; then
    printf 'docs-check: %s failure(s)\n' "$failures" >&2
    exit 1
fi
printf 'docs-check: ok\n'
