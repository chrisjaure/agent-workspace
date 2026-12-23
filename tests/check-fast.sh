#!/bin/sh
# Fast, change-aware gate for the iteration loop.
#
# Always runs the Pi extension check (typecheck plus the affected tests).
# Markdown changes run only the docs check (tests/docs-check.sh): it is
# the sole static component a .md edit can affect, so shellcheck and the
# shell behavioral suites stay out of the markdown iteration loop. Any
# other changed path outside the Pi-extension domain (shell scripts,
# configuration, or anything unknown) runs the full static gate
# (tests/check.sh). The rule is deliberately conservative: an unknown
# path runs the gate instead of skipping it.
#
# --full runs every gate regardless of changes (what CI runs). The static
# gate and the extension check are independent, so full mode runs them
# concurrently and replays their grouped logs afterwards (static first);
# all output still lands in one stream for tests/check-report.sh. The
# fast path stays serial: it usually skips the static gate entirely.
#
# Usage: sh tests/check-fast.sh [--full]
set -eu

mode=fast
case "${1-}" in
--full) mode=full ;;
"") ;;
*)
	printf 'usage: %s [--full]\n' "$0" >&2
	exit 2
	;;
esac

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

if [ "$mode" = full ]; then
	workdir=$(mktemp -d "${TMPDIR:-/tmp}/check-fast-XXXXXX")
	trap 'rm -rf "$workdir"' EXIT INT TERM
	sh tests/check.sh >"$workdir/static.log" 2>&1 &
	static_pid=$!
	sh tests/extension-check.sh --all >"$workdir/extension.log" 2>&1 &
	extension_pid=$!
	static_rc=0
	wait "$static_pid" || static_rc=$?
	extension_rc=0
	wait "$extension_pid" || extension_rc=$?
	cat "$workdir/static.log"
	cat "$workdir/extension.log"
	if [ "$static_rc" -ne 0 ]; then
		exit "$static_rc"
	fi
	exit "$extension_rc"
fi

. "$repo_root/tests/changed-paths.sh"
changed=$(changed_paths)

static_gate=0
docs_gate=0
if [ -n "$changed" ]; then
	# Word splitting of $changed is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	for file in $changed; do
		case "$file" in
		*.md) docs_gate=1 ;;
		pi/extensions/* | .pi/extensions/* | tests/*.test.ts) ;;
		*) static_gate=1 ;;
		esac
	done
fi

if [ "$static_gate" -eq 1 ]; then
	sh tests/check.sh
elif [ "$docs_gate" -eq 1 ]; then
	printf 'check-fast: only markdown inputs changed; running the docs check\n'
	sh tests/docs-check.sh
else
	printf 'check-fast: no shell, docs, or configuration inputs changed; skipping the static gate\n'
fi

sh tests/extension-check.sh
