#!/bin/sh
# Run the workspace's static and behavioral checks.
#
# The components are independent, so they run concurrently and their
# logs are replayed in a fixed order afterwards. Every selected component
# runs even when another fails, so one invocation reports all failures.
# The TS extension tests run through tests/extension-check.sh instead.
#
# Usage: sh tests/check.sh [component...]
# With no components all five run (what CI runs via check:full). Naming
# components runs only those (the fast gate's affected selection).
# CHECK_SHELLCHECK_FILES (space-separated, paths contain no spaces)
# scopes the shellcheck component to those files instead of the
# canonical list; unset means the canonical list, which is also the
# fallback when a gate/configuration input such as .shellcheckrc or
# mise.toml changed.
set -eu

components='shellcheck portability commit-provenance precommit-hook docs-check'
if [ "$#" -gt 0 ]; then
    components=''
    for component in "$@"; do
        case "$component" in
        shellcheck | portability | commit-provenance | precommit-hook | docs-check)
            case " $components " in
            *" $component "*) ;;
            *) components="$components $component" ;;
            esac
            ;;
        *)
            printf 'usage: %s [shellcheck|portability|commit-provenance|precommit-hook|docs-check...]\n' "$0" >&2
            exit 2
            ;;
        esac
    done
fi
want() {
    case " $components " in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
    esac
}

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

if want shellcheck && ! command -v shellcheck >/dev/null 2>&1; then
    printf 'check: shellcheck not found; install it or run through mise\n' >&2
    exit 127
fi

workdir=$(mktemp -d "${TMPDIR:-/tmp}/check-sh-XXXXXX")
trap 'rm -rf "$workdir"' EXIT INT TERM

# The shellcheck run is pure CPU; nice it so it cannot starve the test-shaped
# components (and, in full mode, the extension tests running beside it).
if command -v nice >/dev/null 2>&1; then
	shellcheck_cmd='nice -n 10 shellcheck'
else
	shellcheck_cmd='shellcheck'
fi

# bin/bench-commands/agents is a node entry (extensionless JS importing a
# TS lib); it is covered by tests/agent-launcher.test.ts via
# tests/extension-check.sh instead of shellcheck.
shellcheck_files=${CHECK_SHELLCHECK_FILES:-".githooks/pre-commit .githooks/prepare-commit-msg agent-workspace scripts/pi-session-provenance scripts/update-pi.sh scripts/update-extensions.sh bin/bench bin/bench-commands/diff bin/bench-commands/doctor bin/bench-commands/edit bin/workspace-agent bin/workspace-open bin/lib/*.sh tests/*.sh zellij/scripts/pick-cwd.sh"}

# Word splitting of $shellcheck_cmd and $shellcheck_files is intentional
# (optional nice prefix; caller-scoped file list).
# shellcheck disable=SC2086
if want shellcheck; then
( rc=0; $shellcheck_cmd $shellcheck_files >"$workdir/shellcheck.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/shellcheck.rc" ) &
shellcheck_pid=$!
fi
if want portability; then
( rc=0; sh tests/portability.sh >"$workdir/portability.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/portability.rc" ) &
portability_pid=$!
fi
if want commit-provenance; then
( rc=0; sh tests/commit-provenance.sh >"$workdir/commit-provenance.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/commit-provenance.rc" ) &
commit_pid=$!
fi
if want precommit-hook; then
( rc=0; sh tests/precommit-hook.sh >"$workdir/precommit-hook.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/precommit-hook.rc" ) &
precommit_pid=$!
fi
if want docs-check; then
( rc=0; sh tests/docs-check.sh >"$workdir/docs-check.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/docs-check.rc" ) &
docs_pid=$!
fi

status=0
for name in shellcheck portability commit-provenance precommit-hook docs-check; do
    want "$name" || continue
    case "$name" in
    shellcheck) pid=$shellcheck_pid ;;
    portability) pid=$portability_pid ;;
    commit-provenance) pid=$commit_pid ;;
    precommit-hook) pid=$precommit_pid ;;
    docs-check) pid=$docs_pid ;;
    esac
    # The subshell always exits 0 (it records the component's code in the
    # .rc file), so wait only reaps it; the recorded code decides status.
    wait "$pid" || true
    cat "$workdir/$name.log"
    rc=$(cat "$workdir/$name.rc")
    case "$rc" in
    '' | *[!0-9]*) rc=1 ;;
    esac
    if [ "$status" -eq 0 ] && [ "$rc" -ne 0 ]; then
        status=$rc
    fi
done
exit "$status"
