#!/bin/sh
# Quiet wrapper for the check commands: one line on success, a failure
# excerpt and the full log path on failure. Full output is always captured;
# the log is removed on success and kept on failure for follow-up.
#
# Usage: sh tests/check-report.sh <command> [args...]
set -eu

log=$(mktemp "${TMPDIR:-/tmp}/check-XXXXXX.log")
trap 'rm -f "$log"' EXIT HUP INT TERM

start=$(date +%s)
if "$@" >"$log" 2>&1; then
	status=0
else
	status=$?
fi
elapsed=$(($(date +%s) - start))

if [ "$status" -eq 0 ]; then
	printf 'check ok: %s (%ss)\n' "$*" "$elapsed"
	grep '^comment-check:' "$log" || true
	exit 0
fi

# Keep the log: the excerpt is deliberately short, the rest is in the file.
trap - EXIT HUP INT TERM
printf 'check FAILED: %s (%ss)\n' "$*" "$elapsed"
printf 'full log: %s\n' "$log"

# Node test failures and shellcheck findings, with a few lines of context.
excerpt=$(awk '/✖|^FAIL:|^comment-check:|^[^ ]+:[0-9]+:[0-9]+: /{show = 6} show > 0 {print; show--}' "$log" | head -n 80)
if [ -n "$excerpt" ]; then
	printf '%s\n' "$excerpt"
else
	tail -n 40 "$log"
fi
exit "$status"
