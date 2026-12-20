# shellcheck shell=sh
# Shared helpers for launcher instance registries.
#
# A registry is one file per running (or once-running) agent instance under
# the launcher state dir: `<name>.env` for persistent singletons,
# `<name>--<context>.env` for ephemeral instances. Keys: PORT, PANE_ID,
# NAME, MODE, CONTEXT, LABEL. Registries written before NAME/MODE/CONTEXT/
# LABEL existed are inferred from the filename and the definition file.
# The registry mtime is the instance's last-seen time (the receiver touches
# it on each task and heartbeats while a task runs), so idle age is
# computed from stat, never from file contents.
#
# This file is sourced, not executed.
#
# Surface seam (internal): all agent-path terminal-surface access goes
# through the surface_* functions below, never direct Zellij calls, so
# tests can fake the surface with one executable instead of emulating
# Zellij verbs. Set SURFACE_BIN to an executable spoken to with a verb as
# argv[1]: `current`, `focus <id>`, `close <id>`, `list` (pane ids, one per
# line), `open-stacked <name> <cwd> <cmd...>` (prints the new pane id).
# Deliberate trade-off: this is an internal seam, not a public primitive
# like bin/workspace-open. A public workspace-pane primitive
# (open/close/list/focus/current) is the cleaner long-term boundary if a
# second surface appears or non-agent consumers need pane lifecycle;
# revisit then. Until then SURFACE_BIN is test infrastructure, not a
# supported interface, and Zellij remains the only real backend.

surface_current_pane() {
	if [ -n "${SURFACE_BIN:-}" ]; then
		"$SURFACE_BIN" current
	else
		printf '%s\n' "${ZELLIJ_PANE_ID:-}"
	fi
}

surface_focus_pane() {
	[ -n "$1" ] || return 0
	if [ -n "${SURFACE_BIN:-}" ]; then
		"$SURFACE_BIN" focus "$1" >/dev/null 2>&1 || true
	else
		zellij action focus-pane-id "$1" >/dev/null 2>&1 || true
	fi
}

surface_close_pane() {
	[ -n "$1" ] || return 0
	if [ -n "${SURFACE_BIN:-}" ]; then
		"$SURFACE_BIN" close "$1" >/dev/null 2>&1 || true
	else
		zellij action close-pane -p "$1" >/dev/null 2>&1 || true
	fi
}

surface_list_panes() {
	if [ -n "${SURFACE_BIN:-}" ]; then
		"$SURFACE_BIN" list
	else
		zellij action list-panes 2>/dev/null | awk '{print $1}'
	fi
}

surface_pane_exists() {
	[ -n "$1" ] && surface_list_panes | grep -qx "$1"
}

