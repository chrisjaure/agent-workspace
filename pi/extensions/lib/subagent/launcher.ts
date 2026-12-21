// Subagent launcher: ensure a context-addressed subagent instance is
// running in a visible stacked pane, or spawn it. This replaces
// bin/bench-commands/launch; delegate_agent is the only caller, so
// there is no CLI surface here.
//
// Contracts preserved from the shell launcher:
// - Registry: one `<name>--<context>.registry` file per instance under the
//   workspace state dir (keys PORT/PANE_ID/NAME/CONTEXT/LABEL/TOKEN/
//   DEF_HASH, mode 0600). The receiver touches the registry mtime as
//   its last-seen heartbeat, the lazy reaper reads that mtime, and
//   `bench agents` parses the same files. The format is an interface,
//   not a private detail.
// - Locks: mkdir lock dirs carrying an owner file ("<pid> <token>").
//   Release only removes the dir when the stored token is ours, so a
//   stale takeover can never let the original holder delete a
//   replacement's lock. Stale takeover requires age past the holder
//   bound (instance 120s, allocation 30s) AND a dead/absent owner.
// - Allocation order: reserve the port in the registry under a global
//   allocation lock BEFORE spawning, persist the pane id before the
//   readiness wait (an abort mid-wait leaves a reusable pane), and
//   verify reuse by Agent Card name + live pane (+ definition hash
//   under the lock, matching the shell check order).
// - Pane env: launcher-owned AGENT_* assignments plus scrubbed
//   caller markers (PI_SUBAGENT_* and friends never leak into a
//   depth-1 pane). The surface is injectable; the default shells out
//   to zellij (or SURFACE_BIN in tests) with the same verb argv.
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	rmdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sleep } from "./async.ts";
import { compileDefinition, LauncherError } from "./definition.ts";

export { LauncherError } from "./definition.ts";
export type { LauncherErrorKind } from "./definition.ts";

const execFileAsync = promisify(execFile);

export interface LaunchInfo {
	name: string;
	endpoint: string;
	context: string;
	pane: string | null;
	reused: boolean;
	token: string;
}

export interface Surface {
	openStacked(name: string, cwd: string, env: Record<string, string>, argv: string[]): Promise<string>;
	paneExists(id: string): Promise<boolean>;
	closePane(id: string): Promise<void>;
	listPanes(): Promise<string[]>;
}

export interface EnsureOptions {
	signal?: AbortSignal;
	workspaceRoot?: string;
	surface?: Surface;
	stateDir?: string;
	readyTimeoutMs?: number;
	lockTimeoutMs?: number;
	idleReapSeconds?: number;
}

// Caller environment that must never leak into a launched pane:
// launcher-allocated values are re-assigned below, and the PI_ markers
// would make the pane believe it has a parent session to relay to.
const SCRUB_VARS = [
	"AGENT_A2A_PORT",
	"AGENT_NAME",
	"AGENT_DESCRIPTION",
	"AGENT_LAST_SEEN_FILE",
	"AGENT_TOOLS",
	"AGENT_TOKEN",
	"AGENT_MAX_TURNS",
	"AGENT_JOB_TIMEOUT_MS",
	"PI_SUBAGENT_PARENT_SESSION",
	"PI_IS_SUBAGENT",
	"PI_SUBAGENT_CHILD",
	"PI_SUBAGENT_NAME",
];

const NAME_RE = /^[a-z0-9_-]+$/;
const CONTEXT_RE = /^[A-Za-z0-9_-]+$/;
const REGISTRY_SUFFIX = ".registry";
const FIRST_PORT = 9921;
const LAST_PORT = 9999;

function permanentError(message: string): LauncherError {
	return new LauncherError("launcher_error", message, true);
}

function abortedError(): LauncherError {
	return new LauncherError("aborted", "delegate_agent aborted (caller cancelled)");
}

/**
 * Resolve the workspace root: AGENT_WORKSPACE_DIR first, then cwd and
 * its ancestors. A root is a directory containing an agents/ folder.
 */
