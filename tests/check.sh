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

# Agent launcher harness: fake surface/pi/mise on PATH, no real terminal or
# model. The TS extension tests run through tests/extension-check.sh (they
# need pi/node_modules, like the existing session-search tests).
sh tests/agent-launch.sh
