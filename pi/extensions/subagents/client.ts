// Private local-wire client primitives for talking to a subagent
// receiver: submit/get/cancel calls over loopback HTTP and snapshot
// validation. Protocol constants, JSON helpers, and the /health probe
// shared with the server/launcher/registry live in wire.ts.
// Delegation policy (deadlines, polling, error-kind mapping) lives with
// the callers (delegate-client.ts, delegate-errors.ts, completion
// watcher); these helpers stay transport-level.
import { toJsonObject, toJsonValue } from "./wire.ts";
import type { JsonValue } from "./wire.ts";

export interface AttachmentRef {
	/** `file://` URL of the local file; the receiver reads and policy-checks it. */
	url: string;
	filename: string;
	mediaType: string;
}

export type JobState = "working" | "completed" | "failed" | "cancelled";

export interface JobSnapshot {
	jobId: string;
	contextId: string;
	state: JobState;
	reply?: string;
	errorKind?: string;
	detail?: string;
	turns?: number;
}

/** A non-2xx local-wire response, carrying the server's structured error. */
export class LocalWireError extends Error {
	readonly status?: number;
	readonly errorKind?: string;
	readonly detail?: string;
	constructor(
		message: string,
		opts: { status?: number; errorKind?: string; detail?: string } = {},
	) {
		super(message);
		this.name = "LocalWireError";
		this.status = opts.status;
		this.errorKind = opts.errorKind;
		this.detail = opts.detail;
	}
}

function authHeaders(token: string | undefined): Record<string, string> {
	return token ? { authorization: `Bearer ${token}` } : {};
}

async function parseJsonBody(res: Response): Promise<JsonValue | undefined> {
	try {
		const value: unknown = await res.json();
		return toJsonValue(value);
	} catch {
		return undefined;
	}
}

function errorFromBody(
	status: number,
	body: JsonValue | undefined,
): LocalWireError {
	const obj = toJsonObject(body);
	const errorKind =
		typeof obj?.errorKind === "string" ? obj.errorKind : undefined;
	const detail = typeof obj?.detail === "string" ? obj.detail : undefined;
	return new LocalWireError(
		detail ?? `local wire request failed with HTTP ${status}`,
		{ status, errorKind, detail },
	);
}

function isJobState(value: unknown): value is JobState {
	return (
		value === "working" ||
		value === "completed" ||
		value === "failed" ||
		value === "cancelled"
	);
}

/** Validate an untyped job snapshot; malformed shapes fail as LocalWireError. */
export function toJobSnapshot(value: JsonValue | undefined): JobSnapshot {
	const obj = toJsonObject(value);
	if (
		!obj ||
		typeof obj.jobId !== "string" ||
		typeof obj.contextId !== "string" ||
		!isJobState(obj.state)
	) {
		throw new LocalWireError("subagent returned a malformed job snapshot");
	}
	const snapshot: JobSnapshot = {
		jobId: obj.jobId,
		contextId: obj.contextId,
		state: obj.state,
	};
	if (typeof obj.reply === "string") {
		snapshot.reply = obj.reply;
	}
	if (typeof obj.errorKind === "string") {
		snapshot.errorKind = obj.errorKind;
	}
	if (typeof obj.detail === "string") {
		snapshot.detail = obj.detail;
	}
	if (typeof obj.turns === "number") {
		snapshot.turns = obj.turns;
	}
	return snapshot;
}

async function requestSnapshot(
	url: string,
	init: RequestInit,
): Promise<JobSnapshot> {
	const res = await fetch(url, init);
	const body = await parseJsonBody(res);
	if (!res.ok) {
		throw errorFromBody(res.status, body);
	}
	return toJobSnapshot(body);
}

export interface SubmitJobInput {
	jobId: string;
	contextId: string;
	text: string;
	attachments?: Array<AttachmentRef>;
}

export async function submitJob(
	endpoint: string,
	token: string | undefined,
	input: SubmitJobInput,
	signal?: AbortSignal,
): Promise<JobSnapshot> {
	return requestSnapshot(`${endpoint}/jobs`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			...authHeaders(token),
		},
		body: JSON.stringify(input),
		signal,
	});
}

export async function getJob(
	endpoint: string,
	token: string | undefined,
	jobId: string,
	signal?: AbortSignal,
): Promise<JobSnapshot> {
	return requestSnapshot(`${endpoint}/jobs/${encodeURIComponent(jobId)}`, {
		headers: authHeaders(token),
		signal,
	});
}

export async function cancelJob(
	endpoint: string,
	token: string | undefined,
	jobId: string,
	signal?: AbortSignal,
): Promise<JobSnapshot> {
	return requestSnapshot(
		`${endpoint}/jobs/${encodeURIComponent(jobId)}/cancel`,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				...authHeaders(token),
			},
			body: "{}",
			signal,
		},
	);
}
