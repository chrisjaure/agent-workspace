// Agent receiver: serves A2A-shaped HTTP tasks (JSON-RPC SendMessage) by
// injecting them into this host TUI session, so the task, tool calls, and
// reply are all visible in the agent's own pane. Inbound jobs are serialized
// (promise chain, one active settle-waiter) because a single host session can
// only run one turn at a time and replies must correlate per job.
//
// This extension auto-loads in every session but stays inert unless the
// launcher set AGENT_A2A_PORT (owning allocation; caller environment from a
// calling agent is never trusted for the port).
import { utimesSync } from "node:fs";
import { createServer } from "node:http";

export default function (pi: any) {
	const port = Number(process.env.AGENT_A2A_PORT || 0);
	if (!port) return;
	const name = process.env.AGENT_NAME || "agent";
	const description = process.env.AGENT_DESCRIPTION || "";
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
	let settledResolve: (() => void) | null = null;
	let chain: Promise<void> = Promise.resolve();

	pi.on("agent_settled", () => {
		const r = settledResolve;
		settledResolve = null;
		r?.();
	});

	function lastAssistantText(ctx: any): string {
		const entries = ctx.sessionManager.getBranch();
		for (let i = entries.length - 1; i >= 0; i--) {
			const e = entries[i];
			if (e?.type !== "message" || e.message?.role !== "assistant") continue;
			const content = e.message.content;
			const text = Array.isArray(content)
				? content.map((c: any) => (typeof c === "string" ? c : c?.text ?? "")).join("\n")
				: String(content ?? "");
			if (text.trim()) return text;
		}
		return "";
	}

	function extractText(body: any): string {
		const parts = body?.params?.message?.parts ?? [];
		return parts.map((p: any) => p.text ?? "").filter(Boolean).join("\n");
	}

	pi.on("session_start", async (_event: any, ctx: any) => {
		ctxRef = ctx;
		server = createServer(async (req: any, res: any) => {
			const send = (code: number, obj: any) => {
				res.writeHead(code, { "Content-Type": "application/json" });
				res.end(JSON.stringify(obj));
			};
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
				if (req.method !== "POST") return send(405, { error: "method not allowed" });
				let raw = "";
				for await (const chunk of req) raw += chunk;
				const body = JSON.parse(raw || "{}");
				const text = extractText(body);
				if (!text) {
					return send(400, {
						jsonrpc: "2.0",
						id: body.id ?? null,
						error: { code: -32602, message: "no text parts" },
					});
				}
				ctx.ui.notify(`${name}: task received via HTTP :${port}`, "info");
				const run = async (): Promise<string> => {
					touchLastSeen();
					const heartbeat = setInterval(touchLastSeen, 30_000);
					try {
						const settled = new Promise<void>((r) => {
							settledResolve = r;
						});
						pi.sendUserMessage(text, { deliverAs: "followUp" });
						await Promise.race([
							settled,
							new Promise((_, rej) =>
								setTimeout(() => rej(new Error("timeout waiting for settled")), 240_000),
							),
						]);
						return lastAssistantText(ctxRef);
					} finally {
						clearInterval(heartbeat);
						touchLastSeen();
					}
				};
				const queued = chain.then(run, run);
				chain = queued.then(
					() => undefined,
					() => undefined,
				);
				const reply = await queued;
				return send(200, {
					jsonrpc: "2.0",
					id: body.id ?? null,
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
				return send(500, {
					jsonrpc: "2.0",
					id: null,
					error: { code: -32603, message: String(err?.message || err) },
				});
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
