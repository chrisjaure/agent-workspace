// Agent tools for root (depth-0) agents: ensure_agent and delegate_agent.
// Both go through the workspace launcher (`bench launch --json --no-focus`),
// the same code path a human runs in a terminal. delegate_agent is the
// preferred one-step API: it ensures the target is running, delivers the task
// over A2A HTTP, and returns the reply plus a context handle. There is
// deliberately no mode parameter: lifecycle mode comes from the agent
// definition; only humans may override it via the bench CLI.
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
	mode: "persistent" | "ephemeral";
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

async function ensure(name: string, contextId?: string): Promise<LaunchInfo> {
	const args = ["launch", name, "--json", "--no-focus"];
	// The context identifies the ephemeral instance to ensure/resume;
	// persistent definitions ignore it (singleton keyed by name).
	if (contextId) args.push("--context", contextId);
	const { stdout } = await execFileAsync(benchPath(), args, {
		timeout: 120_000,
		cwd: process.cwd(),
		env: process.env,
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
	const mode = asString(infoRec?.mode);
	if (mode !== "persistent" && mode !== "ephemeral") {
		throw new Error(`launcher returned invalid mode for agent '${name}': ${JSON.stringify(infoRec?.mode)}`);
	}
	const info: LaunchInfo = { name, endpoint, mode };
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
): Promise<{ reply: string; contextId: string }> {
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
		const req = request(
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
				res.on("end", () => {
					try {
						const parsed: unknown = JSON.parse(raw);
						const rec = asRecord(parsed);
						const errorRec = asRecord(rec?.error);
						const errorMessage = asString(errorRec?.message);
						if (res.statusCode !== 200) {
							reject(new Error(`agent '${endpoint}' returned HTTP ${res.statusCode}: ${errorMessage ?? raw.slice(0, 200)}`));
							return;
						}
						if (rec?.error) {
							reject(new Error(errorMessage ?? JSON.stringify(rec.error)));
							return;
						}
						if (rec?.id !== requestId) {
							reject(new Error(`response id mismatch: sent '${requestId}', got '${String(rec?.id)}' (reply may belong to another job)`));
							return;
						}
						if (rec?.jsonrpc !== "2.0") {
							reject(new Error(`malformed response (jsonrpc field missing or not 2.0): ${raw.slice(0, 200)}`));
							return;
						}
						const resultRec = asRecord(rec?.result);
						const message = asRecord(resultRec?.message);
						const role = asString(message?.role);
						if (role && role !== "ROLE_AGENT") {
							reject(new Error(`malformed response (unexpected message role '${role}')`));
							return;
						}
						const serverContextId = asString(resultRec?.contextId);
						if (serverContextId !== contextId) {
							reject(new Error(`contextId mismatch: sent '${contextId}', got '${String(serverContextId)}'`));
							return;
						}
						const parts = message?.parts;
						if (!Array.isArray(parts)) {
							reject(new Error(`malformed response (no result.message.parts): ${raw.slice(0, 200)}`));
							return;
						}
						const reply = parts.map((p: unknown) => asString(asRecord(p)?.text) ?? "").filter(Boolean).join("\n");
						if (!reply) {
							reject(new Error("agent returned an empty reply"));
							return;
						}
						resolve({ reply, contextId: serverContextId });
					} catch {
						reject(new Error(`bad response: ${raw.slice(0, 200)}`));
					}
				});
			},
		);
		req.on("timeout", () => req.destroy(new Error("delegate request timed out")));
		req.on("error", reject);
		req.end(body);
	});
}

export default function (pi: ExtensionAPI) {
	if (process.env.AGENT_DEPTH === "1") return;
	const catalog = listAgents();

	pi.registerTool({
		name: "ensure_agent",
		label: "Ensure Agent",
		description: `Ensure a named agent is running in a visible stacked pane (spawning it via the launcher if needed) and return its endpoint, mode, and context. For ephemeral agents, pass contextId from a previous delegate_agent reply to resume that instance; omit it to start a new one.\nAvailable agents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.String({ description: "Agent name" }),
			contextId: Type.Optional(
				Type.String({
					description:
						"Optional contextId for ephemeral agents: resume that instance instead of starting a new one",
				}),
			),
		}),
		async execute(_id, params) {
			const info = await ensure(params.name, params.contextId);
			// The instance token is a credential for the calling process,
			// not model-visible output: never put it in tool result text
			// or details (both land in the transcript).
			const publicInfo = { ...info };
			delete publicInfo.token;
			return { content: [{ type: "text", text: JSON.stringify(publicInfo) }], details: publicInfo };
		},
	});

	pi.registerTool({
		name: "delegate_agent",
		label: "Delegate Agent",
		description: `Delegate a task to a named agent: ensures it is running, sends the task, and returns the reply plus a contextId for follow-ups. Preferred one-step API for workspace agents. For ephemeral-mode agents each new contextId is an isolated instance (parallel-safe); pass a previous contextId to continue that conversation.\nAvailable agents:\n${catalog}`,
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
		async execute(_id, params) {
			const contextId = params.contextId ?? `ctx-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
			const info = await ensure(params.name, contextId);
			const { reply, contextId: serverContextId } = await sendMessage(
				info.endpoint,
				params.task,
				contextId,
				info.token,
			);
			const out = { reply, contextId: serverContextId, endpoint: info.endpoint, mode: info.mode };
			return { content: [{ type: "text", text: JSON.stringify(out) }], details: out };
		},
	});
}
