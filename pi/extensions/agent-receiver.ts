// Agent receiver: serves A2A-shaped HTTP tasks (JSON-RPC SendMessage) by
// injecting them into this host TUI session, so the task, tool calls, and
// reply are all visible in the agent's own pane. Inbound jobs are serialized
// (promise chain) because a single host session can only run one turn at a
// time. Each job is bound to its dispatch point in the session branch: the
// reply is taken only from assistant entries appended after the job's own
// user entry, the job deadline starts at enqueue (queue wait counts), a
// client disconnect cancels queued jobs before they dispatch (and aborts a
// running turn), and an optional per-job turn budget aborts runaway jobs.
//
// This extension auto-loads in every session but the HTTP receiver stays
// inert unless the launcher set AGENT_A2A_PORT (launcher-owned allocation;
// caller environment from a calling agent is never trusted for the port).
// When AGENT_TOKEN is set (launcher-generated per instance), POSTs must
// carry `Authorization: Bearer <token>`; the Agent Card stays open on
// loopback for launcher readiness checks.
//
// It also registers the `agent-definition` permission authorizer link (see
// slice 4 notes below) in every session; outside a launched agent the link
// always defers, so root-session behavior is unchanged.
import { timingSafeEqual } from "node:crypto";
import { utimesSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type SessionEntry = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>[number];

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

// --- agent-definition authorizer link (slice 4) ---
// Per-agent permission scoping through pi-permission-system's authorizer
// chain (activated by `authorizerChain` in the workspace permission
// config). Only launcher-set env counts: AGENT_TOOLS is the definition's
// compiled tool list (patterns allowed). Every launched pane is
// unattended (there is no attended/persona mode), so:
//   declared tool        -> allow (config deny rules still decided first;
//                           the chain owner caps allows on path/external
//                           surfaces down to defer regardless)
//   path/external asks   -> deny fast (an unattended prompt would hang
//                           the sync caller)
//   undeclared tool      -> deny fast with a teaching reason
// Root sessions (no launcher env) always defer.
function toolPatternMatches(pattern: string, toolName: string): boolean {
	if (!pattern.includes("*")) return pattern === toolName;
	const source = pattern
		.split("*")
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${source}$`).test(toolName);
}

function isPathFamilySurface(surface: string | undefined): boolean {
	if (!surface) return true;
	return (
		surface === "path" ||
		surface.startsWith("path_") ||
		surface === "external_directory" ||
		surface.startsWith("external_directory_")
	);
}

interface AuthorizerDetails {
	toolName?: unknown;
	surface?: unknown;
	accessIntent?: { surface?: unknown };
}

type AuthorizerDecision =
	| { kind: "allow" }
	| { kind: "defer" }
	| { kind: "deny"; reason: string };

async function agentDefinitionAuthorize(details: AuthorizerDetails): Promise<AuthorizerDecision> {
	if (!process.env.AGENT_A2A_PORT) return { kind: "defer" };
	const toolName: string = asString(details?.toolName) ?? "";
	const surface: string | undefined =
		asString(details?.accessIntent?.surface) ?? asString(details?.surface);
	if (isPathFamilySurface(surface)) {
		return {
			kind: "deny",
			reason:
				"path/external-directory access needs human approval, and launched agents fail fast instead of prompting (the caller is blocked waiting for a reply)",
		};
	}
	const declared = (process.env.AGENT_TOOLS || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (toolName && declared.some((p) => toolPatternMatches(p, toolName))) {
		return { kind: "allow" };
	}
	return {
		kind: "deny",
		reason: `tool '${toolName || surface || "unknown"}' is not in this agent definition's tools, and launched agents fail fast instead of prompting`,
	};
}

let authorizerRegistered = false;
interface PermissionServiceLike {
	registerAuthorizer: (
		name: string,
		fn: (details: AuthorizerDetails) => Promise<AuthorizerDecision>,
	) => void;
}

function asPermissionService(value: unknown): PermissionServiceLike | undefined {
	const record = asRecord(value);
	return record && typeof record.registerAuthorizer === "function"
		? (value as PermissionServiceLike)
		: undefined;
}

