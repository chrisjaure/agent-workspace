// Agent definition compiler: parse an agents/<name>.md definition
// (frontmatter subset + system prompt body), validate it, and compile
// it to the Pi argv used for a subagent pane. This replaces the awk
// parser and validation logic that used to live in
// bin/bench-commands/launch; the accepted syntax is the same subset:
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

const LIST_KEYS = new Set(["tools", "skills", "mcp"]);
const KEY_RE = /^(name|description|model|mode|thinking|max_turns|tools|skills|mcp|harness_override):(.*)$/;
const BLOCK_ITEM_RE = /^[ \t]*-[ \t]+/;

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

function cleanList(value: string): string[] {
	const inner = value.replace(/^\[/, "").replace(/\]$/, "");
	return inner
		.split(",")
		.map((part) => unquote(trim(part)))
		.filter((part) => part !== "");
}

/** Parse the frontmatter subset. No leading --- means no fields and an empty body. */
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
	const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
	if (lines[0] !== "---") return def;

	const setScalar = (key: string, value: string) => {
		switch (key) {
			case "name":
				def.name = value;
				break;
			case "description":
				def.description = value;
				break;
			case "model":
				def.model = value;
				break;
			case "thinking":
				def.thinking = value;
				break;
			case "max_turns":
				def.maxTurns = value;
				break;
			case "mode":
				def.modeSeen = true;
				break;
		}
	};
	const pushListValue = (key: string, item: string) => {
		if (key === "tools") def.tools.push(item);
		else if (key === "skills") def.skills.push(item);
		else if (key === "mcp") def.mcp.push(item);
	};

	let inBody = false;
	let inlist = "";
	const bodyLines: string[] = [];
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (!inBody && line === "---") {
			inBody = true;
			continue;
		}
		if (inBody) {
			bodyLines.push(line);
			continue;
		}
		const match = KEY_RE.exec(line);
		if (match) {
			const key = match[1];
			const val = trim(match[2]);
			if (LIST_KEYS.has(key)) {
				if (key === "tools") def.toolsPresent = true;
				else if (key === "skills") def.skillsPresent = true;
				else def.mcpPresent = true;
				if (val === "") {
					inlist = key;
				} else {
					for (const item of cleanList(val)) pushListValue(key, item);
					inlist = "";
				}
			} else if (key === "harness_override") {
				if (val === "") {
					inlist = key;
				} else {
					def.harnessOverride.push(...cleanList(val));
					inlist = "";
				}
			} else {
				if (key === "mode") def.modeSeen = true;
				if (val === "") {
					inlist = key;
				} else {
					setScalar(key, unquote(val));
					inlist = "";
				}
			}
			continue;
		}
		if (inlist !== "" && BLOCK_ITEM_RE.test(line)) {
			const item = unquote(trim(line.replace(BLOCK_ITEM_RE, "")));
			if (item !== "") {
				if (LIST_KEYS.has(inlist)) pushListValue(inlist, item);
				else if (inlist === "harness_override") def.harnessOverride.push(item);
				else setScalar(inlist, item);
			}
			continue;
		}
		if (/^[ \t]/.test(line)) continue;
		inlist = "";
	}
	def.body = bodyLines.join("\n");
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
