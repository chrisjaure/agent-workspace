// Host-session job engine: the transport-agnostic core of the subagent
// receiver. It owns the semantics that do not depend on how tasks arrive:
// serialization (a single host session runs one job at a time), reply
// attribution (a job's reply is read only from assistant entries appended
// after the job's own user entry in the session branch), the enqueue-based
// deadline (queue wait counts), abort handling (an aborted job holds the
// queue until its real settle arrives, so late turn_ends/replies cannot
// cross into the next job), and the optional per-job turn budget.
//
// Transport adapters (see executor.ts) translate their protocol into
// submit()/cancel() calls and JobOutcome results; Pi host events are fed
// back through handleTurnEnd()/handleAgentSettled(). Keeping the engine
// free of HTTP/protocol types lets transports be swapped (or a background
// client added) without touching these semantics.

const DEFAULT_HEARTBEAT_MS = 30_000;

export interface SessionEntryLike {
	type: string;
	message?: { role?: string; content?: unknown };
}

/** One content part of a dispatched user message (mirrors Pi's TextContent/ImageContent). */
export type JobContentPart =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

/** The host TUI session a job runs in, as the engine needs it. */
export interface HostSession {
	/** Current session branch entries, oldest first. */
	branch(): Array<SessionEntryLike>;
	/** Deliver a user message that starts a turn (follow-up delivery). */
	dispatch(content: string | Array<JobContentPart>): void;
	/** Abort the running turn (fire-and-forget; settle arrives separately). */
	abort(): void;
	/** Touch the launcher's last-seen registry (idle-reap heartbeat). */
	touchActivity(): void;
}

export type JobOutcome =
	| { kind: "completed"; reply: string }
	| { kind: "input_required"; question: string }
	| { kind: "cancelled" }
	| { kind: "timeout"; stage: "queue" | "run" }
	| { kind: "budget_exceeded"; turns: number }
	| { kind: "empty_reply" };

export interface JobHandle {
	taskId: string;
	contextId: string;
	/** Resolves exactly once with the job's outcome. Never rejects. */
	done: Promise<JobOutcome>;
	/** True once the outcome has been decided (cancel after this is a no-op). */
	readonly settled: boolean;
	/** Cancel via the engine (queued: never dispatched; running: abort). */
	cancel(): boolean;
}

export interface JobEngineOptions {
	host: HostSession;
	/** Per-job deadline from submit, queue wait included. */
	jobTimeoutMs: number;
	/** Abort a job after this many turns; 0 = unlimited. */
	maxTurns: number;
	/** Registry heartbeat interval while a job runs. */
	heartbeatMs?: number;
}

type AbortReason = "cancelled" | "budget" | "timeout";

interface InternalJob {
	taskId: string;
	contextId: string;
	text: string;
	content?: Array<JobContentPart>;
	deadline: number;
	settled: boolean;
	dispatched: boolean;
	snapshotIndex: number;
	turns: number;
	/** Question recorded via request_input during this job, if any. */
	inputRequest: string | null;
	budgetExceeded: boolean;
	aborting: boolean;
	abortReason: AbortReason | null;
	resolveSettled: (() => void) | null;
	settledPromise: Promise<void>;
	wakeAbort: (() => void) | null;
	abortPromise: Promise<void>;
	resolveDone: ((outcome: JobOutcome) => void) | null;
}

function entryText(e: SessionEntryLike): string {
	if (e.type !== "message") {
		return "";
	}
	const content: unknown = e.message?.content;
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((c: unknown) => {
				if (typeof c === "string") {
					return c;
				}
				if (
					typeof c === "object" &&
					c !== null &&
					"text" in c &&
					typeof c.text === "string"
				) {
					return c.text;
				}
				return "";
			})
			.join("\n");
	}
	return content === null || content === undefined ? "" : String(content);
}

export class HostSessionJobEngine {
	private readonly host: HostSession;
	private readonly jobTimeoutMs: number;
	private readonly maxTurns: number;
	private readonly heartbeatMs: number;
	private active: InternalJob | null = null;
	private chain: Promise<void> = Promise.resolve();
	private readonly jobs = new Map<string, InternalJob>();

	constructor(opts: JobEngineOptions) {
		this.host = opts.host;
		this.jobTimeoutMs = opts.jobTimeoutMs;
		this.maxTurns = opts.maxTurns;
		this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	}

