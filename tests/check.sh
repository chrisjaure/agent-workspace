#!/bin/sh
# Run the workspace's static and behavioral checks.
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

if ! command -v shellcheck >/dev/null 2>&1; then
    printf 'check: shellcheck not found; install it or run through mise\n' >&2
    exit 127
fi

shellcheck \
    agent-workspace \
    bin/bench \
    bin/bench-commands/* \
    bin/workspace-agent \
    bin/workspace-open \
    bin/lib/*.sh \
    tests/*.sh \
    zellij/scripts/pick-cwd.sh

sh tests/portability.sh
