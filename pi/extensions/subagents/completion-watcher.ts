// Completion watcher for delegated jobs that outlive their call: a job
// dispatched with wait:false, or left running by a lost dispatch ack,
// finishes after talk_to_agent has returned. The watcher polls the
// retained job snapshot with bounded backoff; a terminal snapshot
// injects exactly one message into the owning session, and repeated
// fetch failures surface as watcher_failed instead of polling forever.
// Pending watchers persist (handles only, no endpoint/token) under the
// state dir keyed by root session id, so a /reload or same-session
// restart rehydrates them on session_start. A
// different session never inherits another session's entries.
//
// The watcher is a per-extension-instance service created by
// createCompletionWatcher: no module-global state and no Pi handle, so
// reloads cannot leak watchers across instances. The composition root
// (agent-tools.ts) injects state-dir lookup, instance resolution, and the
// Pi delivery closure.
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { getJob } from "./client.ts";
import { toJsonObject } from "./wire.ts";
import type { JobSnapshot } from "./client.ts";
import { sleep } from "./async.ts";
import type { RegisteredInstance } from "./delegate-instances.ts";
import { errMessage } from "./delegate-errors.ts";
import { safePathSegment } from "./safe-path-segment.ts";

/** A task to watch until it settles or delivery is suppressed. */
export interface WatchTask {
	name: string;
	contextId: string;
	jobId: string;
	endpoint: string;
	token: string;
	/** Root session that owns delivery; undefined disables persistence. */
	sessionId?: string;
	/** Session agentId for the context, echoed in delivery for easy continuation. */
	agentId?: string;
}

/** One watcher delivery handed to the composition root's deliver closure. */
export interface WatcherDelivery {
	name: string;
	contextId: string;
	jobId: string;
	status: string;
	content: string;
	agentId?: string;
}

/**
 * A suppressed watcher, opaque to callers: carries only the original
 * WatchTask so a failed stop can restore it via resumeWatching.
 */
export interface SuppressedWatcher {
	readonly task: WatchTask;
}

/** Completion-watcher service for one extension instance. */
export interface CompletionWatcher {
	watch(task: WatchTask): void;
	/** Snapshot of currently watched tasks, in registration order. */
	activeJobs(): Array<WatchTask>;
	/** Suppress delivery and abort streaming without cancelling the task. */
	stopWatching(jobId: string): SuppressedWatcher | undefined;
	/** Restore a suppressed task with a fresh controller after a failed stop. */
	resumeWatching(entry: SuppressedWatcher | undefined): void;
	/** Re-register this session's persisted watchers (session_start). */
	rehydrate(sessionId: string): number;
	/** Abort and clear in-memory watchers; persisted entries stay for rehydration. */
	shutdown(): void;
}

/** Dependencies and policy knobs for createCompletionWatcher. */
export interface CompletionWatcherOptions {
	getStateDir(): string | undefined;
	resolveInstance(name: string, contextId: string): RegisteredInstance;
	deliver(delivery: WatcherDelivery): void;
	/** Stream-failure attempts before watcher_failed (default 8). */
	maxAttempts?: number;
	/** Backoff base delay in ms (default 250). */
	retryBaseMs?: number;
	/** Backoff delay cap in ms (default 4000). */
	retryMaxMs?: number;
	/** Backoff multiplier per failure (default 2). */
	backoffFactor?: number;
	/** Session starts a failed rehydration resolution is retried across (default 5). */
	maxRehydrateAttempts?: number;
	/** Days after which other sessions' persisted entries are pruned (default 7). */
	staleDays?: number;
}

interface WatcherEntry {
	name: string;
	contextId: string;
	jobId: string;
	endpoint: string;
	token: string;
	sessionId: string | undefined;
	agentId?: string;
	controller: AbortController;
	delivered: boolean;
}

const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_RETRY_BASE_MS = 250;
const DEFAULT_RETRY_MAX_MS = 4000;
const DEFAULT_BACKOFF_FACTOR = 2;
const DEFAULT_MAX_REHYDRATE_ATTEMPTS = 5;
const DEFAULT_STALE_DAYS = 7;
const WATCHER_PERSIST_DIR = "watchers";
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

