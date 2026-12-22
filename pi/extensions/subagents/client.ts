// Programmatic A2A client primitives for talking to a subagent receiver:
// bearer-authenticated SDK client construction, user-message building, and
// reply/failure extraction from Task/Message results. Delegation policy
// (deadlines, polling, error-kind mapping) lives with the callers
// (delegate-client.ts, delegate-errors.ts, and the completion watcher);
// these helpers stay transport-level and reusable.
import type { AgentCard, Message, Part, Task } from "@a2a-js/sdk";
import { Role, TaskState } from "@a2a-js/sdk";
import {
	ClientFactory,
	DefaultAgentCardResolver,
	JsonRpcTransportFactory,
	createAuthenticatingFetchWithRetry,
} from "@a2a-js/sdk/client";
import type {
	AuthenticationHandler,
	Client,
	HttpHeaders,
} from "@a2a-js/sdk/client";

export { Role, TaskState };
export type { AgentCard, Client, Message, Part, Task };

export interface SubagentClientOptions {
	/** Receiver base URL, e.g. http://127.0.0.1:<port> (card is fetched from it). */
	baseUrl: string;
	/** Launcher-generated per-instance bearer token, when the receiver requires one. */
	token?: string;
	fetchImpl?: typeof fetch;
	/**
	 * Bounds client construction itself: the Agent Card fetch runs under
	 * this signal (combined with any per-call signal the SDK supplies),
	 * so a wedged receiver cannot hang creation past the caller's abort
	 * or deadline. Without it, creation is unbounded.
	 */
	signal?: AbortSignal;
}

export interface SubagentClientFromCardOptions {
	card: AgentCard;
	token?: string;
	fetchImpl?: typeof fetch;
}

function makeFactory(
	token: string | undefined,
	fetchImpl: typeof fetch,
	signal?: AbortSignal,
): ClientFactory {
	const auth: AuthenticationHandler = {
		headers: async (): Promise<HttpHeaders> =>
			token ? { Authorization: `Bearer ${token}` } : {},
		shouldRetryWithHeaders: async () => undefined,
	};
	const authedFetch = token
		? createAuthenticatingFetchWithRetry(fetchImpl, auth)
		: fetchImpl;
	// The card download is the one construction fetch with no per-call
	// signal from the SDK, so it alone carries the construction signal.
	// Transport fetches keep the caller's fetchImpl untouched: wrapping
	// them would compose the construction signal over per-call signals
	// (and, where the SDK drops the per-call signal, substitute an
	// already-fired caller signal for e.g. a best-effort cancel).
	const cardFetch: typeof fetch = signal
		? (input, init) =>
				fetchImpl(input, { ...init, signal: init?.signal ?? signal })
		: fetchImpl;
	return new ClientFactory({
		transports: [new JsonRpcTransportFactory({ fetchImpl: authedFetch })],
		// The card endpoint is unauthenticated on our receivers, so the
		// resolver uses the plain card fetch (no bearer retry wrapper).
		cardResolver: new DefaultAgentCardResolver({ fetchImpl: cardFetch }),
	});
}

/** Client created by fetching the receiver's Agent Card from baseUrl. */
export async function createSubagentClient(
	opts: SubagentClientOptions,
): Promise<Client> {
	const factory = makeFactory(opts.token, opts.fetchImpl ?? fetch, opts.signal);
	return factory.createFromUrl(opts.baseUrl);
}

/** Client created from a locally built Agent Card (no card fetch needed). */
export async function createSubagentClientFromCard(
	opts: SubagentClientFromCardOptions,
): Promise<Client> {
	const factory = makeFactory(opts.token, opts.fetchImpl ?? fetch);
	return factory.createFromAgentCard(opts.card);
}

export interface AttachmentRef {
	/** `file://` URL of the local file; the receiver reads and policy-checks it. */
	url: string;
	filename: string;
	mediaType: string;
}

