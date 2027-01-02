#!/bin/sh
# Standalone, change-aware checks for pi extensions.
#
# Deliberately not wired into tests/check.sh: this runs only when
# Pi extension inputs changed relative to HEAD (including untracked files).
#
#   no relevant changes -> print a skip message, exit 0
#   otherwise           -> scripts/affected.ts decides from the import graph:
#                          FULL for configuration inputs, unresolved imports, or
#                          TypeScript no test reaches; else the affected tests
#
# The two typechecks run in parallel; in fast mode they gate the tests,
# in full mode they run concurrently with them (the full gate wants
# every signal regardless). Lint and the comment-ratio report likewise
# overlap the tests, deprioritised with nice so they cannot starve the
# test workers. Test jobs
# run in a pool of up to one worker per online CPU (flock-claimed, so a
# freed worker takes the next job; without flock they run serially).
#
# agent-tools.test.ts needs splitting to overlap its long pole: Node
# runs tests serially within a file, --test-concurrency only widens file
# parallelism, and --test-shard splits files, not tests. The runner
# therefore splits that file by --test-name-pattern into the first
# describe alone and the rest, both jobs driven by one shared pattern
# variable so the pair stays complementary. The shard counts are summed
# and checked against the file's source-level test count, and the first
# shard must be non-empty, so a pattern that stops matching fails here
# instead of silently dropping tests or collapsing the split. (Node
# counts the file itself as one pseudo-test with suites 0 when a name
# pattern matches nothing, so that case is subtracted back out.)
#
# Formatting is enforced by the pre-commit hook, not here. The selector
# is conservative: unknown inputs escalate to a full run rather than
# silently skipping. --all forces full mode regardless of changes.
#
# Requires node_modules (run: npm install) when triggered.
# Usage: sh tests/extension-check.sh [--all]
set -eu

# Strip launcher-owned AGENT_* (AGENT_DEPTH, AGENT_LOCAL_PORT, ...): a
# harness session leaks them into `mise run check`, where they would
# activate receiver/depth-cap behavior in tests that set their own.
# Every child here is tooling or a test, so none needs the leaked set.
# Word splitting is intentional: env names contain no spaces or globs.
# shellcheck disable=SC2086
for agent_var in $(env | sed -n 's/^\(AGENT_[A-Za-z0-9_]*\)=.*/\1/p'); do
	unset "$agent_var"
done
unset agent_var

force_full=0
case "${1-}" in
--all) force_full=1 ;;
"") ;;
*)
	printf 'usage: %s [--all]\n' "$0" >&2
	exit 2
	;;
esac

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

. "$repo_root/tests/changed-paths.sh"
changed=$(changed_paths)

full=0
test_files=""
if [ "$force_full" -eq 1 ]; then
	full=1
elif [ -n "$changed" ]; then
	if [ ! -x node_modules/.bin/tsrs ]; then
		printf 'extension-check: node_modules not found; run: npm install\n' >&2
		exit 1
	fi
	# Word splitting of $changed is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	selection=$(node scripts/affected.ts $changed)
	case "$selection" in
	FULL) full=1 ;;
	*) test_files=$selection ;;
	esac
fi

if [ "$full" -eq 0 ] && [ -z "$test_files" ]; then
	printf 'extension-check: no pi extension inputs changed; skipping\n'
	exit 0
fi

if [ ! -x node_modules/.bin/tsrs ]; then
	printf 'extension-check: node_modules not found; run: npm install\n' >&2
	exit 1
fi

if [ "$full" -eq 1 ]; then
	mise_pi=$(sed -n 's/^pi = "\([^"]*\)"/\1/p' mise.toml | head -n 1)
	pkg_pi=$(node -p "require('./package.json').devDependencies['@earendil-works/pi-coding-agent']")
	if [ "$mise_pi" != "$pkg_pi" ]; then
		printf 'extension-check: pi version drift: mise.toml pins %s, package.json pins %s\n' "$mise_pi" "$pkg_pi" >&2
		exit 1
	fi
	changelog_pi=$(node -p "require('./pi/settings.json').lastChangelogVersion || ''")
	if [ "$mise_pi" != "$changelog_pi" ]; then
		printf 'extension-check: pi version drift: mise.toml pins %s, pi/settings.json lastChangelogVersion is %s\n' "$mise_pi" "$changelog_pi" >&2
		exit 1
	fi
	pkg_typebox=$(node -p "require('./package.json').dependencies.typebox")
	pi_typebox=$(node -p "require('./node_modules/@earendil-works/pi-coding-agent/package.json').dependencies.typebox")
	if [ "$pkg_typebox" != "$pi_typebox" ]; then
		printf 'extension-check: typebox drift: package.json pins %s, pi-coding-agent depends on %s\n' "$pkg_typebox" "$pi_typebox" >&2
		exit 1
	fi
	printf 'extension-check: full mode (version sync ok: pi %s, typebox %s)\n' "$mise_pi" "$pkg_typebox"
