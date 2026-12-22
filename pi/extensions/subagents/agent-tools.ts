// Agent tool for root (depth-0) agents: delegate_agent. It goes through
// the internal subagent launcher: ensure the target is running, deliver
// the task over A2A HTTP (async dispatch + getTask polling via
// @a2a-js/sdk), return the reply plus a context handle. Caller abort
// (Ctrl+C in the root session) or the overall deadline issues a
// best-effort cancelTask with a fresh signal, so the subagent turn
// actually stops instead of being orphaned. There is deliberately no
// mode parameter: every delegation is a context-addressed instance
// (fresh unless the caller threads a previous contextId). Spawning for
// human visibility/interjection is the launcher's stacked pane, not a model
// tool: an endpoint without the instance token is not callable, so a
// standalone ensure tool would be a dead end for models.
//
// Launched subagents never see these tools: the launcher passes an
// --exclude-tools list and sets AGENT_DEPTH=1, which also disables
// registration here as defense in depth.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	createSubagentClient,
	inputRequest,
	isTaskWaitDone,
	replyText,
	taskFailure,
	userTextMessage,
	TaskState,
} from "./client.ts";
import type { AttachmentRef, Client, Task } from "./client.ts";
import { deadlineSignal, pollUntil, signalOrDeadline } from "./async.ts";
import { parseDefinition } from "./definition.ts";
import {
	ensureSubagent,
	resolveWorkspaceRoot,
	LauncherError,
} from "./launcher.ts";
import type { LaunchInfo } from "./launcher.ts";

type DelegateErrorKind =
	| "aborted"
	| "budget_exceeded"
	| "timeout"
	| "unauthorized"
	| "empty_reply"
	| "launcher_error"
	| "malformed_response"
	| "transport_error"
	| "agent_error";

class DelegateError extends Error {
	kind: DelegateErrorKind;
	retryableOverride?: boolean;
	constructor(
		kind: DelegateErrorKind,
		message: string,
		retryableOverride?: boolean,
	) {
		super(message);
		this.name = "DelegateError";
		this.kind = kind;
		this.retryableOverride = retryableOverride;
	}
}

// Launcher failures arrive typed (LauncherError from the launcher
// module): permanent validation failures are not retryable, transient
// launch failures (lock waits, readiness, spawn) stay retryable.

function retryableFor(kind: DelegateErrorKind): boolean {
	return (
		kind === "budget_exceeded" ||
		kind === "timeout" ||
		kind === "empty_reply" ||
		kind === "launcher_error" ||
		kind === "transport_error"
	);
}

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

interface DelegateDetails {
	status?: "completed" | "input_required";
	reply?: string;
	question?: string;
	taskId?: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
	contextId: string;
	endpoint?: string;
}

function listAgents(): string {
	const roots = [
		resolveWorkspaceRoot(),
		process.cwd(),
		process.env.AGENT_WORKSPACE_DIR,
	].filter((root): root is string => Boolean(root));
	for (const root of roots) {
		const dir = path.join(root, "agents");
		if (!existsSync(dir)) {
			continue;
		}
		const lines = readdirSync(dir)
			.filter((f) => f.endsWith(".md"))
			.sort()
			.map((f) => {
				const name = f.replace(/\.md$/, "");
				try {
					const def = parseDefinition(readFileSync(path.join(dir, f), "utf8"));
					return `- ${name}: ${def.description.replaceAll(/\s+/g, " ").trim()}`;
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					return `- ${name}: (definition failed to parse: ${msg})`;
				}
			});
		if (lines.length) {
			return lines.join("\n");
		}
	}
	return "(no agent definitions found)";
}

function abortError(): Error {
	const err = new Error("delegate_agent aborted (caller cancelled)");
	err.name = "AbortError";
	return err;
}

export interface DelegateDeps {
	ensureSubagent?: typeof ensureSubagent;
}

async function ensure(
	name: string,
	contextId: string | undefined,
	signal: AbortSignal | undefined,
	ensureFn: typeof ensureSubagent = ensureSubagent,
): Promise<LaunchInfo> {
	try {
		const info = await ensureFn(name, contextId ?? "", { signal });
		// Validate before trusting: a stale or foreign process must never
		// silently become this delegation's endpoint.
		if (
			!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.endpoint) ||
			info.name !== name
		) {
			throw new DelegateError(
				"launcher_error",
				`launcher returned invalid endpoint for agent '${name}': ${JSON.stringify(info)?.slice(0, ENDPOINT_PREVIEW_CHARS)}`,
				false,
			);
		}
		return info;
	} catch (error) {
		if (error instanceof DelegateError) {
			throw error;
		}
		if (
			signal?.aborted ||
			(error instanceof Error && error.name === "AbortError") ||
			(error instanceof LauncherError && error.kind === "aborted")
		) {
			throw new DelegateError(
				"aborted",
				"delegate_agent aborted (caller cancelled)",
			);
		}
		if (error instanceof LauncherError) {
			throw new DelegateError(
				"launcher_error",
				`launcher failed for agent '${name}': ${error.message}`,
				error.permanent ? false : undefined,
			);
		}
		throw new DelegateError(
			"launcher_error",
			`launcher failed for agent '${name}': ${errMessage(error)}`,
		);
	}
}

