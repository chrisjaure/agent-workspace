#!/bin/sh
# Standalone, change-aware checks for pi extensions.
#
# Deliberately not wired into tests/check.sh: this runs only when pi
# extension inputs changed relative to HEAD (including untracked files).
#
#   no relevant changes            -> print a skip message, exit 0
#   pi/package.json, pi/package-lock.json, pi/tsconfig.json, pi/oxlint.config.ts, mise.toml
#                                    -> full: version-sync check, tsc, oxlint (extensions + tests), all tests/*.test.ts
#   pi/extensions/<name>.ts or pi/extensions/<name>/...
#                                    -> tsc + oxlint + tests/<name>.test.ts (if it exists)
#   .pi/extensions/<name>.ts         -> tsc + tests/<name>.test.ts (project-local)
#   tests/<name>.test.ts             -> tsc + that test file
#
# Naming convention: extension <name> is tested by tests/<name>.test.ts.
# Requires pi/node_modules (run: npm --prefix pi install) when triggered.
# Usage: sh tests/extension-check.sh
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

changed=$(
	{
		git diff --name-only HEAD
		git ls-files --others --exclude-standard
	} | sort -u
)

full=0
names=""

add_name() {
	case " $names " in
	*" $1 "*) ;;
	*) names="$names $1" ;;
	esac
}

full=0
names=""
for file in $changed; do
	case "$file" in
	pi/package.json | pi/package-lock.json | pi/tsconfig.json | pi/oxlint.config.ts | mise.toml)
		full=1
		;;
	.pi/extensions/*.ts)
		rest=${file#.pi/extensions/}
		add_name "${rest%.ts}"
		;;
	pi/extensions/*)
		rest=${file#pi/extensions/}
		case "$rest" in
		subagents/launcher.ts | subagents/definition.ts | subagents/registry.ts) add_name agent-launcher ;;
		subagents/agent-tools.ts) add_name agent-tools ;;
		subagents/agent-receiver.ts) add_name agent-receiver ;;
		*/*) add_name "${rest%%/*}" ;;
		*.ts) add_name "${rest%.ts}" ;;
		esac
		;;
	tests/*.test.ts)
		rest=${file#tests/}
		case "$rest" in
		*/*) ;;
		*) add_name "${rest%.test.ts}" ;;
		esac
		;;
	esac
done

if [ "$full" -eq 0 ] && [ -z "$names" ]; then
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

test_files=""
if [ "$full" -eq 1 ]; then
	for t in tests/*.test.ts; do
		[ -e "$t" ] || continue
		test_files="$test_files $t"
	done
else
	for name in $names; do
		if [ -f "tests/$name.test.ts" ]; then
			test_files="$test_files tests/$name.test.ts"
		else
			printf 'extension-check: no test file for extension %s (tests/%s.test.ts)\n' "$name" "$name" >&2
		fi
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
