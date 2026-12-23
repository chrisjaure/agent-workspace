// Private local-wire client primitives for talking to a subagent
// receiver: health/submit/get/cancel calls over loopback HTTP, snapshot
// validation, and JSON helpers shared with the definition compiler.
// Delegation policy (deadlines, polling, error-kind mapping) lives with
// the callers (delegate-client.ts, delegate-errors.ts, completion
// watcher); these helpers stay transport-level.

export const LOCAL_WIRE_PROTOCOL = "local-wire/1";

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

export interface HealthSnapshot {
	name: string;
	protocol: string;
	instanceId: string;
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

/** A validated JSON value (the shape local-wire bodies carry). */
export type JsonValue =
	| string
	| number
	| boolean
	| null
	| Array<JsonValue>
	| JsonObject;

/** A validated JSON object. */
export interface JsonObject {
	[key: string]: JsonValue;
}

/** Parse an untyped value into a JsonValue, or undefined if it is not JSON-shaped. */
export function toJsonValue(value: unknown): JsonValue | undefined {
	switch (typeof value) {
		case "string":
		case "number":
		case "boolean":
			return value;
		case "object": {
			if (value === null) {
				return null;
			}
			if (Array.isArray(value)) {
				const out: Array<JsonValue> = [];
				for (const item of value) {
					const parsed = toJsonValue(item);
					if (parsed === undefined) {
						return undefined;
					}
					out.push(parsed);
				}
				return out;
			}
			const entries: Array<[string, JsonValue]> = [];
			for (const [key, entry] of Object.entries(value)) {
				const parsed = toJsonValue(entry);
				if (parsed === undefined) {
					return undefined;
				}
				entries.push([key, parsed]);
			}
			return Object.fromEntries(entries);
		}
		default:
			return undefined;
	}
}

export function toJsonObject(value: unknown): JsonObject | undefined {
	const parsed = toJsonValue(value);
	return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? parsed
		: undefined;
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

/** Unauthenticated health probe; undefined when unreachable or malformed. */
export async function fetchHealth(
	endpoint: string,
	signal?: AbortSignal,
): Promise<HealthSnapshot | undefined> {
	try {
		const res = await fetch(`${endpoint}/health`, { signal });
		if (!res.ok) {
			return undefined;
		}
		const body = toJsonObject(await parseJsonBody(res));
		if (
			typeof body?.name !== "string" ||
			typeof body?.protocol !== "string" ||
			typeof body?.instanceId !== "string"
		) {
			return undefined;
		}
		return {
			name: body.name,
			protocol: body.protocol,
			instanceId: body.instanceId,
		};
	} catch {
		return undefined;
	}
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
