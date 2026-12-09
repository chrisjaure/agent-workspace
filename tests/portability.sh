#!/bin/sh
# Regression tests for workspace root discovery and provider activation.
set -eu

# The launcher exports these into panes; tests establish their own values.
unset WORKSPACE_MISE_ACTIVE WORKSPACE_PROVIDER WORKSPACE_SURFACE BENCH_PAGER

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
lib=$repo_root/bin/lib/workspace-env.sh
# shellcheck source=../bin/lib/workspace-env.sh
. "$lib"
# shellcheck source=../bin/lib/bench-meta.sh
. "$repo_root/bin/lib/bench-meta.sh"

tmp=$(mktemp -d)
trap 'find "$tmp" -depth -delete 2>/dev/null || true' EXIT

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

ok() {
    printf 'ok: %s\n' "$*"
}

mise_log=$tmp/mise.log
zellij_log=$tmp/zellij.log

mkdir -p "$tmp/bin"
cat >"$tmp/bin/mise" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$MISE_LOG"
dir=
while [ "$#" -gt 0 ]; do
    case $1 in
        --cd)
            dir=$2
            shift 2
            ;;
        --)
            shift
            break
            ;;
        *) shift ;;
    esac
done
[ -n "${dir-}" ] || exit 1
cd "$dir" || exit 1
exec "$@"
STUB
cat >"$tmp/bin/zellij" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$ZELLIJ_LOG"
STUB
cat >"$tmp/bin/probe" <<'STUB'
#!/bin/sh
printf 'pwd=%s\n' "$PWD"
for arg in "$@"; do
    printf 'arg=<%s>\n' "$arg"
done
exit "${PROBE_STATUS:-0}"
STUB
chmod +x "$tmp/bin/mise" "$tmp/bin/zellij" "$tmp/bin/probe"

# Root discovery: nested script, and a path containing spaces through a
# directory symlink.
root=$(workspace_root_from "$repo_root/bin/bench") || fail "root discovery from bin/bench"
[ "$root" = "$repo_root" ] || fail "root from bin/bench: $root"

root=$(workspace_root_from "$repo_root/bin/bench-commands/edit") ||
    fail "root discovery from nested command"
[ "$root" = "$repo_root" ] || fail "root from nested command: $root"

mkdir -p "$tmp/dir with space"
ln -s "$repo_root" "$tmp/dir with space/workspace"
root=$(workspace_root_from "$tmp/dir with space/workspace/bin/bench") ||
    fail "root discovery through a path with spaces and a directory symlink"
[ "$root" = "$repo_root" ] || fail "root through symlink: $root"

if workspace_root_from "$tmp" >/dev/null 2>&1; then
    fail "root discovery succeeded outside a workspace"
fi
ok "root discovery"

# shellcheck disable=SC2016
count=$(
    env PATH=/usr/bin:/bin sh -c '
        . "$1"
        workspace_export_env "$2"
        workspace_export_env "$2"
        printf "%s\n" "$PATH"
    ' sh "$lib" "$repo_root" | tr ':' '\n' | grep -c -F -x "$repo_root/bin" || true
)
[ "$count" -eq 1 ] || fail "workspace bin appears $count times in PATH"
ok "workspace PATH entry is not duplicated"

# Provider validation.
if (
    WORKSPACE_PROVIDER=bogus
    workspace_validate_provider
) 2>/dev/null; then
    fail "invalid provider was accepted"
else
    status=$?
fi
[ "$status" -eq 2 ] || fail "invalid provider status: $status"
ok "provider validation"

# WORKSPACE_PROVIDER=path never invokes mise.
: >"$mise_log"
(
    cd /tmp || exit 1
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=path MISE_LOG="$mise_log" \
        "$repo_root/bin/bench" --help >/dev/null
) || fail "bench failed with WORKSPACE_PROVIDER=path"
[ ! -s "$mise_log" ] || fail "path provider invoked mise: $(cat "$mise_log")"
ok "path provider"

# WORKSPACE_PROVIDER=mise activates once, anchored at the workspace root,
# while preserving the caller's directory, arguments, and exit status.
: >"$mise_log"
out=$(
    cd /tmp || exit 1
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE
    # shellcheck disable=SC2016
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=mise MISE_LOG="$mise_log" \
        sh -c '. "$1"; workspace_activate "$2" "$3" "a b" "c*d"' \
        sh "$lib" "$repo_root" "$tmp/bin/probe"
) || fail "mise activation failed"
expected=$(printf 'pwd=/tmp\narg=<a b>\narg=<c*d>')
[ "$out" = "$expected" ] || fail "activation context: $out"
[ "$(wc -l <"$mise_log")" -eq 1 ] || fail "expected one mise activation: $(cat "$mise_log")"
grep -F -q -- "--cd $repo_root" "$mise_log" || fail "activation not anchored: $(cat "$mise_log")"
ok "mise activation preserves the caller context"

