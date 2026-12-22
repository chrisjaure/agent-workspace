// Delegate error identity and caller-facing error-kind policy: the
// DelegateError type, retryability, and mapping of SDK/transport and
// terminal-task failures onto kinds. Dispatch/watcher policy lives in
// agent-tools.ts (and its successor modules); this file only classifies.
import { taskFailure, TaskState } from "./client.ts";
import type { Task } from "./client.ts";

/** Caller-facing error kinds returned by delegate_agent/stop_agent. */
export type DelegateErrorKind =
	| "aborted"
	| "budget_exceeded"
	| "timeout"
	| "unauthorized"
	| "empty_reply"
	| "launcher_error"
	| "malformed_response"
	| "transport_error"
	| "agent_error";

/** Error carrying a caller-facing kind and optional retryability override. */
export class DelegateError extends Error {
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
/** Whether an error of this kind may be retried by the caller. */
export function retryableFor(kind: DelegateErrorKind): boolean {
	return (
		kind === "budget_exceeded" ||
		kind === "timeout" ||
		kind === "empty_reply" ||
		kind === "launcher_error" ||
		kind === "transport_error"
	);
}

/** Best-effort message text for an unknown thrown value. */
export function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** AbortError-named error for caller-cancelled delegations. */
export function abortError(): Error {
	const err = new Error("delegate_agent aborted (caller cancelled)");
	err.name = "AbortError";
	return err;
}

const JSON_RPC_UNAUTHORIZED_CODE = -32_004;
const HTTP_STATUS_UNAUTHORIZED = 401;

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

/** Map an unknown SDK/transport failure onto a caller-facing DelegateError. */
export function classifyDelegateError(
	err: unknown,
	endpoint: string,
	callerSignal: AbortSignal | undefined,
): DelegateError {
	const name = err instanceof Error ? err.name : "";
	if (callerSignal?.aborted) {
		return new DelegateError("aborted", abortError().message);
	}
	if (name === "TimeoutError") {
		// Reachable only for a fetch signal synthesized outside the poll
		// loop's deadline handling (which returns a timeout outcome and
		// never reaches here); keep it a timeout rather than agent_error.
		return new DelegateError("timeout", "delegate request timed out");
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

/** Map a terminal failed/cancelled task onto a caller-facing DelegateError. */
export function terminalFailure(task: Task): DelegateError {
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
