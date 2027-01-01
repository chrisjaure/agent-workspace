// Agent definition compiler: parse an agents/<name>/AGENT.md definition
// (YAML frontmatter + system prompt body), validate it, and compile
// it to Pi argv for a subagent pane or a peer root session (mode:
// "subagent" | "root"). Frontmatter is parsed
// with the yaml package (the same parser Pi uses for skill
// frontmatter) and fields must have native YAML types: strings for
// scalars, sequences of strings for lists, an integer for max_turns.
// Fields:
//
//   ---
//   name: tester
//   description: ...
//   model: provider/model
//   thinking: low            (off|minimal|low|medium|high|xhigh)
//   skills: [skill-a]        (present-but-empty [] disables discovery)
//   harness_override: [--flag, value]
//   subagent:                (delegation guardrails, see mode scoping)
//     max_turns: 40          (positive integer, at most 999999)
//     tools: [read, grep]    (present-but-empty [] means no non-private tools)
//     mcp: [server-a]        (absent or present-but-empty disables all servers)
//   ---
//   system prompt body...
//
// Mode scoping: top-level fields apply to both launch forms.
// `subagent:` holds fields applied only to `talk_to_agent`
// delegations. Root mode (`bench agent`) carries the top-level
// fields into Pi argv but ignores tools/mcp entirely and does not
// enforce max_turns (the fields are still validated). Agent-scoped
// tools under agents/<name>/tools/ load in both forms in addition
// to subagent.tools scoping.
//
// Validation failures are permanent: retrying the same launch with the
// same definition cannot succeed. Callers map LauncherError.permanent
// to a non-retryable launcher_error.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { toJsonObject } from "./wire.ts";

const MAX_MAX_TURNS_DIGITS = 6;

export type LauncherErrorKind = "launcher_error" | "timeout" | "aborted";

export class LauncherError extends Error {
	readonly kind: LauncherErrorKind;
	readonly permanent: boolean;
	constructor(kind: LauncherErrorKind, message: string, permanent = false) {
		super(message);
		this.name = "LauncherError";
		this.kind = kind;
		this.permanent = permanent;
	}
}

function permanentError(message: string): LauncherError {
	return new LauncherError("launcher_error", message, true);
}

export interface ParsedDefinition {
	name: string;
	description: string;
	model: string;
	thinking: string;
	maxTurns: string;
	tools: Array<string>;
	toolsPresent: boolean;
	skills: Array<string>;
	skillsPresent: boolean;
	mcp: Array<string>;
	mcpPresent: boolean;
	harnessOverride: Array<string>;
	body: string;
}

/** Frontmatter fields this compiler reads, before per-field type validation. */
type FrontmatterFields = {
	name?: unknown;
	description?: unknown;
	model?: unknown;
	thinking?: unknown;
	skills?: unknown;
	harness_override?: unknown;
};

/** Fields inside the `subagent:` namespace, before per-field type validation. */
type SubagentFields = {
	max_turns?: unknown;
	tools?: unknown;
	mcp?: unknown;
};

/** Scalar fields must be YAML strings; absent means empty. */
function scalarField(
	fm: FrontmatterFields,
	key: keyof FrontmatterFields,
): string {
	const value = fm[key];
	if (value === undefined) {
		return "";
	}
	if (typeof value === "string") {
		return value;
	}
	throw permanentError(
		`launch: cannot parse agent definition frontmatter: ${key} must be a string`,
	);
}

/** List fields must be YAML sequences of strings; absent means empty. */
function listValue(value: unknown, key: string): Array<string> {
	if (value === undefined) {
		return [];
	}
	if (!Array.isArray(value)) {
		throw permanentError(
			`launch: cannot parse agent definition frontmatter: ${key} must be a list`,
		);
	}
	const out: Array<string> = [];
	for (const item of value) {
		if (typeof item !== "string") {
			throw permanentError(
				`launch: cannot parse agent definition frontmatter: ${key} items must be strings`,
			);
		}
		out.push(item);
	}
	return out;
}

function frontmatterList(
	fm: FrontmatterFields,
	key: "skills" | "harness_override",
): Array<string> {
	return listValue(fm[key], key);
}

function subagentList(
	sub: SubagentFields,
	key: "tools" | "mcp",
): Array<string> {
	return listValue(sub[key], key);
}