/** Create the completion-watcher service for one extension instance. */
export function createCompletionWatcher(
	options: CompletionWatcherOptions,
): CompletionWatcher {
	const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
	const retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
	const retryMaxMs = options.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
	const backoffFactor = options.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
	const maxRehydrateAttempts =
		options.maxRehydrateAttempts ?? DEFAULT_MAX_REHYDRATE_ATTEMPTS;
	const staleSessionMs =
		(options.staleDays ?? DEFAULT_STALE_DAYS) *
		HOURS_PER_DAY *
		MINUTES_PER_HOUR *
		SECONDS_PER_MINUTE *
		MS_PER_SECOND;
	const watchers = new Map<string, WatcherEntry>();

	function persistedWatcherFile(entry: {
		sessionId: string | undefined;
		jobId: string;
	}): string | undefined {
		const base = options.getStateDir();
		if (!base || !entry.sessionId) {
			return undefined;
		}
		return path.join(
			base,
			WATCHER_PERSIST_DIR,
			safePathSegment(entry.sessionId),
			`${safePathSegment(entry.jobId)}.json`,
		);
	}

	/** Best-effort: persistence must never break delegation itself. */
	function persistWatcher(entry: WatcherEntry): void {
		const file = persistedWatcherFile(entry);
		if (!file) {
			return;
		}
		try {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(
				file,
				JSON.stringify({
					name: entry.name,
					contextId: entry.contextId,
					jobId: entry.jobId,
					sessionId: entry.sessionId,
					agentId: entry.agentId,
				}),
			);
		} catch {
			// Persistence is best-effort; an in-memory watcher still runs.
		}
	}

	function removePersistedWatcher(entry: WatcherEntry): void {
		const file = persistedWatcherFile(entry);
		if (!file) {
			return;
		}
		try {
			rmSync(file, { force: true });
		} catch {
			// Best-effort cleanup; stale-file pruning covers leftovers.
		}
	}

	/** Deliver a terminal job snapshot exactly once, then deregister. */
	function deliverWatcherTask(
		entry: WatcherEntry,
		snapshot: JobSnapshot,
	): void {
		if (entry.delivered) {
			return;
		}
		entry.delivered = true;
		if (watchers.get(entry.jobId) === entry) {
			watchers.delete(entry.jobId);
		}
		removePersistedWatcher(entry);
		let headline: string;
		let body: string;
		if (snapshot.state === "completed") {
			const reply = snapshot.reply ?? "";
			headline = reply
				? `Subagent ${entry.name} finished`
				: `Subagent ${entry.name} finished with an empty reply`;
			body = reply;
		} else {
			const detail = snapshot.detail ?? `job ended in state ${snapshot.state}`;
			headline = `Subagent ${entry.name} ended without completing`;
			body = detail;
		}
		const who = entry.agentId
			? `agent ${entry.agentId}`
			: `agent ${entry.name}`;
		const content = `${headline} (${who}):\n\n${body}`;
		options.deliver({
			name: entry.name,
			contextId: entry.contextId,
			jobId: entry.jobId,
			status: snapshot.state,
			content,
			agentId: entry.agentId,
		});
	}

	/** Surface a watcher that could never reconcile, with the handles. */
	function failWatcher(entry: WatcherEntry, error: unknown): void {
		if (entry.delivered) {
			return;
		}
		entry.delivered = true;
		if (watchers.get(entry.jobId) === entry) {
			watchers.delete(entry.jobId);
		}
		removePersistedWatcher(entry);
		options.deliver({
			name: entry.name,
			contextId: entry.contextId,
			jobId: entry.jobId,
			agentId: entry.agentId,
			status: "watcher_failed",
			content: `Lost track of subagent ${entry.name}${entry.agentId ? ` (${entry.agentId})` : ""}: ${errMessage(error)}. The subagent may still be running in its pane; check the pane transcript for its reply.`,
		});
	}

	async function runWatcher(entry: WatcherEntry): Promise<void> {
		let failures = 0;
		try {
			while (!entry.controller.signal.aborted && !entry.delivered) {
				try {
					const snapshot = await getJob(
						entry.endpoint,
						entry.token || undefined,
						entry.jobId,
						entry.controller.signal,
					);
					failures = 0;
					if (
						snapshot.jobId !== entry.jobId ||
						snapshot.contextId !== entry.contextId
					) {
						failWatcher(
							entry,
							new Error(
								`snapshot identity mismatch: expected job ${entry.jobId} in context ${entry.contextId}, got job ${snapshot.jobId} in context ${snapshot.contextId}`,
							),
						);
						return;
					}
					if (snapshot.state !== "working") {
						deliverWatcherTask(entry, snapshot);
						return;
					}
					await sleep(retryBaseMs, entry.controller.signal);
				} catch (error) {
					if (entry.controller.signal.aborted || entry.delivered) {
						return;
					}
					failures++;
					if (failures >= maxAttempts) {
						failWatcher(entry, error);
						return;
					}
					await sleep(
						Math.min(retryBaseMs * backoffFactor ** (failures - 1), retryMaxMs),
						entry.controller.signal,
					);
				}
			}
		} finally {
			if (watchers.get(entry.jobId) === entry) {
				watchers.delete(entry.jobId);
			}
		}
	}

	function watch(task: WatchTask): void {
		if (watchers.has(task.jobId)) {
			return;
		}
		const entry: WatcherEntry = {
			name: task.name,
			contextId: task.contextId,
			jobId: task.jobId,
			endpoint: task.endpoint,
			token: task.token,
			sessionId: task.sessionId,
			agentId: task.agentId,
			controller: new AbortController(),
			delivered: false,
		};
		watchers.set(task.jobId, entry);
		persistWatcher(entry);
		void runWatcher(entry);
	}

	/** Drop other sessions' persisted entries once they are clearly stale. */
	function pruneStaleWatcherSessions(currentSessionId: string): void {
		const base = options.getStateDir();
		if (!base) {
			return;
		}
		const root = path.join(base, WATCHER_PERSIST_DIR);
		let names: Array<string>;
		try {
			names = readdirSync(root);
		} catch {
			return;
		}
		const cutoff = Date.now() - staleSessionMs;
		for (const name of names) {
			if (name === safePathSegment(currentSessionId)) {
				continue;
			}
			const dir = path.join(root, name);
			try {
				if (statSync(dir).mtimeMs < cutoff) {
					rmSync(dir, { recursive: true, force: true });
				}
			} catch {
				// Best-effort pruning; a racing session may hold the dir.
			}
		}
	}

	/**
	 * Re-register watchers persisted by this session before a reload (or
	 * a previous process run of the same session). Endpoint/token are
	 * re-resolved from the registry so a respawned pane's current port
	 * wins and no secret is stored in the watcher file. Malformed or
	 * foreign entries are dropped immediately; entries whose instance
	 * cannot be resolved yet are kept and retried on later session
	 * starts (a transient registry failure must not lose the result),
	 * dropping only after maxRehydrateAttempts failures.
	 */
	function rehydrate(sessionId: string): number {
		const base = options.getStateDir();
		if (!base) {
			return 0;
		}
		pruneStaleWatcherSessions(sessionId);
		const dir = path.join(
			base,
			WATCHER_PERSIST_DIR,
			safePathSegment(sessionId),
		);
		let files: Array<string>;
		try {
			files = readdirSync(dir);
		} catch {
			return 0;
		}
		let restored = 0;
		for (const file of files) {
			if (!file.endsWith(".json")) {
				continue;
			}
			const full = path.join(dir, file);
			let parsed: ReturnType<typeof toJsonObject>;
			try {
				parsed = toJsonObject(JSON.parse(readFileSync(full, "utf8")));
			} catch {
				parsed = undefined;
			}
			const name = parsed?.name;
			const contextId = parsed?.contextId;
			const jobId = parsed?.jobId;
			if (
				typeof name !== "string" ||
				typeof contextId !== "string" ||
				typeof jobId !== "string" ||
				parsed?.sessionId !== sessionId
			) {
				try {
					rmSync(full, { force: true });
				} catch {
					// Best-effort cleanup of a corrupt/foreign entry.
				}
				continue;
			}
			const agentId =
				typeof parsed?.agentId === "string" ? parsed.agentId : undefined;
			try {
				const instance = options.resolveInstance(name, contextId);
				watch({
					name,
					contextId,
					jobId,
					endpoint: instance.endpoint,
					token: instance.token,
					sessionId,
					agentId,
				});
				restored++;
			} catch {
				const attempts =
					typeof parsed?.attempts === "number" ? parsed.attempts : 0;
				try {
					if (attempts + 1 >= maxRehydrateAttempts) {
						rmSync(full, { force: true });
					} else {
						writeFileSync(
							full,
							JSON.stringify({
								name,
								contextId,
								jobId,
								sessionId,
								agentId,
								attempts: attempts + 1,
							}),
						);
					}
				} catch {
					// Best-effort bookkeeping; pruning covers leftovers.
				}
			}
		}
		return restored;
	}

	return {
		watch,
		activeJobs(): Array<WatchTask> {
			return [...watchers.values()].map((entry) => ({
				name: entry.name,
				contextId: entry.contextId,
				jobId: entry.jobId,
				endpoint: entry.endpoint,
				token: entry.token,
				sessionId: entry.sessionId,
				agentId: entry.agentId,
			}));
		},
		stopWatching(jobId: string): SuppressedWatcher | undefined {
			const entry = watchers.get(jobId);
			if (!entry) {
				return undefined;
			}
			entry.delivered = true;
			entry.controller.abort();
			watchers.delete(jobId);
			removePersistedWatcher(entry);
			return {
				task: {
					name: entry.name,
					contextId: entry.contextId,
					jobId: entry.jobId,
					endpoint: entry.endpoint,
					token: entry.token,
					sessionId: entry.sessionId,
					agentId: entry.agentId,
				},
			};
		},
		resumeWatching(suppressed: SuppressedWatcher | undefined): void {
			if (!suppressed) {
				return;
			}
			watch(suppressed.task);
		},
		rehydrate,
		shutdown(): void {
			for (const entry of watchers.values()) {
				entry.controller.abort();
			}
			watchers.clear();
		},
	};
}