export function userTextMessage(
	text: string,
	opts: {
		contextId?: string;
		taskId?: string;
		attachments?: Array<AttachmentRef>;
	} = {},
): Message {
	const part: Part = {
		content: { $case: "text", value: text },
		metadata: {},
		filename: "",
		mediaType: "text/plain",
	};
	const parts: Array<Part> = [part];
	for (const a of opts.attachments ?? []) {
		parts.push({
			content: { $case: "url", value: a.url },
			metadata: {},
			filename: a.filename,
			mediaType: a.mediaType,
		});
	}
	return {
		messageId: crypto.randomUUID(),
		contextId: opts.contextId ?? "",
		taskId: opts.taskId ?? "",
		role: Role.ROLE_USER,
		parts,
		metadata: {},
		extensions: [],
		referenceTaskIds: [],
	};
}

function partText(part: Part): string {
	return part.content?.$case === "text" ? part.content.value : "";
}

/** All text content of a result: message parts, or concatenated artifact parts. */
export function replyText(result: Task | Message): string {
	if (!("artifacts" in result)) {
		return result.parts.map(partText).filter(Boolean).join("\n");
	}
	return result.artifacts
		.map((a) => a.parts.map(partText).filter(Boolean).join(""))
		.filter(Boolean)
		.join("\n");
}

/** A validated JSON value (the shape A2A data parts carry on the wire). */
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
		case "boolean": {
			return value;
		}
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
		default: {
			return undefined;
		}
	}
}

export function toJsonObject(value: unknown): JsonObject | undefined {
	const parsed = toJsonValue(value);
	return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? parsed
		: undefined;
}

export interface TaskFailure {
	/** Structured error kind from the status message's data part, if present. */
	errorKind?: string;
	/** Human-readable detail from the status message's text part, if present. */
	detail?: string;
	/** Full structured data-part payload (errorKind plus outcome-specific fields). */
	data?: JsonObject;
}

/** Structured failure info carried on a failed/canceled task's status message. */
export function taskFailure(task: Task): TaskFailure {
	const parts = task.status?.message?.parts ?? [];
	const failure: TaskFailure = {};
	for (const part of parts) {
		if (part.content?.$case === "text" && !failure.detail) {
			failure.detail = part.content.value;
		}
		if (part.content?.$case === "data") {
			const value = toJsonObject(part.content.value);
			if (value) {
				failure.data = value;
				if (typeof value.errorKind === "string") {
					failure.errorKind = value.errorKind;
				}
			}
		}
	}
	return failure;
}

/**
 * The question an interrupted (input-required) task is asking its caller,
 * from the status message's text part when its data part carries
 * {kind: "input_required"}. Undefined for every other task shape.
 */
export function inputRequest(task: Task): string | undefined {
	if (task.status?.state !== TaskState.TASK_STATE_INPUT_REQUIRED) {
		return undefined;
	}
	const parts = task.status?.message?.parts ?? [];
	let kind: unknown;
	let question: string | undefined;
	for (const part of parts) {
		if (part.content?.$case === "text" && !question) {
			question = part.content.value;
		}
		if (part.content?.$case === "data") {
			kind = toJsonObject(part.content.value)?.kind;
		}
	}
	return kind === "input_required" && question ? question : undefined;
}

/**
 * States that end the caller's current wait: terminal states, plus the
 * interrupted INPUT_REQUIRED/AUTH_REQUIRED states (the task is paused,
 * not finished, and can be resumed by answering it).
 */
export function isTaskWaitDone(state: TaskState): boolean {
	return (
		state === TaskState.TASK_STATE_COMPLETED ||
		state === TaskState.TASK_STATE_FAILED ||
		state === TaskState.TASK_STATE_CANCELED ||
		state === TaskState.TASK_STATE_INPUT_REQUIRED ||
		state === TaskState.TASK_STATE_AUTH_REQUIRED
	);
}
