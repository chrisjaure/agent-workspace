// Subagent launcher: ensure a context-addressed subagent instance is
// running in a visible stacked pane, or spawn it. talk_to_agent is
// the only caller, so there is no CLI surface here.
//
// Contracts:
// - Registry: one `<name>--<context>.json` file per instance under the
//   workspace state dir (keys port/paneId/name/context/label/token,
//   mode 0600). The receiver touches the registry mtime as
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
//   verify reuse by local-wire /health identity + live pane
//   (+ effective agent dir under the lock).
// - Pane env: launcher-owned AGENT_* assignments plus scrubbed
//   caller markers (PI_SUBAGENT_* and friends never leak into a
//   depth-1 pane). The surface is injectable; the default shells out
//   to zellij (or SURFACE_BIN in tests) with the same verb argv.
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	rmdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { connect as netConnect, createServer } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { sleep } from "./async.ts";
import {
	HEALTH_PROBE_TIMEOUT_MS,
	healthMatchesSnapshot,
	probeHealth,
} from "./wire.ts";
import { compileDefinition, LauncherError } from "./definition.ts";
import {
	agentStateDir,
	readRegistry,
	registryPath,
	writeRegistry,
	REGISTRY_SUFFIX,
} from "./registry.ts";
import type { Registry } from "./registry.ts";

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
	openStacked(
		name: string,
		cwd: string,
		env: Record<string, string>,
		argv: Array<string>,
	): Promise<string>;
	paneExists(id: string): Promise<boolean>;
	closePane(id: string): Promise<void>;
	listPanes(): Promise<Array<string>>;
}

export interface EnsureOptions {
	signal?: AbortSignal;
	workspaceRoot?: string;
	/** Worktree selector (listed path or directory basename) for the pane cwd. */
	worktree?: string;
	/** Base for worktree resolution and the default pane cwd (tests shrink it; default process.cwd()). */
	callerCwd?: string;
	surface?: Surface;
	stateDir?: string;
	readyTimeoutMs?: number;
	/** Ready-poll interval in ms (tests shrink it; default 500ms when unset). */
	readyPollMs?: number;
	lockTimeoutMs?: number;
	idleReapSeconds?: number;
}

// Caller environment that must never leak into a launched pane:
// launcher-allocated values are re-assigned below, and the PI_ markers
// would make the pane believe it has a parent session to relay to.
const SCRUB_VARS = [
	"AGENT_A2A_PORT",
	"AGENT_LOCAL_PORT",
	"AGENT_INSTANCE_ID",
	"AGENT_NAME",
	"AGENT_DESCRIPTION",
	"AGENT_LAST_SEEN_FILE",
	"AGENT_TOOLS",
	"AGENT_TOKEN",
	"AGENT_MAX_TURNS",
	"PI_SUBAGENT_PARENT_SESSION",
	"PI_IS_SUBAGENT",
	"PI_SUBAGENT_CHILD",
	"PI_SUBAGENT_NAME",
	"WORKSPACE_AGENT_ARGS",
];

const NAME_RE = /^[a-z0-9_-]+$/;
const CONTEXT_RE = /^[A-Za-z0-9_-]+$/;
const LOCK_POLL_INTERVAL_MS = 200;
const READY_POLL_INTERVAL_MS = 500;
const SURFACE_OUTPUT_PREVIEW_CHARS = 200;
const MS_PER_SECOND = 1000;
const EXEC_MAX_BUFFER_BYTES = 4_194_304;
const DEFAULT_READY_TIMEOUT_MS = 60_000;
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_REAP_SECONDS = 120;
const STALE_LOCK_MS = 120_000;
const MAX_CONTEXT_ID_LENGTH = 64;
const TOKEN_BYTES = 32;
const FIRST_PORT = 9921;
const LAST_PORT = 9999;

function permanentError(message: string): LauncherError {
	return new LauncherError("launcher_error", message, true);
}

function abortedError(): LauncherError {
	return new LauncherError(
		"aborted",
		"talk_to_agent aborted (caller cancelled)",
	);
}

