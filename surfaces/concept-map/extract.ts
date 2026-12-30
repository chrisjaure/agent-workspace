// Extracts workspace launcher config graph via pi/extensions/subagents/definition.ts (compileDefinition is launcher truth).
import {
	existsSync,
	readFileSync,
	readdirSync,
	statSync,
	writeFileSync,
	mkdirSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
	AgentDefinitionSummary,
	CompiledDefinition,
	ParsedDefinition,
} from "../../pi/extensions/subagents/definition.ts";
import type {
	ConceptGraph,
	GraphEdge,
	GraphNode,
	LaunchMode,
} from "./schema.ts";
import { discoverActivations } from "./activations.ts";
import { loadInventory, loadScopedToolInventory } from "./inventory.ts";
import type { ExtensionInventory } from "./inventory.ts";
import { loadLiveMcpTools } from "./live.ts";
import { parseConceptGraph } from "./schema.ts";

interface PiSettings {
	enabledModels?: Array<string>;
	packages?: Array<string>;
	defaultModel?: string;
	defaultThinkingLevel?: unknown;
	defaultTools?: Array<string>;
}

interface McpConfig {
	mcpServers?: Record<
		string,
		{ url?: string; command?: string; disabled?: boolean }
	>;
}

interface ModelRef {
	provider?: string;
	id?: string;
}

interface BlackholeConfig {
	model?: ModelRef;
	observerModel?: ModelRef;
	reflectorModel?: ModelRef;
	dropperModel?: ModelRef;
	observerFallbackModels?: Array<ModelRef>;
	reflectorFallbackModels?: Array<ModelRef>;
	dropperFallbackModels?: Array<ModelRef>;
}

interface DefRecord {
	def: ParsedDefinition;
	summary: AgentDefinitionSummary;
	absPath: string;
	relPath: string;
	sub: CompiledDefinition;
	rootC: CompiledDefinition;
	privateSkills: Array<string>;
	explicitSkillPaths: Array<string>;
	privateTools: Array<string>;
	privateToolPaths: Array<string>;
	noSkills: boolean;
	noMcp: boolean;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE_ROOT = path.resolve(HERE, "../..");
const DEF_MODULE = path.join(
	WORKSPACE_ROOT,
	"pi/extensions/subagents/definition.ts",
);
const { listAgentDefinitions, parseDefinition, compileDefinition } =
	(await import(
		DEF_MODULE
	)) as typeof import("../../pi/extensions/subagents/definition.ts");

const MCP_PREFIX_RE = /^mcp__([a-z0-9_]+)__(.+)$/;

function normalizeServer(s: string): string {
	return s.replaceAll("-", "_");
}

// Exposed tool names from a server's URL tools= param; servers without a
// parseable URL (for example stdio servers) expose no derived tools.
function mcpExposedToolNames(
	serverConfig: { url?: string } | undefined,
): Array<string> {
	try {
		const url = new URL(serverConfig?.url || "");
		return [
			...new Set(
				(url.searchParams.get("tools") || "")
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean),
			),
		];
	} catch {
		return [];
	}
}

function readJson<T>(p: string): T {
	return JSON.parse(readFileSync(p, "utf8")) as T;
}

function rel(root: string, abs: string): string {
	return path.relative(root, abs).split(path.sep).join("/");
}

function shortModelName(modelId: string): string {
	const idx = modelId.lastIndexOf("/");
	return idx === -1 ? modelId : modelId.slice(idx + 1);
}

interface GraphSink {
	nodes: Array<GraphNode>;
	pushNode: (n: GraphNode) => void;
	pushEdge: (e: GraphEdge) => void;
}

