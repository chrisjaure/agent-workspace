// Agent tool for root (depth-0) agents: delegate_agent. It goes through
// the workspace launcher (`bench launch`): ensure the target is running,
// deliver the task over A2A HTTP (async dispatch + getTask polling via
// @a2a-js/sdk), return the reply plus a context handle. Caller abort
// (Ctrl+C in the root session) or the overall deadline issues a
// best-effort cancelTask with a fresh signal, so the subagent turn
// actually stops instead of being orphaned. There is deliberately no
// mode parameter: every delegation is a context-addressed instance
// (fresh unless the caller threads a previous contextId). Spawning for
// human visibility/interjection is `bench launch` itself, not a model
// tool: an endpoint without the instance token is not callable, so a
// standalone ensure tool would be a dead end for models.
//
// Launched subagents never see these tools: the launcher passes an
// --exclude-tools list and sets AGENT_DEPTH=1, which also disables
// registration here as defense in depth.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	createSubagentClient,
	isTerminalTaskState,
	replyText,
	taskFailure,
	userTextMessage,
	TaskState,
	type Client,
	type Task,
} from "./lib/subagent/client.ts";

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
	constructor(kind: DelegateErrorKind, message: string, retryableOverride?: boolean) {
		super(message);
		this.name = "DelegateError";
		this.kind = kind;
		this.retryableOverride = retryableOverride;
	}
}

// Deterministic launcher failures (definition/argument validation in
// bin/bench-commands/launch): retrying the same launch cannot succeed,
// so these are not retryable. Patterns mirror the launcher's validation
// messages; anything else (lock waits, readiness, spawn failures) stays
// retryable by default.
const PERMANENT_LAUNCHER_FAILURE =
	/--mode was removed|--context needs a value|invalid --context|--context is too long|--context <id> is required|unknown option|unexpected argument|invalid agent name|an agent name is required|subagents cannot launch|AGENT_WORKSPACE_DIR is not set|no agent definition at agents\/|does not match filename|has no model|removed mode field|invalid thinking level|invalid max_turns|names unknown skill|declares mcp servers but .* is missing|cannot parse|names unknown MCP server/;

function permanentLauncherFailure(text: string): boolean {
	return PERMANENT_LAUNCHER_FAILURE.test(text);
}

function retryableFor(kind: DelegateErrorKind): boolean {
	return kind === "budget_exceeded" || kind === "timeout" || kind === "empty_reply" || kind === "launcher_error" || kind === "transport_error";
}

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

interface DelegateDetails {
	reply?: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
	contextId: string;
	endpoint?: string;
}