/**
 * Resolve a worktree selector against `git worktree list` in callerCwd:
 * exact listed path or directory basename, exactly one match. The
 * selector is bounded to worktrees git already reports for this repo,
 * so a caller-supplied value can never aim a pane outside the repo.
 */
export async function resolveWorktreeSelector(
	selector: string,
	callerCwd: string,
): Promise<string> {
	let stdout: string;
	try {
		({ stdout } = await execFileAsync(
			"git",
			["-c", "core.quotePath=false", "worktree", "list", "--porcelain"],
			{ cwd: callerCwd, encoding: "utf8", maxBuffer: EXEC_MAX_BUFFER_BYTES },
		));
	} catch {
		throw permanentError(
			`launch: worktree selector '${selector}' requires a git working tree (caller cwd ${callerCwd})`,
		);
	}
	const listed: Array<string> = [];
	for (const stanza of stdout.split(/\n\n+/)) {
		let worktreePath: string | undefined;
		let bare = false;
		for (const line of stanza.split("\n")) {
			if (line.startsWith("worktree ")) {
				worktreePath = line.slice("worktree ".length);
			} else if (line === "bare") {
				bare = true;
			}
		}
		if (worktreePath && !bare) {
			listed.push(worktreePath);
		}
	}
	const matches = [
		...new Set(
			listed.filter((p) => p === selector || path.basename(p) === selector),
		),
	];
	if (matches.length === 0) {
		throw permanentError(
			`launch: unknown worktree '${selector}'; available worktrees: ${listed.map((p) => path.basename(p)).join(", ")}`,
		);
	}
	if (matches.length > 1) {
		throw permanentError(
			`launch: ambiguous worktree selector '${selector}'; matches: ${matches.join(", ")}`,
		);
	}
	let resolved: string;
	try {
		resolved = realpathSync(matches[0]);
		if (!statSync(resolved).isDirectory()) {
			throw new Error("not a directory");
		}
	} catch {
		throw permanentError(
			`launch: worktree '${selector}' is not a readable directory: ${matches[0]} (deleted without git worktree prune?)`,
		);
	}
	return resolved;
}

function realpathOrLexical(p: string): string {
	try {
		return realpathSync(p);
	} catch {
		return path.resolve(p);
	}
}

/**
 * Resolve the workspace root: AGENT_WORKSPACE_DIR first, then cwd and
 * its ancestors. A root is a directory containing an agents/ folder.
 */
export function resolveWorkspaceRoot(
	cwd: string = process.cwd(),
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	const candidates: Array<string> = [];
	if (env.AGENT_WORKSPACE_DIR) {
		candidates.push(env.AGENT_WORKSPACE_DIR);
	}
	let dir = path.resolve(cwd);
	for (;;) {
		candidates.push(dir);
		const parent = path.dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}
	for (const candidate of candidates) {
		if (existsSync(path.join(candidate, "agents"))) {
			return candidate;
		}
	}
	return undefined;
}

interface LockHandle {
	dir: string;
	token: string;
	release: () => void;
}

function errorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null || !("code" in error)) {
		return undefined;
	}
	return typeof error.code === "string" ? error.code : undefined;
}

function lockOwnerDead(dir: string): boolean {
	let pid: number;
	try {
		pid = Number.parseInt(
			readFileSync(path.join(dir, "owner"), "utf8").split(" ")[0],
			10,
		);
	} catch {
		return true;
	}
	if (!Number.isInteger(pid) || pid <= 0) {
		return true;
	}
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return errorCode(error) === "ESRCH";
	}
}

function tryStaleTakeover(dir: string, staleMs: number): boolean {
	let mtimeMs: number;
	try {
		mtimeMs = statSync(dir).mtimeMs;
	} catch {
		return false;
	}
	if (Date.now() - mtimeMs <= staleMs) {
		return false;
	}
	if (!lockOwnerDead(dir)) {
		return false;
	}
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
			let owner: string;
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
	} catch (error) {
		if (errorCode(error) === "EEXIST") {
			return undefined;
		}
		throw error;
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
	options: {
		timeoutMs: number;
		staleMs: number;
		label: string;
		signal?: AbortSignal;
	},
): Promise<LockHandle> {
	const deadline = Date.now() + options.timeoutMs;
	for (;;) {
		if (options.signal?.aborted) {
			throw abortedError();
		}
		const handle = tryAcquireLock(dir);
		if (handle) {
			return handle;
		}
		if (tryStaleTakeover(dir, options.staleMs)) {
			continue;
		}
		if (Date.now() >= deadline) {
			throw new LauncherError(
				"launcher_error",
				`launch: timed out waiting for the ${options.label} launch lock`,
			);
		}
		await sleep(LOCK_POLL_INTERVAL_MS, options.signal);
	}
}