async function appendExtensionInventory(
	sink: GraphSink,
	workspaceRoot: string,
	inventory: ExtensionInventory,
): Promise<void> {
	const { nodes, pushNode, pushEdge } = sink;
	const knownToolIds = new Set(
		nodes.filter((n) => n.type === "tool").map((n) => n.id),
	);
	const knownCommandIds = new Set<string>();
	const allToolIds = new Set<string>([
		...knownToolIds,
		...inventory.extensions.flatMap((e) =>
			e.tools.map((t) => `tool:${t.name}`),
		),
	]);
	const allCommandIds = new Set(
		inventory.extensions.flatMap((e) => e.commands.map((c) => `command:${c}`)),
	);
	const seenExtensionIds = new Set<string>();
	for (const ext of inventory.extensions) {
		const extId = `extension:${ext.name}`;
		if (seenExtensionIds.has(extId)) {
			throw new Error(
				`duplicate extension name "${ext.name}" (${ext.entryPath})`,
			);
		}
		seenExtensionIds.add(extId);
		const entryAbs = path.join(workspaceRoot, ext.entryPath);
		const scope = path.basename(entryAbs).startsWith("index.")
			? path.dirname(entryAbs)
			: entryAbs;
		const discovery = discoverActivations([scope]);
		if (discovery.diagnostics.length > 0) {
			throw new Error(
				`activation analysis failed for extension ${ext.name}:\n${discovery.diagnostics
					.map((d) => `  ${d}`)
					.join("\n")}`,
			);
		}
		const toolNames = ext.tools.map((t) => t.name);
		const provides = toolNames.length
			? `provides ${toolNames.join(", ")}${ext.commands.length ? ` + ${ext.commands.length} command${ext.commands.length > 1 ? "s" : ""}` : ""}`
			: ext.commands.length
				? `command /${ext.commands.join(", /")}`
				: "local extension";
		pushNode({
			id: extId,
			type: "extension",
			name: ext.name,
			label: ext.name,
			subtitle: provides,
			origin: "extension",
			filePath: ext.entryPath,
			badges: [],
			summary: {
				provides:
					[...toolNames, ...ext.commands.map((c) => "/" + c)].join(", ") ||
					"(none)",
			},
			detail: {
				entry: ext.entryPath,
				tools: toolNames,
				commands: ext.commands,
			},
		});
		pushEdge({
			source: "root:agent",
			target: extId,
			kind: "loads-extension",
			explicit: true,
			modes: ["subagent", "root"],
			label: "pi/extensions",
		});
		for (const cmd of ext.commands) {
			const cmdId = `command:${cmd}`;
			if (!knownCommandIds.has(cmdId)) {
				knownCommandIds.add(cmdId);
				pushNode({
					id: cmdId,
					type: "command",
					name: cmd,
					label: `/${cmd}`,
					subtitle: `via ${ext.name} extension`,
					origin: "extension",
					filePath: ext.entryPath,
					badges: [],
					summary: {},
					detail: { providedBy: ext.name },
				});
			}
			pushEdge({
				source: extId,
				target: cmdId,
				kind: "provides-command",
				explicit: true,
				modes: ["root"],
				label: "registerCommand",
			});
		}
		for (const t of toolNames) {
			const toolId = `tool:${t}`;
			if (!knownToolIds.has(toolId)) {
				knownToolIds.add(toolId);
				pushNode({
					id: toolId,
					type: "tool",
					name: t,
					label: t,
					subtitle: `via ${ext.name} extension`,
					origin: "extension",
					filePath: ext.entryPath,
					badges: [],
					summary: {},
					detail: { providedBy: ext.name },
				});
			}
			pushEdge({
				source: extId,
				target: toolId,
				kind: "provides-tool",
				explicit: true,
				modes: ["subagent", "root"],
				label: "registerTool",
			});
		}
		const activated = new Set<string>();
		const projected = new Set<string>();
		for (const edge of discovery.edges) {
			const targetId = `tool:${edge.targetTool}`;
			if (!allToolIds.has(targetId)) {
				throw new Error(
					`activation in ${ext.name} targets unregistered tool ${edge.targetTool} (${edge.file}:${edge.line})`,
				);
			}
			let sourceId: string;
			let modes: Array<LaunchMode>;
			if (edge.source.startsWith("command:")) {
				if (!allCommandIds.has(edge.source)) {
					throw new Error(
						`activation in ${ext.name} has unregistered command source ${edge.source} (${edge.file}:${edge.line})`,
					);
				}
				sourceId = edge.source;
				modes = ["root"];
			} else if (edge.source.startsWith("tool:")) {
				if (!allToolIds.has(edge.source)) {
					throw new Error(
						`activation in ${ext.name} has unregistered tool source ${edge.source} (${edge.file}:${edge.line})`,
					);
				}
				sourceId = edge.source;
				modes = ["subagent", "root"];
			} else if (
				edge.source.startsWith("event:") ||
				edge.source.startsWith("passed-as:")
			) {
				sourceId = extId;
				modes = ["subagent", "root"];
			} else {
				throw new Error(
					`activation in ${ext.name} has unexpected source label ${edge.source} (${edge.file}:${edge.line})`,
				);
			}
			if (edge.direction === "unknown") {
				throw new Error(
					`activation in ${ext.name} has unknown direction (${edge.file}:${edge.line})`,
				);
			}
			const verb = edge.direction === "activate" ? "activates" : "deactivates";
			const kind =
				edge.direction === "activate" ? "activates-tool" : "deactivates-tool";
			const label =
				sourceId === extId
					? `${edge.source} ${verb} ${edge.targetTool} via ${edge.via}`
					: `${verb} ${edge.targetTool} via ${edge.via}`;
			const key = [sourceId, targetId, kind, label].join("\u0000");
			if (!projected.has(key)) {
				projected.add(key);
				pushEdge({
					source: sourceId,
					target: targetId,
					kind,
					explicit: true,
					modes,
					label,
				});
			}
			if (edge.direction === "activate") {
				activated.add(edge.targetTool);
			}
		}
		for (const t of ext.tools) {
			if (!t.defaultActive && !activated.has(t.name)) {
				throw new Error(
					`conditional tool ${t.name} of extension ${ext.name} has no activation edge`,
				);
			}
		}
	}
}

