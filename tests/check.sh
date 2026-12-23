#!/bin/sh
# Run the workspace's static and behavioral checks.
#
# The five components are independent, so they run concurrently and their
# logs are replayed in a fixed order afterwards. Every component runs even
# when another fails, so one invocation reports all failures. The TS
# extension tests run through tests/extension-check.sh instead.
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

if ! command -v shellcheck >/dev/null 2>&1; then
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
# Word splitting of $shellcheck_cmd is intentional (optional nice prefix).
# shellcheck disable=SC2086
( rc=0; $shellcheck_cmd \
    .githooks/pre-commit \
    .githooks/prepare-commit-msg \
    agent-workspace \
    scripts/pi-session-provenance \
    scripts/update-pi.sh \
    scripts/update-extensions.sh \
    bin/bench \
    bin/bench-commands/diff \
    bin/bench-commands/doctor \
    bin/bench-commands/edit \
    bin/workspace-agent \
    bin/workspace-open \
    bin/lib/*.sh \
    tests/*.sh \
    zellij/scripts/pick-cwd.sh \
    >"$workdir/shellcheck.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/shellcheck.rc" ) &
shellcheck_pid=$!
( rc=0; sh tests/portability.sh >"$workdir/portability.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/portability.rc" ) &
portability_pid=$!
( rc=0; sh tests/commit-provenance.sh >"$workdir/commit-provenance.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/commit-provenance.rc" ) &
commit_pid=$!
( rc=0; sh tests/precommit-hook.sh >"$workdir/precommit-hook.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/precommit-hook.rc" ) &
precommit_pid=$!
( rc=0; sh tests/docs-check.sh >"$workdir/docs-check.log" 2>&1 || rc=$?; printf '%s' "$rc" >"$workdir/docs-check.rc" ) &
docs_pid=$!

status=0
for name in shellcheck portability commit-provenance precommit-hook docs-check; do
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