type HealthState = "match" | "occupied" | "free";

/**
 * Whether a TCP connect to the port succeeds. Distinguishes a
 * wedged/non-HTTP listener (accepts, never answers /health) from a
 * refused connection: only ECONNREFUSED counts as free.
 */
function portOccupied(port: number, signal?: AbortSignal): Promise<boolean> {
	if (signal?.aborted) {
		return Promise.resolve(false);
	}
	return new Promise((resolve) => {
		const socket = netConnect({ host: "127.0.0.1", port });
		let settled = false;
		const finish = (occupied: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			socket.destroy();
			resolve(occupied);
		};
		const onAbort = () => finish(false);
		signal?.addEventListener("abort", onAbort, { once: true });
		socket.setTimeout(HEALTH_PROBE_TIMEOUT_MS, () => finish(true));
		socket.once("connect", () => finish(true));
		socket.once("error", (err: NodeJS.ErrnoException) =>
			finish(err.code !== "ECONNREFUSED"),
		);
	});
}

/**
 * One-shot health classification: `match` only when /health answers
 * with this agent's local-wire identity; `occupied` when anything
 * listens there (wrong protocol, non-HTTP, or hung); `free` when the
 * connection is refused. A single probe, so classification cannot
 * disagree with itself the way a responds-then-matches pair could.
 */
async function healthState(
	port: number,
	agentName: string,
	expectedInstanceId: string | undefined,
	signal?: AbortSignal,
): Promise<HealthState> {
	const timeoutSignal = AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS);
	const combined = signal
		? AbortSignal.any([signal, timeoutSignal])
		: timeoutSignal;
	const probe = await probeHealth(`http://127.0.0.1:${port}`, combined);
	if (probe.kind === "unreachable") {
		return (await portOccupied(port, signal)) ? "occupied" : "free";
	}
	return healthMatchesSnapshot(probe.health, {
		name: agentName,
		instanceId: expectedInstanceId,
	})
		? "match"
		: "occupied";
}

async function healthMatches(
	port: number,
	agentName: string,
	expectedInstanceId: string | undefined,
	signal?: AbortSignal,
): Promise<boolean> {
	return (
		(await healthState(port, agentName, expectedInstanceId, signal)) === "match"
	);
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

async function reapIdleInstances(
	stateDir: string,
	surface: Surface,
	idleSeconds: number,
): Promise<void> {
	let entries: Array<string>;
	try {
		entries = readdirSync(stateDir);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.endsWith(REGISTRY_SUFFIX) || !entry.includes("--")) {
			continue;
		}
		const key = entry.slice(0, -REGISTRY_SUFFIX.length);
		if (existsSync(path.join(stateDir, `${key}.lock.d`))) {
			continue;
		}
		const file = path.join(stateDir, entry);
		let ageMs: number;
		try {
			ageMs = Date.now() - statSync(file).mtimeMs;
		} catch {
			continue;
		}
		if (ageMs <= idleSeconds * MS_PER_SECOND) {
			continue;
		}
		const reg = readRegistry(file);
		const paneId = reg.paneId;
		if (paneId) {
			try {
				await surface.closePane(paneId);
			} catch {
				// Reaping is best-effort; the registry removal is the point.
			}
		} else if (reg.port) {
			// A pane-less registry is a reservation whose pane-id persist
			// never landed (launcher crash after spawn). If its process
			// still listens, deleting the registry would let allocation
			// spawn a second pane beside the orphan; the launch gate
			// refuses that case, so keep the registry for it to refuse.
			const state = await healthState(
				reg.port,
				reg.name ?? "",
				reg.instanceId ?? "",
			);
			if (state !== "free") {
				continue;
			}
		}
		rmSync(file, { force: true });
	}
}

