#!/bin/sh
# Fast, change-aware gate for the iteration loop.
#
# Always runs the Pi extension check (typecheck plus the affected tests).
# Runs the static gate (tests/check.sh) only when a changed path is outside
# the Pi-extension domain: shell scripts, docs, configuration, or anything
# else the static gate or docs check inspects. The rule is deliberately
# conservative: an unknown path runs the gate instead of skipping it.
#
# Full gate (what CI runs): mise run check-full
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

changed=$(
	{
		git diff --name-only HEAD
		git ls-files --others --exclude-standard
	} | sort -u
)

static_gate=0
if [ -n "$changed" ]; then
	# Word splitting of $changed is intentional: paths contain no spaces.
	# shellcheck disable=SC2086
	for file in $changed; do
		case "$file" in
		pi/extensions/* | .pi/extensions/* | tests/*.test.ts) ;;
		*)
			static_gate=1
			break
			;;
		esac
	done
fi

if [ "$static_gate" -eq 1 ]; then
	sh tests/check.sh
else
	printf 'check-fast: no shell, docs, or configuration inputs changed; skipping the static gate\n'
fi

sh tests/extension-check.sh
