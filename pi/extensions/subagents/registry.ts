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
import { chmodSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const REGISTRY_SUFFIX = ".json";

export interface Registry {
	port: number;
	paneId: string | null;
	name: string;
	context: string;
	label: string;
	token: string;
	defHash: string;
	/** Effective pane agent dir at launch ("" when inherited). Absent in pre-fix registries, which reuse must treat as stale. */
	agentDir?: string;
}

export function agentStateDir(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string {
	const hash = createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16);
	const base = env.XDG_STATE_HOME || path.join(homedir(), ".local", "state");
	return path.join(base, "agent-workspace", "agents", `ws-${hash}`);
}

// A registry is only usable as a complete, correctly typed record.
// Anything else (invalid JSON, wrong field types, out-of-range port,
// partial record) reads as empty: callers then skip reuse and
// allocation rewrites the file, instead of acting on corrupt values
// (for example a negative port reaching the bind check).
function isValidRegistry(value: unknown): value is Registry {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const r = value as Record<string, unknown>;
	return (
		typeof r.port === "number" &&
		Number.isInteger(r.port) &&
		r.port >= 1 &&
		r.port <= 65535 &&
		(r.paneId === null || (typeof r.paneId === "string" && r.paneId.length > 0)) &&
		typeof r.name === "string" &&
		r.name.length > 0 &&
		typeof r.context === "string" &&
		r.context.length > 0 &&
		typeof r.label === "string" &&
		typeof r.token === "string" &&
		r.token.length > 0 &&
		typeof r.defHash === "string" &&
		r.defHash.length > 0 &&
		(r.agentDir === undefined || typeof r.agentDir === "string")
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
	const content = `${JSON.stringify(reg, null, 2)}\n`;
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, content);
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
}

/** Pane ids currently visible on the surface (SURFACE_BIN fake in tests, else zellij). */
export function listVisiblePanes(env: NodeJS.ProcessEnv = process.env): string[] {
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
	const ageSeconds = Math.max(0, Math.floor((Date.now() - mtimeMs) / 1000));
	if (ageSeconds < 60) return `${ageSeconds}s`;
	if (ageSeconds < 3600) return `${Math.floor(ageSeconds / 60)}m`;
	return `${Math.floor(ageSeconds / 3600)}h`;
}

async function cardMatches(port: string, expectedName: string): Promise<boolean> {
	if (!port) return false;
	try {
		const res = await fetch(`http://127.0.0.1:${port}/.well-known/agent-card.json`, {
			signal: AbortSignal.timeout(2000),
		});
		if (!res.ok) return false;
		const card = (await res.json()) as { name?: unknown };
		return card.name === expectedName;
	} catch {
		return false;
	}
}

/** Registered instances with display status, for `bench agents`. Pane ids come from listVisiblePanes. */
export async function listSubagentInstances(stateDir: string, panes: string[]): Promise<SubagentRow[]> {
	let entries: string[];
	try {
		entries = readdirSync(stateDir).sort();
	} catch {
		return [];
	}
	const rows: SubagentRow[] = [];
	for (const entry of entries) {
		if (!entry.endsWith(REGISTRY_SUFFIX)) continue;
		const file = path.join(stateDir, entry);
		const key = entry.slice(0, -REGISTRY_SUFFIX.length);
		const reg = readRegistry(file);
		let name = reg.name || "";
		let context = reg.context || "";
		if (!context && key.includes("--")) context = key.slice(key.indexOf("--") + 2);
		if (!name) name = key.includes("--") ? key.slice(0, key.indexOf("--")) : key;
		const label = reg.label || (context ? `${name}-${context}` : name);
		const port = reg.port ? String(reg.port) : "";
		const pane = reg.paneId || "";
		let idle = "0s";
		try {
			idle = humanIdle(statSync(file).mtimeMs);
		} catch {}
		const status: SubagentRow["status"] = !pane || !panes.includes(pane)
			? "stale"
			: (await cardMatches(port, name))
				? "running"
				: "starting";
		rows.push({ key, label, name, context, port, pane, idle, status });
	}
	return rows;
}