// --- A2A delegation client ---
//
// Async flow: sendMessage(returnImmediately) acknowledges with a working
// task; getTask polls until a terminal state. One monotonic deadline
// (overall, env-overridable only so tests can exercise it without waiting
// 260s) covers card fetch, dispatch, and polling. Caller abort and
// deadline both issue a best-effort cancelTask under a fresh short signal:
// the SDK handler blocks cancelTask until the task is terminal, so it is
// raced with a timeout and never allowed to hold the result hostage; the
// receiver stops the subagent turn server-side regardless.
const POLL_INTERVAL_MS = 200;
const CANCEL_TIMEOUT_MS = 5000;
// On caller abort, how long the dispatch ack is still awaited so the task id
// is known and the task can be canceled instead of orphaned.
const ACK_GRACE_MS = 2000;
const DEFAULT_DEADLINE_MS = 260_000;
const ENDPOINT_PREVIEW_CHARS = 200;
const JSON_RPC_UNAUTHORIZED_CODE = -32_004;
const HTTP_STATUS_UNAUTHORIZED = 401;
const CONTEXT_ID_RANDOM_RANGE = 1_000_000;

interface SdkErrorShape {
	reason?: unknown;
	envelopeCode?: unknown;
	status?: unknown;
	cause?: { code?: unknown; message?: unknown };
}

function parseSdkErrorShape(err: unknown): SdkErrorShape | null {
	if (typeof err !== "object" || err === null) {
		return null;
	}
	const shape: SdkErrorShape = {};
	if ("reason" in err) {
		shape.reason = err.reason;
	}
	if ("envelopeCode" in err) {
		shape.envelopeCode = err.envelopeCode;
	}
	if ("status" in err) {
		shape.status = err.status;
	}
	if ("cause" in err && typeof err.cause === "object" && err.cause !== null) {
		const cause: { code?: unknown; message?: unknown } = {};
		if ("code" in err.cause) {
			cause.code = err.cause.code;
		}
		if ("message" in err.cause) {
			cause.message = err.cause.message;
		}
		shape.cause = cause;
	}
	return shape;
}

function classifyDelegateError(
	err: unknown,
	endpoint: string,
	callerSignal: AbortSignal | undefined,
	deadlineAt: number,
	timeoutError: () => DelegateError,
): DelegateError {
	const name = err instanceof Error ? err.name : "";
	if (callerSignal?.aborted) {
		return new DelegateError("aborted", abortError().message);
	}
	if (performance.now() >= deadlineAt || name === "TimeoutError") {
		return timeoutError();
	}
	if (name === "AbortError") {
		return new DelegateError("aborted", abortError().message);
	}
	const msg = errMessage(err);
	const rec = parseSdkErrorShape(err);
	const causeText = `${msg} ${String(rec?.cause?.code ?? "")} ${String(rec?.cause?.message ?? "")}`;
	if (
		rec?.envelopeCode === JSON_RPC_UNAUTHORIZED_CODE ||
		rec?.status === HTTP_STATUS_UNAUTHORIZED ||
		/unauthorized/i.test(msg)
	) {
		return new DelegateError(
			"unauthorized",
			`agent '${endpoint}' returned unauthorized: ${msg}`,
		);
	}
	if (rec?.reason === "TASK_NOT_FOUND" || /task not found/i.test(msg)) {
		return new DelegateError(
			"agent_error",
			`subagent task not found (receiver may have restarted): ${msg}`,
		);
	}
	if (
		rec?.cause?.code === "ECONNREFUSED" ||
		/ECONNREFUSED|connection refused/i.test(causeText)
	) {
		return new DelegateError(
			"transport_error",
			`connection refused (endpoint unreachable; retry re-ensures the instance): ${msg}`,
		);
	}
	return new DelegateError("agent_error", msg);
}