// Pane toolchain activation follows the workspace provider setting
// (docs/architecture.md): WORKSPACE_PROVIDER=path means the inherited
// PATH only, with no silent mise fallback. Anything else (unset
// counts as mise) wraps the pane command in `mise exec` when mise is
// installed, so panes get the pinned tool versions.
let miseProbeCache: Promise<boolean> | undefined;
function misePrefix(env: NodeJS.ProcessEnv): Promise<Array<string>> {
	if (env.WORKSPACE_PROVIDER === "path") {
		return Promise.resolve([]);
	}
	miseProbeCache ??= (async () => {
		try {
			await execFileAsync("mise", ["--version"], { timeout: 5000 });
			return true;
		} catch {
			return false;
		}
	})();
	return miseProbeCache.then((ok) => (ok ? ["mise", "exec", "--"] : []));
}

async function runFile(
	file: string,
	args: Array<string>,
	cwd?: string,
): Promise<string> {
	try {
		const { stdout } = await execFileAsync(file, args, {
			cwd,
			maxBuffer: EXEC_MAX_BUFFER_BYTES,
		});
		return typeof stdout === "string" ? stdout : String(stdout);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		throw new LauncherError(
			"launcher_error",
			`launch: ${path.basename(file)} ${args[0] ?? ""} failed: ${msg}`,
		);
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
				...(await misePrefix(env)),
				...argv,
			];
			const out = surfaceBin
				? await runFile(surfaceBin, ["open-stacked", name, cwd, ...cmd], cwd)
				: await runFile(
						"zellij",
						[
							"action",
							"new-pane",
							"--stacked",
							"--no-focus",
							"--close-on-exit",
							"--name",
							name,
							"--cwd",
							cwd,
							"--",
							...cmd,
						],
						cwd,
					);
			const lines = out
				.split("\n")
				.map((l) => l.trim())
				.filter(Boolean);
			const paneId = lines.at(-1) ?? "";
			if (!paneId.startsWith("terminal_")) {
				throw new LauncherError(
					"launcher_error",
					`launch: could not determine the new pane id from surface output: ${out.trim().slice(0, SURFACE_OUTPUT_PREVIEW_CHARS)}`,
				);
			}
			return paneId;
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
			if (!id) {
				return false;
			}
			return (await this.listPanes()).includes(id);
		},
		async closePane(id) {
			if (!id) {
				return;
			}
			try {
				if (surfaceBin) {
					await runFile(surfaceBin, ["close", id]);
				} else {
					await runFile("zellij", ["action", "close-pane", "-p", id]);
				}
			} catch {
				// Closing is best-effort (the pane may already be gone).
			}
		},
	};
}

export interface PortAllocation {
	port: number;
	token: string;
	instanceId: string;
}

/**
 * Allocate a port under the global allocation lock, then reserve it
 * in this instance's registry BEFORE spawning: concurrent launchers
 * for other agents skip registered ports, so two launches cannot
 * claim one port. Prefer the registered port when free, else scan
 * upward. `portRange` is a test seam (default the production range).
 */