# The activation guard records the activated PATH and does not loop.
: >"$mise_log"
out=$(
    cd /tmp || exit 1
    unset AGENT_WORKSPACE_DIR
    # shellcheck disable=SC2016
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=mise \
        WORKSPACE_MISE_ACTIVE="$repo_root:$tmp/bin:$PATH" \
        MISE_LOG="$mise_log" \
        sh -c '. "$1"; workspace_activate "$2" "$3"; printf "continued\n"' \
        sh "$lib" "$repo_root" "$tmp/bin/probe"
)
[ "$out" = continued ] || fail "guarded activation output: $out"
[ ! -s "$mise_log" ] || fail "guard re-entered mise"
ok "activation guard"

# A stale or coarse guard (for example the old root-only value) must not
# suppress activation after a shell changes PATH.
: >"$mise_log"
out=$(
    cd /tmp || exit 1
    unset AGENT_WORKSPACE_DIR
    # shellcheck disable=SC2016
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=mise WORKSPACE_MISE_ACTIVE="$repo_root" \
        MISE_LOG="$mise_log" \
        sh -c '. "$1"; workspace_activate "$2" "$3"' \
        sh "$lib" "$repo_root" "$tmp/bin/probe"
)
[ "$out" = 'pwd=/tmp' ] || fail "stale guard output: $out"
[ "$(wc -l <"$mise_log")" -eq 1 ] || fail "stale guard suppressed activation"
ok "stale guard re-activates"

# A missing mise is a strict failure with a path-provider hint.
if out=$(
    # shellcheck disable=SC2016
    env PATH=/usr/bin:/bin WORKSPACE_PROVIDER=mise \
        sh -c '. "$1"; workspace_activate "$2" "$3"' \
        sh "$lib" "$repo_root" "$tmp/bin/probe" 2>&1
); then
    fail "activation succeeded without mise"
else
    status=$?
fi
[ "$status" -eq 127 ] || fail "missing mise status: $status"
case $out in
    *WORKSPACE_PROVIDER=path*) ;;
    *) fail "missing path-provider hint: $out" ;;
esac
ok "missing mise is explicit"

# A failing command's status is not masked by activation.
if out=$(
    cd /tmp || exit 1
    # shellcheck disable=SC2016
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=mise PROBE_STATUS=7 MISE_LOG="$mise_log" \
        sh -c '. "$1"; workspace_activate "$2" "$3"' \
        sh "$lib" "$repo_root" "$tmp/bin/probe"
); then
    fail "probe failure was masked"
else
    status=$?
fi
[ "$status" -eq 7 ] || fail "probe status: $status"
[ "$out" = 'pwd=/tmp' ] || fail "unexpected probe output: $out"
ok "exit status propagation"

# Launcher: path provider starts the layout without mise.
: >"$mise_log"
: >"$zellij_log"
(
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE ZELLIJ ZELLIJ_SESSION_NAME ZELLIJ_PANE_ID
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=path MISE_LOG="$mise_log" \
        ZELLIJ_LOG="$zellij_log" \
        "$repo_root/agent-workspace"
) || fail "launcher failed with WORKSPACE_PROVIDER=path"
grep -q -- '--layout Agent' "$zellij_log" || fail "launcher did not start the layout"
[ ! -s "$mise_log" ] || fail "launcher path provider invoked mise"
ok "launcher path provider"

# Launcher: mise provider activates once before starting the layout.
: >"$mise_log"
: >"$zellij_log"
(
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE ZELLIJ ZELLIJ_SESSION_NAME ZELLIJ_PANE_ID
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=mise MISE_LOG="$mise_log" \
        ZELLIJ_LOG="$zellij_log" \
        "$repo_root/agent-workspace"
) || fail "launcher failed with WORKSPACE_PROVIDER=mise"
[ "$(wc -l <"$mise_log")" -eq 1 ] || fail "launcher mise activations: $(cat "$mise_log")"
grep -F -q -- "--cd $repo_root" "$mise_log" || fail "launcher activation not anchored"
grep -q -- '--layout Agent' "$zellij_log" || fail "launcher did not start the layout"
ok "launcher mise provider"

