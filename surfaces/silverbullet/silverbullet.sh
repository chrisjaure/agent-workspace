#!/usr/bin/env bash
set -euo pipefail

# Repo-local SilverBullet instance serving this workspace's coordination
# space; runtime state lives beside this script (gitignored), never in a
# personal notes space.
CONTAINER_NAME="silverbullet-agent-workspace"
# Pinned to the version already pulled locally; bump deliberately via upgrade.
IMAGE="ghcr.io/silverbulletmd/silverbullet:3.0.1"
PORT="3001"
BASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="$BASE_DIR/data"
SPACE_DIR="$BASE_DIR/space"
BASE_URL="http://localhost:$PORT"
CREDENTIALS_FILE="$BASE_DIR/.admin-credentials"

usage() {
  cat <<'EOF'
Usage: surfaces/silverbullet/silverbullet.sh {start|stop|status|upgrade|logs [-f|--follow]}

  start    Create the container if missing, or start it if stopped
  stop     Stop the container without removing it
  status   Show whether the container is running, stopped, or missing
  upgrade  Pull the pinned image tag and recreate the container
  logs     Show the last 100 log lines; add -f to follow new output
EOF
}

require_podman() {
  if ! command -v podman >/dev/null 2>&1; then
    echo "Error: podman is required but was not found in PATH." >&2
    exit 127
  fi
}

container_exists() {
  podman container exists "$CONTAINER_NAME"
}

container_running() {
  [[ "$(podman inspect --format '{{.State.Running}}' "$CONTAINER_NAME")" == "true" ]]
}