interface LaunchInfo {
	name: string;
	endpoint: string;
	context?: string;
	pane?: number | null;
	reused?: boolean;
	token?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

const execFileAsync = promisify(execFile);

function benchPath(): string {
	const local = path.join(process.cwd(), "bin", "bench");
	if (existsSync(local)) return local;
	return "bench";
}

function listAgents(): string {
	const roots = [process.cwd(), process.env.AGENT_WORKSPACE_DIR].filter(Boolean) as string[];
	for (const root of roots) {
		const dir = path.join(root, "agents");
		if (!existsSync(dir)) continue;
		const lines = readdirSync(dir)
			.filter((f) => f.endsWith(".md"))
			.sort()
			.map((f) => {
				const text = readFileSync(path.join(dir, f), "utf8");
				const desc = /^description:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "";
				return `- ${f.replace(/\.md$/, "")}: ${desc}`;
			});
		if (lines.length) return lines.join("\n");
	}
	return "(no agent definitions found)";
}

function abortError(): Error {
	const err = new Error("delegate_agent aborted (caller cancelled)");
	err.name = "AbortError";
	return err;
}

async function ensure(name: string, contextId?: string, signal?: AbortSignal): Promise<LaunchInfo> {
	const args = ["launch", name];
	// The context identifies the instance to ensure/resume.
	if (contextId) args.push("--context", contextId);
	let stdout: string;
	try {
		({ stdout } = await execFileAsync(benchPath(), args, {
			timeout: 120_000,
			cwd: process.cwd(),
			env: process.env,
			signal,
		}));
	} catch (err) {
		if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
			throw new DelegateError("aborted", "delegate_agent aborted (caller cancelled)");
		}
		const msg = errMessage(err);
		// A killed child means the exec timeout fired, with or without
		// "timed out" text in the message.
		if ((err as { killed?: unknown } | null)?.killed || /timed out/i.test(msg)) {
			throw new DelegateError("timeout", msg);
		}
		const stderr = asString((err as { stderr?: unknown } | null)?.stderr) ?? "";
		throw new DelegateError(
			"launcher_error",
			`launcher failed for agent '${name}': ${msg}`,
			permanentLauncherFailure(`${msg}\n${stderr}`) ? false : undefined,
		);
	}
	const lines = stdout.trim().split("\n").filter(Boolean);
	let parsed: unknown;
	try {
		parsed = JSON.parse(lines[lines.length - 1] ?? "null");
	} catch {
		throw new DelegateError("launcher_error", `launcher returned unparseable output for agent '${name}': ${stdout.slice(0, 200)}`, false);
	}
	// Validate before trusting: a stale or foreign process answering the
	// launcher's port scan must never silently become this delegation's
	// endpoint. Rebuild a typed object from validated fields only.
	const infoRec = asRecord(parsed);
	const endpoint = asString(infoRec?.endpoint);
	if (!endpoint || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) {
		throw new DelegateError("launcher_error", `launcher returned invalid endpoint for agent '${name}': ${JSON.stringify(parsed)?.slice(0, 200)}`, false);
	}
	if (infoRec?.name !== name) {
		throw new DelegateError("launcher_error", `launcher returned agent '${String(infoRec?.name)}' for requested '${name}' (endpoint identity mismatch)`, false);
	}
	const info: LaunchInfo = { name, endpoint };
	const context = asString(infoRec?.context);
	if (context !== undefined) info.context = context;
	const pane = infoRec?.pane;
	if (typeof pane === "number" || pane === null) info.pane = pane;
	if (typeof infoRec?.reused === "boolean") info.reused = infoRec.reused;
	const token = asString(infoRec?.token);
	if (token !== undefined) info.token = token;
	return info;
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
const CANCEL_TIMEOUT_MS = 5_000;

interface SdkErrorShape {
	reason?: unknown;
	envelopeCode?: unknown;
	status?: unknown;
	cause?: { code?: unknown; message?: unknown };
}

function classifyDelegateError(
	err: unknown,
	endpoint: string,
	callerSignal: AbortSignal | undefined,
	deadlineAt: number,
	timeoutError: () => DelegateError,
): DelegateError {
	const name = err instanceof Error ? err.name : "";
	if (callerSignal?.aborted) return new DelegateError("aborted", abortError().message);
	if (performance.now() >= deadlineAt || name === "TimeoutError") return timeoutError();
	if (name === "AbortError") return new DelegateError("aborted", abortError().message);
	const msg = errMessage(err);
	const rec = err as SdkErrorShape | null;
	const causeText = `${msg} ${String(rec?.cause?.code ?? "")} ${String(rec?.cause?.message ?? "")}`;
	if (rec?.envelopeCode === -32004 || rec?.status === 401 || /unauthorized/i.test(msg)) {
		return new DelegateError("unauthorized", `agent '${endpoint}' returned unauthorized: ${msg}`);
	}
	if (rec?.reason === "TASK_NOT_FOUND" || /task not found/i.test(msg)) {
		return new DelegateError(
			"agent_error",
			`subagent task not found (receiver may have restarted): ${msg}`,
		);
	}
	if (rec?.cause?.code === "ECONNREFUSED" || /ECONNREFUSED|connection refused/i.test(causeText)) {
		return new DelegateError(
			"transport_error",
			`connection refused (endpoint unreachable; retry re-ensures the instance): ${msg}`,
		);
	}
	return new DelegateError("agent_error", msg);
}

/** Signal that fires on caller abort or at the overall deadline, whichever first. */
function delegateSignal(callerSignal: AbortSignal | undefined, deadlineAt: number): AbortSignal {
	const remaining = Math.max(0, Math.ceil(deadlineAt - performance.now()));
	const timeout = AbortSignal.timeout(remaining);
	return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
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

function pollSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function terminalFailure(task: Task): DelegateError {
	const state = task.status?.state;
	const failure = taskFailure(task);
	const detail = failure.detail ?? "agent task failed";
	if (state === TaskState.TASK_STATE_CANCELED || failure.errorKind === "cancelled") {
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
	return new DelegateError("agent_error", `subagent task ended in state ${String(state)}: ${detail}`);
}

async function delegateViaA2a(
	info: LaunchInfo,
	text: string,
	contextId: string,
	callerSignal?: AbortSignal,
): Promise<{ reply: string; contextId: string }> {
	const endpoint = info.endpoint;
	const deadlineMs = Number(process.env.AGENT_DELEGATE_DEADLINE_MS || 260_000);
	const deadlineAt = performance.now() + deadlineMs;
	const timeoutError = () =>
		new DelegateError("timeout", `delegate request timed out (overall deadline ${deadlineMs}ms)`);
	if (callerSignal?.aborted) throw new DelegateError("aborted", abortError().message);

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
					signal:
						init?.signal ??
						AbortSignal.timeout(Math.max(0, Math.ceil(deadlineAt - performance.now()))),
				}),
		});
	} catch (err) {
		throw classifyDelegateError(err, endpoint, callerSignal, deadlineAt, timeoutError);
	}

	let taskId: string | undefined;
	let cancelAttempted = false;
	const cancelOnce = async () => {
		if (!taskId || cancelAttempted) return;
		cancelAttempted = true;
		await bestEffortCancel(client, taskId);
	};
	try {
		const ack = await client.sendMessage(
			{
				tenant: "",
				metadata: {},
				message: userTextMessage(text, { contextId }),
				configuration: {
					returnImmediately: true,
					acceptedOutputModes: ["text/plain"],
					taskPushNotificationConfig: undefined,
				},
			},
			{ signal: delegateSignal(callerSignal, deadlineAt) },
		);
		if (!("id" in ack)) {
			// A server that answers with a bare message instead of a task.
			const reply = replyText(ack);
			if (!reply) throw new DelegateError("empty_reply", "agent returned an empty reply");
			return { reply, contextId: ack.contextId || contextId };
		}
		taskId = ack.id;
		if (ack.contextId && ack.contextId !== contextId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${ack.contextId}'`,
			);
		}
		let task: Task = ack;
		let state = task.status?.state;
		while (state === undefined || !isTerminalTaskState(state)) {
			if (callerSignal?.aborted) {
				await cancelOnce();
				throw new DelegateError("aborted", abortError().message);
			}
			if (performance.now() >= deadlineAt) {
				await cancelOnce();
				throw timeoutError();
			}
			await pollSleep(POLL_INTERVAL_MS, callerSignal);
			if (callerSignal?.aborted || performance.now() >= deadlineAt) continue;
			task = await client.getTask(
				{ id: taskId, tenant: "" },
				{ signal: delegateSignal(callerSignal, deadlineAt) },
			);
			state = task.status?.state;
		}
		if (task.contextId && task.contextId !== contextId) {
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${task.contextId}'`,
			);
		}
		if (state === TaskState.TASK_STATE_COMPLETED) {
			const reply = replyText(task);
			if (!reply) throw new DelegateError("empty_reply", "agent returned an empty reply");
			return { reply, contextId: task.contextId };
		}
		throw terminalFailure(task);
	} catch (err) {
		if (err instanceof DelegateError) throw err;
		if (taskId && (callerSignal?.aborted || performance.now() >= deadlineAt)) {
			await cancelOnce();
		}
		throw classifyDelegateError(err, endpoint, callerSignal, deadlineAt, timeoutError);
	}
}