# Launcher: a missing required command is named.
mkdir -p "$tmp/mise-only"
cp "$tmp/bin/mise" "$tmp/mise-only/mise"
if out=$(
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE ZELLIJ ZELLIJ_SESSION_NAME ZELLIJ_PANE_ID
    env PATH="$tmp/mise-only:/usr/bin:/bin" WORKSPACE_PROVIDER=mise MISE_LOG="$mise_log" \
        "$repo_root/agent-workspace" 2>&1
); then
    fail "launcher succeeded without zellij"
else
    status=$?
fi
[ "$status" -eq 127 ] || fail "missing zellij status: $status"
case $out in
    *'required command not found: zellij'*) ;;
    *) fail "missing zellij message: $out" ;;
esac
ok "missing required command is named"

# Metadata contract: header only, union, optional, invalid tokens.
fixture=$tmp/fixture-command
{
    printf '%s\n' '#!/bin/sh'
    printf '%s\n' '# bench-description: Fixture.'
    printf '%s\n' "# bench-requires: git bad\$tool git"
    printf '%s\n' '# bench-requires-optional: delta'
    printf '%s\n' '# bench-requires: rg'
    printf '%s\n' '    # bench-requires: indented-tool'
    printf '%s\n' 'set -eu'
    printf '%s\n' '# bench-requires: not-in-header'
} >"$fixture"
required=$(bench_meta_tools "$fixture" bench-requires)
[ "$required" = "$(printf 'git\nrg\nindented-tool')" ] || fail "required metadata: $required"
optional=$(bench_meta_tools "$fixture" bench-requires-optional)
[ "$optional" = delta ] || fail "optional metadata: $optional"
invalid=$(bench_meta_invalid "$fixture" bench-requires)
[ "$invalid" = "bad\$tool" ] || fail "invalid metadata: $invalid"
ok "metadata parsing"

# The dispatcher refuses a command whose required tool is missing.
if out=$(
    env PATH=/usr/bin:/bin WORKSPACE_PROVIDER=path "$repo_root/bin/bench" diff 2>&1
); then
    fail "bench dispatched a command with a missing required tool"
else
    status=$?
fi
[ "$status" -eq 127 ] || fail "required refusal status: $status"
case $out in
    *'diff requires zellij'*) ;;
    *) fail "required refusal message: $out" ;;
esac
ok "required tool refusal"

# Scoped doctor fails only for that command's missing required tools.
if out=$(
    env PATH=/usr/bin:/bin WORKSPACE_PROVIDER=path "$repo_root/bin/bench" doctor diff 2>&1
); then
    fail "scoped doctor succeeded with a missing required tool"
else
    status=$?
fi
[ "$status" -eq 127 ] || fail "scoped doctor status: $status"
printf '%s\n' "$out" | grep -q 'required.*zellij.*MISSING' || fail "scoped doctor output: $out"
ok "scoped doctor reports missing required tools"

# Optional tools degrade but do not affect the scoped status.
out=$(
    env PATH="$tmp/bin:/usr/bin:/bin" WORKSPACE_PROVIDER=path \
        "$repo_root/bin/bench" doctor diff
) || fail "scoped doctor failed with only optional tools missing"
printf '%s\n' "$out" | grep -q 'optional.*delta.*missing' || fail "optional reporting: $out"
ok "scoped doctor reports optional tools"

# Unscoped doctor reports without failing for unused commands.
env PATH="$tmp/bin:/usr/bin:/bin" WORKSPACE_PROVIDER=path \
    "$repo_root/bin/bench" doctor >/dev/null || fail "unscoped doctor should report only"
ok "unscoped doctor reports only"

# Unknown scoped command is a usage error.
if out=$(
    env PATH="$tmp/bin:/usr/bin:/bin" WORKSPACE_PROVIDER=path \
        "$repo_root/bin/bench" doctor nope 2>&1
); then
    fail "unknown scoped command succeeded"
else
    status=$?
fi
[ "$status" -eq 2 ] || fail "unknown scoped status: $status"
ok "unknown scoped command"

# Doctor still runs when the provider environment is broken.
out=$(
    env PATH=/usr/bin:/bin WORKSPACE_PROVIDER=mise "$repo_root/bin/bench" doctor
) || fail "doctor should run when mise is unavailable"
case $out in
    *mise*MISSING*) ;;
    *) fail "provider bypass output: $out" ;;
esac
ok "doctor runs without mise"

