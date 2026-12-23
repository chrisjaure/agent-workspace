// Private-wire job service: validates submit payloads, materializes
// attachments before acknowledging, submits jobs to the transport-
// agnostic engine, and retains terminal snapshots for the receiver's
// lifetime (blocking polls, watcher reconciliation, and stop
// confirmation all read them non-consumptively). A duplicate submit
// is idempotent only for an identical payload; the same jobId with a
// different payload is a 409, never a silent first-write-wins.
import { createHash } from "node:crypto";
import { toJsonObject } from "./wire.ts";
import type { JsonValue } from "./wire.ts";
import type { AttachmentRef, JobSnapshot } from "./client.ts";
import type {
	HostSessionJobEngine,
	JobContentPart,
	JobHandle,
	JobOutcome,
} from "./job-engine.ts";

export interface JobServiceOptions {
	/** Notified when a job is accepted and submitted to the engine. */
	onJobReceived?: (jobId: string, contextId: string, text: string) => void;
	/**
	 * Materialize `file://` attachments into prompt content parts before
	 * the ack. The receiver owns reading and policy-checking; this
	 * service never reads bytes itself. Throws with a rejection detail.
	 */
	materializeAttachments?: (
		files: Array<AttachmentRef>,
	) => Promise<Array<JobContentPart>>;
}

export interface JobRejection {
	status: number;
	errorKind: string;
	detail: string;
}

export type SubmitResult =
	| { snapshot: JobSnapshot }
	| { rejection: JobRejection };

/** The surface the HTTP transport drives; JobService is the production implementation. */
export interface JobGateway {
	submit(value: JsonValue | undefined): Promise<SubmitResult>;
	snapshot(jobId: string): JobSnapshot | undefined;
	cancel(jobId: string): Promise<JobSnapshot | undefined>;
}

interface JobEntry {
	jobId: string;
	contextId: string;
	payloadFingerprint: string;
	handle?: JobHandle;
	outcome?: JobOutcome;
	pending?: Promise<SubmitResult>;
}

function rejection(
	status: number,
	errorKind: string,
	detail: string,
): SubmitResult {
	return { rejection: { status, errorKind, detail } };
}

function outcomeSnapshot(
	jobId: string,
	contextId: string,
	outcome: JobOutcome,
): JobSnapshot {
	switch (outcome.kind) {
		case "completed":
			return { jobId, contextId, state: "completed", reply: outcome.reply };
		case "cancelled":
			return {
				jobId,
				contextId,
				state: "cancelled",
				errorKind: "cancelled",
				detail: "cancelled",
			};
		case "budget_exceeded":
			return {
				jobId,
				contextId,
				state: "failed",
				errorKind: "budget_exceeded",
				detail: `turn budget exceeded (aborted after ${outcome.turns} turns)`,
				turns: outcome.turns,
			};
		case "empty_reply":
			return {
				jobId,
				contextId,
				state: "failed",
				errorKind: "empty_reply",
				detail: "agent produced no reply (aborted or errored)",
			};
	}
}

const HTTP_STATUS_BAD_REQUEST = 400;
const HTTP_STATUS_CONFLICT = 409;

function parseAttachments(
	value: JsonValue | undefined,
): Array<AttachmentRef> | undefined {
	if (value === undefined) {
		return [];
	}
	if (!Array.isArray(value)) {
		return undefined;
	}
	const files: Array<AttachmentRef> = [];
	for (const item of value) {
		const rec = toJsonObject(item);
		if (!rec) {
			return undefined;
		}
		if (
			typeof rec.url !== "string" ||
			typeof rec.filename !== "string" ||
			typeof rec.mediaType !== "string"
		) {
			return undefined;
		}
		files.push({
			url: rec.url,
			filename: rec.filename,
			mediaType: rec.mediaType,
		});
	}
	return files;
}

/** Fingerprint of the submit payload a jobId was first claimed with. */
function payloadFingerprint(text: string, files: Array<AttachmentRef>): string {
	return createHash("sha256")
		.update(JSON.stringify({ text, files }))
		.digest("hex");
}

type JobEngineSurface = Pick<HostSessionJobEngine, "submit" | "cancel">;

export class JobService implements JobGateway {
	private readonly engine: JobEngineSurface;
	private readonly opts: JobServiceOptions;
	/** Retained for the receiver's lifetime; reads never consume. */
	private readonly jobs = new Map<string, JobEntry>();

	constructor(engine: JobEngineSurface, opts: JobServiceOptions = {}) {
		this.engine = engine;
		this.opts = opts;
	}

	private snapshotOf(entry: JobEntry): JobSnapshot {
		if (entry.outcome) {
			return outcomeSnapshot(entry.jobId, entry.contextId, entry.outcome);
		}
		return {
			jobId: entry.jobId,
			contextId: entry.contextId,
			state: "working",
		};
	}

