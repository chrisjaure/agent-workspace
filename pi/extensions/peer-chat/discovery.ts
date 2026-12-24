// Peer discovery roster: live sessions announce themselves as JSON
// files in a shared local dir; readers prune entries whose pid died.
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DISCOVERY_DIR_MODE = 0o700;
const HIGHEST_PORT = 65_535;

/**
 * Discovery dir shared by all local sessions:
 * <XDG_STATE_HOME|~/.local/state>/agent-workspace/peers, the same
 * state-base resolution as subagents/registry.ts (machine-wide, not
 * per-workspace), resolved locally so peer-chat does not import
 * subagents/. PI_PEER_DISCOVERY_DIR overrides it so the test suite
 * can run fake sessions against a private roster, invisible to panes.
 */
export const DISCOVERY_DIR =
	process.env.PI_PEER_DISCOVERY_DIR ??
	path.join(
		process.env.XDG_STATE_HOME || path.join(homedir(), ".local", "state"),
		"agent-workspace",
		"peers",
	);

export type InboxMode = "open" | "replies";
/** Startup inbox setting: a mode, or off (do not listen). */
export type InboxSetting = InboxMode | "off";

export interface PeerEntry {
	label: string;
	sessionId: string;
	pid: number;
	port: number;
	token: string;
	cwd: string;
	startedAt: number;
	/** Who may start a conversation with this session. Undefined reads as replies. */
	inbox?: InboxMode;
}

export function writeDiscoveryFile(file: string, entry: PeerEntry): void {
	mkdirSync(DISCOVERY_DIR, { recursive: true, mode: DISCOVERY_DIR_MODE });
	try {
		chmodSync(DISCOVERY_DIR, DISCOVERY_DIR_MODE);
	} catch {
		// Another uid pre-created the shared dir: keep going; the write
		// below fails closed (no entry) rather than the listener dying.
	}
	// Temp-write + rename: replaces the inode, so the 0600 create mode
	// wins over a stale loose-mode file with no missing-entry window.
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
	renameSync(tmp, file);
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
}

function parsePeerEntry(value: unknown): PeerEntry | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	const fields = new Map<string, unknown>(Object.entries(value));
	const label = fields.get("label");
	const sessionId = fields.get("sessionId");
	const pid = fields.get("pid");
	const port = fields.get("port");
	const token = fields.get("token");
	const cwd = fields.get("cwd");
	const startedAt = fields.get("startedAt");
	const inbox = fields.get("inbox");
	if (
		typeof label !== "string" ||
		typeof sessionId !== "string" ||
		!sessionId ||
		typeof token !== "string" ||
		typeof cwd !== "string" ||
		typeof pid !== "number" ||
		!Number.isInteger(pid) ||
		pid < 1 ||
		typeof port !== "number" ||
		!Number.isInteger(port) ||
		port < 1 ||
		port > HIGHEST_PORT ||
		typeof startedAt !== "number" ||
		!Number.isFinite(startedAt) ||
		(inbox !== undefined && inbox !== "open" && inbox !== "replies")
	) {
		return undefined;
	}
	return {
		label,
		sessionId,
		pid,
		port,
		token,
		cwd,
		startedAt,
		inbox: inbox === "open" || inbox === "replies" ? inbox : undefined,
	};
}

/** Live peers except `excludeSessionId`; prunes dead-pid entries as a side effect. */
export function listPeers(excludeSessionId: string): Array<PeerEntry> {
	let names: Array<string>;
	try {
		names = readdirSync(DISCOVERY_DIR);
	} catch {
		return [];
	}
	const peers: Array<PeerEntry> = [];
	for (const name of names) {
		if (!name.endsWith(".json")) {
			continue;
		}
		const file = path.join(DISCOVERY_DIR, name);
		let entry: PeerEntry | undefined;
		try {
			const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
			entry = parsePeerEntry(parsed);
		} catch {
			continue;
		}
		if (!entry) {
			continue;
		}
		if (!pidAlive(entry.pid)) {
			// Crashed or killed sessions never run session_shutdown.
			rmSync(file, { force: true });
			continue;
		}
		if (entry.sessionId !== excludeSessionId) {
			peers.push(entry);
		}
	}
	return peers;
}