fi

workdir=$(mktemp -d "${TMPDIR:-/tmp}/extension-check-XXXXXX")
trap 'rm -rf "$workdir"' EXIT INT TERM

# Background CPU jobs (typecheck, lint) run niced so they cannot
# starve the test workers, which are the long pole.
run_nice() {
	if command -v nice >/dev/null 2>&1; then
		nice -n 10 "$@"
	else
		"$@"
	fi
}

# The two typecheck projects are independent; run them concurrently.
printf 'extension-check: typechecking root project and tests\n'
run_nice node_modules/.bin/tsrs --noEmit -p tsconfig.json >"$workdir/tsrs-root.log" 2>&1 &
root_pid=$!
run_nice node_modules/.bin/tsrs --noEmit -p tests/tsconfig.json >"$workdir/tsrs-tests.log" 2>&1 &
tests_pid=$!
root_rc=0
tests_rc=0
tsrs_done=0
if [ "$full" -eq 0 ]; then
	wait "$root_pid" || root_rc=$?
	wait "$tests_pid" || tests_rc=$?
	tsrs_done=1
	cat "$workdir/tsrs-root.log" "$workdir/tsrs-tests.log"
	if [ "$root_rc" -ne 0 ]; then
		exit "$root_rc"
	fi
	if [ "$tests_rc" -ne 0 ]; then
		exit "$tests_rc"
	fi
fi

# Lint and the comment report do not depend on the tests; overlap them.
printf 'extension-check: linting all TypeScript and reporting comment ratios (warnings only)\n'
run_nice ./node_modules/.bin/oxlint pi/extensions "$repo_root/tests" scripts .pi/extensions pi/skills .pi/skills oxlint.config.ts >"$workdir/oxlint.log" 2>&1 &
oxlint_pid=$!
run_nice node scripts/comment-check.ts >"$workdir/comment-check.log" 2>&1 &
comment_pid=$!

status=0

has_test_file() {
	# Word splitting of $test_files is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	for f in $test_files; do
		if [ "$f" = "$1" ]; then
			return 0
		fi
	done
	return 1
}

# Job file rows are tab-separated: label, kind (all|namepat|skippat),
# file, pattern (empty for kind=all). Longest jobs are listed first so
# the pool starts them immediately.
add_job() {
	printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >>"$workdir/jobs"
}