/** max_turns must be a YAML integer (normalized to string for compile-time range checks). */
function maxTurnsField(sub: SubagentFields): string {
	const value = sub.max_turns;
	if (value === undefined) {
		return "";
	}
	if (typeof value === "number") {
		return String(value);
	}
	throw permanentError(
		"launch: cannot parse agent definition frontmatter: max_turns must be an integer",
	);
}

/** Parse the frontmatter. Fences are required; the body is everything after the closing fence. */
export function parseDefinition(text: string): ParsedDefinition {
	const def: ParsedDefinition = {
		name: "",
		description: "",
		model: "",
		thinking: "",
		maxTurns: "",
		tools: [],
		toolsPresent: false,
		skills: [],
		skillsPresent: false,
		mcp: [],
		mcpPresent: false,
		harnessOverride: [],
		body: "",
	};
	const normalized = text
		.replace(/^\uFEFF/, "")
		.replaceAll("\r\n", "\n")
		.replaceAll("\r", "\n");
	const lines = normalized.split("\n");
	if (lines[0] !== "---") {
		throw permanentError(
			"launch: cannot parse agent definition frontmatter: missing opening ---",
		);
	}
	const closeIndex = lines.findIndex((line, i) => i > 0 && line === "---");
	if (closeIndex === -1) {
		throw permanentError(
			"launch: cannot parse agent definition frontmatter: missing closing ---",
		);
	}
	const yamlText = lines.slice(1, closeIndex).join("\n");
	let parsed: unknown;
	try {
		parsed = parseYaml(yamlText);
	} catch (error) {
		const detail =
			error instanceof Error ? error.message.split("\n")[0] : String(error);
		throw permanentError(
			`launch: cannot parse agent definition frontmatter: ${detail}`,
		);
	}
	def.body = lines.slice(closeIndex + 1).join("\n");
	if (parsed === null || parsed === undefined) {
		return def;
	}
	if (typeof parsed !== "object" || Array.isArray(parsed)) {
		throw permanentError(
			"launch: cannot parse agent definition frontmatter: frontmatter must be a mapping",
		);
	}
	for (const legacy of ["max_turns", "tools", "mcp"] as const) {
		if (legacy in parsed) {
			throw permanentError(
				`launch: cannot parse agent definition frontmatter: ${legacy} belongs under subagent: (use subagent.${legacy})`,
			);
		}
	}
	const sub: SubagentFields = {};
	if ("subagent" in parsed) {
		const mapping = toJsonObject(parsed.subagent);
		if (!mapping) {
			throw permanentError(
				"launch: cannot parse agent definition frontmatter: subagent must be a mapping",
			);
		}
		for (const key of Object.keys(mapping)) {
			if (key !== "max_turns" && key !== "tools" && key !== "mcp") {
				throw permanentError(
					`launch: cannot parse agent definition frontmatter: unknown field subagent.${key}`,
				);
			}
		}
		if ("max_turns" in mapping) {
			sub.max_turns = mapping.max_turns;
		}
		if ("tools" in mapping) {
			sub.tools = mapping.tools;
		}
		if ("mcp" in mapping) {
			sub.mcp = mapping.mcp;
		}
	}
	const fm: FrontmatterFields = {};
	if ("name" in parsed) {
		fm.name = parsed.name;
	}
	if ("description" in parsed) {
		fm.description = parsed.description;
	}
	if ("model" in parsed) {
		fm.model = parsed.model;
	}
	if ("thinking" in parsed) {
		fm.thinking = parsed.thinking;
	}
	if ("skills" in parsed) {
		fm.skills = parsed.skills;
	}
	if ("harness_override" in parsed) {
		fm.harness_override = parsed.harness_override;
	}
	def.name = scalarField(fm, "name");
	def.description = scalarField(fm, "description");
	def.model = scalarField(fm, "model");
	def.thinking = scalarField(fm, "thinking");
	def.maxTurns = maxTurnsField(sub);
	def.toolsPresent = Object.hasOwn(sub, "tools");
	def.skillsPresent = Object.hasOwn(fm, "skills");
	def.mcpPresent = Object.hasOwn(sub, "mcp");
	def.tools = subagentList(sub, "tools");
	def.skills = frontmatterList(fm, "skills");
	def.mcp = subagentList(sub, "mcp");
	def.harnessOverride = frontmatterList(fm, "harness_override");
	return def;
}

export const AGENT_NAME_RE = /^[a-z0-9_-]+$/;

export interface AgentDefinitionSummary {
	name: string;
	description: string;
	definitionPath: string;
}