# surface_open_stacked <name> <cwd> <cmd...>: prints the new pane id.
#
# WORKAROUND, not a permanent design: Zellij (0.46.1) cannot create a
# stacked pane in a chosen group. `new-pane --stacked` always stacks onto
# the currently focused pane; `--pane-id` exists only for `--in-place`,
# and no other action targets a stack host. So the Zellij branch steers
# placement the only way available: focus the desired host pane first,
# then spawn. The desired host is the topmost visible terminal pane in
# the current tab (the large upper pane in the workspace layouts);
# without this, launching from the small lower shell pane stacks the
# agent into that strip. Focus after spawn is left to the caller:
# Zellij focuses the new pane, and launch's --no-focus path restores the
# caller's pane. On spawn failure the previously focused pane is
# restored.
#
# Revisit when Zellij supports targeting a stack directly (e.g. a
# `--pane-id` for `--stacked`): then delete the focus choreography and
# the pane-list selection below, and spawn with the target in one call.
surface_open_stacked() {
	_surface_name=$1
	_surface_cwd=$2
	shift 2
	if [ -n "${SURFACE_BIN:-}" ]; then
		"$SURFACE_BIN" open-stacked "$_surface_name" "$_surface_cwd" "$@"
		return $?
	fi
	# Node is already a launcher dependency (bench-requires), so parse the
	# JSON properly instead of matching serializer indentation. Output:
	# "<focused pane id> <target pane id>", either possibly empty; target is
	# the topmost visible terminal pane (smallest pane_y, tallest on ties).
	_surface_focus_state=$(zellij action list-panes --json 2>/dev/null | node -e '
		let s = "";
		process.stdin.on("data", (d) => { s += d; }).on("end", () => {
			let panes;
			try { panes = JSON.parse(s); } catch { console.log(" "); return; }
			let focused = "", best = null;
			for (const p of panes) {
				if (p.is_plugin) continue;
				if (p.is_focused) focused = String(p.id);
				if (p.is_floating || p.is_suppressed) continue;
				if (typeof p.pane_y !== "number") continue;
				if (!best || p.pane_y < best.pane_y || (p.pane_y === best.pane_y && (p.pane_rows || 0) > (best.pane_rows || 0))) best = p;
			}
			console.log(focused + (best ? " " + best.id : ""));
		});
	')
	_surface_prev_focus=$(printf '%s\n' "$_surface_focus_state" | awk '{print $1}')
	_surface_target=$(printf '%s\n' "$_surface_focus_state" | awk '{print $2}')
	if [ -z "$_surface_target" ]; then
		printf 'surface: could not determine a stack target pane from zellij pane list\n' >&2
		return 1
	fi
	if [ "$_surface_target" != "$_surface_prev_focus" ]; then
		zellij action focus-pane-id "terminal_$_surface_target" >/dev/null 2>&1 || return 1
	fi
	_surface_status=0
	_surface_out=$(zellij action new-pane --stacked --name "$_surface_name" --cwd "$_surface_cwd" -- "$@") || _surface_status=$?
	if [ "$_surface_status" -ne 0 ] && [ -n "$_surface_prev_focus" ]; then
		zellij action focus-pane-id "terminal_$_surface_prev_focus" >/dev/null 2>&1 || true
	fi
	printf '%s\n' "$_surface_out"
	return "$_surface_status"
}

agent_state_dir() {
	# Registries are keyed by workspace: two workspaces defining an agent
	# with the same name must not share instance keys, panes, or ports.
	# The workspace root comes from AGENT_WORKSPACE_DIR (set by bench);
	# $PWD is only a fallback for direct sourcing.
	_ws=${AGENT_WORKSPACE_DIR:-$PWD}
	if command -v sha256sum >/dev/null 2>&1; then
		_hash=$(printf '%s' "$_ws" | sha256sum | cut -c1-16)
	else
		_hash=$(printf '%s' "$_ws" | cksum | cut -d' ' -f1,2 | tr -d ' ')
	fi
	printf '%s\n' "${XDG_STATE_HOME:-$HOME/.local/state}/agent-workspace/agents/ws-$_hash"
}

registry_get() {
	# $1 registry file, $2 key
	[ -f "$1" ] || return 0
	sed -n "s/^$2=//p" "$1" | head -n 1
}

# parse_instance_file <file>
# Sets globals: ai_key ai_name ai_context ai_mode ai_label ai_port ai_pane
# shellcheck disable=SC2034
parse_instance_file() {
	_base=${1##*/}
	ai_key=${_base%.env}
	ai_name=$(registry_get "$1" NAME)
	ai_context=$(registry_get "$1" CONTEXT)
	if [ -z "$ai_context" ]; then
		case $ai_key in
			*--*) ai_context=${ai_key#*--} ;;
		esac
	fi
	if [ -z "$ai_name" ]; then
		case $ai_key in
			*--*) ai_name=${ai_key%%--*} ;;
			*) ai_name=$ai_key ;;
		esac
	fi
	ai_mode=$(registry_get "$1" MODE)
	if [ -z "$ai_mode" ] && [ -n "${AGENT_WORKSPACE_DIR:-}" ]; then
		_def="$AGENT_WORKSPACE_DIR/agents/$ai_name.md"
		if [ -f "$_def" ]; then
			ai_mode=$(sed -n 's/^mode:[[:space:]]*//p' "$_def" | head -n 1)
		fi
	fi
	[ -n "$ai_mode" ] || ai_mode=unknown
	ai_label=$(registry_get "$1" LABEL)
	if [ -z "$ai_label" ]; then
		if [ -n "$ai_context" ]; then
			ai_label="$ai_name-$ai_context"
		else
			ai_label="$ai_name"
		fi
	fi
	ai_port=$(registry_get "$1" PORT)
	ai_pane=$(registry_get "$1" PANE_ID)
}

# reap_idle_ephemeral <state_dir> <max_idle_seconds>
# Closes panes and removes registries for ephemeral instances idle longer
# than the limit (instances with a live launch lock are skipped). Prints
# the key of each reaped instance, one per line.
reap_idle_ephemeral() {
	_now=$(date +%s)
	for _f in "$1"/*--*.env; do
		[ -f "$_f" ] || continue
		_base=${_f%.env}
		[ -d "$_base.lock.d" ] && continue
		_mtime=$(stat -c %Y "$_f" 2>/dev/null || echo "$_now")
		[ $((_now - _mtime)) -le "$2" ] && continue
		_pane=$(registry_get "$_f" PANE_ID)
		if [ -n "$_pane" ]; then
			surface_close_pane "$_pane"
		fi
		rm -f "$_f"
		printf '%s\n' "${_f##*/}" | sed 's/\.env$//'
	done
}

# stop_instance_file <file>
# Closes the instance pane (if any) and removes its registry.
stop_instance_file() {
	parse_instance_file "$1"
	if [ -n "$ai_pane" ]; then
		surface_close_pane "$ai_pane"
	fi
	rm -f "$1"
}