export function resolveWorkspaceRoot(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string | undefined {
	const candidates: string[] = [];
	if (env.AGENT_WORKSPACE_DIR) candidates.push(env.AGENT_WORKSPACE_DIR);
	let dir = path.resolve(cwd);
	for (;;) {
		candidates.push(dir);
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	for (const candidate of candidates) {
		if (existsSync(path.join(candidate, "agents"))) return candidate;
	}
	return undefined;
}

export function agentStateDir(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string {
	const hash = createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16);
	const base = env.XDG_STATE_HOME || path.join(homedir(), ".local", "state");
	return path.join(base, "agent-workspace", "agents", `ws-${hash}`);
}

interface Registry {
	PORT: string;
	PANE_ID: string;
	NAME: string;
	CONTEXT: string;
	LABEL: string;
	TOKEN: string;
	DEF_HASH: string;
}

function readRegistry(file: string): Partial<Registry> {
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

function writeRegistry(file: string, reg: Registry): void {
	const content =
		`PORT=${reg.PORT}\nPANE_ID=${reg.PANE_ID}\nNAME=${reg.NAME}\nCONTEXT=${reg.CONTEXT}\n` +
		`LABEL=${reg.LABEL}\nTOKEN=${reg.TOKEN}\nDEF_HASH=${reg.DEF_HASH}\n`;
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, content);
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
}

interface LockHandle {
	dir: string;
	token: string;
	release: () => void;
}

function lockOwnerDead(dir: string): boolean {
	let pid = Number.NaN;
	try {
		pid = Number.parseInt(readFileSync(path.join(dir, "owner"), "utf8").split(" ")[0], 10);
	} catch {
		return true;
	}
	if (!Number.isInteger(pid) || pid <= 0) return true;
	try {
		process.kill(pid, 0);
		return false;
	} catch (err) {
		return (err as NodeJS.ErrnoException)?.code === "ESRCH";
	}
}

function tryStaleTakeover(dir: string, staleMs: number): boolean {
	let mtimeMs: number;
	try {
		mtimeMs = statSync(dir).mtimeMs;
	} catch {
		return false;
	}
	if (Date.now() - mtimeMs <= staleMs) return false;
	if (!lockOwnerDead(dir)) return false;
	try {
		rmSync(path.join(dir, "owner"), { force: true });
		rmdirSync(dir);
	} catch {
		return false;
	}
	return true;
}

function makeLockHandle(dir: string, token: string): LockHandle {
	return {
		dir,
		token,
		release: () => {
			let owner = "";
			try {
				owner = readFileSync(path.join(dir, "owner"), "utf8").trim();
			} catch {
				return;
			}
			if (owner === `${process.pid} ${token}`) {
				rmSync(path.join(dir, "owner"), { force: true });
				try {
					rmdirSync(dir);
				} catch {
					// A successor may have recreated contents; leave it.
				}
			}
		},
	};
}

function tryAcquireLock(dir: string): LockHandle | undefined {
	try {
		mkdirSync(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return undefined;
		throw err;
	}
	const token = `${process.pid}-${Date.now()}-${randomUUID()}`;
	try {
		writeFileSync(path.join(dir, "owner"), `${process.pid} ${token}\n`);
	} catch {
		try {
			rmdirSync(dir);
		} catch {
			// Best effort: a lock dir without an owner reads as dead.
		}
	}
	return makeLockHandle(dir, token);
}

async function acquireLock(
	dir: string,
	options: { timeoutMs: number; staleMs: number; label: string; signal?: AbortSignal },
): Promise<LockHandle> {
	const deadline = Date.now() + options.timeoutMs;
	for (;;) {
		if (options.signal?.aborted) throw abortedError();
		const handle = tryAcquireLock(dir);
		if (handle) return handle;
		if (tryStaleTakeover(dir, options.staleMs)) continue;
		if (Date.now() >= deadline) {
			throw new LauncherError("launcher_error", `launch: timed out waiting for the ${options.label} launch lock`);
		}
		await sleep(200, options.signal);
	}
}

async function cardMatches(port: number, agentName: string, signal?: AbortSignal): Promise<boolean> {
	try {
		const timeoutSignal = AbortSignal.timeout(2000);
		const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
		const res = await fetch(`http://127.0.0.1:${port}/.well-known/agent-card.json`, { signal: combined });
		if (!res.ok) return false;
		const data = (await res.json()) as { name?: unknown };
		return data?.name === agentName;
	} catch {
		return false;
	}
}

function portFree(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => {
			server.close(() => resolve(true));
		});
	});
}

