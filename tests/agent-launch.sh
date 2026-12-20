#!/bin/sh
# Launcher compilation/lifecycle tests with fakes on PATH: the surface is a
# fake executable (SURFACE_BIN seam) that actually runs the spawn command
# detached, `mise` is a pass-through, and `pi` is a node script that records
# argv/env and serves just enough Agent Card for readiness checks. A
# tripwire `zellij` fails the run if any code path still calls it directly.
# No real terminal, model, or Zellij session is involved.
#
# Run directly (sh tests/agent-launch.sh) or via tests/check.sh.
set -u

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
fakebin="$tmp/fakebin"
ws="$tmp/ws"
state="$tmp/fake-state"
mkdir -p "$fakebin" "$state" "$ws/agents" "$ws/pi/skills/test-skill" "$tmp/home" "$tmp/xdg-state"
ln -s "$repo_root/bin" "$ws/bin"
printf '# test skill\n' > "$ws/pi/skills/test-skill/SKILL.md"
cat > "$ws/pi/mcp.json" <<'EOF'
{"mcpServers": {"fake-server": {}, "other-server": {}}}
EOF

cleanup() {
	for _pidfile in "$state"/pid-*; do
		[ -f "$_pidfile" ] || continue
		_pid=$(cat "$_pidfile" 2>/dev/null || true)
		[ -n "${_pid:-}" ] && kill "$_pid" 2>/dev/null || true
	done
	rm -rf "$tmp"
}
trap cleanup EXIT INT TERM

# --- fakes -----------------------------------------------------------------
cat > "$fakebin/fake-surface" <<'EOF'
#!/bin/sh
log="$FAKE_STATE/surface.log"
panes="$FAKE_STATE/panes"
touch "$panes"
case "${1:-}" in
	current) printf 'terminal_0\n' ;;
	list) cat "$panes" ;;
	focus) printf 'focus %s\n' "$2" >> "$log" ;;
	close)
		printf 'close %s\n' "$2" >> "$log"
		grep -vx "$2" "$panes" > "$panes.tmp" || true
		mv "$panes.tmp" "$panes"
		_pidfile="$FAKE_STATE/pid-$2"
		if [ -f "$_pidfile" ]; then
			kill "$(cat "$_pidfile")" 2>/dev/null || true
			rm -f "$_pidfile"
		fi
		;;
	open-stacked)
		_name=$2
		_cwd=$3
		shift 3
		_n=$(cat "$FAKE_STATE/counter" 2>/dev/null || echo 0)
		_n=$((_n + 1))
		printf '%s\n' "$_n" > "$FAKE_STATE/counter"
		_id="terminal_$_n"
		printf 'open %s %s %s\n' "$_name" "$_cwd" "$*" >> "$log"
		(cd "$_cwd" && nohup "$@" >> "$FAKE_STATE/cmd-$_id.log" 2>&1 & echo $! > "$FAKE_STATE/pid-$_id")
		printf '%s\n' "$_id" >> "$panes"
		printf '%s\n' "$_id"
		;;
	*) printf 'fake-surface: unknown verb %s\n' "${1:-}" >&2; exit 99 ;;
esac
EOF

cat > "$fakebin/mise" <<'EOF'
#!/bin/sh
# Pass-through for `mise exec -- <cmd...>`.
printf 'mise %s\n' "$*" >> "$FAKE_STATE/mise.log"
[ "$1" = "exec" ] && shift
[ "$1" = "--" ] && shift
exec "$@"
EOF

cat > "$fakebin/pi" <<'EOF'
#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const pick = (k) => (k in process.env ? process.env[k] : null);
const record = {
	argv: process.argv.slice(2),
	env: {
		AGENT_A2A_PORT: pick("AGENT_A2A_PORT"),
		AGENT_NAME: pick("AGENT_NAME"),
		AGENT_DEPTH: pick("AGENT_DEPTH"),
		AGENT_TOOLS: pick("AGENT_TOOLS"),
		AGENT_MAX_TURNS: pick("AGENT_MAX_TURNS"),
		AGENT_TOKEN_LEN: (process.env.AGENT_TOKEN || "").length,
		leakedParent: "PI_SUBAGENT_PARENT_SESSION" in process.env,
	},
};
fs.appendFileSync(process.env.FAKE_STATE + "/pi-invocations.jsonl", JSON.stringify(record) + "\n");
const port = Number(process.env.AGENT_A2A_PORT);
const server = http.createServer((req, res) => {
	res.writeHead(200, { "Content-Type": "application/json" });
	res.end(JSON.stringify({ name: process.env.AGENT_NAME || "agent" }));
});
server.listen(port, "127.0.0.1");
EOF

