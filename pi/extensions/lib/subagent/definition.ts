// Agent definition compiler: parse an agents/<name>.md definition
// (frontmatter subset + system prompt body), validate it, and compile
// it to the Pi argv used for a subagent pane. Frontmatter is parsed
// with the yaml package (the same parser Pi uses for skill
// frontmatter); scalar/list normalization preserves the validation
// messages the previous awk subset parser produced. Fields:
//
//   ---
//   name: tester
//   description: ...
//   model: provider/model
//   thinking: low            (off|minimal|low|medium|high|xhigh)
//   max_turns: 40            (positive integer, at most 999999)
//   tools: [read, grep]      (inline list or block list with "- item")
//   skills: [skill-a]        (present-but-empty disables discovery)
//   mcp: [server-a]          (present-but-empty disables all servers)
//   harness_override: [--flag, value]
//   ---
//   system prompt body...
//
// Validation failures are permanent: retrying the same launch with the
// same definition cannot succeed. Callers map LauncherError.permanent
// to a non-retryable launcher_error.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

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
	modeSeen: boolean;
	thinking: string;
	maxTurns: string;
	tools: string[];
	toolsPresent: boolean;
	skills: string[];
	skillsPresent: boolean;
	mcp: string[];
	mcpPresent: boolean;
	harnessOverride: string[];
	body: string;
}

function trim(value: string): string {
	return value.replace(/^[ \t]+|[ \t]+$/g, "");
}

function unquote(value: string): string {
	let out = value;
	if (out.startsWith('"')) out = out.slice(1);
	if (out.endsWith('"') && out.length > 0) out = out.slice(0, -1);
	if (out.startsWith("'")) out = out.slice(1);
	if (out.endsWith("'") && out.length > 0) out = out.slice(0, -1);
	return out;
}

/** Split a string-valued list (`"[a, b]"` or `"a, b"`) into items. */
function cleanList(value: string): string[] {
	const inner = value.replace(/^\[/, "").replace(/\]$/, "");
	return inner
		.split(",")
		.map((part) => unquote(trim(part)))
		.filter((part) => part !== "");
}

/** Normalize a YAML value to the stringly field shape compile expects. */
function scalarField(fm: Record<string, unknown>, key: string): string {
	const value = fm[key];
	if (value === undefined || value === null) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	throw permanentError(`launch: cannot parse agent definition frontmatter: ${key} must be a scalar`);
}

function listField(fm: Record<string, unknown>, key: string): string[] {
	const value = fm[key];
	if (value === undefined || value === null) return [];
	if (typeof value === "string") return cleanList(value);
	if (typeof value === "number" || typeof value === "boolean") return [String(value)];
	if (Array.isArray(value)) {
		return value
			.map((item) => {
				if (item === undefined || item === null) return "";
				if (typeof item === "string") return item;
				if (typeof item === "number" || typeof item === "boolean") return String(item);
				throw permanentError(
					`launch: cannot parse agent definition frontmatter: ${key} items must be scalars`,
				);
			})
			.filter((item) => item !== "");
	}
	throw permanentError(`launch: cannot parse agent definition frontmatter: ${key} must be a list or scalar`);
}

