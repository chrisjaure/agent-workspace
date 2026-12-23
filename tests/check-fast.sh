#!/bin/sh
# Fast, change-aware gate for the iteration loop.
#
# Always runs the Pi extension check (typecheck plus the affected tests,
# selected from the import graph by tests/extension-check.sh).
#
# The static gate is selected per component from the changed paths, so
# only checks a change can affect run: markdown runs the docs check;
# a shell script runs shellcheck on that file plus the behavioral suite
# covering it (portability for the launcher/bench/lib scripts, the hook
# suites for .githooks/ and their subjects); pi/settings.json and the
# bench command files also feed the docs drift checks. The mapping is
# deliberately conservative: gate machinery (tests/check*.sh,
# changed-paths), shellcheck configuration (.shellcheckrc, mise.toml),
# configuration, and any unknown path run the full static gate
# (tests/check.sh) instead of risking a skipped check.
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

want_shellcheck=0
want_portability=0
want_commit=0
want_precommit=0
want_docs=0
all_static=0
shellcheck_files=''
# Lint the changed file itself, never a deleted path.
add_shellcheck() {
	if [ -e "$file" ]; then
		want_shellcheck=1
		# shellcheck disable=SC2086 # $file is one path, no spaces by construction
		shellcheck_files="$shellcheck_files $file"
	fi
}
if [ -n "$changed" ]; then
	# Word splitting of $changed is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	for file in $changed; do
		case "$file" in
		*.md) want_docs=1 ;;
		pi/settings.json) want_docs=1 ;;
		.githooks/pre-commit | tests/precommit-hook.sh)
			add_shellcheck
			want_precommit=1
			;;
		.githooks/prepare-commit-msg | tests/commit-provenance.sh)
			add_shellcheck
			want_commit=1
			;;
		scripts/pi-session-provenance)
			add_shellcheck
			want_commit=1
			;;
		tests/portability.sh)
			add_shellcheck
			want_portability=1
			;;
		tests/docs-check.sh)
			add_shellcheck
			want_docs=1
			;;
		tests/*.sh) all_static=1 ;;
		.shellcheckrc | mise.toml) all_static=1 ;;
		agent-workspace)
			add_shellcheck
			want_portability=1
			;;
		bin/bench)
			add_shellcheck
			want_portability=1
			want_docs=1
			;;
		bin/bench-commands/agents)
			want_portability=1
			want_docs=1
			;;
		bin/bench-commands/*)
			add_shellcheck
			want_portability=1
			want_docs=1
			;;
		bin/lib/bench-meta.sh)
			add_shellcheck
			want_portability=1
			want_docs=1
			;;
		bin/lib/*)
			add_shellcheck
			want_portability=1
			;;
		bin/workspace-agent | bin/workspace-open)
			add_shellcheck
			want_portability=1
			;;
		pi/extensions/* | .pi/extensions/* | tests/*.test.ts | *.ts) ;;
		*.sh) add_shellcheck ;;
		*) all_static=1 ;;
		esac
	done
fi

if [ "$all_static" -eq 1 ]; then
	sh tests/check.sh
else
	components=''
	if [ "$want_shellcheck" -eq 1 ]; then components="$components shellcheck"; fi
	if [ "$want_portability" -eq 1 ]; then components="$components portability"; fi
	if [ "$want_commit" -eq 1 ]; then components="$components commit-provenance"; fi
	if [ "$want_precommit" -eq 1 ]; then components="$components precommit-hook"; fi
	if [ "$want_docs" -eq 1 ]; then components="$components docs-check"; fi
	if [ -n "$components" ]; then
		printf 'check-fast: running affected static components:%s\n' "$components"
		# Word splitting of $components is intentional: fixed component names.
		# shellcheck disable=SC2086
		CHECK_SHELLCHECK_FILES="$shellcheck_files" sh tests/check.sh $components
	else
		printf 'check-fast: no static inputs changed; skipping the static gate\n'
	fi
fi

sh tests/extension-check.sh
