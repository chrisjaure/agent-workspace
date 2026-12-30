// Opt-in live MCP overlay for the concept-map extractor: connects to the
// declared MCP servers through the Pi SDK (createMcpExtension with an
// explicit loadConfig read from pi/mcp.json) and reports the tools each
// server actually exposes, with exposure metadata. timeoutMs bounds only
// the post-bind tool poll (session setup and bind run before the deadline
// starts; disposal is capped separately below); servers that never
// connect are reported as unconnected (the SDK surfaces dead-server
// failures only as absence). "Connected" means at least one live tool
// became visible: a server that connects but exposes zero tools is
// indistinguishable from a dead one here. This path loads the workspace's
// local extensions and runs their session-start handlers, spawns stdio
// servers, and may touch the network, so it runs only against trusted
// workspaces and is never part of the default declared-config build;
// consumers opt in explicitly and keep the declared baseline alongside.
// Declared inventory lives in inventory.ts; graph projection in extract.ts.
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	createCodemodeExtension,
	createMcpExtension,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import type { McpServerConfig } from "@earendil-works/pi-coding-agent";
import { withScrubbedEnv } from "./inventory.ts";

export interface LiveTool {
	// Declared server key from pi/mcp.json (before normalization).
	server: string;
	// Bare tool name as reported by the server.
	tool: string;
	// Pi tool name: mcp__<normalized server>__<tool>.
	piName: string;
	exposure: string;
	active: boolean;
}

export interface LiveReport {
	tools: Array<LiveTool>;
	connectedServers: Array<string>;
	unconnectedServers: Array<string>;
	error: string | undefined;
}

interface PiLike {
	getAllTools(): Array<{ name: string; exposure?: string }>;
}

const MCP_TOOL_RE = /^mcp__([a-z0-9_]+)__(.+)$/;

function normalizeServer(s: string): string {
	return s.replaceAll("-", "_");
}

function declaredServers(
	workspaceRoot: string,
): Array<{ name: string; config: Record<string, unknown> }> {
	try {
		const raw = JSON.parse(
			readFileSync(path.join(workspaceRoot, "pi/mcp.json"), "utf8"),
		) as { mcpServers?: Record<string, Record<string, unknown>> };
		return Object.entries(raw.mcpServers ?? {}).map(([name, config]) => ({
			name,
			config,
		}));
	} catch {
		return [];
	}
}

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

export async function loadLiveMcpTools(
	workspaceRoot: string,
	options?: { timeoutMs?: number },
): Promise<LiveReport> {
	const timeoutMs = options?.timeoutMs ?? 5000;
	const servers = declaredServers(workspaceRoot);
	const declared = servers.map((s) => s.name);
	if (servers.length === 0) {
		return {
			tools: [],
			connectedServers: [],
			unconnectedServers: [],
			error: undefined,
		};
	}
	const agentDir = path.join(workspaceRoot, "pi");
	const mcpSource = path.join(agentDir, "mcp.json");
	const normalizedSeen = new Map<string, string>();
	for (const name of declared) {
		const normalized = normalizeServer(name);
		const prior = normalizedSeen.get(normalized);
		if (prior !== undefined && prior !== name) {
			return {
				tools: [],
				connectedServers: [],
				unconnectedServers: declared,
				error: `MCP server names ${prior} and ${name} collide after normalization (${normalized})`,
			};
		}
		normalizedSeen.set(normalized, name);
	}
	let capturedPi: PiLike | undefined;
	const probe = (pi: PiLike): void => {
		capturedPi = pi;
	};
	// The runtime (not a bare session) owns teardown: its dispose emits
	// session_shutdown, which is what closes MCP server connections and
	// reaps their stdio processes. A bare session.dispose() leaves them
	// running and the host process cannot exit.
	let runtime: AgentSessionRuntime | undefined;
	try {
		// One scrubbed scope covers runtime creation, bind (which spawns
		// MCP stdio servers and fires session_start), and the poll, so
		// extension code never observes ambient agent env vars.
		const tools = await withScrubbedEnv(async (): Promise<Array<LiveTool>> => {
			runtime = await createAgentSessionRuntime(
				async ({ cwd, agentDir: svcAgentDir, sessionManager }) => {
					const services = await createAgentSessionServices({
						cwd,
						agentDir: svcAgentDir,
						settingsManager: SettingsManager.inMemory(),
						resourceLoaderOptions: {
							noSkills: true,
							noPromptTemplates: true,
							noThemes: true,
							noContextFiles: true,
							extensionFactories: [
								createCodemodeExtension({ mode: "on" }),
								createMcpExtension({
									loadConfig: () => ({
										servers: servers.map((s) => ({
											name: s.name,
											config: s.config as McpServerConfig,
											source: mcpSource,
											scope: "global",
										})),
										errors: [],
									}),
									logPath: path.join(
										tmpdir(),
										`concept-map-mcp-${process.pid}.log`,
									),
								}),
								probe,
							],
						},
						resourceLoaderReloadOptions: {
							resolveProjectTrust: async () => false,
						},
					});
					const created = await createAgentSessionFromServices({
						services,
						sessionManager,
					});
					return { ...created, services, diagnostics: [] };
				},
				{
					cwd: workspaceRoot,
					agentDir,
					sessionManager: SessionManager.inMemory(),
				},
			);
			const session = runtime.session;
			await session.bindExtensions({});
			if (!capturedPi) {
				throw new Error(
					"live MCP probe extension never ran (extensions did not initialize)",
				);
			}
			const byNormalized = new Map(
				declared.map((name) => [normalizeServer(name), name]),
			);
			const deadline = Date.now() + timeoutMs;
			let polled: Array<LiveTool> = [];
			for (;;) {
				const active = new Set(session.getActiveToolNames());
				polled = capturedPi
					.getAllTools()
					.map((t) => {
						const m = MCP_TOOL_RE.exec(t.name);
						if (!m) return undefined;
						const server = byNormalized.get(m[1]);
						if (server === undefined) return undefined;
						return {
							server,
							tool: m[2],
							piName: t.name,
							exposure: t.exposure ?? "unknown",
							active: active.has(t.name),
						};
					})
					.filter((t): t is LiveTool => t !== undefined)
					.sort((x, y) =>
						x.piName < y.piName ? -1 : x.piName > y.piName ? 1 : 0,
					);
				const connected = new Set(polled.map((t) => t.server));
				if (connected.size >= declared.length || Date.now() >= deadline) {
					break;
				}
				await sleep(100);
			}
			return polled;
		});
		const connectedServers = declared.filter((name) =>
			tools.some((t) => t.server === name),
		);
		return {
			tools,
			connectedServers,
			unconnectedServers: declared.filter(
				(name) => !connectedServers.includes(name),
			),
			error: undefined,
		};
	} catch (err) {
		return {
			tools: [],
			connectedServers: [],
			unconnectedServers: declared,
			error: err instanceof Error ? err.message : String(err),
		};
	} finally {
		if (runtime) {
			// Shutdown closes MCP connections and cancels pending connects;
			// bound the wait so a stuck child cannot hang the caller.
			await Promise.race([
				runtime.dispose().catch(() => undefined),
				sleep(5_000),
			]);
		}
	}
}
