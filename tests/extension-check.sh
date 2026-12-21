#!/bin/sh
# Standalone, change-aware checks for pi extensions.
#
# Deliberately not wired into tests/check.sh: this runs only when
# Pi extension inputs changed relative to HEAD (including untracked files).
#
#   no relevant changes -> print a skip message, exit 0
#   otherwise           -> pi/scripts/affected.mjs decides from the import graph:
#                          FULL for configuration inputs, unresolved imports, or
#                          TypeScript no test reaches; else the affected tests
#
# Triggered runs typecheck (tsc) and lint (oxlint) before the tests. The
# selector is conservative: unknown inputs escalate to a full run rather
# than silently skipping. --all forces full mode regardless of changes.
#
# Requires pi/node_modules (run: npm --prefix pi install) when triggered.
# Usage: sh tests/extension-check.sh [--all]
set -eu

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
	if [ ! -x pi/node_modules/.bin/tsc ]; then
		printf 'extension-check: pi/node_modules not found; run: npm --prefix pi install\n' >&2
		exit 1
	fi
	# Word splitting of $changed is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	selection=$(node pi/scripts/affected.mjs $changed)
	case "$selection" in
	FULL) full=1 ;;
	*) test_files=$selection ;;
	esac
fi

if [ "$full" -eq 0 ] && [ -z "$test_files" ]; then
	printf 'extension-check: no pi extension inputs changed; skipping\n'
	exit 0
fi

if [ ! -x pi/node_modules/.bin/tsc ]; then
	printf 'extension-check: pi/node_modules not found; run: npm --prefix pi install\n' >&2
	exit 1
fi

if [ "$full" -eq 1 ]; then
	mise_pi=$(sed -n 's/^pi = "\([^"]*\)"/\1/p' mise.toml | head -n 1)
	pkg_pi=$(node -p "require('./pi/package.json').devDependencies['@earendil-works/pi-coding-agent']")
	if [ "$mise_pi" != "$pkg_pi" ]; then
		printf 'extension-check: pi version drift: mise.toml pins %s, pi/package.json pins %s\n' "$mise_pi" "$pkg_pi" >&2
		exit 1
	fi
	printf 'extension-check: full mode (version sync ok: %s)\n' "$mise_pi"
fi

printf 'extension-check: typechecking pi/extensions\n'
pi/node_modules/.bin/tsc --noEmit -p pi/tsconfig.json

printf 'extension-check: linting pi/extensions\n'
(cd pi && ./node_modules/.bin/oxlint extensions)

printf 'extension-check: linting tests\n'
(cd pi && ./node_modules/.bin/oxlint "$repo_root/tests")

if [ "$full" -eq 1 ]; then
	for t in tests/*.test.ts; do
		[ -e "$t" ] || continue
		test_files="$test_files $t"
	done
fi

if [ -z "$test_files" ]; then
	printf 'extension-check: no tests to run\n'
	exit 0
fi

printf 'extension-check: running:%s\n' "$test_files"
# Word splitting of $test_files is intentional: paths contain no spaces.
# --test-timeout bounds a hung test (stuck pane spawn, server that never
# settles) so the loop fails instead of hanging; 120s is far above the
# slowest test (~5s).
# shellcheck disable=SC2086
node --test --test-timeout=120000 $test_files