# Doctor must survive a mise that exists but fails, and help needs no provider.
mkdir -p "$tmp/broken-mise"
cat >"$tmp/broken-mise/mise" <<'STUB'
#!/bin/sh
printf 'broken mise invoked\n' >&2
exit 42
STUB
chmod +x "$tmp/broken-mise/mise"
out=$(
    env PATH="$tmp/broken-mise:/usr/bin:/bin" WORKSPACE_PROVIDER=mise \
        "$repo_root/bin/bench" doctor
) || fail "doctor failed when mise fails"
case $out in
    *'broken mise invoked'*) fail "doctor invoked mise" ;;
    *'provider   mise'*) ;;
    *) fail "broken mise doctor output: $out" ;;
esac
ok "doctor survives a failing mise"

out=$(
    env PATH=/usr/bin:/bin WORKSPACE_PROVIDER=mise "$repo_root/bin/bench" --help
) || fail "help should run without mise"
case $out in
    *'Available commands'*) ;;
    *) fail "help output: $out" ;;
esac
ok "help runs without mise"

# Surface: pane lifetime is explicit and argv is passed after --.
: >"$zellij_log"
(
    unset WORKSPACE_SURFACE
    env PATH="$tmp/bin:/usr/bin:/bin" ZELLIJ=fake ZELLIJ_LOG="$zellij_log" \
        "$repo_root/bin/workspace-open" -- printf 'hello\n'
)
grep -q -- 'action new-pane' "$zellij_log" || fail "surface did not call zellij"
grep -q -- '--floating' "$zellij_log" || fail "surface is not floating"
if grep -q -- '--close-on-exit' "$zellij_log"; then
    fail "default surface should keep the pane open"
fi
grep -q -- '-- printf hello' "$zellij_log" || fail "surface argv: $(cat "$zellij_log")"

: >"$zellij_log"
(
    env PATH="$tmp/bin:/usr/bin:/bin" ZELLIJ=fake ZELLIJ_LOG="$zellij_log" \
        "$repo_root/bin/workspace-open" --close-on-exit -- true
)
grep -q -- '--close-on-exit' "$zellij_log" || fail "close-on-exit was not forwarded"
ok "surface pane policy"

# Surface availability errors are explicit.
if out=$(
    unset ZELLIJ
    env PATH="$tmp/bin:/usr/bin:/bin" "$repo_root/bin/workspace-open" -- true 2>&1
); then
    fail "surface succeeded outside Zellij"
else
    status=$?
fi
[ "$status" -eq 1 ] || fail "outside Zellij status: $status"
case $out in
    *'not inside a Zellij session'*) ;;
    *) fail "outside Zellij message: $out" ;;
esac

if out=$(
    env PATH="$tmp/bin:/usr/bin:/bin" ZELLIJ=fake WORKSPACE_SURFACE=inline \
        "$repo_root/bin/workspace-open" -- true 2>&1
); then
    fail "unsupported surface was accepted"
else
    status=$?
fi
[ "$status" -eq 2 ] || fail "unsupported surface status: $status"
case $out in
    *'unsupported WORKSPACE_SURFACE'*) ;;
    *) fail "unsupported surface message: $out" ;;
esac
ok "surface availability"

# Edit goes through the surface primitive.
: >"$zellij_log"
env PATH="$tmp/bin:/usr/bin:/bin" WORKSPACE_PROVIDER=path ZELLIJ=fake \
    ZELLIJ_LOG="$zellij_log" "$repo_root/bin/bench" edit somefile
grep -q -- '--close-on-exit' "$zellij_log" || fail "edit did not request close-on-exit"
grep -q -- '--_bench-internal open somefile' "$zellij_log" ||
    fail "edit did not use workspace-open: $(cat "$zellij_log")"
ok "edit uses the surface primitive"

# Diff rendering: no inherited pager, defined empty and unborn states, and
# preserved Git status.
project=$tmp/project
mkdir -p "$project"
git -C "$project" init -q
git -C "$project" config user.email t@t
git -C "$project" config user.name t
printf 'one\n' >"$project/file.txt"
git -C "$project" add file.txt
git -C "$project" commit -qm init
printf 'two\n' >>"$project/file.txt"
git -C "$project" config pager.diff false

out=$(
    cd "$project" || exit 1
    env BENCH_PAGER=cat "$repo_root/bin/bench-commands/diff" --_bench-internal
) || fail "diff rendering failed"
case $out in
    *'+two'*) ;;
    *) fail "diff output: $out" ;;
esac
ok "diff ignores the repository pager"

if out=$(
    cd "$project" || exit 1
    env BENCH_PAGER=false "$repo_root/bin/bench-commands/diff" --_bench-internal 2>&1
); then
    fail "failing BENCH_PAGER was masked"
else
    status=$?