/** Launchable definitions under agents/ (valid name, has AGENT.md), sorted by name. Unparseable files list with an empty description; compileDefinition surfaces the error when one is selected. */
export function listAgentDefinitions(
	workspaceRoot: string,
): Array<AgentDefinitionSummary> {
	const agentsDir = path.join(workspaceRoot, "agents");
	let entries: Array<string>;
	try {
		entries = readdirSync(agentsDir);
	} catch {
		return [];
	}
	const out: Array<AgentDefinitionSummary> = [];
	for (const entry of entries.sort()) {
		if (!AGENT_NAME_RE.test(entry)) {
			continue;
		}
		const definitionPath = path.join(agentsDir, entry, "AGENT.md");
		try {
			if (!statSync(path.join(agentsDir, entry)).isDirectory()) {
				continue;
			}
		} catch {
			continue;
		}
		let text: string;
		try {
			text = readFileSync(definitionPath, "utf8");
		} catch {
			continue;
		}
		let description: string;
		try {
			description = parseDefinition(text).description;
		} catch {
			description = "";
		}
		out.push({ name: entry, description, definitionPath });
	}
	return out;
}

type CompileModeInput = {
	agentName: string;
	text: string;
	workspaceRoot: string;
};

export type CompileInput =
	| (CompileModeInput & { mode: "subagent"; sessionId: string })
	| (CompileModeInput & { mode: "root"; sessionId?: never });

export interface CompiledDefinition {
	definition: ParsedDefinition;
	/** argv[0] is the pane program ("pi"); translation-layer callers drop it positionally (argv.slice(1)). */
	argv: Array<string>;
	/** Permission allowlist after MCP augmentation and scoped-tool stems ("" when no patterns, and always "" in root mode); argv omits `--tools` when `subagent.tools` is absent, even when this CSV is non-empty. */
	toolsCsv: string;
	skillPaths: Array<string>;
}

// Tools a subagent never gets, regardless of definition: agent-calling
// and tool-discovery tools (depth cap at the tool layer). Codemode is
// excluded the same way unless the definition lists it in tools.
const BASE_EXCLUDE_TOOLS =
	"talk_to_agent,tool_search,a2a_call,a2a_discover,a2a_peers,a2a_list,a2a_status,a2a_orchestrate";

// Pi applies `--exclude-tools` after `--tools` and lets same-name
// extension tools override built-ins, so stems need namespace checks here.
const SCOPED_TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/;
const RESERVED_SCOPED_TOOL_NAMES = new Set([
	...BASE_EXCLUDE_TOOLS.split(","),
	"codemode",
	"request_input",
	"read",
	"bash",
	"powershell",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
]);

const THINKING_LEVELS = new Set([
	"",
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
]);

function privateSkillPaths(
	workspaceRoot: string,
	agentName: string,
): Array<string> {
	const skillsDir = path.join(workspaceRoot, "agents", agentName, "skills");
	let entries: Array<string>;
	try {
		entries = readdirSync(skillsDir);
	} catch {
		return [];
	}
	const out: Array<string> = [];
	for (const entry of entries.sort()) {
		const candidate = path.join(skillsDir, entry);
		try {
			if (statSync(candidate).isDirectory()) {
				out.push(candidate);
			}
		} catch {
			// Broken symlink or raced removal: not a skill Pi could load.
		}
	}
	return out;
}

function privateToolPaths(
	workspaceRoot: string,
	agentName: string,
): Array<string> {
	const toolsDir = path.join(workspaceRoot, "agents", agentName, "tools");
	let entries: Array<string>;
	try {
		entries = readdirSync(toolsDir);
	} catch {
		return [];
	}
	const out: Array<string> = [];
	for (const entry of entries.sort()) {
		if (!entry.endsWith(".ts")) {
			continue;
		}
		const candidate = path.join(toolsDir, entry);
		try {
			if (statSync(candidate).isFile()) {
				out.push(candidate);
			}
		} catch {
			// Broken symlink or raced removal: not a tool Pi could load.
		}
	}
	return out;
}

