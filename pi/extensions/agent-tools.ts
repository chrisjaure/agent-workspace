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
	const { stdout } = await execFileAsync(benchPath(), args, {
		timeout: 120_000,
		cwd: process.cwd(),
		env: process.env,
		signal,
	});
	const lines = stdout.trim().split("\n").filter(Boolean);
	let parsed: unknown;
	try {
		parsed = JSON.parse(lines[lines.length - 1] ?? "null");
	} catch {
		throw new Error(`launcher returned unparseable output for agent '${name}': ${stdout.slice(0, 200)}`);
	}
	// Validate before trusting: a stale or foreign process answering the
	// launcher's port scan must never silently become this delegation's
	// endpoint. Rebuild a typed object from validated fields only.
	const infoRec = asRecord(parsed);
	const endpoint = asString(infoRec?.endpoint);
	if (!endpoint || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) {
		throw new Error(`launcher returned invalid endpoint for agent '${name}': ${JSON.stringify(parsed)?.slice(0, 200)}`);
	}
	if (infoRec?.name !== name) {
		throw new Error(`launcher returned agent '${String(infoRec?.name)}' for requested '${name}' (endpoint identity mismatch)`);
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
	if (signal?.aborted) return Promise.reject(abortError());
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
		let req: ReturnType<typeof request>;
		const onAbort = () => req.destroy(abortError());
		const cleanup = () => signal?.removeEventListener("abort", onAbort);
		// Single settlement path: destroying the request after response
		// headers arrive surfaces errors on the response stream, not the
		// request, so every failure route funnels here and the abort
		// listener is always removed exactly once.
		let settled = false;
		const fail = (err: unknown) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err instanceof Error ? err : new Error(String(err)));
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
				timeout: 260_000,
			},
			(res) => {
				let raw = "";
				res.on("data", (c: Buffer) => (raw += c.toString("utf8")));
				res.on("error", fail);
				res.on("aborted", () => fail(abortError()));
				res.on("close", () => {
					if (!settled) fail(new Error("delegate response closed before completion"));
				});
				res.on("end", () => {
					try {
						const parsed: unknown = JSON.parse(raw);
						const rec = asRecord(parsed);
						const errorRec = asRecord(rec?.error);
						const errorMessage = asString(errorRec?.message);
						if (res.statusCode !== 200) {
							fail(new Error(`agent '${endpoint}' returned HTTP ${res.statusCode}: ${errorMessage ?? raw.slice(0, 200)}`));
							return;
						}
						if (rec?.error) {
							fail(new Error(errorMessage ?? JSON.stringify(rec.error)));
							return;
						}
						if (rec?.id !== requestId) {
							fail(new Error(`response id mismatch: sent '${requestId}', got '${String(rec?.id)}' (reply may belong to another job)`));
							return;
						}
						if (rec?.jsonrpc !== "2.0") {
							fail(new Error(`malformed response (jsonrpc field missing or not 2.0): ${raw.slice(0, 200)}`));
							return;
						}
						const resultRec = asRecord(rec?.result);
						const message = asRecord(resultRec?.message);
						const role = asString(message?.role);
						if (role && role !== "ROLE_AGENT") {
							fail(new Error(`malformed response (unexpected message role '${role}')`));
							return;
						}
						const serverContextId = asString(resultRec?.contextId);
						if (serverContextId !== contextId) {
							fail(new Error(`contextId mismatch: sent '${contextId}', got '${String(serverContextId)}'`));
							return;
						}
						const parts = message?.parts;
						if (!Array.isArray(parts)) {
							fail(new Error(`malformed response (no result.message.parts): ${raw.slice(0, 200)}`));
							return;
						}
						const reply = parts.map((p: unknown) => asString(asRecord(p)?.text) ?? "").filter(Boolean).join("\n");
						if (!reply) {
							fail(new Error("agent returned an empty reply"));
							return;
						}
						succeed({ reply, contextId: serverContextId });
					} catch {
						fail(new Error(`bad response: ${raw.slice(0, 200)}`));
					}
				});
			},
		);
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
		description: `Delegate a task to a named agent: ensures it is running, sends the task, and returns the reply plus a contextId for follow-ups. Preferred one-step API for workspace agents. Each new contextId is an isolated instance (parallel-safe); pass a previous contextId to continue that conversation.\nAvailable agents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.String({ description: "Agent name" }),
			task: Type.String({ description: "Task text for the agent" }),
			contextId: Type.Optional(
				Type.String({
					description:
						"Optional contextId from a previous delegate_agent reply to continue that conversation",
				}),
			),
		}),
		async execute(_id, params, signal) {
			const contextId = params.contextId ?? `ctx-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
			const info = await ensure(params.name, contextId, signal);
			const { reply, contextId: serverContextId } = await sendMessage(
				info.endpoint,
				params.task,
				contextId,
				info.token,
				signal,
			);
			const out = { reply, contextId: serverContextId, endpoint: info.endpoint };
			return { content: [{ type: "text", text: JSON.stringify(out) }], details: out };
		},
	});
}
