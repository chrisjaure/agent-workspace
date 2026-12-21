// Subagent instance registry: one `<name>--<context>.registry` file
// per running subagent instance under the workspace state dir. The
// format (KEY=value lines, mode 0600) is an interface shared by three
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

export const REGISTRY_SUFFIX = ".registry";

export interface Registry {
	PORT: string;
	PANE_ID: string;
	NAME: string;
	CONTEXT: string;
	LABEL: string;
	TOKEN: string;
	DEF_HASH: string;
}

export function agentStateDir(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string {
	const hash = createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16);
	const base = env.XDG_STATE_HOME || path.join(homedir(), ".local", "state");
	return path.join(base, "agent-workspace", "agents", `ws-${hash}`);
}

export function readRegistry(file: string): Partial<Registry> {
	const out: Record<string, string> = {};
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return out;
	}
	for (const line of text.split("\n")) {
		const idx = line.indexOf("=");
		if (idx <= 0) continue;
		const key = line.slice(0, idx);
		if (!(key in out)) out[key] = line.slice(idx + 1);
	}
	return out as Partial<Registry>;
}

export function writeRegistry(file: string, reg: Registry): void {
	const content =
		`PORT=${reg.PORT}\nPANE_ID=${reg.PANE_ID}\nNAME=${reg.NAME}\nCONTEXT=${reg.CONTEXT}\n` +
		`LABEL=${reg.LABEL}\nTOKEN=${reg.TOKEN}\nDEF_HASH=${reg.DEF_HASH}\n`;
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
		let name = reg.NAME || "";
		let context = reg.CONTEXT || "";
		if (!context && key.includes("--")) context = key.slice(key.indexOf("--") + 2);
		if (!name) name = key.includes("--") ? key.slice(0, key.indexOf("--")) : key;
		const label = reg.LABEL || (context ? `${name}-${context}` : name);
		const port = reg.PORT || "";
		const pane = reg.PANE_ID || "";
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