export function compileDefinition(input: CompileInput): CompiledDefinition {
	const { agentName, text, workspaceRoot } = input;
	const mode = input.mode;
	if (mode !== "subagent" && mode !== "root") {
		throw permanentError(`launch: unknown compile mode ${String(mode)}`);
	}
	const sessionId = mode === "subagent" ? input.sessionId : "";
	if (
		mode === "subagent" &&
		(typeof sessionId !== "string" || sessionId === "")
	) {
		throw permanentError("launch: subagent compile requires a sessionId");
	}
	const def = parseDefinition(text);

	if (def.name !== agentName) {
		throw permanentError(
			`launch: definition ${def.name || "<missing>"} does not match folder ${agentName}`,
		);
	}
	if (def.model === "") {
		throw permanentError(`launch: definition ${agentName} has no model`);
	}
	if (!THINKING_LEVELS.has(def.thinking)) {
		throw permanentError(
			`launch: invalid thinking level ${def.thinking} in definition ${agentName}`,
		);
	}
	if (def.maxTurns !== "") {
		if (/[^0-9]/.test(def.maxTurns)) {
			throw permanentError(
				`launch: invalid max_turns ${def.maxTurns} in definition ${agentName} (positive integer)`,
			);
		}
		if (
			def.maxTurns.length > MAX_MAX_TURNS_DIGITS ||
			Number(def.maxTurns) === 0
		) {
			throw permanentError(
				`launch: invalid max_turns ${def.maxTurns} in definition ${agentName} (positive integer, at most 999999)`,
			);
		}
	}

	if (def.tools.includes("request_input")) {
		throw permanentError(
			`launch: definition ${agentName} declares retired tool request_input (there is no pause tool; ask in reply text)`,
		);
	}

	if (
		def.toolsPresent &&
		def.tools.length === 0 &&
		def.mcpPresent &&
		def.mcp.length > 0
	) {
		throw permanentError(
			`launch: definition ${agentName} declares subagent.mcp servers but subagent.tools is empty (no tools can load them; omit tools or mcp)`,
		);
	}

	// Skills scoping: when the definition declares skills (even empty),
	// discovery is disabled and only the named skills load. Bare names
	// resolve under pi/skills/; values containing / resolve from the
	// workspace root. Unknown skills fail fast. Private skills under
	// agents/<name>/skills/ always load in addition: Pi validates each
	// directory and decides name collisions itself.
	const skillPaths: Array<string> = [];
	if (def.skillsPresent && def.skills.length > 0) {
		for (const skill of def.skills) {
			const skillPath = skill.includes("/")
				? path.join(workspaceRoot, skill)
				: path.join(workspaceRoot, "pi", "skills", skill);
			if (!existsSync(skillPath)) {
				throw permanentError(
					`launch: definition ${agentName} names unknown skill ${skill} (${skillPath})`,
				);
			}
			skillPaths.push(skillPath);
		}
	}
	for (const privatePath of privateSkillPaths(workspaceRoot, agentName)) {
		if (!skillPaths.includes(privatePath)) {
			skillPaths.push(privatePath);
		}
	}

	const toolPaths = privateToolPaths(workspaceRoot, agentName);
	const scopedToolStems = toolPaths.map((toolPath) =>
		path.basename(toolPath, ".ts"),
	);
	for (const stem of scopedToolStems) {
		if (!SCOPED_TOOL_NAME_RE.test(stem) || stem.startsWith("mcp__")) {
			throw permanentError(
				`launch: invalid scoped tool name ${stem} in definition ${agentName} (agents/${agentName}/tools/${stem}.ts must be a plain lowercase tool name)`,
			);
		}
		if (RESERVED_SCOPED_TOOL_NAMES.has(stem)) {
			throw permanentError(
				`launch: scoped tool name ${stem} in definition ${agentName} is reserved (built-in, excluded, or retired names cannot be scoped tools)`,
			);
		}
	}

	// MCP scoping: servers stay reachable only when named in
	// subagent.mcp (validated against pi/mcp.json); an absent or
	// empty list disables MCP entirely, so listing codemode alone
	// grants no server. Server tool names normalize - to _, hence the
	// mcp__<server>__* patterns. With a tools allowlist, appending a
	// selected pattern filters MCP tools to it; without one,
	// unselected servers are excluded by pattern instead. An exact
	// (or partial-glob) mcp__<server>__<tool> entry in tools takes
	// precedence: no wildcard is appended for that server, so the
	// per-tool list is not widened back to the whole server.
	// Present-but-empty tools emits --no-tools, which disables MCP
	// tools directly as well.
	let mcpDisabled = false;
	const mcpToolPatterns: Array<string> = [];
	const mcpExcludePatterns: Array<string> = [];
	if (mode !== "root") {
		if (!def.mcpPresent || def.mcp.length === 0) {
			const namedTool = def.tools.find((tool) => tool.startsWith("mcp__"));
			if (namedTool !== undefined) {
				throw permanentError(
					`launch: definition ${agentName} names MCP tool ${namedTool} in subagent.tools but subagent.mcp does not list its server (name the server in subagent.mcp or remove the tool entry)`,
				);
			}
			mcpDisabled = true;
		} else {
			const mcpConfigPath = path.join(workspaceRoot, "pi", "mcp.json");
			if (!existsSync(mcpConfigPath)) {
				throw permanentError(
					`launch: definition ${agentName} declares mcp servers but ${mcpConfigPath} is missing`,
				);
			}
			let knownServers: Array<string>;
			try {
				const parsed: unknown = JSON.parse(readFileSync(mcpConfigPath, "utf8"));
				const servers = toJsonObject(parsed)?.mcpServers;
				knownServers =
					servers !== null &&
					typeof servers === "object" &&
					!Array.isArray(servers)
						? Object.keys(servers)
						: [];
			} catch {
				throw permanentError(`launch: cannot parse ${mcpConfigPath}`);
			}
			for (const server of def.mcp) {
				if (!knownServers.includes(server)) {
					throw permanentError(
						`launch: definition ${agentName} names unknown MCP server ${server} (known: ${knownServers.join(" ")})`,
					);
				}
			}
			for (const tool of def.tools) {
				if (!tool.startsWith("mcp__")) {
					continue;
				}
				const owned = def.mcp.some((server) =>
					tool.startsWith(`mcp__${server.replaceAll("-", "_")}__`),
				);
				if (!owned) {
					throw permanentError(
						`launch: definition ${agentName} names MCP tool ${tool} in subagent.tools but its server is not listed in subagent.mcp (known: ${knownServers.join(" ")})`,
					);
				}
			}
			if (def.tools.length > 0) {
				for (const server of def.mcp) {
					const prefix = `mcp__${server.replaceAll("-", "_")}__`;
					if (def.tools.some((tool) => tool.startsWith(prefix))) {
						continue;
					}
					mcpToolPatterns.push(`${prefix}*`);
				}
			} else {
				for (const known of knownServers) {
					if (!def.mcp.includes(known)) {
						mcpExcludePatterns.push(`mcp__${known.replaceAll("-", "_")}__*`);
					}
				}
			}
		}
	}

	const declaredTools = def.tools;
	const toolsCsv =
		mode === "root"
			? ""
			: [
					...new Set([
						...declaredTools,
						...mcpToolPatterns,
						...scopedToolStems,
					]),
				].join(",");
	const argvToolsCsv = mode === "root" || !def.toolsPresent ? "" : toolsCsv;
	const scopedOnlyTools =
		mode === "subagent" &&
		def.toolsPresent &&
		declaredTools.length === 0 &&
		scopedToolStems.length > 0;
	const excludeCsv =
		mode === "root"
			? ""
			: [
					BASE_EXCLUDE_TOOLS,
					...(declaredTools.includes("codemode") ? [] : ["codemode"]),
					...mcpExcludePatterns,
				]
					.filter(Boolean)
					.join(",");

	const argv: Array<string> = ["pi"];
	if (mode === "subagent") {
		argv.push("--session-id", sessionId);
	}
	argv.push("--model", def.model);
	if (def.thinking !== "") {
		argv.push("--thinking", def.thinking);
	}
	if (def.skillsPresent) {
		argv.push("--no-skills");
	}
	for (const skillPath of skillPaths) {
		argv.push("--skill", skillPath);
	}
	for (const toolPath of toolPaths) {
		argv.push("-e", toolPath);
	}
	if (mcpDisabled || scopedOnlyTools) {
		argv.push("--no-mcp");
	}
	if (
		mode === "subagent" &&
		def.toolsPresent &&
		declaredTools.length === 0 &&
		scopedToolStems.length === 0
	) {
		argv.push("--no-tools");
	}
	if (argvToolsCsv !== "") {
		argv.push("--tools", argvToolsCsv);
	}
	const bodyText = def.body.replace(/\n+$/, "");
	if (bodyText !== "") {
		argv.push("--append-system-prompt", bodyText);
	}
	for (const token of def.harnessOverride) {
		argv.push(token);
	}
	if (excludeCsv !== "") {
		argv.push("--exclude-tools", excludeCsv);
	}
	// Pi auto-discovers extensions/subagents/index.ts in the pane's
	// agent dir, which composes the receiver; do not also pass -e.

	return { definition: def, argv, toolsCsv, skillPaths };
}