async function applyLiveMcpOverlay(
	sink: GraphSink,
	args: {
		workspaceRoot: string;
		mcpServers: Array<string>;
		mcpToolOwner: Map<string, string>;
		timeoutMs: number | undefined;
	},
): Promise<void> {
	const { nodes, pushNode, pushEdge } = sink;
	const { workspaceRoot, mcpServers, mcpToolOwner } = args;
	const report = await loadLiveMcpTools(workspaceRoot, {
		timeoutMs: args.timeoutMs,
	});
	if (report.error !== undefined) {
		throw new Error(`live MCP overlay failed: ${report.error}`);
	}
	for (const server of mcpServers) {
		const node = nodes.find((n) => n.id === `mcp:${server}`);
		if (node && node.type === "mcp") {
			node.detail.liveStatus = report.connectedServers.includes(server)
				? "connected"
				: "unconnected";
			node.detail.liveToolNames = report.tools
				.filter((t) => t.server === server)
				.map((t) => t.tool);
			node.badges.push(`live: ${node.detail.liveStatus}`);
		}
	}
	for (const tool of report.tools) {
		const toolId = `tool:${tool.piName}`;
		const priorServer = mcpToolOwner.get(tool.piName);
		if (priorServer && priorServer !== tool.server) {
			throw new Error(
				`duplicate MCP tool ${tool.piName} exposed by both ${priorServer} and ${tool.server}`,
			);
		}
		mcpToolOwner.set(tool.piName, tool.server);
		const existing = nodes.find((n) => n.id === toolId);
		if (
			existing &&
			existing.type === "tool" &&
			"mcpServer" in existing.detail
		) {
			existing.detail.liveVerified = true;
			existing.detail.exposure = tool.exposure;
			existing.detail.active = tool.active;
			if (!existing.badges.includes("live")) existing.badges.push("live");
		} else if (existing) {
			throw new Error(
				`live MCP tool ${tool.piName} collides with a non-MCP tool node`,
			);
		} else {
			pushNode({
				id: toolId,
				type: "tool",
				name: tool.piName,
				label: tool.tool,
				subtitle: `via ${tool.server} (MCP, live)`,
				origin: "mcp",
				filePath: "pi/mcp.json",
				badges: ["MCP", "live"],
				summary: {},
				detail: {
					mcpServer: tool.server,
					piToolName: tool.piName,
					declaredByDefinitions: [],
					liveVerified: true,
					exposure: tool.exposure,
					active: tool.active,
				},
			});
			pushEdge({
				source: `mcp:${tool.server}`,
				target: toolId,
				kind: "mcp-exposes-tool",
				explicit: true,
				modes: ["subagent", "root"],
				label: "live MCP",
			});
		}
	}
}