	submit(input: {
		taskId: string;
		contextId: string;
		text: string;
		content?: Array<JobContentPart>;
	}): JobHandle {
		const job: InternalJob = {
			taskId: input.taskId,
			contextId: input.contextId,
			text: input.text,
			content: input.content,
			deadline: Date.now() + this.jobTimeoutMs,
			settled: false,
			dispatched: false,
			snapshotIndex: 0,
			turns: 0,
			inputRequest: null,
			budgetExceeded: false,
			aborting: false,
			abortReason: null,
			resolveSettled: null,
			settledPromise: Promise.resolve(),
			wakeAbort: null,
			abortPromise: Promise.resolve(),
			resolveDone: null,
		};
		const done = new Promise<JobOutcome>((resolve) => {
			job.resolveDone = resolve;
		});
		job.settledPromise = new Promise<void>((r) => {
			job.resolveSettled = r;
		});
		job.abortPromise = new Promise<void>((r) => {
			job.wakeAbort = r;
		});
		this.jobs.set(job.taskId, job);
		// Serialize through the chain; a job cancelled while queued resolves
		// done immediately (see cancel) and run() skips it when reached.
		this.chain = this.chain.then(() => this.run(job));
		const self = this;
		return {
			taskId: job.taskId,
			contextId: job.contextId,
			done,
			get settled() {
				return job.settled;
			},
			cancel: () => self.cancel(job.taskId),
		};
	}

	/**
	 * Cancel a queued or running job by task id. Queued jobs are decided
	 * immediately and never dispatched; running jobs are aborted and their
	 * outcome resolves once the aborted turn's real settle arrives.
	 * Returns false when the job is unknown or already settled.
	 */
	cancel(taskId: string): boolean {
		const job = this.jobs.get(taskId);
		if (!job || job.settled) {
			return false;
		}
		if (!job.dispatched) {
			this.finish(job, { kind: "cancelled" });
			return true;
		}
		if (this.active === job) {
			this.requestAbort(job, "cancelled");
			return true;
		}
		// Dispatched but not active should not happen (dispatch sets active
		// until settle); treat as settled rather than aborting a later job.
		return false;
	}

	/**
	 * Record a subagent's request for caller input (via its request_input
	 * tool) against the active job. First call wins for the job. Returns
	 * false when no job is running (no caller is waiting to be asked).
	 */
	requestInput(question: string): {
		recorded: boolean;
		alreadyPending: boolean;
	} {
		const job = this.active;
		if (!job) {
			return { recorded: false, alreadyPending: false };
		}
		if (job.inputRequest !== null) {
			return { recorded: false, alreadyPending: true };
		}
		job.inputRequest = question;
		return { recorded: true, alreadyPending: false };
	}

	handleTurnEnd(): void {
		if (!this.active) {
			return;
		}
		this.active.turns++;
		if (
			this.maxTurns > 0 &&
			this.active.turns >= this.maxTurns &&
			!this.active.budgetExceeded
		) {
			this.active.budgetExceeded = true;
			this.requestAbort(this.active, "budget");
		}
		// No host abort for a pending question: request_input's tool result
		// instructs the model to end its turn, and the settle path maps a
		// recorded question to input_required. Aborting here would render
		// every pause as a generic "Operation aborted" in the pane.
	}

	handleAgentSettled(): void {
		// A settle only resolves the active job when it can belong to that
		// job (its user entry is in the branch and it produced a turn). A
		// late settle from a previously timed-out job is ignored here and
		// cannot steal the next job's reply. An aborting job settles on its
		// real agent_settled even when it produced no qualifying turn.
		if (!this.active?.resolveSettled) {
			return;
		}
		if (!this.active.aborting && !this.settleBelongsTo(this.active)) {
			return;
		}
		const r = this.active.resolveSettled;
		this.active.resolveSettled = null;
		r();
	}

	private finish(job: InternalJob, outcome: JobOutcome): void {
		if (job.settled) {
			return;
		}
		job.settled = true;
		this.jobs.delete(job.taskId);
		job.resolveDone?.(outcome);
		job.resolveDone = null;
	}

