#!/bin/sh
# Regression tests for workspace root discovery and provider activation.
set -eu

# The launcher exports these into panes; tests establish their own values.
unset WORKSPACE_MISE_ACTIVE WORKSPACE_PROVIDER WORKSPACE_SURFACE WORKSPACE_AGENT_ARGS BENCH_PAGER GIT_PAGER LESS PAGER

# Isolate Git config: tests set the pager/user values they need locally, so
# they must not inherit the developer's global/system config (for example a
# `pager.diff = delta --tui` that is unavailable under a restricted PATH).
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_SYSTEM=/dev/null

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
printf 'WORKSPACE_AGENT_ARGS_BEGIN\n%s\nWORKSPACE_AGENT_ARGS_END\n' "${WORKSPACE_AGENT_ARGS-}" >>"$ZELLIJ_LOG"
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

: >"$zellij_log"
(
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE WORKSPACE_AGENT_ARGS ZELLIJ ZELLIJ_SESSION_NAME ZELLIJ_PANE_ID
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=path MISE_LOG="$mise_log" \
        ZELLIJ_LOG="$zellij_log" \
        "$repo_root/agent-workspace" -- --auto-approve --name "my session"
) || fail "launcher -- separator failed"
[ "$(head -n 1 "$zellij_log")" = '--layout Agent' ] || fail "agent args leaked to zellij: $(head -n 1 "$zellij_log")"
packed=$(sed -n '/WORKSPACE_AGENT_ARGS_BEGIN/,/WORKSPACE_AGENT_ARGS_END/p' "$zellij_log")
[ "$packed" = "$(printf 'WORKSPACE_AGENT_ARGS_BEGIN\n--auto-approve\n--name\nmy session\nWORKSPACE_AGENT_ARGS_END')" ] ||
    fail "agent args not packed as expected: $packed"
ok "launcher -- separator packs agent args"

: >"$zellij_log"
(
    unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE ZELLIJ ZELLIJ_SESSION_NAME ZELLIJ_PANE_ID
    env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=path MISE_LOG="$mise_log" ZELLIJ_LOG="$zellij_log" WORKSPACE_AGENT_ARGS='--ambient' \
        "$repo_root/agent-workspace"
) || fail "launcher ambient agent args failed"
packed=$(sed -n '/WORKSPACE_AGENT_ARGS_BEGIN/,/WORKSPACE_AGENT_ARGS_END/p' "$zellij_log")
[ "$packed" = "$(printf 'WORKSPACE_AGENT_ARGS_BEGIN\n\nWORKSPACE_AGENT_ARGS_END')" ] ||
    fail "ambient WORKSPACE_AGENT_ARGS leaked into the launch: $packed"
ok "launcher clears ambient agent args"

run_layout_case() {
    expected=$1
    shift
    : >"$zellij_log"
    (
        unset AGENT_WORKSPACE_DIR WORKSPACE_MISE_ACTIVE WORKSPACE_AGENT_ARGS ZELLIJ ZELLIJ_SESSION_NAME ZELLIJ_PANE_ID
        env PATH="$tmp/bin:$PATH" WORKSPACE_PROVIDER=path MISE_LOG="$mise_log" ZELLIJ_LOG="$zellij_log" \
            "$repo_root/agent-workspace" "$@"
    ) || fail "launcher layout case failed: $*"
    [ "$(head -n 1 "$zellij_log")" = "$expected" ] ||
        fail "layout case '$*': got '$(head -n 1 "$zellij_log")', want '$expected'"
}
run_layout_case '--layout Agent --session foo' --session foo
run_layout_case '-n Agent --session foo' -n Agent --session foo
run_layout_case '-nAgent --session foo' -nAgent --session foo
run_layout_case '--layout=Other --session foo' --layout=Other --session foo
ok "launcher default layout injection"

agent_args_value=$(printf -- '--auto-approve\n--name\nmy session')
out=$(env AGENT="$tmp/bin/probe" WORKSPACE_AGENT_ARGS="$agent_args_value" "$repo_root/bin/workspace-agent" "fix the bug")
[ "$(printf '%s\n' "$out" | tail -n 4)" = "$(printf 'arg=<fix the bug>\narg=<--auto-approve>\narg=<--name>\narg=<my session>')" ] ||
    fail "workspace-agent arg unpacking wrong: $out"
out=$(env -u WORKSPACE_AGENT_ARGS AGENT="$tmp/bin/probe" "$repo_root/bin/workspace-agent" "fix the bug")
case $out in
    *'my session'*) fail "workspace-agent applied args without the env var: $out" ;;
esac
ok "workspace-agent agent args"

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