async function reapIdleInstances(stateDir: string, surface: Surface, idleSeconds: number): Promise<void> {
	let entries: string[];
	try {
		entries = readdirSync(stateDir);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.endsWith(REGISTRY_SUFFIX) || !entry.includes("--")) continue;
		const key = entry.slice(0, -REGISTRY_SUFFIX.length);
		if (existsSync(path.join(stateDir, `${key}.lock.d`))) continue;
		const file = path.join(stateDir, entry);
		let ageMs: number;
		try {
			ageMs = Date.now() - statSync(file).mtimeMs;
		} catch {
			continue;
		}
		if (ageMs <= idleSeconds * 1000) continue;
		const paneId = readRegistry(file).PANE_ID;
		if (paneId) {
			try {
				await surface.closePane(paneId);
			} catch {
				// Reaping is best-effort; the registry removal is the point.
			}
		}
		rmSync(file, { force: true });
	}
}

let misePrefixCache: Promise<string[]> | undefined;
function misePrefix(): Promise<string[]> {
	misePrefixCache ??= (async () => {
		try {
			await execFileAsync("mise", ["--version"], { timeout: 5000 });
			return ["mise", "exec", "--"];
		} catch {
			return [];
		}
	})();
	return misePrefixCache;
}

async function runFile(file: string, args: string[], cwd?: string): Promise<string> {
	try {
		const { stdout } = await execFileAsync(file, args, { cwd, maxBuffer: 4 * 1024 * 1024 });
		return typeof stdout === "string" ? stdout : String(stdout);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new LauncherError("launcher_error", `launch: ${path.basename(file)} ${args[0] ?? ""} failed: ${msg}`);
	}
}

/** Default surface: zellij CLI (or the SURFACE_BIN test fake, same verbs). */
export function defaultSurface(env: NodeJS.ProcessEnv = process.env): Surface {
	const surfaceBin = env.SURFACE_BIN || "";
	return {
		async openStacked(name, cwd, paneEnv, argv) {
			const cmd = [
				"env",
				...SCRUB_VARS.flatMap((v) => ["-u", v]),
				...Object.entries(paneEnv).map(([k, v]) => `${k}=${v}`),
				...(await misePrefix()),
				...argv,
			];
			const out = surfaceBin
				? await runFile(surfaceBin, ["open-stacked", name, cwd, ...cmd], cwd)
				: await runFile("zellij", ["action", "new-pane", "--stacked", "--name", name, "--cwd", cwd, "--", ...cmd], cwd);
			const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
			const paneId = lines.at(-1) ?? "";
			return paneId.startsWith("terminal_") ? paneId : "";
		},
		async listPanes() {
			try {
				const out = surfaceBin
					? await runFile(surfaceBin, ["list"])
					: await runFile("zellij", ["action", "list-panes"]);
				return out
					.split("\n")
					.map((l) => l.trim().split(/\s+/)[0])
					.filter(Boolean);
			} catch {
				return [];
			}
		},
		async paneExists(id) {
			if (!id) return false;
			return (await this.listPanes()).includes(id);
		},
		async closePane(id) {
			if (!id) return;
			try {
				if (surfaceBin) await runFile(surfaceBin, ["close", id]);
				else await runFile("zellij", ["action", "close-pane", "-p", id]);
			} catch {
				// Closing is best-effort (the pane may already be gone).
			}
		},
	};
}

/**
 * Ensure the subagent instance for (name, contextId) is running:
 * reuse a live pane, or spawn a fresh one (resuming the session file
 * for that context). Throws LauncherError with permanent=true for
 * definition/argument validation failures.
 */
