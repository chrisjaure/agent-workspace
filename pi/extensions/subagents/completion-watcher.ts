// Completion watcher for delegated tasks that outlive their call: a task
// dispatched with wait:false, or left running by an expired wait timeout,
// finishes after delegate_agent has returned. The watcher consumes the A2A
// task stream (resubscribeTask) as a notification only and reconciles every
// hint against getTask, so completion before subscribing, stream drops, and
// stream replays can neither lose nor duplicate the result: terminal
// delivery injects exactly one message into the owning session. Pending
// watchers persist (handles only, no endpoint/token) under the state dir
// keyed by root session id, so a /reload or same-session restart rehydrates
// them on session_start; shutdown only aborts the in-memory watchers. A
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
import {
	createSubagentClient,
	inputRequest,
	isTaskWaitDone,
	replyText,
	taskFailure,
	toJsonObject,
	TaskState,
} from "./client.ts";
import type { Task } from "./client.ts";
import { sleep } from "./async.ts";
import type { RegisteredInstance } from "./delegate-instances.ts";
import { errMessage } from "./delegate-errors.ts";

/** A task to watch until it settles or delivery is suppressed. */
export interface WatchTask {
	name: string;
	contextId: string;
	taskId: string;
	endpoint: string;
	token: string;
	/** Root session that owns delivery; undefined disables persistence. */
	sessionId?: string;
}

