#!/bin/sh
# Hermetic checks for commit session provenance: the .githooks
# prepare-commit-msg stamp and the bin/pi-session-provenance roll-up.
set -eu

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q
git config user.email test@example.invalid
git config user.name "Provenance Test"
git config core.hooksPath "$repo_root/.githooks"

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
out=$("$repo_root/bin/pi-session-provenance" HEAD)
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

printf 'ok: commit provenance\n'
