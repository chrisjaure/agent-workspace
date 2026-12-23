// Subagent instance registry: one `<name>--<context>.json` file per
// running subagent instance under the workspace state dir. The JSON
// format (mode 0600) is an interface shared by three
// consumers: the launcher (reuse/reap/port allocation), the receiver
// (touches the file mtime as its last-seen heartbeat via
// AGENT_LAST_SEEN_FILE), and `bench agents` (list-only observation).
// Writes are atomic (tmp file + rename) so concurrent readers never
// see a torn registry.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const REGISTRY_SUFFIX = ".json";

/** Path of the registry file for one instance: `<stateDir>/<name>--<context>.json`. */
export function registryPath(
	stateDir: string,
	name: string,
	contextId: string,
): string {
	return path.join(stateDir, `${name}--${contextId}${REGISTRY_SUFFIX}`);
}

const STATE_DIR_HASH_CHARS = 16;
const MAX_TCP_PORT = 65_535;
const JSON_INDENT_SPACES = 2;
const REGISTRY_FILE_MODE = 0o600;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const HEALTH_FETCH_TIMEOUT_MS = 2000;

export interface Registry {
	port: number;
	paneId: string | null;
	name: string;
	context: string;
	label: string;
	token: string;
	defHash: string;
	/** Launcher-minted receiver identity checked against /health on reuse. */
	instanceId?: string;
	/** Effective pane agent dir at launch ("" when inherited). Absent in registries written without agentDir, which reuse must treat as stale. */
	agentDir?: string;
}

export function agentStateDir(
	workspaceRoot: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const hash = createHash("sha256")
		.update(workspaceRoot)
		.digest("hex")
		.slice(0, STATE_DIR_HASH_CHARS);
	const base = env.XDG_STATE_HOME || path.join(homedir(), ".local", "state");
	return path.join(base, "agent-workspace", "agents", `ws-${hash}`);
}

// A registry is only usable as a complete, correctly typed record.
// Anything else (invalid JSON, wrong field types, out-of-range port,
// partial record) reads as empty: callers then skip reuse and
// allocation rewrites the file, instead of acting on corrupt values
// (for example a negative port reaching the bind check).
function isValidRegistry(value: unknown): value is Registry {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	return (
		"port" in value &&
		typeof value.port === "number" &&
		Number.isInteger(value.port) &&
		value.port >= 1 &&
		value.port <= MAX_TCP_PORT &&
		"paneId" in value &&
		(value.paneId === null ||
			(typeof value.paneId === "string" && value.paneId.length > 0)) &&
		"name" in value &&
		typeof value.name === "string" &&
		value.name.length > 0 &&
		"context" in value &&
		typeof value.context === "string" &&
		value.context.length > 0 &&
		"label" in value &&
		typeof value.label === "string" &&
		"token" in value &&
		typeof value.token === "string" &&
		value.token.length > 0 &&
		"defHash" in value &&
		typeof value.defHash === "string" &&
		value.defHash.length > 0 &&
		(!("agentDir" in value) ||
			value.agentDir === undefined ||
			typeof value.agentDir === "string") &&
		(!("instanceId" in value) ||
			value.instanceId === undefined ||
			(typeof value.instanceId === "string" && value.instanceId.length > 0))
	);
}

export function readRegistry(file: string): Partial<Registry> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return {};
	}
	return isValidRegistry(parsed) ? parsed : {};
}

export function writeRegistry(file: string, reg: Registry): void {
	const content = `${JSON.stringify(reg, null, JSON_INDENT_SPACES)}\n`;
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, content);
	chmodSync(tmp, REGISTRY_FILE_MODE);
	renameSync(tmp, file);
}

/** Pane ids currently visible on the surface (SURFACE_BIN fake in tests, else zellij). */
export function listVisiblePanes(
	env: NodeJS.ProcessEnv = process.env,
): Array<string> {
	try {
		const out = env.SURFACE_BIN
			? execFileSync(env.SURFACE_BIN, ["list"], { encoding: "utf8" })
			: execFileSync("zellij", ["action", "list-panes"], { encoding: "utf8" });
		return out
			.split("\n")
			.map((line) => line.trim().split(/\s+/)[0] ?? "")
			.filter(Boolean);
	} catch {
		return [];
	}
}

export interface SubagentRow {
	key: string;
	label: string;
	name: string;
	context: string;
	port: string;
	pane: string;
	idle: string;
	status: "running" | "starting" | "stale";
}

function humanIdle(mtimeMs: number): string {
	const ageSeconds = Math.max(
		0,
		Math.floor((Date.now() - mtimeMs) / MS_PER_SECOND),
	);
	if (ageSeconds < SECONDS_PER_MINUTE) {
		return `${ageSeconds}s`;
	}
	if (ageSeconds < SECONDS_PER_HOUR) {
		return `${Math.floor(ageSeconds / SECONDS_PER_MINUTE)}m`;
	}
	return `${Math.floor(ageSeconds / SECONDS_PER_HOUR)}h`;
}

async function healthMatches(
	port: string,
	expectedName: string,
	expectedInstanceId?: string,
): Promise<boolean> {
	if (!port) {
		return false;
	}
	try {
		const res = await fetch(`http://127.0.0.1:${port}/health`, {
			signal: AbortSignal.timeout(HEALTH_FETCH_TIMEOUT_MS),
		});
		if (!res.ok) {
			return false;
		}
		const health: unknown = await res.json();
		if (
			typeof health !== "object" ||
			health === null ||
			!("name" in health) ||
			health.name !== expectedName ||
			!("protocol" in health) ||
			health.protocol !== "local-wire/1" ||
			!("instanceId" in health) ||
			typeof health.instanceId !== "string"
		) {
			return false;
		}
		return (
			expectedInstanceId === undefined ||
			health.instanceId === expectedInstanceId
		);
	} catch {
		return false;
	}
}

/** Registered instances with display status, for `bench agents`. Pane ids come from listVisiblePanes. */
export async function listSubagentInstances(
	stateDir: string,
	panes: Array<string>,
): Promise<Array<SubagentRow>> {
	let entries: Array<string>;
	try {
		entries = readdirSync(stateDir).sort();
	} catch {
		return [];
	}
	const rows: Array<SubagentRow> = [];
	for (const entry of entries) {
		if (!entry.endsWith(REGISTRY_SUFFIX)) {
			continue;
		}
		const file = path.join(stateDir, entry);
		const key = entry.slice(0, -REGISTRY_SUFFIX.length);
		const reg = readRegistry(file);
		let name = reg.name || "";
		let context = reg.context || "";
		if (!context && key.includes("--")) {
			context = key.slice(key.indexOf("--") + "--".length);
		}
		if (!name) {
			name = key.includes("--") ? key.slice(0, key.indexOf("--")) : key;
		}
		const label = reg.label || (context ? `${name}-${context}` : name);
		const port = reg.port ? String(reg.port) : "";
		const pane = reg.paneId || "";
		let idle = "0s";
		try {
			idle = humanIdle(statSync(file).mtimeMs);
		} catch {
			// stat raced a concurrent rewrite; idle stays "0s"
		}
		const status: SubagentRow["status"] =
			!pane || !panes.includes(pane)
				? "stale"
				: (await healthMatches(port, name, reg.instanceId))
					? "running"
					: "starting";
		rows.push({ key, label, name, context, port, pane, idle, status });
	}
	return rows;
}
