#!/bin/sh
# Hermetic checks for commit session provenance: the .githooks
# prepare-commit-msg stamp and the scripts/pi-session-provenance roll-up.
set -eu

# Env config (GIT_CONFIG_*) outranks the local config set below, so a
# surrounding pi session's injected core.hooksPath would point this
# test repo at the wrong hooks. Strip it, mirroring clearGitConfigEnv()
# in tests/session-provenance.test.ts. The one case below that exercises
# env config sets it inline for that single command.
for _k in $(env | sed -n 's/^\(GIT_CONFIG_[A-Za-z0-9_]*\)=.*/\1/p'); do
	unset "$_k"
done

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q
git config user.email test@example.invalid
git config user.name "Provenance Test"
# Hooks live in the test repo itself: the hooks self-scope to the repo
# owning .githooks/, so pointing hooksPath across repos would no-op.
cp -R "$repo_root/.githooks" .githooks
git config core.hooksPath "$tmp/.githooks"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

# Stamped when PI_SESSION_ID is present.
echo one >file.txt
git add file.txt
PI_SESSION_ID=11111111-1111-1111-1111-111111111111 git commit -q -m "first"
git log -1 --format=%B | grep -q '^Pi-Session: 11111111-1111-1111-1111-111111111111$' \
    || fail "commit missing Pi-Session trailer"

# Amend keeps the original trailer; no duplicate, no restamp.
echo two >>file.txt
git add file.txt
PI_SESSION_ID=22222222-2222-2222-2222-222222222222 git commit -q --amend --no-edit
count=$(git log -1 --format=%B | grep -c '^Pi-Session:')
[ "$count" = "1" ] || fail "amended commit has $count Pi-Session trailers, want 1"
git log -1 --format=%B | grep -q '^Pi-Session: 11111111' \
    || fail "amend restamped to the new session id"

# Unstamped without the env var (commits outside pi).
echo three >>file.txt
git add file.txt
env -u PI_SESSION_ID git commit -q -m "second"
git log -1 --format=%B | grep -q '^Pi-Session:' \
    && fail "commit outside pi got a Pi-Session trailer"

# Roll-up lists unique stamped session ids over the range.
echo four >>file.txt
git add file.txt
PI_SESSION_ID=33333333-3333-3333-3333-333333333333 git commit -q -m "third"
out=$("$repo_root/scripts/pi-session-provenance" HEAD)
case "$out" in
*11111111-1111-1111-1111-111111111111*) ;;
*) fail "roll-up missing first session id: $out" ;;
esac
case "$out" in
*22222222*) fail "roll-up contains amended-away session id: $out" ;;
esac
case "$out" in
*"33333333-3333-3333-3333-333333333333"*) ;;
*) fail "roll-up missing third session id: $out" ;;
esac

# Env-injected config activates the hooks with no persistent setting:
# GIT_CONFIG_* outranks local file config for that process only.
git config --unset core.hooksPath
echo five >>file.txt
git add file.txt
PI_SESSION_ID=44444444-4444-4444-4444-444444444444 \
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0="$tmp/.githooks" \
    git commit -q -m "env activated"
git log -1 --format=%B | grep -q '^Pi-Session: 44444444-4444-4444-4444-444444444444$' \
    || fail "env-config commit missing Pi-Session trailer"
[ -z "$(git config --get core.hooksPath || true)" ] \
    || fail "env activation leaked into persistent git config"

# Self-scope: in a foreign repo whose hooksPath happens to point at
# the workspace .githooks/, the hooks no-op (no stamp imposed).
foreign=$(mktemp -d "$tmp/foreign.XXXXXX")
git init -q "$foreign"
(
    cd "$foreign"
    git config user.email test@example.invalid
    git config user.name "Foreign Test"
    git config core.hooksPath "$repo_root/.githooks"
    echo foreign >file.txt
    git add file.txt
    PI_SESSION_ID=66666666-6666-6666-6666-666666666666 git commit -q -m "foreign"
    if git log -1 --format=%B | grep -q '^Pi-Session:'; then
        fail "foreign repo commit got a Pi-Session trailer from workspace hooks"
    fi
)

printf 'ok: commit provenance\n'