export async function ensureSubagent(
	name: string,
	contextId: string,
	options: EnsureOptions = {},
): Promise<LaunchInfo> {
	const signal = options.signal;
	const surface = options.surface ?? defaultSurface();
	const readyTimeoutMs = options.readyTimeoutMs ?? 60_000;
	const lockTimeoutMs = options.lockTimeoutMs ?? 30_000;
	const idleReapSeconds = options.idleReapSeconds ?? 120;

	if (signal?.aborted) throw abortedError();
	// Depth cap: launched agents run with AGENT_DEPTH=1 and must not
	// launch others. Registration checks this too; defense in depth.
	if (process.env.AGENT_DEPTH === "1") {
		throw permanentError("launch: subagents cannot launch agents (depth cap 1)");
	}
	if (!NAME_RE.test(name)) {
		throw permanentError(`launch: invalid agent name: ${name}`);
	}
	if (contextId && contextId.length > 64) {
		throw permanentError(`launch: --context is too long (max 64 characters)`);
	}
	if (contextId && !CONTEXT_RE.test(contextId)) {
		throw permanentError(`launch: invalid --context ${contextId} (letters, digits, _ and - only)`);
	}
	if (!contextId) {
		throw permanentError("launch: --context <id> is required (every launch is context-addressed)");
	}

	const workspaceRoot = options.workspaceRoot ?? resolveWorkspaceRoot();
	if (!workspaceRoot) {
		throw permanentError(
			"launch: cannot resolve workspace root (no agents/ directory found from AGENT_WORKSPACE_DIR or cwd)",
		);
	}
	const definitionPath = path.join(workspaceRoot, "agents", `${name}.md`);
	if (!existsSync(definitionPath)) {
		throw permanentError(`launch: no agent definition at agents/${name}.md`);
	}
	// Read once: parse, hash, and compile all see the same bytes.
	const definitionText = readFileSync(definitionPath, "utf8");
	const sessionId = `agent-${name}-${contextId}`;
	const receiverPath = path.join(workspaceRoot, "pi", "extensions", "agent-receiver.ts");
	const compiled = compileDefinition({ agentName: name, text: definitionText, workspaceRoot, sessionId, receiverPath });
	const defHash = compiled.hash;

	const stateDir = options.stateDir ?? agentStateDir(workspaceRoot);
	mkdirSync(stateDir, { recursive: true });
	const registryFile = path.join(stateDir, `${name}--${contextId}${REGISTRY_SUFFIX}`);
	const lockDir = path.join(stateDir, `${name}--${contextId}.lock.d`);
	const allocLockDir = path.join(stateDir, ".alloc.lock.d");
	const paneLabel = `${name}-${contextId}`;

	try {
		await reapIdleInstances(stateDir, surface, idleReapSeconds);
	} catch {
		// Lazy reap is best-effort and must not fail a launch.
	}

	const infoFromRegistry = (reg: Partial<Registry>, reused: boolean): LaunchInfo => ({
		name,
		endpoint: `http://127.0.0.1:${reg.PORT ?? ""}`,
		context: contextId,
		pane: reg.PANE_ID || null,
		reused,
		token: reg.TOKEN ?? "",
	});

	const tryReuse = async (checkHash: boolean): Promise<LaunchInfo | undefined> => {
		const reg = readRegistry(registryFile);
		if (!reg.PORT) return undefined;
		if (checkHash && reg.DEF_HASH !== defHash) return undefined;
		if (!(await cardMatches(Number(reg.PORT), name, signal))) return undefined;
		if (!(await surface.paneExists(reg.PANE_ID ?? ""))) return undefined;
		return infoFromRegistry(reg, true);
	};

	const closeRegisteredPane = async () => {
		const reg = readRegistry(registryFile);
		if (reg.PANE_ID) await surface.closePane(reg.PANE_ID);
		rmSync(registryFile, { force: true });
	};

	// Definition change, pre-lock: a registry written for different
	// definition content must not be reused. Skipped while another
	// launcher holds this instance's lock: that reservation is in
	// flight, not stale.
	if (!existsSync(lockDir) && existsSync(registryFile)) {
		if (readRegistry(registryFile).DEF_HASH !== defHash) {
			await closeRegisteredPane();
		}
	}

	const preLockReuse = await tryReuse(false);
	if (preLockReuse) return preLockReuse;
	if (signal?.aborted) throw abortedError();

	// Serialize concurrent launchers for the same instance. While
	// waiting, poll the reuse path (another launcher may have just
	// started this instance); stale takeover only past 120s with a
	// dead owner, so a merely slow live holder keeps exclusion.
	let lock: LockHandle | undefined;
	{
		const deadline = Date.now() + lockTimeoutMs;
		for (;;) {
			if (signal?.aborted) throw abortedError();
			lock = tryAcquireLock(lockDir);
			if (lock) break;
			if (tryStaleTakeover(lockDir, 120_000)) continue;
			const raced = await tryReuse(true);
			if (raced) return raced;
			if (signal?.aborted) throw abortedError();
			if (Date.now() >= deadline) {
				throw new LauncherError("launcher_error", `launch: timed out waiting for the ${name} launch lock`);
			}
			await sleep(200, signal);
		}
	}

	try {
		// Definition-change and reuse re-checks under the lock.
		if (existsSync(registryFile) && readRegistry(registryFile).DEF_HASH !== defHash) {
			await closeRegisteredPane();
		}
		const underLockReuse = await tryReuse(true);
		if (underLockReuse) return underLockReuse;
		if (signal?.aborted) throw abortedError();

		// Allocate a port under the global allocation lock, then
		// reserve it in this instance's registry BEFORE spawning:
		// concurrent launchers for other agents skip registered
		// ports, so two launches cannot claim one port. Prefer the
		// registered port when free, else scan upward.
		let port = 0;
		let agentToken = "";
		const allocLock = await acquireLock(allocLockDir, {
			timeoutMs: lockTimeoutMs,
			staleMs: 30_000,
			label: "port allocation",
			signal,
		});
		try {
			const preferred = Number(readRegistry(registryFile).PORT ?? "");
			if (preferred && (await portFree(preferred))) {
				port = preferred;
			} else {
				const usedPorts = new Set<number>();
				for (const entry of readdirSync(stateDir)) {
					if (!entry.endsWith(REGISTRY_SUFFIX)) continue;
					const p = Number(readRegistry(path.join(stateDir, entry)).PORT ?? "");
					if (Number.isInteger(p) && p > 0) usedPorts.add(p);
				}
				for (let candidate = FIRST_PORT; candidate <= LAST_PORT; candidate++) {
					if (usedPorts.has(candidate)) continue;
					if (await portFree(candidate)) {
						port = candidate;
						break;
					}
				}
			}
			if (!port) {
				throw new LauncherError("launcher_error", "launch: no free agent port found");
			}
			agentToken = randomBytes(32).toString("hex");
			writeRegistry(registryFile, {
				PORT: String(port),
				PANE_ID: "",
				NAME: name,
				CONTEXT: contextId,
				LABEL: paneLabel,
				TOKEN: agentToken,
				DEF_HASH: defHash,
			});
		} finally {
			allocLock.release();
		}

		const paneEnv: Record<string, string> = {
			AGENT_WORKSPACE_DIR: workspaceRoot,
			AGENT_A2A_PORT: String(port),
			AGENT_NAME: name,
			AGENT_DESCRIPTION: compiled.definition.description,
			AGENT_DEPTH: "1",
			AGENT_LAST_SEEN_FILE: registryFile,
			AGENT_TOOLS: compiled.toolsCsv,
			AGENT_TOKEN: agentToken,
			AGENT_MAX_TURNS: compiled.definition.maxTurns || "0",
		};
		const paneId = await surface.openStacked(paneLabel, process.cwd(), paneEnv, compiled.argv);

		// Persist the pane id before the readiness wait: if this
		// launch is aborted mid-wait, a retry can reuse this pane
		// instead of spawning a duplicate for the context.
		writeRegistry(registryFile, {
			PORT: String(port),
			PANE_ID: paneId,
			NAME: name,
			CONTEXT: contextId,
			LABEL: paneLabel,
			TOKEN: agentToken,
			DEF_HASH: defHash,
		});

		let ready = false;
		const readyDeadline = Date.now() + readyTimeoutMs;
		while (Date.now() < readyDeadline) {
			if (signal?.aborted) throw abortedError();
			if (await cardMatches(port, name, signal)) {
				ready = true;
				break;
			}
			await sleep(500, signal);
		}
		if (signal?.aborted) throw abortedError();
		if (!ready) {
			if (paneId) await surface.closePane(paneId);
			rmSync(registryFile, { force: true });
			throw new LauncherError(
				"launcher_error",
				`launch: agent ${name} did not become ready on port ${port}`,
			);
		}

		writeRegistry(registryFile, {
			PORT: String(port),
			PANE_ID: paneId,
			NAME: name,
			CONTEXT: contextId,
			LABEL: paneLabel,
			TOKEN: agentToken,
			DEF_HASH: defHash,
		});
		return {
			name,
			endpoint: `http://127.0.0.1:${port}`,
			context: contextId,
			pane: paneId || null,
			reused: false,
			token: agentToken,
		};
	} finally {
		lock.release();
	}
}