export async function allocatePort(args: {
	stateDir: string;
	registryFile: string;
	allocLockDir: string;
	lockTimeoutMs: number;
	signal?: AbortSignal;
	portRange?: readonly [number, number];
	reservation: Omit<Registry, "port" | "paneId" | "token" | "instanceId">;
}): Promise<PortAllocation> {
	const [firstPort, lastPort] = args.portRange ?? [FIRST_PORT, LAST_PORT];
	const allocLock = await acquireLock(args.allocLockDir, {
		timeoutMs: args.lockTimeoutMs,
		staleMs: 30_000,
		label: "port allocation",
		signal: args.signal,
	});
	try {
		let port = 0;
		const preferred = readRegistry(args.registryFile).port ?? 0;
		if (preferred && (await portFree(preferred))) {
			port = preferred;
		} else {
			const usedPorts = new Set<number>();
			for (const entry of readdirSync(args.stateDir)) {
				if (!entry.endsWith(REGISTRY_SUFFIX)) {
					continue;
				}
				const p = readRegistry(path.join(args.stateDir, entry)).port ?? 0;
				if (Number.isInteger(p) && p > 0) {
					usedPorts.add(p);
				}
			}
			for (let candidate = firstPort; candidate <= lastPort; candidate++) {
				if (usedPorts.has(candidate)) {
					continue;
				}
				if (await portFree(candidate)) {
					port = candidate;
					break;
				}
			}
		}
		if (!port) {
			throw new LauncherError(
				"launcher_error",
				"launch: no free agent port found",
			);
		}
		const token = randomBytes(TOKEN_BYTES).toString("hex");
		const instanceId = randomUUID();
		writeRegistry(args.registryFile, {
			port,
			paneId: null,
			name: args.reservation.name,
			context: args.reservation.context,
			label: args.reservation.label,
			token,
			agentDir: args.reservation.agentDir,
			cwd: args.reservation.cwd,
			instanceId,
		});
		return { port, token, instanceId };
	} finally {
		allocLock.release();
	}
}

type GateKnown = { health: HealthState; paneExists: boolean };

/**
 * One health probe under the lock classifies the registered port. A
 * live registered pane whose listener does not match this registry
 * (wrong-protocol rollout, recycled port, wedged or dead process) is
 * closed and respawned by the caller, never allocated beside. A
 * pane-less registry whose port is occupied cannot be closed by id
 * and must not be allocated beside either: refuse the launch until
 * the listener is gone. If the pane is gone but a foreign listener
 * remains, drop the stale registry and let the allocation scan skip
 * the busy port. Returns the classification to thread into the
 * under-lock reuse check so a transient second-probe failure cannot
 * strand a live pane the gate just classified as matching.
 */
async function applyRegisteredHealthGate(args: {
	registryFile: string;
	name: string;
	signal?: AbortSignal;
	surface: Surface;
	closeRegisteredPane: () => Promise<void>;
}): Promise<GateKnown | undefined> {
	if (!existsSync(args.registryFile) || args.signal?.aborted) {
		return undefined;
	}
	const reg = readRegistry(args.registryFile);
	if (!reg.port) {
		return undefined;
	}
	const state = await healthState(
		reg.port,
		args.name,
		reg.instanceId ?? "",
		args.signal,
	);
	if (!reg.paneId) {
		if (state !== "free") {
			throw new LauncherError(
				"launcher_error",
				`launch: registered port ${reg.port} for ${args.name} is occupied by a pane-less process; refusing to spawn a duplicate beside it`,
			);
		}
		return undefined;
	}
	if (await args.surface.paneExists(reg.paneId)) {
		if (state !== "match") {
			await args.closeRegisteredPane();
			return undefined;
		}
		return { health: state, paneExists: true };
	}
	if (state === "occupied") {
		rmSync(args.registryFile, { force: true });
	}
	return undefined;
}

/**
 * Poll /health until it matches this instance or the deadline
 * passes. Returns false on timeout; throws abortedError when the
 * caller signal fires. Cleanup policy (keep pane vs close pane)
 * stays with the caller: the two outcomes differ deliberately.
 */
export async function waitUntilReady(args: {
	port: number;
	name: string;
	instanceId: string;
	signal?: AbortSignal;
	timeoutMs: number;
	pollMs: number;
}): Promise<boolean> {
	const deadline = Date.now() + args.timeoutMs;
	while (Date.now() < deadline) {
		if (args.signal?.aborted) {
			throw abortedError();
		}
		if (
			await healthMatches(args.port, args.name, args.instanceId, args.signal)
		) {
			return true;
		}
		await sleep(args.pollMs, args.signal);
	}
	if (args.signal?.aborted) {
		throw abortedError();
	}
	return false;
}

export interface LaunchTarget {
	workspaceRoot: string;
	compiled: ReturnType<typeof compileDefinition>;
	effectiveAgentDir: string;
}

/**
 * Resolve workspace, load and compile the definition, and apply the
 * workspace agent-dir credential gate. Pure validation: no state
 * dir, lock, or registry side effects.
 */