if [ "$full" -eq 1 ]; then
	for t in tests/*.test.ts pi/skills/*/tests/*.test.ts .pi/skills/*/tests/*.test.ts; do
		[ -e "$t" ] || continue
		test_files="$test_files $t"
	done
fi

if [ -z "$test_files" ]; then
	printf 'extension-check: no tests to run\n'
else
	agent_tools_first_pattern='talk_to_agent tool'
	: >"$workdir/jobs"
	if has_test_file tests/agent-tools.test.ts; then
		add_job agent-tools-rest skippat tests/agent-tools.test.ts "$agent_tools_first_pattern"
	fi
	if has_test_file tests/agent-launcher.test.ts; then
		add_job agent-launcher all tests/agent-launcher.test.ts ''
	fi
	if has_test_file tests/agent-receiver.test.ts; then
		add_job agent-receiver all tests/agent-receiver.test.ts ''
	fi
	if has_test_file tests/agent-tools.test.ts; then
		add_job agent-tools-first namepat tests/agent-tools.test.ts "$agent_tools_first_pattern"
	fi
	# Word splitting of $test_files is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	for f in $test_files; do
		case "$f" in
		tests/agent-tools.test.ts | tests/agent-launcher.test.ts | tests/agent-receiver.test.ts) ;;
		*) add_job "$f" all "$f" '' ;;
		esac
	done

	njobs=$(wc -l <"$workdir/jobs")
	njobs=$(printf '%s' "$njobs" | tr -d ' ')
	workers=$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf '4')
	case "$workers" in
	'' | *[!0-9]*) workers=4 ;;
	esac
	if [ "$workers" -gt "$njobs" ]; then
		workers=$njobs
	fi
	have_flock=1
	if ! command -v flock >/dev/null 2>&1; then
		have_flock=0
		workers=1
	fi
	printf '0' >"$workdir/next"
	printf 'extension-check: running %s test job(s) with %s worker(s)\n' "$njobs" "$workers"

	run_test_job() {
		job_idx=$1
		job_kind=$2
		job_file=$3
		job_pattern=$4
		job_rc=0
		# --test-timeout bounds a hung test (stuck pane spawn, server that
		# never settles) so the gate fails instead of hanging; 120s is far
		# above the slowest test (~5s).
		case "$job_kind" in
		namepat)
			node --test --test-timeout=120000 --test-name-pattern "$job_pattern" "$job_file" >"$workdir/job-$job_idx.log" 2>&1 || job_rc=$?
			;;
		skippat)
			node --test --test-timeout=120000 --test-skip-pattern "$job_pattern" "$job_file" >"$workdir/job-$job_idx.log" 2>&1 || job_rc=$?
			;;
		*)
			node --test --test-timeout=120000 "$job_file" >"$workdir/job-$job_idx.log" 2>&1 || job_rc=$?
			;;
		esac
		printf '%s' "$job_rc" >"$workdir/job-$job_idx.rc"
	}

	test_worker() {
		exec 9>"$workdir/claim.lock"
		while :; do
			if [ "$have_flock" -eq 1 ]; then
				flock 9
			fi
			idx=$(cat "$workdir/next")
			if [ "$idx" -lt "$njobs" ]; then
				printf '%s' $((idx + 1)) >"$workdir/next"
			fi
			if [ "$have_flock" -eq 1 ]; then
				flock -u 9
			fi
			[ "$idx" -lt "$njobs" ] || break
			line=$(sed -n "$((idx + 1))p" "$workdir/jobs")
			kind=$(printf '%s' "$line" | cut -f2)
			file=$(printf '%s' "$line" | cut -f3)
			pattern=$(printf '%s' "$line" | cut -f4)
			run_test_job "$idx" "$kind" "$file" "$pattern"
		done
	}

	worker_pids=""
	i=0
	while [ "$i" -lt "$workers" ]; do
		( test_worker ) &
		worker_pids="$worker_pids $!"
		i=$((i + 1))
	done
	worker_failed=0
	for pid in $worker_pids; do
		wait "$pid" || worker_failed=1
	done
	if [ "$worker_failed" -ne 0 ] && [ "$status" -eq 0 ]; then
		status=1
	fi
fi

if [ "$tsrs_done" -eq 0 ]; then
	wait "$root_pid" || root_rc=$?
	wait "$tests_pid" || tests_rc=$?
	cat "$workdir/tsrs-root.log" "$workdir/tsrs-tests.log"
	if [ "$root_rc" -ne 0 ] && [ "$status" -eq 0 ]; then
		status=$root_rc
	elif [ "$tests_rc" -ne 0 ] && [ "$status" -eq 0 ]; then
		status=$tests_rc
	fi
fi

oxlint_rc=0
wait "$oxlint_pid" || oxlint_rc=$?
comment_rc=0
wait "$comment_pid" || comment_rc=$?
cat "$workdir/oxlint.log" "$workdir/comment-check.log"
if [ "$oxlint_rc" -ne 0 ] && [ "$status" -eq 0 ]; then
	status=$oxlint_rc
elif [ "$comment_rc" -ne 0 ] && [ "$status" -eq 0 ]; then
	status=$comment_rc
fi

if [ -n "$test_files" ]; then
	tools_actual=0
	idx=0
	while IFS= read -r line; do
		label=$(printf '%s' "$line" | cut -f1)
		file=$(printf '%s' "$line" | cut -f3)
		printf 'extension-check: [%s] %s\n' "$label" "$file"
		cat "$workdir/job-$idx.log"
		job_rc=$(cat "$workdir/job-$idx.rc")
		case "$job_rc" in
		'' | *[!0-9]*) job_rc=1 ;;
		esac
		if [ "$job_rc" -ne 0 ] && [ "$status" -eq 0 ]; then
			status=$job_rc
		fi
		if [ "$file" = "tests/agent-tools.test.ts" ]; then
			count=$(sed -n 's/^ℹ tests \([0-9][0-9]*\).*/\1/p' "$workdir/job-$idx.log" | head -n 1)
			case "$count" in
			'' | *[!0-9]*) count=0 ;;
			esac
			suites=$(sed -n 's/^ℹ suites \([0-9][0-9]*\).*/\1/p' "$workdir/job-$idx.log" | head -n 1)
			if [ "$suites" = "0" ] && [ "$count" -gt 0 ]; then
				count=$((count - 1))
			fi
			if [ "$label" = "agent-tools-first" ] && [ "$count" -eq 0 ]; then
				printf 'extension-check: agent-tools-first shard matched no tests (name pattern out of date?)\n' >&2
				if [ "$status" -eq 0 ]; then
					status=1
				fi
			fi
			tools_actual=$((tools_actual + count))
		fi
		idx=$((idx + 1))
	done <"$workdir/jobs"

	if has_test_file tests/agent-tools.test.ts; then
		tools_expected=$(grep -cE '^[[:space:]]*(test|it)\(' tests/agent-tools.test.ts)
		if [ "$tools_actual" -ne "$tools_expected" ]; then
			printf 'extension-check: agent-tools shard test count %s != source test count %s (name patterns out of date?)\n' "$tools_actual" "$tools_expected" >&2
			if [ "$status" -eq 0 ]; then
				status=1
			fi
		fi
	fi
fi

exit "$status"
