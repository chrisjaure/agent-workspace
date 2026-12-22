#!/bin/sh
# Run the workspace's static and behavioral checks.
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
cd "$repo_root"

if ! command -v shellcheck >/dev/null 2>&1; then
    printf 'check: shellcheck not found; install it or run through mise\n' >&2
    exit 127
fi

# bin/bench-commands/agents is a node entry (extensionless JS importing a
# TS lib); it is covered by tests/agent-launcher.test.ts via
# tests/extension-check.sh instead of shellcheck.
shellcheck \
    .githooks/pre-commit \
    .githooks/prepare-commit-msg \
    agent-workspace \
    scripts/pi-session-provenance \
    scripts/update-pi.sh \
    scripts/update-extensions.sh \
    bin/bench \
    bin/bench-commands/diff \
    bin/bench-commands/doctor \
    bin/bench-commands/edit \
    bin/workspace-agent \
    bin/workspace-open \
    bin/lib/*.sh \
    tests/*.sh \
    zellij/scripts/pick-cwd.sh

sh tests/portability.sh
sh tests/commit-provenance.sh
sh tests/precommit-hook.sh

sh tests/docs-check.sh

# The TS extension tests (including agent launcher lifecycle) run through
# tests/extension-check.sh; they need the root node_modules, like the existing
# session-search tests.