	/**
	 * Current snapshot for a known job, or undefined for an unknown id.
	 * A job still validating/materializing before its ack reads as
	 * `working`; only a never-claimed or rejected id is unknown.
	 */
	snapshot(jobId: string): JobSnapshot | undefined {
		const entry = this.jobs.get(jobId);
		return entry ? this.snapshotOf(entry) : undefined;
	}

	async submit(value: JsonValue | undefined): Promise<SubmitResult> {
		const body = toJsonObject(value);
		if (!body) {
			return rejection(
				HTTP_STATUS_BAD_REQUEST,
				"agent_error",
				"submit body must be a JSON object",
			);
		}
		const { jobId, contextId, text } = body;
		if (
			typeof jobId !== "string" ||
			!jobId ||
			typeof contextId !== "string" ||
			!contextId
		) {
			return rejection(
				HTTP_STATUS_BAD_REQUEST,
				"malformed_response",
				"jobId and contextId are required",
			);
		}
		if (typeof text !== "string" || !text.trim()) {
			return rejection(
				HTTP_STATUS_BAD_REQUEST,
				"empty_reply",
				"message contained no text",
			);
		}
		const files = parseAttachments(body.attachments);
		if (files === undefined) {
			return rejection(
				HTTP_STATUS_BAD_REQUEST,
				"agent_error",
				"attachments must be an array of {url, filename, mediaType}",
			);
		}
		const fingerprint = payloadFingerprint(text, files);
		const existing = this.jobs.get(jobId);
		if (existing) {
			if (existing.contextId !== contextId) {
				return rejection(
					HTTP_STATUS_CONFLICT,
					"malformed_response",
					`jobId '${jobId}' is already used by a different context`,
				);
			}
			if (existing.payloadFingerprint !== fingerprint) {
				return rejection(
					HTTP_STATUS_CONFLICT,
					"malformed_response",
					`jobId '${jobId}' is already used with a different payload`,
				);
			}
			if (existing.pending) {
				return existing.pending;
			}
			return { snapshot: this.snapshotOf(existing) };
		}
		const entry: JobEntry = {
			jobId,
			contextId,
			payloadFingerprint: fingerprint,
		};
		this.jobs.set(jobId, entry);
		entry.pending = this.createJob(entry, text, files);
		const result = await entry.pending;
		entry.pending = undefined;
		if ("rejection" in result) {
			if (this.jobs.get(jobId) === entry) {
				this.jobs.delete(jobId);
			}
		}
		return result;
	}

	private async createJob(
		entry: JobEntry,
		text: string,
		files: Array<AttachmentRef>,
	): Promise<SubmitResult> {
		let content: Array<JobContentPart> | undefined;
		if (files.length > 0) {
			if (!this.opts.materializeAttachments) {
				return rejection(
					HTTP_STATUS_BAD_REQUEST,
					"agent_error",
					"attachments are not supported by this receiver",
				);
			}
			try {
				const parts = await this.opts.materializeAttachments(files);
				content = [{ type: "text", text }, ...parts];
			} catch (error) {
				return rejection(
					HTTP_STATUS_BAD_REQUEST,
					"agent_error",
					error instanceof Error ? error.message : String(error),
				);
			}
		}
		let handle: JobHandle;
		try {
			handle = this.engine.submit({
				taskId: entry.jobId,
				contextId: entry.contextId,
				text,
				content,
			});
		} catch (error) {
			return rejection(
				HTTP_STATUS_BAD_REQUEST,
				"agent_error",
				error instanceof Error ? error.message : String(error),
			);
		}
		entry.handle = handle;
		void handle.done.then((outcome) => {
			entry.outcome = outcome;
			// The handle closure pins the prompt/attachment contents; the
			// outcome (plus the fingerprint) is the retained record.
			entry.handle = undefined;
		});
		this.opts.onJobReceived?.(entry.jobId, entry.contextId, text);
		return { snapshot: this.snapshotOf(entry) };
	}

	/**
	 * Cancel through the engine: queued jobs settle cancelled at once;
	 * running jobs report `working` until the aborted turn really
	 * settles. Undefined for an unknown id.
	 */
	async cancel(jobId: string): Promise<JobSnapshot | undefined> {
		const entry = this.jobs.get(jobId);
		if (!entry) {
			return undefined;
		}
		if (entry.pending) {
			await entry.pending;
		}
		if (entry.outcome) {
			return this.snapshotOf(entry);
		}
		const handle = entry.handle;
		if (!handle) {
			return undefined;
		}
		this.engine.cancel(jobId);
		// A queued job settles synchronously inside engine.cancel; awaiting
		// its done lets the outcome handler above record the terminal
		// snapshot (and drop the handle) before we read it back.
		if (handle.settled) {
			await handle.done;
		}
		return this.snapshotOf(entry);
	}
}