async function bestEffortCancel(client: Client, taskId: string): Promise<void> {
	try {
		await client.cancelTask(
			{ id: taskId, tenant: "", metadata: {} },
			{ signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS) },
		);
	} catch {
		// Best effort only: the caller-abort/deadline result must not wait
		// on a wedged receiver. The receiver-side cancel (executor hook)
		// fires as soon as the request lands, before any handler wait.
	}
}

/**
 * Dispatch bounded by the overall deadline only, plus a short grace on
 * caller abort. Aborting the dispatch fetch used to lose the ack, and with
 * it the task id, leaving a task running with no way to cancel it. Now an
 * abort waits ACK_GRACE_MS for the ack; if it arrives later, its task id is
 * handed to onLateTask so the orphan is still canceled.
 */
function dispatchWithAbortGrace<T>(
	dispatch: Promise<T>,
	callerSignal: AbortSignal | undefined,
	taskIdOf: (ack: T) => string | undefined,
	onLateTask: (taskId: string) => void,
): Promise<T> {
	if (!callerSignal) {
		return dispatch;
	}
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		let gaveUp = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const cleanup = () => {
			callerSignal.removeEventListener("abort", onAbort);
			if (timer) {
				clearTimeout(timer);
			}
		};
		const onAbort = () => {
			if (settled) {
				return;
			}
			timer = setTimeout(() => {
				gaveUp = true;
				settled = true;
				callerSignal.removeEventListener("abort", onAbort);
				reject(abortError());
			}, ACK_GRACE_MS);
			timer.unref();
		};
		if (callerSignal.aborted) {
			onAbort();
		} else {
			callerSignal.addEventListener("abort", onAbort, { once: true });
		}
		dispatch.then(
			(ack) => {
				if (settled) {
					const id = taskIdOf(ack);
					if (gaveUp && id) {
						onLateTask(id);
					}
					return;
				}
				settled = true;
				cleanup();
				resolve(ack);
			},
			(error: unknown) => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				reject(error);
			},
		);
	});
}

function terminalFailure(task: Task): DelegateError {
	const state = task.status?.state;
	const failure = taskFailure(task);
	const detail = failure.detail ?? "agent task failed";
	if (
		state === TaskState.TASK_STATE_CANCELED ||
		failure.errorKind === "cancelled"
	) {
		return new DelegateError("aborted", `subagent task cancelled: ${detail}`);
	}
	if (state === TaskState.TASK_STATE_FAILED) {
		switch (failure.errorKind) {
			case "timeout":
				return new DelegateError("timeout", detail);
			case "budget_exceeded":
				return new DelegateError("budget_exceeded", detail);
			case "empty_reply":
				return new DelegateError("empty_reply", detail);
			case "unauthorized":
				return new DelegateError("unauthorized", detail);
			default:
				return new DelegateError("agent_error", detail);
		}
	}
	return new DelegateError(
		"agent_error",
		`subagent task ended in state ${String(state)}: ${detail}`,
	);
}

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
	".txt": "text/plain",
	".md": "text/plain",
	".patch": "text/plain",
	".diff": "text/plain",
	".log": "text/plain",
	".json": "application/json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
};

export const MAX_ATTACHMENTS = 8;

/**
 * Resolve caller-specified attachment paths to `file://` refs. Content is
 * never read here: the receiver reads and policy-checks each path, so the
 * caller's LLM context never carries the bytes. Throws DelegateError
 * (agent_error) on missing/non-file paths before any pane is ensured.
 */
export function attachmentRefs(paths: Array<string>): Array<AttachmentRef> {
	if (paths.length > MAX_ATTACHMENTS) {
		throw new DelegateError(
			"agent_error",
			`too many attachments (${paths.length} > ${MAX_ATTACHMENTS})`,
		);
	}
	return paths.map((p) => {
		const abs = path.resolve(p);
		let st;
		try {
			st = statSync(abs);
		} catch {
			throw new DelegateError("agent_error", `attachment not found: ${abs}`);
		}
		if (!st.isFile()) {
			throw new DelegateError(
				"agent_error",
				`attachment is not a file: ${abs}`,
			);
		}
		return {
			url: pathToFileURL(abs).href,
			filename: path.basename(abs),
			mediaType:
				ATTACHMENT_MIME_BY_EXT[path.extname(abs).toLowerCase()] ??
				"application/octet-stream",
		};
	});
}

export type DelegateOutcome =
	| { status: "completed"; reply: string; contextId: string; taskId: string }
	| {
			status: "input_required";
			question: string;
			contextId: string;
			taskId: string;
	  };

