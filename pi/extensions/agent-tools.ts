// Agent tool for root (depth-0) agents: delegate_agent. It goes through
// the workspace launcher (`bench launch`): ensure the target is
// running, deliver
// the task over A2A HTTP, return the reply plus a context handle. There is
// deliberately no mode parameter: every delegation is a context-addressed
// instance (fresh unless the caller threads a previous contextId). Spawning for
// human visibility/interjection is `bench launch` itself, not a model tool:
// an endpoint without the instance token is not callable, so a standalone
// ensure tool would be a dead end for models.
//
// Launched subagents never see these tools: the launcher passes an
// --exclude-tools list and sets AGENT_DEPTH=1, which also disables
// registration here as defense in depth.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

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

function kindForHttp(status: number, rpcCode: unknown): DelegateErrorKind {
	if (rpcCode === -32002 || status === 429) return "budget_exceeded";
	if (rpcCode === -32000 || status === 504) return "timeout";
	if (rpcCode === -32001 || status === 499) return "aborted";
	if (rpcCode === -32004 || status === 401) return "unauthorized";
	if (rpcCode === -32003 || status === 502) return "empty_reply";
	return "agent_error";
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

function sendMessage(
	endpoint: string,
	text: string,
	contextId: string,
	token?: string,
	signal?: AbortSignal,
): Promise<{ reply: string; contextId: string }> {
	if (signal?.aborted) return Promise.reject(new DelegateError("aborted", abortError().message));
	return new Promise((resolve, reject) => {
		const requestId = `delegate-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
		const body = JSON.stringify({
			jsonrpc: "2.0",
			id: requestId,
			method: "SendMessage",
			params: {
				message: { role: "ROLE_USER", parts: [{ kind: "text", text }] },
				contextId,
			},
		});
		// Caller abort destroys the socket; the receiver treats the
		// disconnect as cancellation (queued job dropped, running job aborted).
		// Deadline is env-overridable only so tests can exercise the
		// trickle case without waiting 260s.
		const deadlineMs = Number(process.env.AGENT_DELEGATE_DEADLINE_MS || 260_000);
		let req: ReturnType<typeof request>;
		const onAbort = () => req.destroy(abortError());
		let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
		const cleanup = () => {
			signal?.removeEventListener("abort", onAbort);
			if (deadlineTimer) clearTimeout(deadlineTimer);
		};
		// Single settlement path: destroying the request after response
		// headers arrive surfaces errors on the response stream, not the
		// request, so every failure route funnels here and the abort
		// listener is always removed exactly once.
		let settled = false;
		const fail = (err: unknown) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (err instanceof DelegateError) return reject(err);
			if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
				return reject(new DelegateError("aborted", abortError().message));
			}
			const msg = errMessage(err);
			if (/timed out/i.test(msg)) return reject(new DelegateError("timeout", msg));
			const code = (err as { code?: unknown } | null)?.code;
			// Connection refused means nothing accepted the request (stale
			// endpoint, process exited): re-running ensure() respawns it, so
			// this is retryable. Mid-request resets stay agent_error: the job
			// may already have run, so blind retry could duplicate it.
			if (code === "ECONNREFUSED") {
				return reject(new DelegateError("transport_error", `connection refused (endpoint unreachable; retry re-ensures the instance): ${msg}`));
			}
			reject(new DelegateError("agent_error", msg));
		};
		const succeed = (value: { reply: string; contextId: string }) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(value);
		};
		req = request(
			endpoint,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Content-Length": Buffer.byteLength(body),
					...(token ? { Authorization: `Bearer ${token}` } : {}),
				},
				timeout: deadlineMs,
			},
			(res) => {
				let raw = "";
				res.on("data", (c: Buffer) => (raw += c.toString("utf8")));
				res.on("error", fail);
				res.on("aborted", () =>
					fail(
						signal?.aborted
							? abortError()
							: new DelegateError("malformed_response", "delegate response aborted by peer before completion"),
					),
				);
				res.on("close", () => {
					if (!settled) fail(new DelegateError("malformed_response", "delegate response closed before completion"));
				});
				res.on("end", () => {
					try {
						let parsed: unknown;
						try {
							parsed = JSON.parse(raw);
						} catch {
							parsed = undefined;
						}
						const rec = asRecord(parsed);
						const errorRec = asRecord(rec?.error);
						const errorMessage = asString(errorRec?.message);
						// Status decides the kind even when the body is not JSON:
						// a plain-text 429 is still budget_exceeded, not malformed.
						if (res.statusCode !== 200) {
							fail(new DelegateError(kindForHttp(res.statusCode ?? 0, errorRec?.code), `agent '${endpoint}' returned HTTP ${res.statusCode}: ${errorMessage ?? raw.slice(0, 200)}`));
							return;
						}
						if (parsed === undefined) {
							fail(new DelegateError("malformed_response", `bad response: ${raw.slice(0, 200)}`));
							return;
						}
						if (rec?.error) {
							fail(new DelegateError(kindForHttp(res.statusCode ?? 0, errorRec?.code), errorMessage ?? JSON.stringify(rec.error)));
							return;
						}
						if (rec?.id !== requestId) {
							fail(new DelegateError("malformed_response", `response id mismatch: sent '${requestId}', got '${String(rec?.id)}' (reply may belong to another job)`));
							return;
						}
						if (rec?.jsonrpc !== "2.0") {
							fail(new DelegateError("malformed_response", `malformed response (jsonrpc field missing or not 2.0): ${raw.slice(0, 200)}`));
							return;
						}
						const resultRec = asRecord(rec?.result);
						const message = asRecord(resultRec?.message);
						const role = asString(message?.role);
						if (role && role !== "ROLE_AGENT") {
							fail(new DelegateError("malformed_response", `malformed response (unexpected message role '${role}')`));
							return;
						}
						const serverContextId = asString(resultRec?.contextId);
						if (serverContextId !== contextId) {
							fail(new DelegateError("malformed_response", `contextId mismatch: sent '${contextId}', got '${String(serverContextId)}'`));
							return;
						}
						const parts = message?.parts;
						if (!Array.isArray(parts)) {
							fail(new DelegateError("malformed_response", `malformed response (no result.message.parts): ${raw.slice(0, 200)}`));
							return;
						}
						const reply = parts.map((p: unknown) => asString(asRecord(p)?.text) ?? "").filter(Boolean).join("\n");
						if (!reply) {
							fail(new DelegateError("empty_reply", "agent returned an empty reply"));
							return;
						}
						succeed({ reply, contextId: serverContextId });
					} catch {
						fail(new DelegateError("malformed_response", `bad response: ${raw.slice(0, 200)}`));
					}
				});
			},
		);
		// Overall deadline, independent of socket inactivity: a peer
		// trickling response bytes must not hold the promise indefinitely.
		// Destroy the request (not just fail the promise) so the socket
		// and the peer's job actually end; a retry must not overlap a
		// still-running original.
		deadlineTimer = setTimeout(() => {
			req.destroy(
				new DelegateError("timeout", `delegate request timed out (overall deadline ${deadlineMs}ms)`),
			);
		}, deadlineMs);
		deadlineTimer.unref?.();
		signal?.addEventListener("abort", onAbort, { once: true });
		req.on("timeout", () => req.destroy(new Error("delegate request timed out")));
		req.on("error", fail);
		req.end(body);
	});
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
				const { reply, contextId: serverContextId } = await sendMessage(
					info.endpoint,
					params.task,
					contextId,
					info.token,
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
