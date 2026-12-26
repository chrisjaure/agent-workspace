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
//   max_turns: 40            (positive integer, at most 999999)
//   tools: [read, grep]      (YAML sequence of strings)
//   skills: [skill-a]        (present-but-empty [] disables discovery)
//   mcp: [server-a]          (present-but-empty disables all servers)
//   harness_override: [--flag, value]
//   ---
//   system prompt body...
//
// Mode scoping: subagent mode applies every field above. Root mode
// (`bench agent`) carries model, thinking, skills, and
// harness_override into Pi argv but ignores tools/mcp entirely and
// does not enforce max_turns (the field is still validated).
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
interface FrontmatterFields {
	name?: unknown;
	description?: unknown;
	model?: unknown;
	thinking?: unknown;
	max_turns?: unknown;
	tools?: unknown;
	skills?: unknown;
	mcp?: unknown;
	harness_override?: unknown;
}

type FrontmatterKey = keyof FrontmatterFields;

/** Scalar fields must be YAML strings; absent means empty. */
function scalarField(fm: FrontmatterFields, key: FrontmatterKey): string {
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
function listField(fm: FrontmatterFields, key: FrontmatterKey): Array<string> {
	const value = fm[key];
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

/** max_turns must be a YAML integer (normalized to string for compile-time range checks). */
function maxTurnsField(fm: FrontmatterFields): string {
	const value = fm["max_turns"];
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
	if ("max_turns" in parsed) {
		fm.max_turns = parsed.max_turns;
	}
	if ("tools" in parsed) {
		fm.tools = parsed.tools;
	}
	if ("skills" in parsed) {
		fm.skills = parsed.skills;
	}
	if ("mcp" in parsed) {
		fm.mcp = parsed.mcp;
	}
	if ("harness_override" in parsed) {
		fm.harness_override = parsed.harness_override;
	}
	def.name = scalarField(fm, "name");
	def.description = scalarField(fm, "description");
	def.model = scalarField(fm, "model");
	def.thinking = scalarField(fm, "thinking");
	def.maxTurns = maxTurnsField(fm);
	def.toolsPresent = Object.hasOwn(fm, "tools");
	def.skillsPresent = Object.hasOwn(fm, "skills");
	def.mcpPresent = Object.hasOwn(fm, "mcp");
	def.tools = listField(fm, "tools");
	def.skills = listField(fm, "skills");
	def.mcp = listField(fm, "mcp");
	def.harnessOverride = listField(fm, "harness_override");
	return def;
}

/** Agent folder names are launchable identifiers, not paths. */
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
		let description = "";
		try {
			description = parseDefinition(text).description;
		} catch {
			// Compile reports the parse failure when this entry is chosen.
		}
		// No text snapshot: launchers re-read definitionPath at compile time.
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
	/** Comma-joined tools allowlist after MCP augmentation ("" when none, and always "" in root mode). */
	toolsCsv: string;
	skillPaths: Array<string>;
}

// Tools a subagent never gets, regardless of definition: agent-calling
// and tool-discovery tools (depth cap at the tool layer). Codemode is
// excluded the same way unless the definition lists it in tools.
const BASE_EXCLUDE_TOOLS =
	"talk_to_agent,tool_search,a2a_call,a2a_discover,a2a_peers,a2a_list,a2a_status,a2a_orchestrate";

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

	// MCP scoping: when the definition declares mcp servers (even
	// empty), only the named servers (validated against pi/mcp.json)
	// stay reachable. Server tool names normalize - to _, hence the
	// mcp__<server>__* patterns. With a tools allowlist, appending a
	// selected pattern filters MCP tools to it; without one,
	// unselected servers are excluded by pattern instead. An empty
	// list disables MCP entirely.
	let mcpDisabled = false;
	const mcpToolPatterns: Array<string> = [];
	const mcpExcludePatterns: Array<string> = [];
	// Root mode ignores tools/mcp scoping entirely (see toolsCsv below).
	if (mode !== "root" && def.mcpPresent) {
		if (def.mcp.length === 0) {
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
			if (def.tools.length > 0) {
				for (const server of def.mcp) {
					mcpToolPatterns.push(`mcp__${server.replaceAll("-", "_")}__*`);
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
	// Root sessions are attended, so tools/mcp scoping does not apply:
	// no allowlist, no excludes, every MCP server available.
	const toolsCsv =
		mode === "root" ? "" : [...declaredTools, ...mcpToolPatterns].join(",");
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
	if (mcpDisabled) {
		argv.push("--no-mcp");
	}
	if (toolsCsv !== "") {
		argv.push("--tools", toolsCsv);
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
