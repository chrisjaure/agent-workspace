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

async function ensure(name: string, contextId?: string): Promise<any> {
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
	let info: any;
	try {
		info = JSON.parse(lines[lines.length - 1] ?? "null");
	} catch {
		throw new Error(`launcher returned unparseable output for agent '${name}': ${stdout.slice(0, 200)}`);
	}
	// Validate before trusting: a stale or foreign process answering the
	// launcher's port scan must never silently become this delegation's
	// endpoint.
	if (!info || typeof info.endpoint !== "string" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(info.endpoint)) {
		throw new Error(`launcher returned invalid endpoint for agent '${name}': ${JSON.stringify(info)?.slice(0, 200)}`);
	}
	if (info.name !== name) {
		throw new Error(`launcher returned agent '${info.name}' for requested '${name}' (endpoint identity mismatch)`);
	}
	if (info.mode !== "persistent" && info.mode !== "ephemeral") {
		throw new Error(`launcher returned invalid mode for agent '${name}': ${JSON.stringify(info?.mode)}`);
	}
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
				res.on("data", (c) => (raw += c));
				res.on("end", () => {
					try {
						const parsed = JSON.parse(raw);
						if (res.statusCode !== 200) {
							reject(
								new Error(
									`agent '${endpoint}' returned HTTP ${res.statusCode}: ${parsed?.error?.message ?? raw.slice(0, 200)}`,
								),
							);
							return;
						}
						if (parsed?.error) {
							reject(new Error(parsed.error.message ?? JSON.stringify(parsed.error)));
							return;
						}
						if (parsed?.id !== requestId) {
							reject(
								new Error(
									`response id mismatch: sent '${requestId}', got '${parsed?.id}' (reply may belong to another job)`,
								),
							);
							return;
						}
						if (parsed?.jsonrpc !== "2.0") {
							reject(new Error(`malformed response (jsonrpc field missing or not 2.0): ${raw.slice(0, 200)}`));
							return;
						}
						const message = parsed?.result?.message;
						if (message?.role && message.role !== "ROLE_AGENT") {
							reject(new Error(`malformed response (unexpected message role '${message.role}')`));
							return;
						}
						if (parsed?.result?.contextId !== contextId) {
							reject(
								new Error(
									`contextId mismatch: sent '${contextId}', got '${parsed?.result?.contextId}'`,
								),
							);
							return;
						}
						const parts = message?.parts;
						if (!Array.isArray(parts)) {
							reject(new Error(`malformed response (no result.message.parts): ${raw.slice(0, 200)}`));
							return;
						}
						const reply = parts.map((p: any) => p.text ?? "").filter(Boolean).join("\n");
						if (!reply) {
							reject(new Error("agent returned an empty reply"));
							return;
						}
						resolve({ reply, contextId: parsed.result.contextId });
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

export default function (pi: any) {
	if (process.env.AGENT_DEPTH === "1") return;
	const catalog = listAgents();

	pi.registerTool({
		name: "ensure_agent",
		label: "Ensure Agent",
		description: `Ensure a named agent is running in a visible stacked pane (spawning it via the launcher if needed) and return its endpoint, mode, and context. For ephemeral agents, pass contextId from a previous delegate_agent reply to resume that instance; omit it to start a new one.\nAvailable agents:\n${catalog}`,
		parameters: {
			type: "object",
			properties: {
				name: { type: "string", description: "Agent name" },
				contextId: {
					type: "string",
					description:
						"Optional contextId for ephemeral agents: resume that instance instead of starting a new one",
				},
			},
			required: ["name"],
		},
		async execute(_id: any, params: any) {
			const info = await ensure(
				String(params.name),
				params.contextId ? String(params.contextId) : undefined,
			);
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
		parameters: {
			type: "object",
			properties: {
				name: { type: "string", description: "Agent name" },
				task: { type: "string", description: "Task text for the agent" },
				contextId: {
					type: "string",
					description:
						"Optional contextId from a previous delegate_agent reply to continue that conversation",
				},
			},
			required: ["name", "task"],
		},
		async execute(_id: any, params: any) {
			const contextId = params.contextId
				? String(params.contextId)
				: `ctx-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
			const info = await ensure(String(params.name), contextId);
			const { reply, contextId: serverContextId } = await sendMessage(
				info.endpoint,
				String(params.task),
				contextId,
				info.token,
			);
			const out = { reply, contextId: serverContextId, endpoint: info.endpoint, mode: info.mode };
			return { content: [{ type: "text", text: JSON.stringify(out) }], details: out };
		},
	});
}