fi
[ "$status" -eq 1 ] || fail "failing BENCH_PAGER status: $status"
ok "failing custom pager is reported"

git -C "$project" add -A
git -C "$project" commit -qm change
out=$(
    cd "$project" || exit 1
    env BENCH_PAGER=cat "$repo_root/bin/bench-commands/diff" --_bench-internal
) || fail "empty diff failed"
[ "$out" = 'No changes.' ] || fail "empty diff output: $out"
ok "empty diff is defined"

unborn=$tmp/unborn
mkdir -p "$unborn"
git -C "$unborn" init -q
printf 'x\n' >"$unborn/new.txt"
git -C "$unborn" add new.txt
out=$(
    cd "$unborn" || exit 1
    env BENCH_PAGER=cat "$repo_root/bin/bench-commands/diff" --_bench-internal
) || fail "unborn HEAD failed"
case $out in
    *'+x'*) ;;
    *) fail "unborn HEAD output: $out" ;;
esac
ok "unborn HEAD is defined"

mkdir -p "$tmp/failbin"
cat >"$tmp/failbin/git" <<'STUB'
#!/bin/sh
case $* in
    'rev-parse --verify -q HEAD') exit 0 ;;
    '--no-pager diff HEAD') exit 7 ;;
    *) exit 0 ;;
esac
STUB
chmod +x "$tmp/failbin/git"
if out=$(
    cd "$project" || exit 1
    env PATH="$tmp/failbin:$PATH" BENCH_PAGER=cat \
        "$repo_root/bin/bench-commands/diff" --_bench-internal 2>&1
); then
    fail "Git failure was masked"
else
    status=$?
fi
[ "$status" -eq 7 ] || fail "Git failure status: $status"
case $out in
    *'No changes.'*) fail "Git failure was reported as no changes" ;;
esac
ok "diff preserves Git status"

# --delta-tui needs Delta even though Delta is optional for the default view.
if out=$(
    cd "$project" || exit 1
    env PATH="$tmp/bin:/usr/bin:/bin" \
        "$repo_root/bin/bench-commands/diff" --_bench-internal --delta-tui 2>&1
); then
    fail "delta TUI ran without delta"
else
    status=$?
fi
[ "$status" -eq 127 ] || fail "delta TUI status: $status"
case $out in
    *'requires delta'*) ;;
    *) fail "delta TUI message: $out" ;;
esac
ok "delta TUI requirement"

# Preflight runs before the pane opens, so errors are not lost to
# --close-on-exit.
mkdir -p "$tmp/delta-bin"
printf '#!/bin/sh\nexit 0\n' >"$tmp/delta-bin/delta"
chmod +x "$tmp/delta-bin/delta"
: >"$zellij_log"
if out=$(
    cd "$unborn" || exit 1
    env PATH="$tmp/delta-bin:$tmp/bin:/usr/bin:/bin" WORKSPACE_PROVIDER=path \
        ZELLIJ=fake ZELLIJ_LOG="$zellij_log" \
        "$repo_root/bin/bench" diff --delta-tui 2>&1
); then
    fail "delta TUI succeeded on unborn HEAD"
else
    status=$?
fi
[ "$status" -eq 128 ] || fail "unborn TUI status: $status"
case $out in
    *'requires a commit'*) ;;
    *) fail "unborn TUI message: $out" ;;
esac
[ ! -s "$zellij_log" ] || fail "pane opened before TUI preflight"
ok "delta TUI preflight keeps errors visible"

# PTY: the less fallback must not quit on a one-screen diff. rc 124 means it
# stayed open until the timeout, which is the visible-pane contract.
printf 'three\n' >>"$project/file.txt"
if command -v script >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
    PATH="$tmp/bin:/usr/bin:/bin" SHELL=/bin/sh timeout 2 script -qec \
        "cd '$project' && '$repo_root/bin/bench-commands/diff' --_bench-internal" \
        /dev/null >/dev/null 2>&1 || rc=$?
    rc=${rc:-0}
    [ "$rc" -eq 124 ] || fail "one-screen diff did not stay open (rc=$rc)"
    ok "short diff stays visible in the less fallback"
fi

# Real mise smoke test: control flow with a stub is not evidence that mise
# discovers this workspace's configuration.
out=$(
    cd /tmp || exit 1
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE
    env WORKSPACE_PROVIDER=mise "$repo_root/bin/bench" --help
) || fail "real mise activation failed"
case $out in
    *'Available commands'*) ;;
    *) fail "unexpected bench output with real mise: $out" ;;
esac
ok "real mise smoke test"

printf 'all portability tests passed\n'