/** Parse the frontmatter. No leading --- means no fields and an empty body. */
export function parseDefinition(text: string): ParsedDefinition {
	const def: ParsedDefinition = {
		name: "",
		description: "",
		model: "",
		modeSeen: false,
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
	const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const lines = normalized.split("\n");
	if (lines[0] !== "---") return def;
	const closeIndex = lines.findIndex((line, i) => i > 0 && line === "---");
	const yamlText = (closeIndex === -1 ? lines.slice(1) : lines.slice(1, closeIndex)).join("\n");
	const bodyLines = closeIndex === -1 ? [] : lines.slice(closeIndex + 1);
	let parsed: unknown;
	try {
		parsed = parseYaml(yamlText);
	} catch (err) {
		const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
		throw permanentError(`launch: cannot parse agent definition frontmatter: ${detail}`);
	}
	def.body = bodyLines.join("\n");
	if (parsed === null || parsed === undefined) return def;
	if (typeof parsed !== "object" || Array.isArray(parsed)) {
		throw permanentError(
			"launch: cannot parse agent definition frontmatter: frontmatter must be a mapping",
		);
	}
	const fm = parsed as Record<string, unknown>;
	def.name = scalarField(fm, "name");
	def.description = scalarField(fm, "description");
	def.model = scalarField(fm, "model");
	def.thinking = scalarField(fm, "thinking");
	def.maxTurns = scalarField(fm, "max_turns");
	def.modeSeen = Object.hasOwn(fm, "mode");
	def.toolsPresent = Object.hasOwn(fm, "tools");
	def.skillsPresent = Object.hasOwn(fm, "skills");
	def.mcpPresent = Object.hasOwn(fm, "mcp");
	def.tools = listField(fm, "tools");
	def.skills = listField(fm, "skills");
	def.mcp = listField(fm, "mcp");
	def.harnessOverride = listField(fm, "harness_override");
	return def;
}

export interface CompileInput {
	agentName: string;
	text: string;
	workspaceRoot: string;
	sessionId: string;
	receiverPath: string;
}

export interface CompiledDefinition {
	definition: ParsedDefinition;
	hash: string;
	argv: string[];
	/** Comma-joined tools allowlist after MCP augmentation ("" when none). */
	toolsCsv: string;
	skillPaths: string[];
}

// Tools a subagent never gets, regardless of definition: agent-calling
// and tool-discovery tools (depth cap at the tool layer).
const BASE_EXCLUDE_TOOLS =
	"delegate_agent,tool_search,a2a_call,a2a_discover,a2a_peers,a2a_list,a2a_status,a2a_orchestrate,codemode";

const THINKING_LEVELS = new Set(["", "off", "minimal", "low", "medium", "high", "xhigh"]);

/**
 * Validate a definition and compile the Pi argv for its pane. The text
 * is parsed and hashed from the same bytes so a concurrent edit cannot
 * split metadata from instructions.
 */
export function compileDefinition(input: CompileInput): CompiledDefinition {
	const { agentName, text, workspaceRoot, sessionId, receiverPath } = input;
	const def = parseDefinition(text);
	const hash = createHash("sha256").update(text).digest("hex").slice(0, 32);

	if (def.name !== agentName) {
		throw permanentError(
			`launch: definition ${def.name || "<missing>"} does not match filename ${agentName}`,
		);
	}
	if (def.model === "") {
		throw permanentError(`launch: definition ${agentName} has no model`);
	}
	if (def.modeSeen) {
		throw permanentError(
			`launch: definition ${agentName} uses the removed mode field (every launch is context-addressed now; delete the mode line)`,
		);
	}
	if (!THINKING_LEVELS.has(def.thinking)) {
		throw permanentError(`launch: invalid thinking level ${def.thinking} in definition ${agentName}`);
	}
	if (def.maxTurns !== "") {
		if (/[^0-9]/.test(def.maxTurns)) {
			throw permanentError(
				`launch: invalid max_turns ${def.maxTurns} in definition ${agentName} (positive integer)`,
			);
		}
		if (def.maxTurns.length > 6 || Number(def.maxTurns) === 0) {
			throw permanentError(
				`launch: invalid max_turns ${def.maxTurns} in definition ${agentName} (positive integer, at most 999999)`,
			);
		}
	}

	// Skills scoping: when the definition declares skills (even empty),
	// discovery is disabled and only the named skills load. Bare names
	// resolve under pi/skills/; values containing / resolve from the
	// workspace root. Unknown skills fail fast.
	const skillPaths: string[] = [];
	if (def.skillsPresent && def.skills.length > 0) {
		for (const skill of def.skills) {
			const skillPath = skill.includes("/")
				? path.join(workspaceRoot, skill)
				: path.join(workspaceRoot, "pi", "skills", skill);
			if (!existsSync(skillPath)) {
				throw permanentError(`launch: definition ${agentName} names unknown skill ${skill} (${skillPath})`);
			}
			skillPaths.push(skillPath);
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
	const mcpToolPatterns: string[] = [];
	const mcpExcludePatterns: string[] = [];
	if (def.mcpPresent) {
		if (def.mcp.length === 0) {
			mcpDisabled = true;
		} else {
			const mcpConfigPath = path.join(workspaceRoot, "pi", "mcp.json");
			if (!existsSync(mcpConfigPath)) {
				throw permanentError(
					`launch: definition ${agentName} declares mcp servers but ${mcpConfigPath} is missing`,
				);
			}
			let knownServers: string[];
			try {
				const parsed = JSON.parse(readFileSync(mcpConfigPath, "utf8")) as {
					mcpServers?: Record<string, unknown>;
				};
				knownServers = Object.keys(parsed?.mcpServers ?? {});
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

	const toolsCsv = [...def.tools, ...mcpToolPatterns].join(",");
	const excludeCsv = [BASE_EXCLUDE_TOOLS, ...mcpExcludePatterns].filter(Boolean).join(",");

	const argv: string[] = ["pi", "--session-id", sessionId, "--model", def.model];
	if (def.thinking !== "") argv.push("--thinking", def.thinking);
	if (def.skillsPresent) {
		argv.push("--no-skills");
		for (const skillPath of skillPaths) argv.push("--skill", skillPath);
	}
	if (mcpDisabled) argv.push("--no-mcp");
	if (toolsCsv !== "") argv.push("--tools", toolsCsv);
	const bodyText = def.body.replace(/\n+$/, "");
	if (bodyText !== "") argv.push("--append-system-prompt", bodyText);
	for (const token of def.harnessOverride) argv.push(token);
	argv.push("--exclude-tools", excludeCsv);
	argv.push("-e", receiverPath);

	return { definition: def, hash, argv, toolsCsv, skillPaths };
}
