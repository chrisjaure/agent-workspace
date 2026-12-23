// Host-session job engine: the transport-agnostic core of the subagent
// receiver. It owns the semantics that do not depend on how tasks arrive:
// serialization (a single host session runs one job at a time), reply
// attribution (a job's reply is read only from assistant entries appended
// after the job's own user entry in the session branch), abort handling
// (an aborted job holds the queue until its real settle arrives, so late
// turn_ends/replies cannot cross into the next job), and the optional
// per-job turn budget. There is deliberately no job deadline: how long a
// caller waits is the caller's business (A2A client polling), and no
// timer ever aborts a job mid-response. The turn budget is the only
// automatic bound, and it fires at turn_end, never mid-message.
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

export interface HostSession {
	/** Current session branch entries, oldest first. */
	branch(): Array<SessionEntryLike>;
	dispatch(content: string | Array<JobContentPart>): void;
	abort(): void;
	touchActivity(): void;
}

export type JobOutcome =
	| { kind: "completed"; reply: string }
	| { kind: "input_required"; question: string }
	| { kind: "cancelled" }
	| { kind: "budget_exceeded"; turns: number }
	| { kind: "empty_reply" };

export interface JobHandle {
	taskId: string;
	contextId: string;
	/** Resolves exactly once with the job's outcome. Never rejects. */
	done: Promise<JobOutcome>;
	readonly settled: boolean;
	cancel(): boolean;
}

export interface JobEngineOptions {
	host: HostSession;
	/** Abort a job after this many turns; 0 = unlimited. */
	maxTurns: number;
	heartbeatMs?: number;
}

type AbortReason = "cancelled" | "budget";

interface InternalJob {
	taskId: string;
	contextId: string;
	text: string;
	content?: Array<JobContentPart>;
	settled: boolean;
	dispatched: boolean;
	snapshotIndex: number;
	turns: number;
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
	private readonly maxTurns: number;
	private readonly heartbeatMs: number;
	private active: InternalJob | null = null;
	private chain: Promise<void> = Promise.resolve();
	private readonly jobs = new Map<string, InternalJob>();

	constructor(opts: JobEngineOptions) {
		this.host = opts.host;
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
	 * immediately and never dispatched; running jobs abort and resolve once
	 * the aborted turn's real settle arrives. False if unknown or settled.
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
		// until settle); return false rather than aborting a later job.
		return false;
	}

	/**
	 * Record a subagent's request for caller input against the active job.
	 * First call wins. Records nothing when no job is running.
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
			const first = await Promise.race([
				job.settledPromise.then(() => "settled" as const),
				job.abortPromise.then(() => "abort" as const),
			]);
			if (first !== "settled") {
				await job.settledPromise;
			}
			if (job.abortReason === "cancelled") {
				this.finish(job, { kind: "cancelled" });
			} else if (job.inputRequest !== null) {
				// Cancelled above outranks a pending question, but a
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
		return job.turns > 0 || job.budgetExceeded;
	}
}
