# shellcheck shell=sh
# Shared workspace environment resolution.
#
# This file is sourced, not executed. Callers pass their own script path so
# discovery never depends on the library's $0.
#
# Provider contract:
#   WORKSPACE_PROVIDER=mise (default)
#       Activate the pinned mise environment. Strict: if mise is unavailable,
#       callers fail with a hint to use WORKSPACE_PROVIDER=path.
#   WORKSPACE_PROVIDER=path
#       Never invoke mise; use the caller's PATH.

# Print the workspace root containing SCRIPT_PATH.
#
# The path is made absolute, then walked upward looking for the workspace
# markers (an executable launcher and a bin directory). Directory symlinks are
# resolved physically by cd -P; a symlinked script file is not followed, so
# invoke the real path (or set the provider and PATH yourself) in that case.
workspace_root_from() {
    (
        ws_path=$1
        case $ws_path in
            */*) ;;
            *) ws_path=$(command -v "$ws_path") || exit 1 ;;
        esac
        case $ws_path in
            /*) ;;
            *) ws_path=$PWD/$ws_path ;;
        esac
        ws_dir=$(CDPATH='' cd -P "$(dirname "$ws_path")" && pwd) || exit 1
        while :; do
            if [ -f "$ws_dir/agent-workspace" ] && [ -d "$ws_dir/bin" ]; then
                printf '%s\n' "$ws_dir"
                exit 0
            fi
            [ "$ws_dir" = / ] && exit 1
            ws_dir=$(dirname "$ws_dir")
        done
    )
}

workspace_provider() {
    printf '%s\n' "${WORKSPACE_PROVIDER:-mise}"
}

# Validate WORKSPACE_PROVIDER. Returns 2 for an unknown value.
workspace_validate_provider() {
    case $(workspace_provider) in
        mise|path) return 0 ;;
        *)
            printf 'workspace: invalid WORKSPACE_PROVIDER: %s (expected mise or path)\n' \
                "$(workspace_provider)" >&2
            return 2
            ;;
    esac
}

# Export the workspace context for this process and its children.
workspace_export_env() {
    ws_root=$1
    AGENT_WORKSPACE_DIR=$ws_root
    PI_CODING_AGENT_DIR=$ws_root/pi
    ZELLIJ_CONFIG_DIR=$ws_root/zellij
    case ":$PATH:" in
        *:"$ws_root/bin":*) ;;
        *) PATH=$ws_root/bin:$PATH ;;
    esac
    export AGENT_WORKSPACE_DIR PI_CODING_AGENT_DIR ZELLIJ_CONFIG_DIR PATH

    # Inject core.hooksPath via GIT_CONFIG_* env so git invocations in
    # workspace-launched processes use the versioned .githooks/ without
    # writing persistent git config. Appends one entry; skipped when an
    # entry already sets core.hooksPath (idempotent across re-sourcing).
    if [ -f "$ws_root/.githooks/prepare-commit-msg" ]; then
        ws_count=${GIT_CONFIG_COUNT:-0}
        case $ws_count in
            ''|*[!0-9]*) ws_count=0 ;;
        esac
        ws_i=0
        ws_found=
        while [ "$ws_i" -lt "$ws_count" ]; do
            eval "ws_key=\${GIT_CONFIG_KEY_$ws_i:-}"
            # shellcheck disable=SC2154 # ws_key assigned via eval indirection above
            [ "$ws_key" = "core.hooksPath" ] && ws_found=1
            ws_i=$((ws_i + 1))
        done
        if [ -z "$ws_found" ]; then
            # shellcheck disable=SC2034 # ws_hooks consumed via eval indirection below
            ws_hooks=$ws_root/.githooks
            eval "GIT_CONFIG_KEY_$ws_count=core.hooksPath"
            eval "GIT_CONFIG_VALUE_$ws_count=\$ws_hooks"
            GIT_CONFIG_COUNT=$((ws_count + 1))
            eval "export GIT_CONFIG_KEY_$ws_count GIT_CONFIG_VALUE_$ws_count"
            export GIT_CONFIG_COUNT
        fi
    fi
}

# Fail (127) when any named command is not resolvable.
workspace_require() {
    for ws_tool in "$@"; do
        if command -v "$ws_tool" >/dev/null 2>&1; then
            continue
        fi
        if [ "$(workspace_provider)" = mise ] && command -v mise >/dev/null 2>&1; then
            printf 'workspace: required command not found: %s (try: mise install)\n' \
                "$ws_tool" >&2
        else
            printf 'workspace: required command not found: %s\n' "$ws_tool" >&2
        fi
        return 127
    done
}

# Re-exec SCRIPT_PATH under the selected provider, preserving the caller's
# working directory, arguments, and exit status.
#
# Usage: workspace_activate ROOT SCRIPT_PATH [ARG...]
#
# With WORKSPACE_PROVIDER=mise this replaces the current process (exec), so call
# it only from an entry point. A guard keyed to ROOT and the activated PATH
# prevents a re-exec loop while still re-activating when a shell changes PATH.
# With WORKSPACE_PROVIDER=path it returns immediately.
workspace_activate() {
    ws_root=$1
    ws_script=$2
    shift 2
    case $(workspace_provider) in
        path)
            return 0
            ;;
        mise)
            ;;
        *)
            return 2
            ;;
    esac
    if ! command -v mise >/dev/null 2>&1; then
        printf 'workspace: mise is not available (WORKSPACE_PROVIDER=mise).\n' >&2
        printf 'Install mise, or run with WORKSPACE_PROVIDER=path to use tools already on PATH.\n' >&2
        return 127
    fi
    if [ "${WORKSPACE_MISE_ACTIVE-}" = "$ws_root:$PATH" ]; then
        return 0
    fi
    ws_pwd=$PWD
    # mise exec --cd changes the child's directory, so restore the caller's
    # directory before running the script again. The guard records the
    # activated PATH so a later PATH change triggers activation again.
    # shellcheck disable=SC2016
    exec mise exec --cd "$ws_root" -- \
        sh -c 'cd "$1" || exit 1; shift; WORKSPACE_MISE_ACTIVE=$1:$PATH; export WORKSPACE_MISE_ACTIVE; shift; exec "$@"' \
        sh "$ws_pwd" "$ws_root" "$ws_script" "$@"
}