cat > "$fakebin/zellij" <<'EOF'
#!/bin/sh
printf 'tripwire: real zellij path invoked: %s\n' "$*" >> "$FAKE_STATE/zellij.log"
exit 99
EOF
chmod +x "$fakebin/fake-surface" "$fakebin/mise" "$fakebin/pi" "$fakebin/zellij"
touch "$state/surface.log" "$state/pi-invocations.jsonl"

export HOME="$tmp/home"
export XDG_STATE_HOME="$tmp/xdg-state"
export AGENT_WORKSPACE_DIR="$ws"
export SURFACE_BIN="$fakebin/fake-surface"
export FAKE_STATE="$state"
export PATH="$fakebin:$PATH"
export PI_SUBAGENT_PARENT_SESSION="leak-marker"
unset AGENT_DEPTH ZELLIJ_PANE_ID

launch_bin="$repo_root/bin/bench-commands/launch"
agents_bin="$repo_root/bin/bench-commands/agents"
state_dir="$XDG_STATE_HOME/agent-workspace/agents/ws-$(printf '%s' "$ws" | sha256sum | cut -c1-16)"

failures=0
pass() { printf 'ok - %s\n' "$1"; }
fail() { printf 'FAIL - %s\n' "$1"; failures=$((failures + 1)); }
assert_contains() { # file needle description
	if grep -Fq -- "$2" "$1" 2>/dev/null; then pass "$3"; else fail "$3 (missing '$2' in $1)"; fi
}
assert_not_contains() { # file needle description
	if grep -Fq -- "$2" "$1" 2>/dev/null; then fail "$3 (unexpected '$2' in $1)"; else pass "$3"; fi
}
assert_eq() { # actual expected description
	if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 (got '$1', want '$2')"; fi
}
pi_count() { wc -l < "$state/pi-invocations.jsonl" | tr -d ' '; }
json_field() { # stdin json, key
	node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{console.log(JSON.parse(s)[process.argv[1]])}catch{console.log("")}})' "$1"
}

# --- definition compilation + first spawn -----------------------------------
cat > "$ws/agents/tester.md" <<'EOF'
---
name: tester
description: harness target
model: test/model-1
thinking: low
tools: [read, grep]
skills: [test-skill]
mcp: [fake-server]
max_turns: 7
harness_override: ["--custom-flag", "custom-value"]
---
You are the tester.
EOF

out=$("$launch_bin" tester --context ctx-tester 2>"$state/launch1.err") || fail "first launch exits 0"
printf '%s' "$out" > "$state/launch1.json"
assert_eq "$(json_field name < "$state/launch1.json")" "tester" "json name"
assert_eq "$(json_field context < "$state/launch1.json")" "ctx-tester" "json context"
assert_eq "$(json_field pane < "$state/launch1.json")" "terminal_1" "json pane from fake surface"
assert_eq "$(json_field reused < "$state/launch1.json")" "false" "first launch not reused"
token=$(json_field token < "$state/launch1.json")
if [ -n "$token" ]; then pass "json carries a token"; else fail "json carries a token"; fi

