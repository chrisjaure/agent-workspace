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
import { createServer } from "node:http";

// --- agent-definition authorizer link (slice 4) ---
// Per-agent permission scoping through pi-permission-system's authorizer
// chain (activated by `authorizerChain` in the workspace permission
// config). Only launcher-set env counts: AGENT_TOOLS is the definition's
// compiled tool list (patterns allowed) and AGENT_MODE the lifecycle mode.
//   declared tool        -> allow (config deny rules still decided first;
//                           the chain owner caps allows on path/external
//                           surfaces down to defer regardless)
//   path/external asks   -> ephemeral: deny fast (an unattended prompt
//                           would hang the sync caller); persistent: defer
//   undeclared tool      -> ephemeral: deny fast with a teaching reason;
//                           persistent: defer to the human prompt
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

async function agentDefinitionAuthorize(details: any): Promise<any> {
	if (!process.env.AGENT_A2A_PORT) return { kind: "defer" };
	const ephemeral = process.env.AGENT_MODE === "ephemeral";
	const toolName: string = details?.toolName ?? "";
	const surface: string | undefined =
		details?.accessIntent?.surface ?? details?.surface ?? undefined;
	if (isPathFamilySurface(surface)) {
		if (!ephemeral) return { kind: "defer" };
		return {
			kind: "deny",
			reason:
				"path/external-directory access needs human approval, and ephemeral agents fail fast instead of prompting (the caller is blocked waiting for a reply)",
		};
	}
	const declared = (process.env.AGENT_TOOLS || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (toolName && declared.some((p) => toolPatternMatches(p, toolName))) {
		return { kind: "allow" };
	}
	if (!ephemeral) return { kind: "defer" };
	return {
		kind: "deny",
		reason: `tool '${toolName || surface || "unknown"}' is not in this agent definition's tools, and ephemeral agents fail fast instead of prompting`,
	};
}

let authorizerRegistered = false;
function registerAgentDefinitionLink(pi: any) {
	pi.events.on("permissions:ready", async (data: any) => {
		if (authorizerRegistered) return;
		const sessionId = data?.sessionId;
		if (!sessionId) return;
		let service: any = null;
		try {
			const mod = await import("@gotgenes/pi-permission-system");
			service = mod.getPermissionsService?.(sessionId);
		} catch {}
		if (!service) {
			try {
				const registry: any = (globalThis as any)[
					Symbol.for("@gotgenes/pi-permission-system:session-services")
				];
				service =
					registry?.get?.(sessionId) ??
					(typeof registry === "object" ? registry?.[sessionId] : undefined);
			} catch {}
		}
		if (typeof service?.registerAuthorizer !== "function") return;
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
}

export default function (pi: any) {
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
	let ctxRef: any = null;
	let server: any = null;
	let activeJob: Job | null = null;
	let chain: Promise<void> = Promise.resolve();

	function branch(): any[] {
		try {
			return ctxRef?.sessionManager?.getBranch?.() ?? [];
		} catch {
			return [];
		}
	}

	function entryText(e: any): string {
		const content = e?.message?.content;
		if (Array.isArray(content)) {
			return content
				.map((c: any) => (typeof c === "string" ? c : c?.text ?? ""))
				.join("\n");
		}
		return String(content ?? "");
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

	pi.on("turn_end", (_event: any, ctx: any) => {
		if (!activeJob) return;
		activeJob.turns++;
		if (MAX_TURNS > 0 && activeJob.turns >= MAX_TURNS && !activeJob.budgetExceeded) {
			activeJob.budgetExceeded = true;
			try {
				ctx?.abort?.();
			} catch {}
		}
	});

	pi.on("agent_settled", () => {
		// A settle only resolves the active job when it can belong to that
		// job (its user entry is in the branch and it produced a turn). A
		// late settle from a previously timed-out job is ignored here and
		// cannot steal the next job's reply.
		if (!activeJob?.resolveSettled) return;
		if (!jobSettleBelongsTo(activeJob)) return;
		const r = activeJob.resolveSettled;
		activeJob.resolveSettled = null;
		r();
	});

	function extractText(body: any): string {
		const parts = body?.params?.message?.parts ?? [];
		return parts.map((p: any) => p.text ?? "").filter(Boolean).join("\n");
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
			await Promise.race([
				job.settledPromise,
				new Promise((_, rej) =>
					setTimeout(() => {
						// Abort the still-running turn so a timed-out job
						// cannot keep producing turns that pollute the
						// next job's settle/budget attribution.
						if (activeJob === job) {
							try {
								ctxRef?.abort?.();
							} catch {}
						}
						rej(new JobError("timeout waiting for agent to settle", -32000, 504));
					}, remaining),
				),
			]);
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

	pi.on("session_start", async (_event: any, ctx: any) => {
		ctxRef = ctx;
		server = createServer(async (req: any, res: any) => {
			let requestId: any = null;
			let job: Job | null = null;
			const send = (code: number, obj: any) => {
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
				let body: any;
				try {
					body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
				} catch {
					return sendError(400, -32700, "parse error");
				}
				requestId = body?.id ?? null;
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
				};
				job.settledPromise = new Promise<void>((r) => {
					job!.resolveSettled = r;
				});
				const thisJob = job;
				res.once("close", () => {
					if (thisJob.responded) return;
					thisJob.cancelled = true;
					// Only abort when this job is the running one: a late
					// close from a finished/timed-out job must not abort a
					// later job's turn. Wake the waiter so an aborted job
					// with no qualifying turn does not block the queue
					// until its deadline.
					if (thisJob.dispatched && activeJob === thisJob) {
						try {
							ctxRef?.abort?.();
						} catch {}
						const r = thisJob.resolveSettled;
						thisJob.resolveSettled = null;
						r?.();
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
						contextId: body?.params?.contextId ?? `ctx-${Date.now()}`,
						message: {
							messageId: `${name}-${Date.now()}`,
							role: "ROLE_AGENT",
							parts: [{ type: "text", text: reply }],
						},
					},
				});
			} catch (err: any) {
				if (err instanceof JobError) {
					return sendError(err.httpStatus, err.code, err.message);
				}
				return sendError(500, -32603, String(err?.message || err));
			}
		});
		try {
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, "127.0.0.1", resolve);
			});
		} catch (err: any) {
			ctx.ui.notify(
				`${name}: receiver failed to listen on 127.0.0.1:${port}: ${err?.message || err}`,
				"error",
			);
			console.error(`${name}: receiver listen failed on :${port}`, err);
			return;
		}
		server.on("error", (err: any) => {
			console.error(`${name}: receiver error`, err);
		});
		ctx.ui.notify(`${name}: agent receiver listening on 127.0.0.1:${port}`, "info");
	});

	pi.on("session_shutdown", async () => {
		if (server) await new Promise<void>((r) => server.close(() => r()));
	});
}
