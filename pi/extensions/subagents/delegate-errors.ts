// Delegate error identity and caller-facing error-kind policy: the
// DelegateError type, retryability, and mapping of local-wire failures
// and terminal job snapshots onto kinds. Dispatch/watcher policy lives
// in delegate-client.ts; this file only classifies.
import { LocalWireError } from "./client.ts";
import type { JobSnapshot } from "./client.ts";

/** Caller-facing error kinds returned by talk_to_agent/stop_agent. */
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
	/** Wire HTTP status when the failure came from a structured wire error. */
	status?: number;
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
	const err = new Error("talk_to_agent aborted (caller cancelled)");
	err.name = "AbortError";
	return err;
}

const HTTP_STATUS_UNAUTHORIZED = 401;
const HTTP_STATUS_NOT_FOUND = 404;
const HTTP_STATUS_CONFLICT = 409;

function kindFromErrorKind(
	kind: string | undefined,
): DelegateErrorKind | undefined {
	switch (kind) {
		case "budget_exceeded":
		case "timeout":
		case "empty_reply":
		case "unauthorized":
		case "malformed_response":
			return kind;
		case "cancelled":
			return "aborted";
		default:
			return undefined;
	}
}

/** Map an unknown transport/object failure onto a caller-facing DelegateError. */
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
		return new DelegateError("timeout", "delegate request timed out");
	}
	if (name === "AbortError") {
		return new DelegateError("aborted", abortError().message);
	}
	const msg = errMessage(err);
	if (err instanceof LocalWireError) {
		const detail = err.detail ?? msg;
		const withStatus = (error: DelegateError): DelegateError => {
			error.status = err.status;
			return error;
		};
		if (
			err.status === HTTP_STATUS_UNAUTHORIZED ||
			err.errorKind === "unauthorized"
		) {
			return withStatus(
				new DelegateError(
					"unauthorized",
					`agent '${endpoint}' returned unauthorized: ${detail}`,
				),
			);
		}
		if (err.status === HTTP_STATUS_NOT_FOUND) {
			return withStatus(
				new DelegateError(
					"agent_error",
					`subagent job not found (receiver may have restarted): ${detail}`,
				),
			);
		}
		if (err.status === HTTP_STATUS_CONFLICT) {
			return withStatus(new DelegateError("malformed_response", detail));
		}
		const mapped = kindFromErrorKind(err.errorKind);
		if (mapped) {
			return withStatus(new DelegateError(mapped, detail));
		}
		return withStatus(new DelegateError("agent_error", detail));
	}
	if (/unauthorized/i.test(msg)) {
		return new DelegateError(
			"unauthorized",
			`agent '${endpoint}' returned unauthorized: ${msg}`,
		);
	}
	if (/job not found|task not found/i.test(msg)) {
		return new DelegateError(
			"agent_error",
			`subagent job not found (receiver may have restarted): ${msg}`,
		);
	}
	if (/ECONNREFUSED|connection refused|fetch failed/i.test(msg)) {
		return new DelegateError(
			"transport_error",
			`connection refused (endpoint unreachable; retry re-ensures the instance): ${msg}`,
		);
	}
	return new DelegateError("agent_error", msg);
}

/** Map a terminal failed/cancelled snapshot onto a caller-facing DelegateError. */
export function terminalFailure(snapshot: JobSnapshot): DelegateError {
	const detail = snapshot.detail ?? "agent job failed";
	if (snapshot.state === "cancelled" || snapshot.errorKind === "cancelled") {
		return new DelegateError("aborted", `subagent job cancelled: ${detail}`);
	}
	if (snapshot.state === "failed") {
		const mapped = kindFromErrorKind(snapshot.errorKind);
		return new DelegateError(mapped ?? "agent_error", detail);
	}
	return new DelegateError(
		"agent_error",
		`subagent job ended in state ${snapshot.state}: ${detail}`,
	);
}