function registerAgentDefinitionLink(pi: ExtensionAPI) {
	pi.events.on("permissions:ready", async (data: unknown) => {
		if (authorizerRegistered) return;
		const sessionId = asString(asRecord(data)?.sessionId);
		if (!sessionId) return;
		let service: PermissionServiceLike | undefined;
		try {
			// Non-literal specifier: the package lives in the npm extensions
			// tree, not in this agent dir's resolution path (runtime loads
			// it from pi's own module resolution).
			const specifier: string = "@gotgenes/pi-permission-system";
			const mod: unknown = await import(specifier);
			const getter = asRecord(mod)?.getPermissionsService;
			if (typeof getter === "function") {
				service = asPermissionService((getter as (id: string) => unknown)(sessionId));
			}
		} catch {}
		if (!service) {
			try {
				const registry: unknown = (globalThis as Record<symbol, unknown>) [
					Symbol.for("@gotgenes/pi-permission-system:session-services")
				];
				const getFn = asRecord(registry)?.get;
				service = asPermissionService(
					typeof getFn === "function"
						? (getFn as (id: string) => unknown).call(registry, sessionId)
						: asRecord(registry)?.[sessionId],
				);
			} catch {}
		}
		if (!service) return;
		try {
			service.registerAuthorizer("agent-definition", agentDefinitionAuthorize);
			authorizerRegistered = true;
		} catch {
			// Already registered in this node (ready fires twice per docs, and
			// the registry survives reloads); the existing link keeps serving.
			authorizerRegistered = true;
		}
	});
}

// --- receiver (slices 1-6) ---
const JOB_TIMEOUT_MS = Number(process.env.AGENT_JOB_TIMEOUT_MS || 240_000);
// After an abort (disconnect/timeout/budget), the queue is held until the
// aborted turn's real agent_settled, bounded by this grace period: Pi's
// abort() is fire-and-forget, so releasing earlier lets the winding-down
// turn's turn_ends/settle land in the next job's window.
const ABORT_GRACE_MS = Number(process.env.AGENT_ABORT_GRACE_MS || 30_000);
const MAX_BODY_BYTES = 1_048_576;
const MAX_TURNS = Number(process.env.AGENT_MAX_TURNS || 0); // 0 = unlimited

class JobError extends Error {
	code: number;
	httpStatus: number;
	constructor(message: string, code: number, httpStatus: number) {
		super(message);
		this.code = code;
		this.httpStatus = httpStatus;
	}
}

interface Job {
	text: string;
	deadline: number;
	cancelled: boolean;
	dispatched: boolean;
	responded: boolean;
	snapshotIndex: number;
	turns: number;
	budgetExceeded: boolean;
	resolveSettled: (() => void) | null;
	settledPromise: Promise<void>;
	aborting: boolean;
	abortReason: "cancelled" | "budget" | "timeout" | null;
	wakeAbort: (() => void) | null;
	abortPromise: Promise<void>;
}