export default function (pi: ExtensionAPI) {
	if (process.env.AGENT_DEPTH === "1") return;
	const catalog = listAgents();

	pi.registerTool({
		name: "delegate_agent",
		label: "Delegate Agent",
		description: `Delegate a task to a named subagent: ensures it is running, sends the task, and returns the reply plus a contextId for follow-ups. Preferred one-step API for root agents. Each new contextId is an isolated subagent instance (parallel-safe); pass a previous contextId to continue that conversation.\nAvailable subagents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.String({ description: "Subagent name (agent definition name)" }),
			task: Type.String({ description: "Task text for the subagent" }),
			contextId: Type.Optional(
				Type.String({
					description:
						"Optional contextId from a previous delegate_agent reply to continue that conversation",
				}),
			),
		}),
		async execute(_id, params, signal): Promise<{ content: Array<{ type: "text"; text: string }>; details: DelegateDetails }> {
			const contextId = params.contextId ?? `ctx-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
			let endpoint: string | undefined;
			try {
				const info = await ensure(params.name, contextId, signal);
				endpoint = info.endpoint;
				const { reply, contextId: serverContextId } = await delegateViaA2a(
					info,
					params.task,
					contextId,
					signal,
				);
				const out = { reply, contextId: serverContextId, endpoint: info.endpoint };
				return { content: [{ type: "text", text: JSON.stringify(out) }], details: out };
			} catch (err) {
				const delegateErr =
					err instanceof DelegateError
						? err
						: signal?.aborted || (err instanceof Error && err.name === "AbortError")
							? new DelegateError("aborted", abortError().message)
							: new DelegateError("agent_error", errMessage(err));
				const out = {
					error: {
						kind: delegateErr.kind,
						message: delegateErr.message,
						retryable: delegateErr.retryableOverride ?? retryableFor(delegateErr.kind),
					},
					contextId,
					endpoint,
				};
				return { content: [{ type: "text", text: JSON.stringify(out) }], details: out };
			}
		},
	});
}