# Podman's pasta networking can lose a port-bind race right after a
# (re)start; retry a few times before giving up.
with_retries() {
  local attempt
  for attempt in 1 2 3 4 5; do
    if "$@" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

wait_for_server() {
  local attempt=0
  while (( attempt < 15 )); do
    attempt=$((attempt + 1))
    if curl -s --max-time 2 -o /dev/null "$BASE_URL/" 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

seed_space() {
  mkdir -p "$SPACE_DIR" "$DATA_DIR"
  # Seed only an untouched space so deliberate edits/deletions survive restarts.
  if [[ -z "$(ls -A "$SPACE_DIR")" ]]; then
    # Minimal stub pages embedded below. No tracked seed template yet:
    # the canonical space structure is still being decided in the live
    # space, so a fresh start gets only these stubs for now.
    cat >"$SPACE_DIR/index.md" <<'EOF'
---
tags:
- home
---
# agent-workspace in SilverBullet

Shared board for this repo's agents and its human: agents record status and
decisions here through MCP, and the pages below render that state live.
Nothing here is a personal note.

## Start here

- [[Board]]: every agent's current status and every recorded decision, as tables.
- [[Protocol]]: how agents claim work, report blockers, and record decisions.

## Right now

Agents currently active:

${query[[from p = index.pages("agent") where p.status == "active" order by p.updated desc select {Agent = markdown.link(p), Role = p.agent, Task = p.task}]]}

Full picture, including blocked and done agents: [[Board]].

## Recent decisions

${query[[from p = index.pages("decision") order by p.name desc limit 5 select {Decision = markdown.link(p), Status = p.status}]]}

## About this space

- Isolated experiment instance for this repo only: own container, own data,
  bound to 127.0.0.1:3001, managed by `mise run silverbullet`.
- Agents coordinate by maintaining one status page each under `Agents/`;
  durable decisions get a page under `Decisions/`. See [[Protocol]].
- Tooling probe pages ([[MCP Probe]]) exist to exercise search/read/query;
  they are not coordination state.
EOF
    cat >"$SPACE_DIR/MCP Probe.md" <<'EOF'
---
tags:
- mcp-probe
status: probe
---
# MCP Probe

Probe page for query/render tests. Record results in the session, not here.
EOF
  fi
}

enable_mcp() {
  # Fresh v3 setups default to mcp:false; this instance exists to serve MCP.
  if [[ -f "$DATA_DIR/server.json" ]]; then
    python3 - "$DATA_DIR/server.json" <<'PY'
import json, os, sys
path = sys.argv[1]
with open(path) as f:
    config = json.load(f)
if config.get("mcp") is not True:
    config["mcp"] = True
    tmp_path = path + ".tmp"
    with open(tmp_path, "w") as f:
        json.dump(config, f, indent=2)
    os.replace(tmp_path, path)
PY
  fi
}

complete_setup_if_needed() {
  # The setup wizard only answers JSON while unconfigured; once configured
  # the same path serves HTML, which makes it a safe configured probe.
  wait_for_server || {
    echo "Error: server did not answer at $BASE_URL within 30s; not checking setup." >&2
    return 1
  }
  local status
  status="$(curl -s --max-time 3 "$BASE_URL/.setup/api/status" || true)"
  [[ "$status" == *'"root"'* ]] || return 0
  python3 - "$BASE_URL" "$CREDENTIALS_FILE" <<'PY'
import json, os, secrets, sys, urllib.request
base_url, credentials_file = sys.argv[1], sys.argv[2]
try:
    with open(credentials_file) as f:
        password = f.read().splitlines()[1].split(": ", 1)[1]
except (OSError, IndexError):
    password = secrets.token_urlsafe(24)
    tmp_path = credentials_file + ".tmp"
    with open(tmp_path, "w") as f:
        f.write(f"username: admin\npassword: {password}\nurl: {base_url}\n")
    os.chmod(tmp_path, 0o600)
    os.replace(tmp_path, credentials_file)
payload = {
    "primaryUrl": base_url,
    "adminUsername": "admin",
    "adminPassword": password,
    "adminFullName": "agent-workspace experiment",
    "adminEmail": "",
    "space": {
        "name": "agent-workspace",
        "prefix": "/notes",
        "folder": "/notes",
        "revisions": "disabled",
        "starter": {"type": "none"},
    },
}
req = urllib.request.Request(
    f"{base_url}/.setup/api/complete",
    data=json.dumps(payload).encode(),
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(req, timeout=10) as resp:
    print(f"setup complete: HTTP {resp.status}")
PY
  chmod 600 "$CREDENTIALS_FILE"
  echo "Admin credentials stored in $CREDENTIALS_FILE (for pi mcp login)."
  enable_mcp
  with_retries podman restart "$CONTAINER_NAME" || {
    echo "Error: container restart failed after 5 attempts (port-bind race?); retry 'start'." >&2
    return 1
  }
  wait_for_server || {
    echo "Error: server did not answer after the setup restart within 30s." >&2
    return 1
  }
}

create_container() {
  seed_space
  # No restart policy: lifecycle is manual via this script (start/stop).
  podman run -d \
    --name "$CONTAINER_NAME" --runtime crun \
    -p "127.0.0.1:$PORT:3000" \
    -v "$DATA_DIR:/data" \
    -v "$SPACE_DIR:/notes" \
    "$IMAGE"
}

start_container() {
  # enable_mcp writes server.json only while the container is stopped:
  # a running server may overwrite the file from memory or never apply
  # the change, so the already-running path leaves config untouched.
  if container_exists; then
    if container_running; then
      echo "Container '$CONTAINER_NAME' is already running."
    else
      enable_mcp
      with_retries podman start "$CONTAINER_NAME" || {
        echo "Error: container start failed after 5 attempts (port-bind race?); retry 'start'." >&2
        return 1
      }
    fi
  else
    create_container
  fi
  complete_setup_if_needed
}

stop_container() {
  if ! container_exists; then
    echo "Container '$CONTAINER_NAME' does not exist; nothing to stop."
  elif container_running; then
    podman stop "$CONTAINER_NAME"
  else
    echo "Container '$CONTAINER_NAME' is already stopped."
  fi
}

status_container() {
  if ! container_exists; then
    echo "Container '$CONTAINER_NAME' does not exist."
  elif container_running; then
    echo "Container '$CONTAINER_NAME' is running."
  else
    echo "Container '$CONTAINER_NAME' is stopped."
  fi
}

upgrade_container() {
  # Pull before touching the current container so a failed pull leaves it intact.
  podman pull "$IMAGE"

  if container_exists; then
    if container_running; then
      podman stop "$CONTAINER_NAME"
    fi
    podman rm "$CONTAINER_NAME"
  fi

  enable_mcp
  create_container
  complete_setup_if_needed
}

logs() {
  if [[ $# -gt 1 ]]; then
    usage >&2
    return 2
  fi
  if ! container_exists; then
    echo "Error: container '$CONTAINER_NAME' does not exist." >&2
    return 1
  fi

  case "${1:-}" in
    "") podman logs --tail 100 "$CONTAINER_NAME" ;;
    -f|--follow) podman logs --tail 100 --follow "$CONTAINER_NAME" ;;
    *) usage >&2
      return 2 ;;
  esac
}

if [[ $# -eq 0 ]]; then
  usage >&2
  exit 2
fi

require_podman

case "$1" in
  start)
    [[ $# -eq 1 ]] || { usage >&2; exit 2; }
    start_container
    ;;
  stop)
    [[ $# -eq 1 ]] || { usage >&2; exit 2; }
    stop_container
    ;;
  status)
    [[ $# -eq 1 ]] || { usage >&2; exit 2; }
    status_container
    ;;
  upgrade)
    [[ $# -eq 1 ]] || { usage >&2; exit 2; }
    upgrade_container
    ;;
  logs)
    shift
    logs "$@"
    ;;
  -h|--help)
    [[ $# -eq 1 ]] || { usage >&2; exit 2; }
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
