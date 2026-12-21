#!/bin/sh
# Shared changed-path discovery for the check scripts.
#
# Sourced, not executed. Callers must cd to the repository root first.
#
# Usage: . tests/changed-paths.sh; changed=$(changed_paths)

# Changed paths relative to HEAD, including untracked files, one per line.
changed_paths() {
	{
		git diff --name-only HEAD
		git ls-files --others --exclude-standard
	} | sort -u
}