export function loadLaunchTarget(
	name: string,
	contextId: string,
	workspaceRootOverride?: string,
): LaunchTarget {
	const workspaceRoot = workspaceRootOverride ?? resolveWorkspaceRoot();
	if (!workspaceRoot) {
		throw permanentError(
			"launch: cannot resolve workspace root (no agents/ directory found from AGENT_WORKSPACE_DIR or cwd)",
		);
	}
	const definitionPath = path.join(workspaceRoot, "agents", name, "AGENT.md");
	if (!existsSync(definitionPath)) {
		throw permanentError(
			`launch: no agent definition at agents/${name}/AGENT.md`,
		);
	}
	const definitionText = readFileSync(definitionPath, "utf8");
	const sessionId = `agent-${name}-${contextId}`;
	const compiled = compileDefinition({
		agentName: name,
		text: definitionText,
		workspaceRoot,
		sessionId,
	});
	// The pane discovers its receiver (and tools) from the agent dir, and
	// the workspace pi/ is the agent home regardless of the caller's cwd or
	// exported PI_CODING_AGENT_DIR (docs/architecture.md). When the workspace
	// has a pi/ directory, panes must use it: inheriting a foreign agent dir
	// would silently serve another checkout's receiver and permission
	// policy. Credentials live in that directory's auth.json, so a workspace
	// pi/ without one cannot run a pane at all; fail clearly instead of
	// falling back. Workspaces without pi/ keep the inherited agent dir.
	const workspacePiDir = path.join(workspaceRoot, "pi");
	const effectiveAgentDir = existsSync(workspacePiDir) ? workspacePiDir : "";
	if (
		effectiveAgentDir &&
		!existsSync(path.join(workspacePiDir, "auth.json"))
	) {
		throw permanentError(
			`launch: ${workspacePiDir} has no auth.json; subagent panes use the workspace agent dir and need credentials there (run pi /login with PI_CODING_AGENT_DIR=${workspacePiDir}, or link/copy auth.json into it)`,
		);
	}
	return { workspaceRoot, compiled, effectiveAgentDir };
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
	const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
	const readyPollMs = options.readyPollMs ?? READY_POLL_INTERVAL_MS;
	const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
	const idleReapSeconds = options.idleReapSeconds ?? DEFAULT_IDLE_REAP_SECONDS;

	if (signal?.aborted) {
		throw abortedError();
	}
	if (process.env.AGENT_DEPTH === "1") {
		throw permanentError(
			"launch: subagents cannot launch agents (depth cap 1)",
		);
	}
	if (!NAME_RE.test(name)) {
		throw permanentError(`launch: invalid agent name: ${name}`);
	}
	if (contextId && contextId.length > MAX_CONTEXT_ID_LENGTH) {
		throw permanentError(
			`launch: --context is too long (max ${MAX_CONTEXT_ID_LENGTH} characters)`,
		);
	}
	if (contextId && !CONTEXT_RE.test(contextId)) {
		throw permanentError(
			`launch: invalid --context ${contextId} (letters, digits, _ and - only)`,
		);
	}
	if (!contextId) {
		throw permanentError(
			"launch: --context <id> is required (every launch is context-addressed)",
		);
	}

	const { workspaceRoot, compiled, effectiveAgentDir } = loadLaunchTarget(
		name,
		contextId,
		options.workspaceRoot,
	);
	const callerCwd = options.callerCwd ?? process.cwd();
	const stateDir = options.stateDir ?? agentStateDir(workspaceRoot);
	mkdirSync(stateDir, { recursive: true });
	const registryFile = registryPath(stateDir, name, contextId);
	// A pane is bound to the cwd recorded at its launch: an omitted
	// selector reuses that binding instead of forcing callers to
	// repeat it on follow-ups. A record under a different agent dir
	// is stale by definition, so its binding does not carry over.
	const bound = options.worktree ? undefined : readRegistry(registryFile);
	const paneCwd = options.worktree
		? await resolveWorktreeSelector(options.worktree, callerCwd)
		: bound?.cwd && (bound.agentDir ?? "") === effectiveAgentDir
			? bound.cwd
			: realpathOrLexical(callerCwd);
	const lockDir = path.join(stateDir, `${name}--${contextId}.lock.d`);
	const allocLockDir = path.join(stateDir, ".alloc.lock.d");
	const paneLabel = `${name}-${contextId}`;

	try {
		await reapIdleInstances(stateDir, surface, idleReapSeconds);
	} catch {
		// Lazy reap is best-effort and must not fail a launch.
	}

	const infoFromRegistry = (
		reg: Partial<Registry>,
		reused: boolean,
	): LaunchInfo => ({
		name,
		endpoint: `http://127.0.0.1:${reg.port ?? ""}`,
		context: contextId,
		pane: reg.paneId ?? null,
		reused,
		token: reg.token ?? "",
	});

	const registryStale = (reg: Partial<Registry>) =>
		(reg.agentDir ?? "") !== effectiveAgentDir || (reg.cwd ?? "") !== paneCwd;

	// A live pane in another cwd must not be closed and replaced under
	// the same context: the caller has to pick a new context or stop
	// the old pane explicitly. Dead mismatches fall through to stale.
	// Liveness is pane existence alone: a live but unhealthy pane is
	// still a conversation the caller did not ask to move.
	const assertLiveCwdCompatible = async (
		reg: Partial<Registry>,
	): Promise<void> => {
		if (!reg.cwd || reg.cwd === paneCwd) {
			return;
		}
		const live =
			reg.paneId !== null &&
			reg.paneId !== undefined &&
			(await surface.paneExists(reg.paneId));
		if (live) {
			throw permanentError(
				`launch: agent ${name} context ${contextId} is running in ${reg.cwd}; pass the same worktree for this context, use a new contextId, or stop_agent it first`,
			);
		}
	};

	// `known` threads an already-taken health+pane classification into
	// the under-lock reuse check so a transient second-probe failure
	// cannot strand a live pane the gate just classified as matching.
	const tryReuse = async (known?: {
		health: HealthState;
		paneExists: boolean;
	}): Promise<LaunchInfo | undefined> => {
		const reg = readRegistry(registryFile);
		const port = reg.port;
		if (!port) {
			return undefined;
		}
		if ((reg.agentDir ?? "") !== effectiveAgentDir) {
			return undefined;
		}
		if ((reg.cwd ?? "") !== paneCwd) {
			return undefined;
		}
		const healthy = known
			? known.health === "match"
			: await healthMatches(port, name, reg.instanceId ?? "", signal);
		if (!healthy) {
			return undefined;
		}
		const exists = known
			? known.paneExists
			: await surface.paneExists(reg.paneId ?? "");
		if (!exists) {
			return undefined;
		}
		return infoFromRegistry(reg, true);
	};

	const closeRegisteredPane = async () => {
		const reg = readRegistry(registryFile);
		if (reg.paneId) {
			await surface.closePane(reg.paneId);
			// closePane is best-effort at the surface (a gone pane and a
			// failed close look alike there). Verify before removing the
			// registry: proceeding beside a survived pane would spawn a
			// duplicate for this context.
			if (await surface.paneExists(reg.paneId)) {
				throw new LauncherError(
					"launcher_error",
					`launch: failed to close pane ${reg.paneId} for ${name}; refusing to spawn a duplicate beside it`,
				);
			}
		}
		rmSync(registryFile, { force: true });
	};

	if (!existsSync(lockDir) && existsSync(registryFile)) {
		const reg = readRegistry(registryFile);
		await assertLiveCwdCompatible(reg);
		if (registryStale(reg)) {
			await closeRegisteredPane();
		}
	}

	const preLockReuse = await tryReuse();
	if (preLockReuse) {
		return preLockReuse;
	}
	if (signal?.aborted) {
		throw abortedError();
	}

	// Serialize concurrent launchers for the same instance. While
	// waiting, poll the reuse path (another launcher may have just
	// started this instance); stale takeover only past 120s with a
	// dead owner, so a merely slow live holder keeps exclusion.
	let lock: LockHandle | undefined;
	{
		const deadline = Date.now() + lockTimeoutMs;
		for (;;) {
			if (signal?.aborted) {
				throw abortedError();
			}
			lock = tryAcquireLock(lockDir);
			if (lock) {
				break;
			}
			if (tryStaleTakeover(lockDir, STALE_LOCK_MS)) {
				continue;
			}
			const raced = await tryReuse();
			if (raced) {
				return raced;
			}
			if (signal?.aborted) {
				throw abortedError();
			}
			if (Date.now() >= deadline) {
				throw new LauncherError(
					"launcher_error",
					`launch: timed out waiting for the ${name} launch lock`,
				);
			}
			await sleep(LOCK_POLL_INTERVAL_MS, signal);
		}
	}

	try {
		if (existsSync(registryFile)) {
			const reg = readRegistry(registryFile);
			await assertLiveCwdCompatible(reg);
			if (registryStale(reg)) {
				await closeRegisteredPane();
			}
		}
		const gateKnown = await applyRegisteredHealthGate({
			registryFile,
			name,
			signal,
			surface,
			closeRegisteredPane,
		});
		const underLockReuse = await tryReuse(gateKnown);
		if (underLockReuse) {
			return underLockReuse;
		}
		if (signal?.aborted) {
			throw abortedError();
		}

		// Allocate a port under the global allocation lock, then
		// reserve it in this instance's registry BEFORE spawning:
		// concurrent launchers for other agents skip registered
		// ports, so two launches cannot claim one port. Prefer the
		// registered port when free, else scan upward.
		const {
			port,
			token: agentToken,
			instanceId: agentInstanceId,
		} = await allocatePort({
			stateDir,
			registryFile,
			allocLockDir,
			lockTimeoutMs,
			signal,
			reservation: {
				name,
				context: contextId,
				label: paneLabel,
				agentDir: effectiveAgentDir,
				cwd: paneCwd,
			},
		});

		const paneEnv: Record<string, string> = {
			AGENT_WORKSPACE_DIR: workspaceRoot,
			AGENT_LOCAL_PORT: String(port),
			AGENT_INSTANCE_ID: agentInstanceId,
			AGENT_NAME: name,
			AGENT_DESCRIPTION: compiled.definition.description,
			AGENT_DEPTH: "1",
			// pi-blackhole Tier-1 subagent marker: OM workers skip this pane
			// (subagentMemory: "off"); deterministic compaction is unaffected.
			PI_SUBAGENT_CHILD: "1",
			AGENT_LAST_SEEN_FILE: registryFile,
			AGENT_TOOLS: compiled.toolsCsv,
			AGENT_TOKEN: agentToken,
			AGENT_MAX_TURNS: compiled.definition.maxTurns || "0",
		};
		if (effectiveAgentDir) {
			paneEnv.PI_CODING_AGENT_DIR = effectiveAgentDir;
		}
		const paneId = await surface.openStacked(
			paneLabel,
			paneCwd,
			paneEnv,
			compiled.argv,
		);

		// Persist the pane id before the readiness wait: if this
		// launch is aborted mid-wait, a retry can reuse this pane
		// instead of spawning a duplicate for the context.
		writeRegistry(registryFile, {
			port,
			paneId,
			name,
			context: contextId,
			label: paneLabel,
			token: agentToken,
			agentDir: effectiveAgentDir,
			cwd: paneCwd,
			instanceId: agentInstanceId,
		});

		const ready = await waitUntilReady({
			port,
			name,
			instanceId: agentInstanceId,
			signal,
			timeoutMs: readyTimeoutMs,
			pollMs: readyPollMs,
		});
		if (!ready) {
			if (paneId) {
				await surface.closePane(paneId);
			}
			rmSync(registryFile, { force: true });
			throw new LauncherError(
				"launcher_error",
				`launch: agent ${name} did not become ready on port ${port}`,
			);
		}

		writeRegistry(registryFile, {
			port,
			paneId,
			name,
			context: contextId,
			label: paneLabel,
			token: agentToken,
			agentDir: effectiveAgentDir,
			cwd: paneCwd,
			instanceId: agentInstanceId,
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