/** Delegation client over an ensured endpoint. Exported for tests. */
export async function delegateViaA2a(
	info: LaunchInfo,
	text: string,
	contextId: string,
	callerSignal?: AbortSignal,
	opts?: { attachments?: Array<AttachmentRef>; resumeTaskId?: string },
): Promise<DelegateOutcome> {
	const { attachments, resumeTaskId } = opts ?? {};
	const endpoint = info.endpoint;
	const deadlineMs = Number(
		process.env.AGENT_DELEGATE_DEADLINE_MS || DEFAULT_DEADLINE_MS,
	);
	const deadlineAt = performance.now() + deadlineMs;
	const timeoutError = () =>
		new DelegateError(
			"timeout",
			`delegate request timed out (overall deadline ${deadlineMs}ms)`,
		);
	if (callerSignal?.aborted) {
		throw new DelegateError("aborted", abortError().message);
	}

	let client: Client;
	try {
		client = await createSubagentClient({
			baseUrl: endpoint,
			token: info.token,
			// Card fetch has no per-call signal option, so synthesize a
			// deadline signal when the SDK passes none. When a per-call
			// signal exists (dispatch/poll: caller+deadline; cancel: fresh
			// timeout), pass it through untouched: composing caller/deadline
			// here would immediately abort the cancel-on-abort request.
			fetchImpl: (input, init) =>
				fetch(input, {
					...init,
					signal: signalOrDeadline(init?.signal, deadlineAt),
				}),
		});
	} catch (error) {
		throw classifyDelegateError(
			error,
			endpoint,
			callerSignal,
			deadlineAt,
			timeoutError,
		);
	}

	let taskId: string | undefined;
	let cancelAttempted = false;
	const cancelOnce = async () => {
		if (!taskId || cancelAttempted) {
			return;
		}
		cancelAttempted = true;
		await bestEffortCancel(client, taskId);
	};
	try {
		const ack = await dispatchWithAbortGrace(
			client.sendMessage(
				{
					tenant: "",
					metadata: {},
					message: userTextMessage(text, {
						contextId,
						taskId: resumeTaskId ?? "",
						attachments,
					}),
					configuration: {
						returnImmediately: true,
						acceptedOutputModes: ["text/plain"],
						taskPushNotificationConfig: undefined,
					},
				},
				// Deadline only: the caller abort is handled by the grace below.
				{ signal: deadlineSignal(undefined, deadlineAt) },
			),
			callerSignal,
			(a) => ("id" in a ? a.id : undefined),
			(id) => void bestEffortCancel(client, id),
		);
		if (!("id" in ack)) {
			// A server that answers with a bare message instead of a task.
			const reply = replyText(ack);
			if (!reply) {
				throw new DelegateError("empty_reply", "agent returned an empty reply");
			}
			return {
				status: "completed",
				reply,
				contextId: ack.contextId || contextId,
				taskId: ack.taskId || resumeTaskId || "",
			};
		}
		const id = ack.id;
		taskId = id;
		if (resumeTaskId && id !== resumeTaskId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`taskId mismatch: sent '${resumeTaskId}', got '${id}'`,
			);
		}
		if (ack.contextId && ack.contextId !== contextId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${ack.contextId}'`,
			);
		}
		const outcome = await pollUntil({
			initial: ack,
			fetchState: () =>
				client.getTask(
					{ id, tenant: "" },
					{ signal: deadlineSignal(callerSignal, deadlineAt) },
				),
			isDone: (t) => {
				const s = t.status?.state;
				return s !== undefined && isTaskWaitDone(s);
			},
			deadlineAt,
			signal: callerSignal,
			intervalMs: POLL_INTERVAL_MS,
		});
		if (outcome.kind === "aborted") {
			await cancelOnce();
			throw new DelegateError("aborted", abortError().message);
		}
		if (outcome.kind === "deadline") {
			await cancelOnce();
			throw timeoutError();
		}
		const task: Task = outcome.state;
		const state = task.status?.state;
		if (task.contextId && task.contextId !== contextId) {
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${task.contextId}'`,
			);
		}
		if (state === TaskState.TASK_STATE_COMPLETED) {
			const reply = replyText(task);
			if (!reply) {
				throw new DelegateError("empty_reply", "agent returned an empty reply");
			}
			return {
				status: "completed",
				reply,
				contextId: task.contextId,
				taskId: task.id,
			};
		}
		if (state === TaskState.TASK_STATE_INPUT_REQUIRED) {
			const question = inputRequest(task);
			if (!question) {
				throw new DelegateError(
					"malformed_response",
					"subagent task is input-required but carries no question",
				);
			}
			return {
				status: "input_required",
				question,
				contextId: task.contextId,
				taskId: task.id,
			};
		}
		throw terminalFailure(task);
	} catch (error) {
		if (error instanceof DelegateError) {
			throw error;
		}
		if (taskId && (callerSignal?.aborted || performance.now() >= deadlineAt)) {
			await cancelOnce();
		}
		throw classifyDelegateError(
			error,
			endpoint,
			callerSignal,
			deadlineAt,
			timeoutError,
		);
	}
}