	// First abort reason wins (cancelled beats budget beats timeout): it
	// decides the job's outcome after the real settle arrives.
	private requestAbort(job: InternalJob, reason: AbortReason): void {
		if (job.aborting) {
			return;
		}
		job.aborting = true;
		job.abortReason = reason;
		try {
			this.host.abort();
		} catch {
			// abort is best-effort; wake the waiter regardless
		}
		job.wakeAbort?.();
	}

	private async run(job: InternalJob): Promise<void> {
		if (job.settled) {
			return;
		} // cancelled while queued; done already resolved
		if (Date.now() > job.deadline) {
			this.finish(job, { kind: "timeout", stage: "queue" });
			return;
		}
		this.host.touchActivity();
		const heartbeat = setInterval(
			() => this.host.touchActivity(),
			this.heartbeatMs,
		);
		try {
			job.snapshotIndex = this.host.branch().length;
			job.dispatched = true;
			this.active = job;
			this.host.dispatch(job.content ?? job.text);
			const remaining = Math.max(1, job.deadline - Date.now());
			let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
			const first = await Promise.race([
				job.settledPromise.then(() => "settled" as const),
				job.abortPromise.then(() => "abort" as const),
				new Promise<"timeout">((resolve) => {
					deadlineTimer = setTimeout(() => {
						this.requestAbort(job, "timeout");
						resolve("timeout");
					}, remaining);
				}),
			]);
			if (deadlineTimer) {
				clearTimeout(deadlineTimer);
			}
			if (first !== "settled") {
				// An abort was requested (cancel, budget, or the deadline
				// above): hold the queue until the aborted turn's real
				// agent_settled arrives, so late turn_ends/replies cannot
				// cross into the next job.
				await job.settledPromise;
			}
			if (job.abortReason === "timeout") {
				this.finish(job, { kind: "timeout", stage: "run" });
			} else if (job.abortReason === "cancelled") {
				this.finish(job, { kind: "cancelled" });
			} else if (job.inputRequest !== null) {
				// Cancelled/timeout above outrank a pending question, but a
				// recorded question outranks budget: budget may trip on the
				// very turn that asked (max_turns: 1 asks always would),
				// and the caller must still receive the question. A
				// normally settled turn with a recorded question is
				// input_required, never a reply.
				this.finish(job, {
					kind: "input_required",
					question: job.inputRequest ?? "",
				});
			} else if (job.budgetExceeded) {
				this.finish(job, { kind: "budget_exceeded", turns: job.turns });
			} else {
				const reply = this.replyFor(job);
				this.finish(
					job,
					reply ? { kind: "completed", reply } : { kind: "empty_reply" },
				);
			}
		} finally {
			clearInterval(heartbeat);
			if (this.active === job) {
				this.active = null;
			}
			this.host.touchActivity();
		}
	}

	// Index of the job's own user entry: the first user entry at or after
	// the dispatch snapshot whose text contains the job text. Replies and
	// settle checks are measured from this index, not the snapshot, so a
	// human message appended while the job was queued cannot be mistaken
	// for the job (or vice versa). Falls back to the snapshot when no
	// matching entry is found yet (job not delivered).
	private userIndexAfter(job: InternalJob): number {
		const b = this.host.branch();
		for (let i = job.snapshotIndex; i < b.length; i++) {
			const e = b[i];
			if (
				e?.type === "message" &&
				e.message?.role === "user" &&
				entryText(e).includes(job.text)
			) {
				return i;
			}
		}
		return -1;
	}

	private lastAssistantAfter(index: number): string {
		const b = this.host.branch();
		for (let i = b.length - 1; i >= index; i--) {
			const e = b[i];
			if (e?.type !== "message" || e.message?.role !== "assistant") {
				continue;
			}
			const text = entryText(e);
			if (text.trim()) {
				return text;
			}
		}
		return "";
	}

	private replyFor(job: InternalJob): string {
		const idx = this.userIndexAfter(job);
		return this.lastAssistantAfter(idx >= 0 ? idx : job.snapshotIndex);
	}

	private settleBelongsTo(job: InternalJob): boolean {
		if (this.userIndexAfter(job) < 0) {
			return false;
		}
		// A turn (or budget abort) is the ownership signal. Assistant text
		// after the user entry is not: a foreign/late entry appended in
		// this window would otherwise qualify and steal the settle.
		return job.turns > 0 || job.budgetExceeded;
	}
}