# Node commands use // comments: same fields must parse there too.
fixture=$tmp/fixture-node-command
{
    printf '%s\n' '#!/usr/bin/env node'
    printf '%s\n' '// bench-description: Fixture.'
    printf '%s\n' '// bench-requires: node zellij'
    printf '%s\n' 'console.log(1);'
    printf '%s\n' '// bench-requires: not-in-header'
} >"$fixture"
required=$(bench_meta_tools "$fixture" bench-requires)
[ "$required" = "$(printf 'node\nzellij')" ] || fail "node required metadata: $required"
ok "node metadata parsing"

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
        "$repo_root/bin/bench" doctor edit
) || fail "scoped doctor failed with only optional tools missing"
printf '%s\n' "$out" | grep -q 'optional.*fzf.*missing' || fail "optional reporting: $out"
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
# Both comment prefixes must yield descriptions in help output: `#` for
# shell commands (diff) and `//` for the Node command (agents).
case $out in
    *'agents'*'List launched subagent instances'*) ;;
    *) fail "help missing agents description: $out" ;;
esac
case $out in
    *'diff'*'Review the working-tree diff'*) ;;
    *) fail "help missing diff description: $out" ;;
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
ok "diff renders with BENCH_PAGER"

# An explicitly configured Git pager is honored, with Git's LESS default.
cat >"$tmp/bin/marker-pager" <<'STUB'
#!/bin/sh
printf 'less=%s\n' "${LESS-<unset>}" >"$PAGER_LOG"
cat >/dev/null
STUB
chmod +x "$tmp/bin/marker-pager"
git -C "$project" config pager.diff "$tmp/bin/marker-pager"
if command -v script >/dev/null 2>&1; then
    : >"$tmp/pager.log"
    env -u LESS PAGER_LOG="$tmp/pager.log" script -qec \
        "cd '$project' && '$repo_root/bin/bench-commands/diff' --_bench-internal" \
        /dev/null >/dev/null 2>&1
    [ -f "$tmp/pager.log" ] || fail "configured Git pager was not used"
    grep -qx 'less=FRX' "$tmp/pager.log" ||
        fail "Git pager LESS: $(cat "$tmp/pager.log")"
    ok "configured Git pager is used"
fi
git -C "$project" config --unset pager.diff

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
    'diff --quiet HEAD') exit 7 ;;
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

# PTY: Git's less pager may exit on a one-screen diff, but LESS=FRX leaves the
# content visible and workspace-open keeps the pane.
printf 'three\n' >>"$project/file.txt"
if command -v script >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
    out=$(timeout 5 script -qec \
        "cd '$project' && PATH='$tmp/bin:/usr/bin:/bin' '$repo_root/bin/bench-commands/diff' --_bench-internal" \
        /dev/null 2>&1) || true
    case $out in
        *'three'*) ;;
        *) fail "short diff was not left visible: $out" ;;
    esac
    ok "short diff stays visible after the pager exits"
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

# Documentation drift: hand-maintained lists must match their primary
# sources. Each check compares the doc claim with the source itself, not
# just the source's behavior.
bench_help=$(env WORKSPACE_PROVIDER=path "$repo_root/bin/bench" --help) ||
    fail "bench --help failed for the documentation drift check"
help_names=$(printf '%s\n' "$bench_help" |
    awk '/^Available commands:/ { f=1; next } f && NF { print $1 }')
readme_names=$(sed -n 's/^| `bench \([a-z][a-z-]*\).*/\1/p' "$repo_root/README.md")
for name in $help_names; do
    case $name in
        -*) continue ;;
        *) ;;
    esac
    if ! printf '%s\n' "$readme_names" | grep -qx "$name"; then
        fail "README command table is missing bench command: $name"
    fi
done
for name in $readme_names; do
    if ! printf '%s\n' "$help_names" | grep -qx "$name"; then
        fail "README command table lists a command bench --help lacks: $name"
    fi
done
ok "README command table matches bench --help"

packages=$(awk '/"packages"[[:space:]]*:/ { f=1; next } f && /^[[:space:]]*\]/ { f=0 } f' "$repo_root/pi/settings.json" |
    sed -n 's/.*"npm:\([^"]*\)".*/\1/p')
# shellcheck disable=SC2013 # package specs are one token per line
for pkg in $packages; do
    if ! grep -qF "$pkg" "$repo_root/pi/README.md"; then
        fail "pi/README.md does not list the settings.json package: $pkg"
    fi
done
ok "pi/README.md packages match settings.json"

for guide in "$repo_root"/docs/guides/*.md; do
    base=$(basename "$guide")
    [ "$base" = "README.md" ] && continue
    if ! grep -qF "./$base" "$repo_root/docs/guides/README.md"; then
        fail "guides index does not link: $base"
    fi
done
# shellcheck disable=SC2013 # linked filenames are one token per line
for link in $(sed -n 's/.*](\.\/\([A-Za-z0-9._-]*\.md\)).*/\1/p' "$repo_root/docs/guides/README.md"); do
    if [ ! -f "$repo_root/docs/guides/$link" ]; then
        fail "guides index links a missing file: $link"
    fi
done
ok "guides index matches docs/guides files"

printf 'all portability tests passed\n'