/** One watcher delivery handed to the composition root's deliver closure. */
export interface WatcherDelivery {
	name: string;
	contextId: string;
	taskId: string;
	status: string;
	content: string;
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
	/** Suppress delivery and abort streaming without cancelling the task. */
	stopWatching(taskId: string): SuppressedWatcher | undefined;
	/** Restore a suppressed task with a fresh controller after a failed stop. */
	resumeWatching(entry: SuppressedWatcher | undefined): void;
	/** Re-register this session's persisted watchers (session_start). */
	rehydrate(sessionId: string): void;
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
	taskId: string;
	endpoint: string;
	token: string;
	sessionId: string | undefined;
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

/** Make an id safe to use as a single path segment. */
function safePathSegment(value: string): string {
	return value.replaceAll(/[^A-Za-z0-9_-]/g, "_");
}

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
		taskId: string;
	}): string | undefined {
		const base = options.getStateDir();
		if (!base || !entry.sessionId) {
			return undefined;
		}
		return path.join(
			base,
			WATCHER_PERSIST_DIR,
			safePathSegment(entry.sessionId),
			`${safePathSegment(entry.taskId)}.json`,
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
					taskId: entry.taskId,
					sessionId: entry.sessionId,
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

	/** Deliver a reconciled terminal task exactly once, then deregister. */
	function deliverWatcherTask(entry: WatcherEntry, task: Task): void {
		if (entry.delivered) {
			return;
		}
		entry.delivered = true;
		if (watchers.get(entry.taskId) === entry) {
			watchers.delete(entry.taskId);
		}
		removePersistedWatcher(entry);
		const state = task.status?.state;
		let headline: string;
		let body: string;
		if (state === TaskState.TASK_STATE_COMPLETED) {
			const reply = replyText(task);
			headline = reply
				? `Subagent ${entry.name} finished`
				: `Subagent ${entry.name} finished with an empty reply`;
			body = reply;
		} else if (state === TaskState.TASK_STATE_INPUT_REQUIRED) {
			const question = inputRequest(task);
			headline = question
				? `Subagent ${entry.name} needs your input`
				: `Subagent ${entry.name} paused without a readable question`;
			body = question ?? "";
		} else {
			const detail =
				taskFailure(task).detail ?? `task ended in state ${String(state)}`;
			headline = `Subagent ${entry.name} ended without completing`;
			body = detail;
		}
		let content = `${headline} (task ${entry.taskId}, context ${entry.contextId}):\n\n${body}`;
		if (state === TaskState.TASK_STATE_INPUT_REQUIRED) {
			content +=
				"\n\nAnswer by calling delegate_agent again with that contextId AND taskId, putting your answer in the task text.";
		}
		options.deliver({
			name: entry.name,
			contextId: entry.contextId,
			taskId: entry.taskId,
			status: String(state),
			content,
		});
	}

	/** Surface a watcher that could never reconcile, with the handles. */
	function failWatcher(entry: WatcherEntry, error: unknown): void {
		if (entry.delivered) {
			return;
		}
		entry.delivered = true;
		if (watchers.get(entry.taskId) === entry) {
			watchers.delete(entry.taskId);
		}
		removePersistedWatcher(entry);
		options.deliver({
			name: entry.name,
			contextId: entry.contextId,
			taskId: entry.taskId,
			status: "watcher_failed",
			content: `Lost track of subagent ${entry.name} (task ${entry.taskId}, context ${entry.contextId}): ${errMessage(error)}. The subagent may still be running in its pane; check the pane transcript for its reply.`,
		});
	}

	async function runWatcher(entry: WatcherEntry): Promise<void> {
		let failures = 0;
		try {
			while (!entry.controller.signal.aborted && !entry.delivered) {
				try {
					const client = await createSubagentClient({
						baseUrl: entry.endpoint,
						token: entry.token,
						// Abort/shutdown must also bound the card fetch.
						signal: entry.controller.signal,
					});
					if (entry.controller.signal.aborted) {
						return;
					}
					const task = await client.getTask(
						{ id: entry.taskId, tenant: "" },
						{ signal: entry.controller.signal },
					);
					const state = task.status?.state;
					if (state !== undefined && isTaskWaitDone(state)) {
						deliverWatcherTask(entry, task);
						return;
					}
					// NOTE: failures is NOT reset on a successful getTask: a
					// stream that always fails while getTask keeps answering
					// "working" would otherwise loop forever without ever
					// reaching failWatcher. Reset only after a stream that
					// actually produced events (below).
					let sawEvent = false;
					for await (const event of client.resubscribeTask(
						{ id: entry.taskId, tenant: "" },
						{ signal: entry.controller.signal },
					)) {
						if (entry.controller.signal.aborted || entry.delivered) {
							break;
						}
						sawEvent = true;
						const payload = event.payload;
						if (!payload) {
							continue;
						}
						if (payload.$case === "statusUpdate" || payload.$case === "task") {
							const s = payload.value.status?.state;
							if (s !== undefined && isTaskWaitDone(s)) {
								break;
							}
						} else if (
							payload.$case === "artifactUpdate" &&
							payload.value.lastChunk
						) {
							break;
						}
					}
					if (entry.controller.signal.aborted || entry.delivered) {
						return;
					}
					if (!sawEvent) {
						// A stream ending without a single event (or a
						// resubscribe that resolves empty) made no progress:
						// count it like a failure via the catch below.
						throw new Error("task stream ended without events");
					}
					failures = 0;
					// Stream ended or hinted terminal: loop to reconcile via
					// getTask. The pause also prevents a tight loop when the
					// server closes streams immediately.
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
			if (watchers.get(entry.taskId) === entry) {
				watchers.delete(entry.taskId);
			}
		}
	}

	function watch(task: WatchTask): void {
		if (watchers.has(task.taskId)) {
			return;
		}
		const entry: WatcherEntry = {
			name: task.name,
			contextId: task.contextId,
			taskId: task.taskId,
			endpoint: task.endpoint,
			token: task.token,
			sessionId: task.sessionId,
			controller: new AbortController(),
			delivered: false,
		};
		watchers.set(task.taskId, entry);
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
	function rehydrate(sessionId: string): void {
		const base = options.getStateDir();
		if (!base) {
			return;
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
			return;
		}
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
			const taskId = parsed?.taskId;
			if (
				typeof name !== "string" ||
				typeof contextId !== "string" ||
				typeof taskId !== "string" ||
				parsed?.sessionId !== sessionId
			) {
				try {
					rmSync(full, { force: true });
				} catch {
					// Best-effort cleanup of a corrupt/foreign entry.
				}
				continue;
			}
			try {
				const instance = options.resolveInstance(name, contextId);
				watch({
					name,
					contextId,
					taskId,
					endpoint: instance.endpoint,
					token: instance.token,
					sessionId,
				});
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
								taskId,
								sessionId,
								attempts: attempts + 1,
							}),
						);
					}
				} catch {
					// Best-effort bookkeeping; pruning covers leftovers.
				}
			}
		}
	}

	return {
		watch,
		stopWatching(taskId: string): SuppressedWatcher | undefined {
			const entry = watchers.get(taskId);
			if (!entry) {
				return undefined;
			}
			entry.delivered = true;
			entry.controller.abort();
			watchers.delete(taskId);
			removePersistedWatcher(entry);
			return {
				task: {
					name: entry.name,
					contextId: entry.contextId,
					taskId: entry.taskId,
					endpoint: entry.endpoint,
					token: entry.token,
					sessionId: entry.sessionId,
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