inv="$state/pi-invocations.jsonl"
assert_eq "$(pi_count)" "1" "fake pi invoked once"
assert_contains "$inv" '"--session-id","agent-tester-ctx-tester"' "session id compiled"
assert_contains "$inv" '"--model","test/model-1"' "model compiled"
assert_contains "$inv" '"--thinking","low"' "thinking compiled"
assert_contains "$inv" '"--tools","read,grep,mcp__fake_server__*"' "tools allowlist plus mcp pattern"
assert_contains "$inv" '"--no-skills"' "skills discovery disabled"
assert_contains "$inv" "--skill\",\"$ws/pi/skills/test-skill\"" "named skill path compiled"
assert_contains "$inv" '"--custom-flag","custom-value"' "harness_override tokens compiled"
assert_contains "$inv" '"--append-system-prompt"' "body compiled as system prompt"
assert_contains "$inv" '"--exclude-tools","delegate_agent,tool_search' "depth-1 tools excluded"
assert_contains "$inv" '"-e","'"$ws"'/pi/extensions/agent-receiver.ts"' "receiver extension wired"
assert_contains "$inv" '"AGENT_DEPTH":"1"' "depth env set"
assert_contains "$inv" '"AGENT_MAX_TURNS":"7"' "max_turns env compiled"
assert_contains "$inv" '"leakedParent":false' "subagent forwarding marker stripped"
assert_contains "$inv" '"AGENT_TOKEN_LEN":' "token env present (length recorded)"
if grep -Fq '"AGENT_TOKEN_LEN":0' "$inv"; then fail "token env non-empty"; else pass "token env non-empty"; fi

registry="$state_dir/tester--ctx-tester.env"
assert_contains "$registry" "PANE_ID=terminal_1" "registry records pane"
assert_contains "$registry" "TOKEN=$token" "registry token matches json token"
assert_not_contains "$state/surface.log" "focus" "no focus calls through the seam"

# --- reuse -------------------------------------------------------------------
out=$("$launch_bin" tester --context ctx-tester 2>/dev/null) || fail "second launch exits 0"
printf '%s' "$out" > "$state/launch2.json"
assert_eq "$(json_field reused < "$state/launch2.json")" "true" "second launch reuses"
assert_eq "$(json_field pane < "$state/launch2.json")" "terminal_1" "reuse keeps pane"
assert_eq "$(pi_count)" "1" "reuse does not spawn again"

# --- definition change respawns ---------------------------------------------
sed -i 's|test/model-1|test/model-2|' "$ws/agents/tester.md"
out=$("$launch_bin" tester --context ctx-tester 2>/dev/null) || fail "def-change launch exits 0"
printf '%s' "$out" > "$state/launch3.json"
assert_eq "$(json_field pane < "$state/launch3.json")" "terminal_2" "def change spawns new pane"
assert_contains "$state/surface.log" "close terminal_1" "def change closes old pane"
assert_eq "$(pi_count)" "2" "def change spawns once more"
assert_contains "$inv" '"--model","test/model-2"' "new model compiled after def change"

# --- contexts are distinct instances ----------------------------------------
cat > "$ws/agents/eph.md" <<'EOF'
---
name: eph
description: context target
model: test/model-1
tools: [read]
---
context body
EOF
out_a=$("$launch_bin" eph --context ctx-a 2>/dev/null) || fail "eph ctx-a launch exits 0"
printf '%s' "$out_a" > "$state/eph-a.json"
out_b=$("$launch_bin" eph --context ctx-b 2>/dev/null) || fail "eph ctx-b launch exits 0"
printf '%s' "$out_b" > "$state/eph-b.json"
if [ "$(json_field pane < "$state/eph-a.json")" != "$(json_field pane < "$state/eph-b.json")" ]; then pass "contexts get distinct panes"; else fail "contexts get distinct panes"; fi
if [ "$(json_field endpoint < "$state/eph-a.json")" != "$(json_field endpoint < "$state/eph-b.json")" ]; then pass "contexts get distinct ports"; else fail "contexts get distinct ports"; fi
assert_contains "$inv" '"--session-id","agent-eph-ctx-a"' "session id per context"
assert_eq "$(pi_count)" "4" "two ephemeral spawns recorded"

out_a2=$("$launch_bin" eph --context ctx-a 2>/dev/null) || fail "eph ctx-a relaunch exits 0"
printf '%s' "$out_a2" > "$state/eph-a2.json"
assert_eq "$(json_field reused < "$state/eph-a2.json")" "true" "same context reuses its instance"
assert_eq "$(pi_count)" "4" "context reuse does not spawn"

# --- bench agents list through the seam --------------------------------------
"$agents_bin" --json > "$state/agents.json" 2>/dev/null || fail "agents --json exits 0"
assert_contains "$state/agents.json" "eph--ctx-a" "agents list shows context instance"
assert_contains "$state/agents.json" '"status":"running"' "agents list reports running via fake surface"