// Rejects rather than emitting a partial graph when extension
// inventory, activation analysis, or the opt-in live overlay fails.
export async function buildGraph(
	workspaceRoot: string = WORKSPACE_ROOT,
	options?: { live?: boolean; liveTimeoutMs?: number },
): Promise<ConceptGraph> {
	const settings = readJson<PiSettings>(
		path.join(workspaceRoot, "pi/settings.json"),
	);
	const mcpConfig = readJson<McpConfig>(
		path.join(workspaceRoot, "pi/mcp.json"),
	);
	const mcpServers = Object.keys(mcpConfig.mcpServers ?? {}).sort();
	// The root session loads every non-disabled server in pi/mcp.json;
	// subagent scoping (compileDefinition) narrows per definition instead.
	const enabledMcpServers = mcpServers.filter(
		(s) => mcpConfig.mcpServers?.[s]?.disabled !== true,
	);
	const enabledModels = Array.isArray(settings.enabledModels)
		? settings.enabledModels
		: [];
	const packages = Array.isArray(settings.packages) ? settings.packages : [];

	// Workspace skills and extensions come from one SDK inventory load:
	// pi's loader is the truth for both, so a skill pi rejects (invalid
	// frontmatter) fails here instead of being charted from a directory walk.
	const inventory = await loadInventory(workspaceRoot);
	if (inventory.errors.length > 0) {
		throw new Error(
			`resource inventory failed:\n${inventory.errors
				.map((e) => `  ${e.path}: ${e.error}`)
				.join("\n")}`,
		);
	}
	const workspaceSkills = inventory.skills.map((s) => ({
		dirName: s.dirName,
		name: s.name,
		description: s.description,
		absDir: s.absDir,
		relDir: rel(workspaceRoot, s.absDir),
		disableModelInvocation: s.disableModelInvocation,
	}));
	// Discovery inheritance (and every "inherits N" claim) reaches only
	// model-invocable skills; explicitly named or private skills keep
	// their --skill edges regardless.
	const invocableSkills = workspaceSkills.filter(
		(s) => !s.disableModelInvocation,
	);

	// Agent definitions
	const summaries = listAgentDefinitions(workspaceRoot);
	const defRecords: Array<DefRecord> = [];
	for (const s of summaries) {
		const absPath = path.isAbsolute(s.definitionPath)
			? s.definitionPath
			: path.join(workspaceRoot, s.definitionPath);
		const text = readFileSync(absPath, "utf8");
		const def = parseDefinition(text);
		const sub = compileDefinition({
			agentName: def.name,
			text,
			workspaceRoot,
			mode: "subagent",
			sessionId: "ctx-graph-poc-extract",
		});
		const rootC = compileDefinition({
			agentName: def.name,
			text,
			workspaceRoot,
			mode: "root",
		});
		const privateSkills = sub.skillPaths
			.filter((p) =>
				rel(workspaceRoot, p).startsWith(`agents/${def.name}/skills/`),
			)
			.map((p) => path.basename(p));
		const explicitSkillPaths = def.skillsPresent
			? def.skills.map((sk) =>
					path.join(
						workspaceRoot,
						sk.includes("/") ? sk : path.join("pi/skills", sk),
					),
				)
			: [];
		const privateToolPaths = sub.argv
			.map((a, i) => (a === "-e" ? sub.argv[i + 1] : null))
			.filter((x): x is string => Boolean(x));
		// Stem names until the scoped-tool loader pass below replaces them
		// with the names the files actually register.
		const privateTools = privateToolPaths
			.map((p) => path.basename(p, ".ts"))
			.sort();

		defRecords.push({
			def,
			summary: s,
			absPath,
			relPath: rel(workspaceRoot, absPath),
			sub,
			rootC,
			privateSkills,
			explicitSkillPaths,
			privateTools,
			privateToolPaths,
			noSkills: sub.argv.includes("--no-skills"),
			noMcp: sub.argv.includes("--no-mcp"),
		});
	}

	// Scoped-tool names come from pi's loader, not filename stems: a file
	// that registers a differently-named (or no) tool charts as loaded.
	// One load per agent, mirroring the per-agent pi processes that launch
	// with these -e paths (same-named tools across agents would conflict
	// in a single loader but never coexist in one process). compileDefinition
	// emits -e only for agents/<name>/tools/*.ts today; every -e argv entry
	// is treated as a scoped-tool file. Names are pre-session-filtering:
	// --tools/--exclude-tools apply later in the pi session, not the loader.
	const scopedPathsByTool = new Map<string, Set<string>>();
	for (const r of defRecords) {
		if (r.privateToolPaths.length === 0) continue;
		const scopedInventory = await loadScopedToolInventory(
			workspaceRoot,
			r.privateToolPaths,
		);
		if (scopedInventory.errors.length > 0) {
			throw new Error(
				`scoped tool inventory failed for agent ${r.def.name}:\n${scopedInventory.errors
					.map((e) => `  ${e.path}: ${e.error}`)
					.join("\n")}`,
			);
		}
		for (const ext of scopedInventory.extensions) {
			for (const t of ext.tools) {
				const set = scopedPathsByTool.get(t.name) ?? new Set<string>();
				set.add(ext.entryPath);
				scopedPathsByTool.set(t.name, set);
			}
		}
		r.privateTools = scopedInventory.extensions
			.flatMap((e) => e.tools.map((t) => t.name))
			.sort();
	}

	const modelIds = new Set(enabledModels);
	for (const r of defRecords) modelIds.add(r.def.model);

	// pi-blackhole worker models: Observer/Reflector/Dropper (plus fallbacks and
	// the generic model key) run on their own models, not the session model.
	const blackholeRoles = new Map<string, Set<string>>();
	const addBhRole = (modelId: string, role: string) => {
		if (!blackholeRoles.has(modelId)) blackholeRoles.set(modelId, new Set());
		blackholeRoles.get(modelId)!.add(role);
		modelIds.add(modelId);
	};
	try {
		const bh = JSON.parse(
			readFileSync(
				path.join(
					workspaceRoot,
					"pi",
					"pi-blackhole",
					"pi-blackhole-config.json",
				),
				"utf8",
			),
		);
		for (const [key, role] of [
			["model", "worker"],
			["observerModel", "observer"],
			["reflectorModel", "reflector"],
			["dropperModel", "dropper"],
		]) {
			const m = bh[key];
			if (m && m.provider && m.id) addBhRole(`${m.provider}/${m.id}`, role);
		}
		for (const [key, role] of [
			["observerFallbackModels", "observer fallback"],
			["reflectorFallbackModels", "reflector fallback"],
			["dropperFallbackModels", "dropper fallback"],
		]) {
			for (const m of bh[key] || [])
				if (m && m.provider && m.id) addBhRole(`${m.provider}/${m.id}`, role);
		}
	} catch {
		/* blackhole config absent: no worker-model links */
	}

	function resolveModelId(rawModel: string): string {
		if (modelIds.has(rawModel)) return rawModel;
		const suffix = `/${rawModel}`;
		const matches = [...modelIds].filter((m) => m.endsWith(suffix));
		if (matches.length === 1) return matches[0];
		modelIds.add(rawModel);
		return rawModel;
	}

	const rootDefaultModelRaw = String(settings.defaultModel ?? "");
	const rootDefaultModelResolved = resolveModelId(rootDefaultModelRaw);
	modelIds.add(rootDefaultModelResolved);
	const sortedModelIds = [...modelIds].sort();

	const nodes: Array<GraphNode> = [];
	const edges: Array<GraphEdge> = [];

	function pushNode(n: GraphNode) {
		nodes.push(n);
	}
	function pushEdge(e: GraphEdge) {
		edges.push(e);
	}

	// Root agent node. Pi's default tool selection is read,bash,edit,write:
	// a defaultTools list of only +/- entries modifies that inherited selection,
	// plain names replace it, and an explicit [] disables all built-ins.
	const PI_DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
	const rootDefaultToolTokens = Array.isArray(settings.defaultTools)
		? settings.defaultTools
		: null;
	const resolvedDefaultTools = (() => {
		if (rootDefaultToolTokens === null) return [...PI_DEFAULT_TOOLS];
		if (rootDefaultToolTokens.length === 0) return [];
		const plain = rootDefaultToolTokens.filter(
			(t) => !t.startsWith("+") && !t.startsWith("-"),
		);
		const sel = plain.length ? [...plain] : [...PI_DEFAULT_TOOLS];
		for (const t of rootDefaultToolTokens) {
			if (t.startsWith("+") && !sel.includes(t.slice(1))) sel.push(t.slice(1));
			else if (t.startsWith("-")) {
				const i = sel.indexOf(t.slice(1));
				if (i >= 0) sel.splice(i, 1);
			}
		}
		return sel;
	})();
	const rootPlainTools = resolvedDefaultTools.filter(
		(t) => !t.includes("*") && !t.startsWith("mcp__"),
	);
	pushNode({
		id: "root:agent",
		type: "root",
		name: "root agent",
		label: "Root agent",
		subtitle: `${rootDefaultModelResolved} · workspace discovery`,
		origin: "config",
		filePath: rel(workspaceRoot, path.join(workspaceRoot, "pi/settings.json")),
		badges: [
			"pi/settings.json",
			`inherits ${invocableSkills.length} workspace skills`,
		],
		summary: {
			defaultModel:
				rootDefaultModelRaw === rootDefaultModelResolved
					? rootDefaultModelResolved
					: `${rootDefaultModelRaw} -> ${rootDefaultModelResolved}`,
			defaultThinkingLevel: String(settings.defaultThinkingLevel ?? ""),
			defaultTools: resolvedDefaultTools.join(", ") || "(none)",
			scopedModels: enabledModels.length,
			packages: packages.length,
			workspaceSkills: `${invocableSkills.length} (via discovery)`,
			mcpServers: `${enabledMcpServers.length} (via pi/mcp.json)`,
		},
		detail: {
			defaultModelRaw: rootDefaultModelRaw,
			defaultModelResolved: rootDefaultModelResolved,
			defaultModelMatchedBySuffix:
				rootDefaultModelRaw !== rootDefaultModelResolved,
			defaultThinkingLevel: settings.defaultThinkingLevel ?? null,
			defaultToolsRaw: rootDefaultToolTokens ?? [],
			defaultToolsResolved: resolvedDefaultTools,
			scopedModels: enabledModels,
			packageSpecs: packages,
			skillDiscovery: "workspace (pi/skills)",
		},
	});

	let blackholePackageId: string | null = null;
	for (const p of packages) {
		const clean = String(p).replace(/^npm:/, "");
		const lastAt = clean.lastIndexOf("@");
		const nameOnly = lastAt > 0 ? clean.slice(0, lastAt) : clean;
		const id = `package:${p}`;
		if (nameOnly === "pi-blackhole") blackholePackageId = id;
		pushNode({
			id,
			type: "package",
			name: nameOnly,
			label: nameOnly,
			subtitle: p,
			origin: "config",
			filePath: "pi/settings.json",
			badges: ["from settings"],
			summary: {
				spec: clean,
				version: lastAt > 0 ? clean.slice(lastAt + 1) : "",
			},
			detail: { spec: String(p), packageName: nameOnly },
		});
	}

	// Models
	for (const modelId of sortedModelIds) {
		const id = `model:${modelId}`;
		const usedBy = defRecords
			.filter((r) => resolveModelId(r.def.model) === modelId)
			.map((r) => r.def.name);
		const scoped = enabledModels.includes(modelId);
		const isRootDefault = modelId === rootDefaultModelResolved;
		const badges = [];
		if (isRootDefault) badges.push("root default");
		if (scoped) badges.push("scoped");
		else badges.push("not scoped");
		badges.push(
			usedBy.length ? `used by ${usedBy.length}` : "unused by definitions",
		);
		const bhRoles = [...(blackholeRoles.get(modelId) || [])];
		if (bhRoles.length) badges.push(`pi-blackhole ${bhRoles.join(", ")}`);
		pushNode({
			id,
			type: "model",
			name: shortModelName(modelId),
			label: shortModelName(modelId),
			subtitle: modelId,
			origin: "config",
			filePath: "pi/settings.json",
			badges,
			summary: {
				provider: modelId.includes("/")
					? modelId.slice(0, modelId.indexOf("/"))
					: "unqualified",
				scopedInSettings: scoped,
				usedByDefinitions: usedBy.length,
			},
			detail: {
				modelId,
				shortName: shortModelName(modelId),
				scopedInSettings: scoped,
				isRootDefault,
				referencedByDefinitions: usedBy,
				referencedCount: usedBy.length,
				blackholeRoles: bhRoles,
			},
		});
		if (modelId === rootDefaultModelResolved) {
			pushEdge({
				source: "root:agent",
				target: id,
				kind: "root-default-model",
				explicit: true,
				modes: ["root"],
				label: "defaultModel",
			});
		}
	}

	if (blackholePackageId) {
		for (const [modelId, roles] of blackholeRoles) {
			pushEdge({
				source: blackholePackageId,
				target: `model:${modelId}`,
				kind: "uses-model",
				explicit: true,
				modes: ["subagent", "root"],
				label: `pi-blackhole ${[...roles].join(", ")}`,
			});
		}
	}

	// Skills: workspace first, then private skills grouped right after with origin marker
	const skillNodesMeta: Array<{ id: string; node: GraphNode; absDir: string }> =
		[];
	for (const ws of workspaceSkills) {
		const id = `skill:${ws.dirName}`;
		const inheritedBy = ws.disableModelInvocation
			? []
			: defRecords.filter((r) => !r.def.skillsPresent).map((r) => r.def.name);
		const explicitBy = defRecords
			.filter(
				(r) =>
					r.def.skillsPresent &&
					r.explicitSkillPaths.some((p) => rel(workspaceRoot, p) === ws.relDir),
			)
			.map((r) => r.def.name);
		skillNodesMeta.push({
			id,
			node: {
				id,
				type: "skill",
				name: ws.name,
				label: ws.name,
				subtitle:
					ws.description.length > 110
						? ws.description.slice(0, 107) + "..."
						: ws.description,
				origin: "workspace",
				filePath: `${ws.relDir}/SKILL.md`,
				badges: ws.disableModelInvocation
					? ["not model-invocable"]
					: [`inherited by ${inheritedBy.length} of ${defRecords.length}`],
				summary: {
					origin: "workspace",
					inheritedBy: ws.disableModelInvocation
						? "n/a (not model-invocable)"
						: `${inheritedBy.length} of ${defRecords.length}`,
					explicitlyLoadedBy: explicitBy.length,
				},
				detail: {
					skillName: ws.name,
					description: ws.description,
					origin: "workspace",
					directory: ws.relDir,
					ownerDefinition: null,
					inheritedByDefinitions: inheritedBy,
					explicitlyLoadedBy: explicitBy,
					disableModelInvocation: ws.disableModelInvocation,
				},
			},
			absDir: ws.absDir,
		});
	}

	for (const r of defRecords) {
		for (const privName of r.privateSkills) {
			const privDir = path.join(
				workspaceRoot,
				"agents",
				r.def.name,
				"skills",
				privName,
			);
			const skillFile = path.join(privDir, "SKILL.md");
			let skillDisplayName = privName;
			let description = "";
			if (existsSync(skillFile)) {
				const parsed = parseDefinition(readFileSync(skillFile, "utf8"));
				skillDisplayName = parsed.name || privName;
				description = parsed.description || "";
			}
			const id = `skill:private:${r.def.name}/${privName}`;
			skillNodesMeta.push({
				id,
				node: {
					id,
					type: "skill",
					name: skillDisplayName,
					label: `${skillDisplayName} (private)`,
					subtitle: description
						? description.slice(0, 107)
						: `agents/${r.def.name}/skills/${privName}`,
					origin: "private",
					filePath: rel(workspaceRoot, skillFile),
					badges: ["private skill", `always loads for ${r.def.name}`],
					summary: {
						origin: "private",
						owner: r.def.name,
						inheritedBy: "n/a (private)",
					},
					detail: {
						skillName: skillDisplayName,
						description,
						origin: "private",
						directory: `agents/${r.def.name}/skills/${privName}`,
						ownerDefinition: r.def.name,
						inheritedByDefinitions: [],
						explicitlyLoadedBy: [],
					},
				},
				absDir: privDir,
			});
			pushEdge({
				source: `definition:${r.def.name}`,
				target: id,
				kind: "loads-skill-private",
				explicit: true,
				modes: ["subagent", "root"],
				label: "private --skill",
			});
		}
	}
	// Grouped in graph order: invocable workspace, private, non-invocable.
	const skillGroup = (n: GraphNode): number => {
		if (n.type !== "skill") return 0;
		if (n.detail.origin === "private") return 1;
		if ("disableModelInvocation" in n.detail && n.detail.disableModelInvocation)
			return 2;
		return 0;
	};
	const orderedSkillNodes = [...skillNodesMeta].sort(
		(a, b) => skillGroup(a.node) - skillGroup(b.node),
	);
	for (const s of orderedSkillNodes) pushNode(s.node);

	// Tool nodes (builtins, extension tool codemode, private scoped tools)
	const toolNames = new Set<string>();
	for (const r of defRecords) {
		for (const t of r.def.tools) {
			if (!t.startsWith("mcp__") && !t.includes("*")) toolNames.add(t);
		}
		for (const pt of r.privateTools) toolNames.add(pt);
	}
	for (const t of rootPlainTools) toolNames.add(t);
	for (const toolName of [...toolNames].sort()) {
		const isPrivate = defRecords.some((r) => r.privateTools.includes(toolName));
		const declaredBy = defRecords
			.filter((r) => r.def.tools.includes(toolName))
			.map((r) => r.def.name);
		const id = `tool:${toolName}`;
		const privatePaths = isPrivate
			? [...(scopedPathsByTool.get(toolName) ?? [])].sort()
			: [];
		const alsoKnownTool =
			isPrivate && (rootPlainTools.includes(toolName) || declaredBy.length > 0);
		pushNode({
			id,
			type: "tool",
			name: toolName,
			label: toolName,
			subtitle: isPrivate
				? `private scoped tool (${defRecords
						.filter((r) => r.privateTools.includes(toolName))
						.map((r) => r.def.name)
						.join(", ")})`
				: toolName === "codemode"
					? "codemode tool"
					: "tool name in subagent.tools / defaults",
			origin: isPrivate ? "private" : "builtin",
			filePath: privatePaths.length === 1 ? privatePaths[0]! : null,
			badges: isPrivate
				? [
						"private tool file (-e)",
						...(privatePaths.length > 1 ? privatePaths : []),
						...(alsoKnownTool ? ["also a builtin/known tool name"] : []),
					]
				: declaredBy.length
					? [`declared by ${declaredBy.length}`]
					: ["root default modifier"],
			summary: {
				declaredByCount: declaredBy.length,
				origin: isPrivate ? "private scoped" : "builtin/known",
			},
			detail: {
				toolName,
				origin: isPrivate ? "private" : "builtin",
				declaredByDefinitions: declaredBy,
			},
		});
	}

	// MCP server nodes
	const mcpToolOwner = new Map<string, string>();
	for (const server of mcpServers) {
		const id = `mcp:${server}`;
		const declaredBy = defRecords
			.filter((r) => r.def.mcpPresent && r.def.mcp.includes(server))
			.map((r) => r.def.name);
		const disabledBy = defRecords
			.filter((r) => r.def.mcpPresent && r.def.mcp.length === 0)
			.map((r) => r.def.name);
		const exposedToolNames = mcpExposedToolNames(
			mcpConfig.mcpServers?.[server],
		);
		pushNode({
			id,
			type: "mcp",
			name: server,
			label: server,
			subtitle: "pi/mcp.json mcpServers entry",
			origin: "config",
			filePath: "pi/mcp.json",
			badges: [
				`declared by ${declaredBy.length}`,
				`--no-mcp for ${disabledBy.length}`,
			],
			summary: {
				declaredBy: declaredBy.join(", ") || "none",
				subagentNoMcpCount: disabledBy.length,
			},
			detail: {
				serverName: server,
				declaredByDefinitions: declaredBy,
				disabledBySubagentNoMcpDefinitions: disabledBy,
				toolPattern: `mcp__${normalizeServer(server)}__*`,
				exposedToolNames,
			},
		});
		const prefix = `mcp__${normalizeServer(server)}__`;
		for (const name of exposedToolNames) {
			const piTool = prefix + name;
			const priorServer = mcpToolOwner.get(piTool);
			if (priorServer && priorServer !== server)
				throw new Error(
					`duplicate MCP tool ${piTool} ("${name}") exposed by both ${priorServer} and ${server}`,
				);
			mcpToolOwner.set(piTool, server);
			pushNode({
				id: "tool:" + piTool,
				type: "tool",
				name: piTool,
				label: name,
				subtitle: `via ${server} (MCP)`,
				origin: "mcp",
				filePath: "pi/mcp.json",
				badges: ["MCP"],
				summary: {},
				detail: {
					mcpServer: server,
					piToolName: piTool,
					declaredByDefinitions: [],
				},
			});
			pushEdge({
				source: id,
				target: "tool:" + piTool,
				kind: "mcp-exposes-tool",
				explicit: true,
				modes: ["subagent", "root"],
				label: "exposes",
			});
		}
	}

	// Definition nodes and edges
	for (const r of defRecords) {
		const d = r.def;
		const id = `definition:${d.name}`;
		const skillDiscovery = !d.skillsPresent
			? "inherited"
			: d.skills.length === 0
				? "none"
				: "explicit";
		const badges = [];
		badges.push(
			skillDiscovery === "inherited"
				? `inherits ${invocableSkills.length} skills`
				: skillDiscovery === "none"
					? "skills: [] (--no-skills)"
					: `skills: ${d.skills.join(", ")}`,
		);
		if (r.privateSkills.length)
			badges.push(`+ private: ${r.privateSkills.join(", ")}`);
		if (r.noMcp) badges.push("subagent: --no-mcp");
		else if (d.mcpPresent && d.mcp.length > 0)
			badges.push(`subagent mcp: ${d.mcp.join(", ")}`);
		if (d.thinking === "") badges.push("thinking unset");
		const modelSummary = `${d.model}`;
		pushNode({
			id,
			type: "definition",
			name: d.name,
			label: d.name,
			subtitle:
				d.description.length > 110
					? d.description.slice(0, 107) + "..."
					: d.description,
			origin: "workspace",
			filePath: r.relPath,
			badges,
			summary: {
				model: modelSummary,
				thinking: d.thinking || "(default)",
				"subagent.max_turns": d.maxTurns
					? `${d.maxTurns} (subagent only)`
					: "(unset)",
				skills:
					skillDiscovery === "inherited"
						? `all ${invocableSkills.length} (discovery)`
						: d.skills.join(", ") || "none",
				"subagent.tools": d.toolsPresent
					? d.tools.join(", ")
					: "(default tools)",
				compiledTools: r.sub.toolsCsv || "(none)",
			},
			detail: {
				path: r.relPath,
				absPath: r.absPath,
				description: d.description,
				model: d.model,
				thinking: d.thinking,
				maxTurns: d.maxTurns,
				maxTurnsNumber: d.maxTurns ? Number(d.maxTurns) : null,
				skillsPresent: d.skillsPresent,
				skills: d.skills,
				skillDiscovery,
				noSkillsFlag: r.noSkills,
				privateSkills: r.privateSkills,
				skillPaths: r.sub.skillPaths.map((p) => rel(workspaceRoot, p)),
				toolsPresent: d.toolsPresent,
				declaredTools: d.tools,
				compiledToolsCsv: r.sub.toolsCsv,
				compiledToolTokens: r.sub.toolsCsv ? r.sub.toolsCsv.split(",") : [],
				privateTools: r.privateTools,
				mcpPresent: d.mcpPresent,
				mcp: d.mcp,
				mcpDisabledInSubagent: r.noMcp,
				harnessOverride: d.harnessOverride,
				rootModeIgnored: {
					toolsAndMcp: ["subagent.tools", "subagent.mcp"],
					maxTurnsEnforced: false,
					privateToolsStillLoadedViaE: true,
					rootHasToolsFlag: r.rootC.argv.includes("--tools"),
					rootHasNoMcpFlag: r.rootC.argv.includes("--no-mcp"),
				},
			},
		});

		// Edges from definition
		const modelNodeId = `model:${resolveModelId(d.model)}`;
		pushEdge({
			source: id,
			target: modelNodeId,
			kind: "uses-model",
			explicit: true,
			modes: ["subagent", "root"],
			label: "model",
		});

		if (!d.skillsPresent) {
			for (const ws of invocableSkills) {
				pushEdge({
					source: id,
					target: `skill:${ws.dirName}`,
					kind: "inherits-skill-discovery",
					explicit: false,
					modes: ["subagent", "root"],
					label: "workspace discovery (not a --skill flag)",
				});
			}
		} else {
			for (const sk of d.skills) {
				const targetRel = sk.includes("/")
					? sk.replace(/\/$/, "")
					: `pi/skills/${sk}`;
				const hit = skillNodesMeta.find(
					(s) => rel(workspaceRoot, s.absDir) === targetRel,
				);
				if (!hit) continue;
				pushEdge({
					source: id,
					target: hit.node.id,
					kind: "loads-skill-explicit",
					explicit: true,
					modes: ["subagent", "root"],
					label: "--skill",
				});
			}
		}

		for (const t of d.tools) {
			if (t.startsWith("mcp__")) {
				const m = MCP_PREFIX_RE.exec(t);
				if (m) {
					const server = mcpServers.find((s) => normalizeServer(s) === m[1]);
					if (server) {
						pushEdge({
							source: id,
							target: `mcp:${server}`,
							kind: "declares-mcp-tool-pattern",
							explicit: true,
							modes: ["subagent"],
							label: t,
						});
					}
				}
			} else if (!t.includes("*")) {
				pushEdge({
					source: id,
					target: `tool:${t}`,
					kind: "declares-tool",
					explicit: true,
					modes: ["subagent"],
					label: "subagent.tools",
				});
			}
		}

		for (const privTool of r.privateTools) {
			pushEdge({
				source: id,
				target: `tool:${privTool}`,
				kind: "private-tool-file",
				explicit: true,
				modes: ["subagent", "root"],
				label: "private tool (-e)",
			});
		}

		if (d.mcpPresent) {
			for (const server of d.mcp) {
				if (mcpServers.includes(server)) {
					pushEdge({
						source: id,
						target: `mcp:${server}`,
						kind: "declares-mcp",
						explicit: true,
						modes: ["subagent"],
						label: "subagent.mcp",
					});
				}
			}
		}
	}

	for (const server of enabledMcpServers) {
		pushEdge({
			source: "root:agent",
			target: `mcp:${server}`,
			kind: "loads-mcp",
			explicit: true,
			modes: ["root"],
			label: "pi/mcp.json",
		});
	}

	// Root edges to skills (implicit only; for inspector completeness, never canvas-drawn)
	for (const ws of invocableSkills) {
		pushEdge({
			source: "root:agent",
			target: `skill:${ws.dirName}`,
			kind: "inherits-skill-discovery",
			explicit: false,
			modes: ["root"],
			label: "workspace discovery",
		});
	}
	const knownRootToolIds = new Set(
		nodes.filter((n) => n.type === "tool").map((n) => n.id),
	);
	for (const t of rootPlainTools) {
		if (knownRootToolIds.has(`tool:${t}`)) {
			pushEdge({
				source: "root:agent",
				target: `tool:${t}`,
				kind: "root-default-tool",
				explicit: true,
				modes: ["root"],
				label: "default tool",
			});
		}
	}

	await appendExtensionInventory(
		{ nodes, pushNode, pushEdge },
		workspaceRoot,
		inventory,
	);
	if (options?.live) {
		await applyLiveMcpOverlay(
			{ nodes, pushNode, pushEdge },
			{
				workspaceRoot,
				mcpServers,
				mcpToolOwner,
				timeoutMs: options.liveTimeoutMs,
			},
		);
	}
	// Sanity: no dangling edge endpoints, no duplicate node ids
	const nodeIds = new Set(nodes.map((n) => n.id));
	if (nodeIds.size !== nodes.length) throw new Error("duplicate node ids");
	for (const e of edges) {
		if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
			throw new Error(`dangling edge ${e.source} -> ${e.target} (${e.kind})`);
		}
	}

	return parseConceptGraph(
		{
			schemaVersion: 1,
			workspaceRoot,
			sourceNote:
				"Declared launcher configuration from AGENT.md and pi/settings.json compiled via compileDefinition, extension inventory via the Pi SDK loader, runtime activations via static analysis; not live session state." +
				(options?.live
					? " Live MCP overlay enabled: MCP tools verified against running servers within a bounded post-bind tool poll; unconnected servers keep their declared entries."
					: ""),
			counts: {
				nodes: nodes.length,
				edges: edges.length,
				explicitEdges: edges.filter((e) => e.explicit).length,
				byType: Object.fromEntries(
					[...new Set(nodes.map((n) => n.type))].map((t) => [
						t,
						nodes.filter((n) => n.type === t).length,
					]),
				) as Partial<Record<string, number>>,
			},
			nodes,
			edges,
		},
		"extract.buildGraph()",
	);
}

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"));
	const outDir = positional[0] || path.join(HERE, "output");
	mkdirSync(outDir, { recursive: true });
	const graph = await buildGraph(WORKSPACE_ROOT, {
		live: process.argv.includes("--live"),
	});
	writeFileSync(
		path.join(outDir, "graph.json"),
		JSON.stringify(graph, null, 2) + "\n",
	);
	console.log(JSON.stringify(graph.counts, null, 2));
	for (const typeId of Object.keys(graph.counts.byType)) {
		const sample = graph.nodes.find((n) => n.type === typeId);
		console.log(
			`\n[${typeId}] sample label:`,
			sample?.label,
			"| badges:",
			JSON.stringify(sample?.badges),
		);
	}
}