export default function (pi: ExtensionAPI) {
	registerAgentDefinitionLink(pi);
	const port = Number(process.env.AGENT_A2A_PORT || 0);
	if (!port) return;
	const name = process.env.AGENT_NAME || "agent";
	const description = process.env.AGENT_DESCRIPTION || "";
	const authToken = process.env.AGENT_TOKEN || "";
	// Launcher registry file for ephemeral instances: touched on each task
	// (and heartbeat while a task runs) so the launcher's lazy reap only
	// closes panes that are genuinely idle.
	const lastSeenFile = process.env.AGENT_LAST_SEEN_FILE || "";
	const touchLastSeen = () => {
		if (!lastSeenFile) return;
		try {
			utimesSync(lastSeenFile, new Date(), new Date());
		} catch {}
	};
	let ctxRef: ExtensionContext | null = null;
	let server: Server | null = null;
	let activeJob: Job | null = null;
	let chain: Promise<void> = Promise.resolve();

	function branch(): SessionEntry[] {
		try {
			return ctxRef?.sessionManager?.getBranch?.() ?? [];
		} catch {
			return [];
		}
	}

	function entryText(e: SessionEntry): string {
		if (e.type !== "message") return "";
		const content: unknown = asRecord(e.message)?.content;
		if (typeof content === "string") return content;
		if (Array.isArray(content)) {
			return content
				.map((c: unknown) => (typeof c === "string" ? c : asString(asRecord(c)?.text) ?? ""))
				.join("\n");
		}
		return content == null ? "" : String(content);
	}

	// Index of the job's own user entry: the first user entry at or after
	// the dispatch snapshot whose text contains the job text. Replies and
	// settle checks are measured from this index, not the snapshot, so a
	// human message appended while the job was queued cannot be mistaken
	// for the job (or vice versa). Falls back to the snapshot when no
	// matching entry is found yet (job not delivered).
	function userIndexAfter(job: Job): number {
		const b = branch();
		for (let i = job.snapshotIndex; i < b.length; i++) {
			const e = b[i];
			if (e?.type === "message" && e.message?.role === "user" && entryText(e).includes(job.text)) {
				return i;
			}
		}
		return -1;
	}

	function lastAssistantAfter(index: number): string {
		const b = branch();
		for (let i = b.length - 1; i >= index; i--) {
			const e = b[i];
			if (e?.type !== "message" || e.message?.role !== "assistant") continue;
			const text = entryText(e);
			if (text.trim()) return text;
		}
		return "";
	}

	function jobReply(job: Job): string {
		const idx = userIndexAfter(job);
		return lastAssistantAfter(idx >= 0 ? idx : job.snapshotIndex);
	}

	function jobSettleBelongsTo(job: Job): boolean {
		if (userIndexAfter(job) < 0) return false;
		return job.turns > 0 || job.budgetExceeded || jobReply(job) !== "";
	}

	// First abort reason wins (cancelled beats budget beats timeout): it
	// decides the job's outcome after the real settle arrives.
	function requestAbort(job: Job, reason: NonNullable<Job["abortReason"]>, abortCtx?: ExtensionContext | null) {
		if (job.aborting) return;
		job.aborting = true;
		job.abortReason = reason;
		try {
			(abortCtx ?? ctxRef)?.abort?.();
		} catch {}
		job.wakeAbort?.();
	}

	pi.on("turn_end", (_event, ctx) => {
		if (!activeJob) return;
		activeJob.turns++;
		if (MAX_TURNS > 0 && activeJob.turns >= MAX_TURNS && !activeJob.budgetExceeded) {
			activeJob.budgetExceeded = true;
			requestAbort(activeJob, "budget", ctx);
		}
	});

	pi.on("agent_settled", () => {
		// A settle only resolves the active job when it can belong to that
		// job (its user entry is in the branch and it produced a turn). A
		// late settle from a previously timed-out job is ignored here and
		// cannot steal the next job's reply.
		if (!activeJob?.resolveSettled) return;
		// An aborting job settles on its real agent_settled even when it
		// produced no qualifying turn/reply (aborted before first turn_end).
		if (!activeJob.aborting && !jobSettleBelongsTo(activeJob)) return;
		const r = activeJob.resolveSettled;
		activeJob.resolveSettled = null;
		r();
	});

	function extractText(body: unknown): string {
		const parts = asRecord(asRecord(asRecord(body)?.params)?.message)?.parts;
		if (!Array.isArray(parts)) return "";
		return parts.map((p: unknown) => asString(asRecord(p)?.text) ?? "").filter(Boolean).join("\n");
	}

	function tokenMatches(provided: string): boolean {
		if (!authToken) return true;
		const a = Buffer.from(provided);
		const b = Buffer.from(authToken);
		return a.length === b.length && timingSafeEqual(a, b);
	}

	const runJob = async (job: Job): Promise<string> => {
		if (job.cancelled) {
			throw new JobError("cancelled before dispatch (client disconnected)", -32001, 499);
		}
		if (Date.now() > job.deadline) {
			throw new JobError("timeout waiting in queue (deadline counts queue time)", -32000, 504);
		}
		touchLastSeen();
		const heartbeat = setInterval(touchLastSeen, 30_000);
		try {
			job.snapshotIndex = branch().length;
			job.dispatched = true;
			activeJob = job;
			pi.sendUserMessage(job.text, { deliverAs: "followUp" });
			const remaining = Math.max(1, job.deadline - Date.now());
			let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
			const first = await Promise.race([
				job.settledPromise.then(() => "settled" as const),
				job.abortPromise.then(() => "abort" as const),
				new Promise<"timeout">((resolve) => {
					deadlineTimer = setTimeout(() => {
						requestAbort(job, "timeout");
						resolve("timeout");
					}, remaining);
				}),
			]);
			if (deadlineTimer) clearTimeout(deadlineTimer);
			if (first !== "settled") {
				// An abort was requested (disconnect, budget, or the deadline
				// above): hold the queue until the aborted turn's real
				// agent_settled arrives, bounded by the abort grace period,
				// so late turn_ends/replies cannot cross into the next job.
				let graceTimer: ReturnType<typeof setTimeout> | undefined;
				await Promise.race([
					job.settledPromise,
					new Promise<void>((resolve) => {
						graceTimer = setTimeout(resolve, ABORT_GRACE_MS);
					}),
				]);
				if (graceTimer) clearTimeout(graceTimer);
			}
			if (job.abortReason === "timeout") {
				throw new JobError("timeout waiting for agent to settle", -32000, 504);
			}
			if (job.abortReason === "cancelled" || job.cancelled) {
				throw new JobError("cancelled (client disconnected)", -32001, 499);
			}
			if (job.budgetExceeded) {
				throw new JobError(
					`turn budget exceeded (max_turns=${MAX_TURNS}, aborted after ${job.turns} turns)`,
					-32002,
					429,
				);
			}
			const reply = jobReply(job);
			if (!reply) {
				throw new JobError("agent produced no reply (aborted or errored)", -32003, 502);
			}
			return reply;
		} finally {
			clearInterval(heartbeat);
			if (activeJob === job) activeJob = null;
			touchLastSeen();
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		ctxRef = ctx;
		const createdServer = createServer(async (req, res) => {
			let requestId: unknown = null;
			let job: Job | null = null;
			const send = (code: number, obj: unknown) => {
				if (job) job.responded = true;
				if (res.writableEnded || res.destroyed) return;
				res.writeHead(code, { "Content-Type": "application/json" });
				res.end(JSON.stringify(obj));
			};
			const sendError = (code: number, rpcCode: number, message: string) =>
				send(code, {
					jsonrpc: "2.0",
					id: requestId,
					error: { code: rpcCode, message },
				});
			try {
				if (
					(req.method === "GET" && req.url?.startsWith("/.well-known/agent-card.json")) ||
					req.url?.startsWith("/.well-known/agent.json")
				) {
					return send(200, {
						name,
						description,
						capabilities: { streaming: false },
						defaultInputModes: ["text/plain"],
						defaultOutputModes: ["text/plain"],
						skills: [],
						supportedInterfaces: [{ url: `http://127.0.0.1:${port}/`, protocolBinding: "JSONRPC" }],
					});
				}
				if (req.method === "GET") return sendError(404, -32601, "not found");
				if (req.method !== "POST") return sendError(405, -32600, "method not allowed");
				if (authToken) {
					const header = String(req.headers.authorization ?? "");
					const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
					if (!tokenMatches(provided)) {
						return sendError(401, -32004, "unauthorized");
					}
				}
				const chunks: Buffer[] = [];
				let total = 0;
				for await (const chunk of req) {
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					total += buf.length;
					if (total > MAX_BODY_BYTES) {
						sendError(413, -32600, `request body too large (max ${MAX_BODY_BYTES} bytes)`);
						req.destroy();
						return;
					}
					chunks.push(buf);
				}
				let body: unknown;
				try {
					body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
				} catch {
					return sendError(400, -32700, "parse error");
				}
				requestId = asRecord(body)?.id ?? null;
				const text = extractText(body);
				if (!text) return sendError(400, -32602, "no text parts");

				job = {
					text,
					deadline: Date.now() + JOB_TIMEOUT_MS,
					cancelled: false,
					dispatched: false,
					responded: false,
					snapshotIndex: 0,
					turns: 0,
					budgetExceeded: false,
					resolveSettled: null,
					settledPromise: Promise.resolve(),
					aborting: false,
					abortReason: null,
					wakeAbort: null,
					abortPromise: Promise.resolve(),
				};
				job.settledPromise = new Promise<void>((r) => {
					job!.resolveSettled = r;
				});
				job.abortPromise = new Promise<void>((r) => {
					job!.wakeAbort = r;
				});
				const thisJob = job;
				res.once("close", () => {
					if (thisJob.responded) return;
					thisJob.cancelled = true;
					// Only abort when this job is the running one: a late
					// close from a finished/timed-out job must not abort a
					// later job's turn. Do not wake the waiter directly:
					// runJob waits for the aborted turn's real settle
					// (bounded by the abort grace) before releasing the
					// queue, and reports this job as cancelled.
					if (thisJob.dispatched && activeJob === thisJob) {
						requestAbort(thisJob, "cancelled");
					}
				});

				ctx.ui.notify(`${name}: task received via HTTP :${port}`, "info");
				const queued = chain.then(() => runJob(thisJob));
				chain = queued.then(
					() => undefined,
					() => undefined,
				);
				const reply = await queued;
				return send(200, {
					jsonrpc: "2.0",
					id: requestId,
					result: {
						contextId: asRecord(asRecord(body)?.params)?.contextId ?? `ctx-${Date.now()}`, 
						message: {
							messageId: `${name}-${Date.now()}`,
							role: "ROLE_AGENT",
							parts: [{ type: "text", text: reply }],
						},
					},
				});
			} catch (err: unknown) {
				if (err instanceof JobError) {
					return sendError(err.httpStatus, err.code, err.message);
				}
				return sendError(500, -32603, errorMessage(err));
			}
		});
		server = createdServer;
		try {
			await new Promise<void>((resolve, reject) => {
				createdServer.once("error", reject);
				createdServer.listen(port, "127.0.0.1", resolve);
			});
		} catch (err: unknown) {
			ctx.ui.notify(
				`${name}: receiver failed to listen on 127.0.0.1:${port}: ${errorMessage(err)}`,
				"error",
			);
			console.error(`${name}: receiver listen failed on :${port}`, err);
			return;
		}
		createdServer.on("error", (err: Error) => {
			console.error(`${name}: receiver error`, err);
		});
		ctx.ui.notify(`${name}: agent receiver listening on 127.0.0.1:${port}`, "info");
	});

	pi.on("session_shutdown", async () => {
		const current = server;
		if (current) await new Promise<void>((r) => current.close(() => r()));
	});
}