export default function (pi: ExtensionAPI, deps: DelegateDeps = {}): void {
	const ensureWithDeps = deps.ensureSubagent ?? ensureSubagent;
	if (process.env.AGENT_DEPTH === "1") {
		return;
	}
	const catalog = listAgents();

	pi.registerTool({
		name: "delegate_agent",
		label: "Delegate Agent",
		description: `Delegate a task to a named subagent: ensures it is running, sends the task, and returns the reply plus a contextId for follow-ups. Preferred one-step API for root agents. Each new contextId is an isolated subagent instance (parallel-safe); pass a previous contextId to continue that conversation. A subagent that needs caller input pauses and returns {"status":"input_required","question":...,"contextId":...,"taskId":...} instead of a reply: answer it by calling delegate_agent again with that contextId AND taskId, which resumes the same task.\nAvailable subagents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.String({
				description: "Subagent name (agent definition name)",
			}),
			task: Type.String({ description: "Task text for the subagent" }),
			contextId: Type.Optional(
				Type.String({
					description:
						"Optional contextId from a previous delegate_agent reply to continue that conversation",
				}),
			),
			attachments: Type.Optional(
				Type.Array(Type.String(), {
					description:
						"Optional local file paths to attach to the task (resolved from the working directory). The subagent receives the file contents in its prompt; the receiver permission-checks each path. Use for command output (e.g. a git diff redirected to a scratch file) instead of pasting output into the task.",
				}),
			),
			taskId: Type.Optional(
				Type.String({
					description:
						"Optional taskId from a previous input_required reply: resumes that exact paused task (answer its question in the task text). With only a contextId, a new task starts in the same conversation instead.",
				}),
			),
		}),
		async execute(
			_id,
			params,
			signal,
		): Promise<{
			content: Array<{ type: "text"; text: string }>;
			details: DelegateDetails;
		}> {
			const contextId =
				params.contextId ??
				`ctx-${Date.now()}-${Math.floor(Math.random() * CONTEXT_ID_RANDOM_RANGE)}`;
			let endpoint: string | undefined;
			try {
				const refs = attachmentRefs(params.attachments ?? []);
				const info = await ensure(
					params.name,
					contextId,
					signal,
					ensureWithDeps,
				);
				endpoint = info.endpoint;
				const outcome = await delegateViaA2a(
					info,
					params.task,
					contextId,
					signal,
					{
						attachments: refs.length > 0 ? refs : undefined,
						resumeTaskId: params.taskId,
					},
				);
				// Exhaustive over DelegateOutcome: a new status must fail
				// compilation here until it is deliberately mapped, rather
				// than silently falling into the input_required shape.
				let out: DelegateDetails & { endpoint: string };
				switch (outcome.status) {
					case "completed":
						out = {
							status: "completed",
							reply: outcome.reply,
							contextId: outcome.contextId,
							taskId: outcome.taskId,
							endpoint: info.endpoint,
						};
						break;
					case "input_required":
						out = {
							status: "input_required",
							question: outcome.question,
							contextId: outcome.contextId,
							taskId: outcome.taskId,
							endpoint: info.endpoint,
						};
						break;
					default: {
						const unreachable: never = outcome;
						throw new Error(
							`unhandled delegate outcome: ${JSON.stringify(unreachable)}`,
						);
					}
				}
				return {
					content: [{ type: "text", text: JSON.stringify(out) }],
					details: out,
				};
			} catch (error) {
				const delegateErr =
					error instanceof DelegateError
						? error
						: signal?.aborted ||
							  (error instanceof Error && error.name === "AbortError")
							? new DelegateError("aborted", abortError().message)
							: new DelegateError("agent_error", errMessage(error));
				const out = {
					error: {
						kind: delegateErr.kind,
						message: delegateErr.message,
						retryable:
							delegateErr.retryableOverride ?? retryableFor(delegateErr.kind),
					},
					contextId,
					...(params.taskId ? { taskId: params.taskId } : null),
					endpoint,
				};
				return {
					content: [{ type: "text", text: JSON.stringify(out) }],
					details: out,
				};
			}
		},
	});
}