# --- validation failures are fail-fast, before any spawn ---------------------
before=$(pi_count)
check_rejected() { # description, stderr needle
	_desc=$1
	_needle=$2
	_err=$("$launch_bin" "$3" --context ctx-rejected 2>&1 >/dev/null) && _rc=0 || _rc=$?
	if [ "$_rc" -ne 0 ]; then pass "$_desc exits nonzero"; else fail "$_desc exits nonzero"; fi
	case $_err in
		*"$_needle"*) pass "$_desc reports: $_needle" ;;
		*) fail "$_desc reports: $_needle (got: $_err)" ;;
	esac
	assert_eq "$(pi_count)" "$before" "$_desc spawns nothing"
}

cat > "$ws/agents/badturns.md" <<'EOF'
---
name: badturns
model: test/model-1
max_turns: 0
---
body
EOF
check_rejected "max_turns 0" "invalid max_turns" badturns

cat > "$ws/agents/badskill.md" <<'EOF'
---
name: badskill
model: test/model-1
skills: [no-such-skill]
---
body
EOF
check_rejected "unknown skill" "unknown skill" badskill

cat > "$ws/agents/badserver.md" <<'EOF'
---
name: badserver
model: test/model-1
mcp: [no-such-server]
---
body
EOF
check_rejected "unknown mcp server" "unknown MCP server" badserver

cat > "$ws/agents/badmode.md" <<'EOF'
---
name: badmode
model: test/model-1
mode: ephemeral
---
body
EOF
check_rejected "removed mode field" "removed mode field" badmode

_err=$("$launch_bin" tester --mode ephemeral --context ctx-tester 2>&1 >/dev/null) && _rc=0 || _rc=$?
if [ "$_rc" -ne 0 ]; then pass "removed --mode flag exits nonzero"; else fail "removed --mode flag exits nonzero"; fi
case $_err in
	*"--mode was removed"*) pass "removed --mode flag explains removal" ;;
	*) fail "removed --mode flag explains removal (got: $_err)" ;;
esac
assert_eq "$(pi_count)" "$before" "removed --mode flag spawns nothing"

_err=$(AGENT_DEPTH=1 "$launch_bin" tester --context ctx-tester 2>&1 >/dev/null) && _rc=0 || _rc=$?
if [ "$_rc" -ne 0 ]; then pass "depth-1 launch refused"; else fail "depth-1 launch refused"; fi
case $_err in
	*"depth cap"*) pass "depth-1 refusal explains cap" ;;
	*) fail "depth-1 refusal explains cap (got: $_err)" ;;
esac
assert_eq "$(pi_count)" "$before" "depth-1 attempt spawns nothing"

_err=$("$launch_bin" tester 2>&1 >/dev/null) && _rc=0 || _rc=$?
if [ "$_rc" -ne 0 ]; then pass "missing --context exits nonzero"; else fail "missing --context exits nonzero"; fi
case $_err in
	*"--context <id> is required"*) pass "missing --context explains requirement" ;;
	*) fail "missing --context explains requirement (got: $_err)" ;;
esac
assert_eq "$(pi_count)" "$before" "missing --context spawns nothing"

_err=$("$launch_bin" --context ctx-x 2>&1 >/dev/null) && _rc=0 || _rc=$?
if [ "$_rc" -ne 0 ]; then pass "missing agent name exits nonzero"; else fail "missing agent name exits nonzero"; fi
case $_err in
	*"agent name is required"*) pass "missing agent name explains requirement" ;;
	*) fail "missing agent name explains requirement (got: $_err)" ;;
esac
assert_eq "$(pi_count)" "$before" "missing agent name spawns nothing"

# --- tripwire ----------------------------------------------------------------
if [ ! -f "$state/zellij.log" ]; then pass "no direct zellij calls (tripwire silent)"; else fail "no direct zellij calls (tripwire silent)"; fi

if [ "$failures" -gt 0 ]; then
	printf 'agent-launch: %s failure(s)\n' "$failures" >&2
	exit 1
fi
printf 'agent-launch: all checks passed\n'
