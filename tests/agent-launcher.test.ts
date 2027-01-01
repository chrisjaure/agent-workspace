// Subagent launcher (subagents/launcher.ts + definition.ts)
// against an in-process fake surface: no zellij, no real Pi. The fake
// surface starts a tiny local-wire /health HTTP server on the allocated port
// when a pane "opens".
//
// Run: sh tests/extension-check.sh, or node --test tests/agent-launcher.test.ts
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { after, describe, test } from "node:test";
import {
	compileDefinition,
	listAgentDefinitions,
	parseDefinition,
	LauncherError,
} from "../pi/extensions/subagents/definition.ts";
import {
	allocatePort,
	defaultSurface,
	ensureSubagent,
	loadLaunchTarget,
	resolveWorktreeSelector,
	waitUntilReady,
} from "../pi/extensions/subagents/launcher.ts";
import type { Surface } from "../pi/extensions/subagents/launcher.ts";
import {
	readRegistry,
	writeRegistry,
} from "../pi/extensions/subagents/registry.ts";
import { toJsonObject } from "../pi/extensions/subagents/wire.ts";
import type { JsonObject } from "../pi/extensions/subagents/wire.ts";

interface BenchAgentRow {
	subagent: string;
	name: string;
	context: string;
	port: string;
	pane: string;
}

function isBenchAgentRow(value: unknown): value is BenchAgentRow {
	return (
		typeof value === "object" &&
		value !== null &&
		"subagent" in value &&
		typeof value.subagent === "string" &&
		"name" in value &&
		typeof value.name === "string" &&
		"context" in value &&
		typeof value.context === "string" &&
		"port" in value &&
		typeof value.port === "string" &&
		"pane" in value &&
		typeof value.pane === "string"
	);
}

function parseJsonObject(text: string): JsonObject {
	const parsed = toJsonObject(JSON.parse(text));
	assert.ok(parsed, "expected a JSON object");
	return parsed;
}

const repoRoot = path.resolve(
	path.dirname(new URL(import.meta.url).pathname),
	"..",
);

interface FakePane {
	name: string;
	cwd: string;
	env: Record<string, string>;
	argv: Array<string>;
	server?: Server;
}

class FakeSurface implements Surface {
	seq = 0;
	panes = new Map<string, FakePane>();
	closed: Array<string> = [];
	startServer = true;

	async openStacked(
		name: string,
		cwd: string,
		env: Record<string, string>,
		argv: Array<string>,
	): Promise<string> {
		const id = `terminal_${++this.seq}`;
		const pane: FakePane = { name, cwd, env: { ...env }, argv: [...argv] };
		if (this.startServer) {
			const server = createServer((req, res) => {
				if (req.url === "/health") {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							name: env.AGENT_NAME,
							protocol: "local-wire/1",
							instanceId: env.AGENT_INSTANCE_ID ?? "fake-instance",
						}),
					);
				} else {
					res.writeHead(404);
					res.end();
				}
			});
			await new Promise<void>((resolve) => {
				server.listen(Number(env.AGENT_LOCAL_PORT), "127.0.0.1", resolve);
			});
			pane.server = server;
		}
		this.panes.set(id, pane);
		return id;
	}

	async paneExists(id: string): Promise<boolean> {
		return this.panes.has(id);
	}

	async closePane(id: string): Promise<void> {
		this.closed.push(id);
		const pane = this.panes.get(id);
		this.panes.delete(id);
		if (pane?.server) {
			await new Promise<void>((resolve) => {
				pane.server?.close(() => resolve());
			});
		}
	}

	async listPanes(): Promise<Array<string>> {
		return [...this.panes.keys()];
	}

	async closeAll(): Promise<void> {
		for (const id of Array.from(this.panes.keys())) {
			await this.closePane(id);
		}
	}
}

const VALID_DEF = `---
name: tester
description: Test subagent
model: test/model
thinking: low
subagent:
  max_turns: 40
  tools: [read, grep]
---
You are tester.
`;

const cleanups: Array<() => Promise<void> | void> = [];
after(async () => {
	for (const fn of cleanups.reverse()) {
		await fn();
	}
});

function makeWorkspace(definitionText = VALID_DEF, mcpConfig?: unknown) {
	const root = mkdtempSync(path.join(tmpdir(), "agent-launcher-test-"));
	mkdirSync(path.join(root, "agents", "tester"), { recursive: true });
	mkdirSync(path.join(root, "pi", "extensions", "subagents"), {
		recursive: true,
	});
	writeFileSync(
		path.join(root, "pi", "extensions", "subagents", "agent-receiver.ts"),
		"// dummy receiver\n",
	);
	writeFileSync(path.join(root, "pi", "auth.json"), "{}\n");
	writeFileSync(
		path.join(root, "agents", "tester", "AGENT.md"),
		definitionText,
	);
	if (mcpConfig !== undefined) {
		writeFileSync(path.join(root, "pi", "mcp.json"), JSON.stringify(mcpConfig));
	}
	// State dir under a fake XDG home using the same ws-hash derivation
	// as agentStateDir, so the bench agents regression below finds the
	// TS-written registry.
	const xdg = path.join(root, "xdg");
	const wsHash = createHash("sha256").update(root).digest("hex").slice(0, 16);
	const stateDir = path.join(xdg, "agent-workspace", "agents", `ws-${wsHash}`);
	mkdirSync(stateDir, { recursive: true });
	const surface = new FakeSurface();
	cleanups.push(async () => {
		await surface.closeAll();
		rmSync(root, { recursive: true, force: true });
	});
	return { root, stateDir, xdg, surface };
}

function registryPath(stateDir: string, context: string): string {
	return path.join(stateDir, `tester--${context}.json`);
}

function throwsPermanent<T>(fn: () => T, pattern: RegExp) {
	try {
		fn();
	} catch (error) {
		assert.ok(
			error instanceof LauncherError,
			`expected LauncherError, got ${String(error)}`,
		);
		assert.equal(error.permanent, true, `expected permanent: ${error.message}`);
		assert.match(error.message, pattern);
		return;
	}
	assert.fail(`expected permanent LauncherError matching ${pattern}`);
}

describe("parseDefinition", () => {
	test("inline lists, scalar unquoting, and body", () => {
		const def = parseDefinition(
			ValidDefWith(`subagent:\n  tools: [read, 'grep', "find"]`).replace(
				"description: Test subagent",
				'description: "quoted desc"',
			),
		);
		assert.deepEqual(def.tools, ["read", "grep", "find"]);
		assert.equal(def.description, "quoted desc");
		assert.equal(def.name, "tester");
		assert.equal(def.model, "test/model");
		assert.match(def.body, /You are tester\./);
		assert.equal(def.toolsPresent, true);
		assert.equal(def.skillsPresent, false);
	});

	test("block lists for tools and harness_override", () => {
		const def = parseDefinition(`---
name: tester
model: m
subagent:
  tools:
    - read
    - grep
harness_override:
  - --foo
  - bar
---
body
`);
		assert.deepEqual(def.tools, ["read", "grep"]);
		assert.deepEqual(def.harnessOverride, ["--foo", "bar"]);
	});

	test("present-but-empty lists set presence flags only", () => {
		const def = parseDefinition(`---
name: tester
model: m
skills: []
subagent:
  mcp: []
---
body
`);
		assert.equal(def.skillsPresent, true);
		assert.deepEqual(def.skills, []);
		assert.equal(def.mcpPresent, true);
		assert.deepEqual(def.mcp, []);
	});

	test("yaml scalars: numeric max_turns normalizes, folded description works", () => {
		const def = parseDefinition(`---
name: tester
model: m
subagent:
  max_turns: 42
description: >
  folded
  text
---
body
`);
		assert.equal(def.maxTurns, "42");
		assert.equal(def.description, "folded text\n");
	});

	test("malformed yaml, duplicate keys, and non-mapping frontmatter are permanent parse failures", () => {
		throwsPermanent(
			() => parseDefinition("---\nname: tester\nname: other\n---\nbody\n"),
			/cannot parse agent definition frontmatter/,
		);
		throwsPermanent(
			() => parseDefinition("---\ntools: [read,\n---\nbody\n"),
			/cannot parse agent definition frontmatter/,
		);
		throwsPermanent(
			() => parseDefinition("---\nhello\n---\nbody\n"),
			/frontmatter must be a mapping/,
		);
		throwsPermanent(
			() =>
				parseDefinition(
					"---\nname: tester\nsubagent:\n  tools:\n    read: true\n---\nbody\n",
				),
			/tools must be a list/,
		);
	});

	test("missing or unclosed fences are permanent parse failures", () => {
		throwsPermanent(
			() => parseDefinition("just a body\n"),
			/missing opening ---/,
		);
		throwsPermanent(
			() => parseDefinition("---\nname: tester\n"),
			/missing closing ---/,
		);
	});

	test("non-native YAML types are permanent parse failures", () => {
		throwsPermanent(
			() => parseDefinition(wrapFrontmatter("subagent:\n  tools: read, grep")),
			/tools must be a list/,
		);
		throwsPermanent(
			() =>
				parseDefinition(wrapFrontmatter('subagent:\n  tools: "[read, grep]"')),
			/tools must be a list/,
		);
		throwsPermanent(
			() => parseDefinition(wrapFrontmatter("subagent:\n  tools: [read, 5]")),
			/tools items must be strings/,
		);
		throwsPermanent(
			() => parseDefinition(wrapFrontmatter('subagent:\n  max_turns: "40"')),
			/max_turns must be an integer/,
		);
		throwsPermanent(
			() => parseDefinition("---\nname: tester\nmodel: 123\n---\nbody\n"),
			/model must be a string/,
		);
		throwsPermanent(
			() => parseDefinition(wrapFrontmatter("thinking: true")),
			/thinking must be a string/,
		);
	});

	test("legacy top-level guardrail keys name their subagent path", () => {
		for (const key of ["max_turns", "tools", "mcp"]) {
			throwsPermanent(
				() => parseDefinition(wrapFrontmatter(`${key}: 1`)),
				new RegExp(
					`${key} belongs under subagent: \\(use subagent\\.${key}\\)`,
				),
			);
		}
	});

	test("subagent must be a mapping; unknown subagent keys are rejected", () => {
		for (const fm of ["subagent:", "subagent: []", "subagent: nope"]) {
			throwsPermanent(
				() => parseDefinition(wrapFrontmatter(fm)),
				/subagent must be a mapping/,
			);
		}
		throwsPermanent(
			() => parseDefinition(wrapFrontmatter("subagent:\n  tool: [read]")),
			/unknown field subagent\.tool/,
		);
	});

	test("omitted and empty subagent blocks both mean all defaults", () => {
		for (const text of [wrapFrontmatter(""), wrapFrontmatter("subagent: {}")]) {
			const def = parseDefinition(text);
			assert.equal(def.toolsPresent, false);
			assert.equal(def.mcpPresent, false);
			assert.equal(def.maxTurns, "");
			assert.deepEqual(def.tools, []);
			assert.deepEqual(def.mcp, []);
		}
	});
});

function wrapFrontmatter(fm: string): string {
	return `---\nname: tester\nmodel: m\n${fm}\n---\nbody\n`;
}

function ValidDefWith(extraFrontmatterLine: string): string {
	return `---
name: tester
description: Test subagent
model: test/model
${extraFrontmatterLine}
---
You are tester.
`;
}

function compile(text: string, root = "/ws") {
	return compileDefinition({
		mode: "subagent",
		agentName: "tester",
		text,
		workspaceRoot: root,
		sessionId: "agent-tester-ctx",
	});
}

function compileRoot(text: string, root = "/ws") {
	return compileDefinition({
		mode: "root",
		agentName: "tester",
		text,
		workspaceRoot: root,
	});
}

function writeScopedTools(wsRoot: string, names: Array<string>) {
	return names.map((name) => {
		const dir = path.join(wsRoot, "agents", "tester", "tools");
		mkdirSync(dir, { recursive: true });
		const file = path.join(dir, `${name}.ts`);
		writeFileSync(file, "export default function scopedTool() {}\n");
		return file;
	});
}

function extensionPaths(argv: Array<string>) {
	return argv.flatMap((token, index) =>
		token === "-e" ? [argv[index + 1]] : [],
	);
}

describe("compileDefinition validation", () => {
	test("name mismatch is permanent", () => {
		throwsPermanent(
			() => compile(VALID_DEF.replace("name: tester", "name: other")),
			/does not match folder/,
		);
	});

	test("missing model is permanent", () => {
		throwsPermanent(
			() => compile(VALID_DEF.replace("model: test/model\n", "")),
			/has no model/,
		);
	});

	test("unknown keys including legacy mode are ignored", () => {
		const compiled = compile(
			VALID_DEF.replace("model:", "mode: ephemeral\nmodel:"),
		);
		assert.equal(compiled.definition.model, "test/model");
	});

	test("invalid thinking is permanent", () => {
		throwsPermanent(
			() => compile(VALID_DEF.replace("thinking: low", "thinking: turbo")),
			/invalid thinking level/,
		);
	});

	test("invalid max_turns is permanent", () => {
		throwsPermanent(
			() => compile(VALID_DEF.replace("max_turns: 40", "max_turns: 0")),
			/invalid max_turns 0/,
		);
		throwsPermanent(
			() => compile(VALID_DEF.replace("max_turns: 40", "max_turns: 1000000")),
			/invalid max_turns/,
		);
		throwsPermanent(
			() => compile(VALID_DEF.replace("max_turns: 40", "max_turns: 1.5")),
			/invalid max_turns 1\.5/,
		);
	});

	test("unknown skill is permanent", () => {
		throwsPermanent(
			() =>
				compile(
					VALID_DEF.replace(
						"thinking: low\n",
						"thinking: low\nskills: [no-such-skill]\n",
					),
					"/nonexistent-ws-root",
				),
			/names unknown skill no-such-skill/,
		);
	});

	test("argv shape: session, model, thinking, tools, body, exclusions, receiver", () => {
		const compiled = compile(VALID_DEF);
		assert.deepEqual(compiled.argv.slice(0, 7), [
			"pi",
			"--session-id",
			"agent-tester-ctx",
			"--model",
			"test/model",
			"--thinking",
			"low",
		]);
		const toolsIdx = compiled.argv.indexOf("--tools");
		assert.equal(compiled.argv[toolsIdx + 1], "read,grep");
		const bodyIdx = compiled.argv.indexOf("--append-system-prompt");
		assert.equal(compiled.argv[bodyIdx + 1], "You are tester.");
		const excludeIdx = compiled.argv.indexOf("--exclude-tools");
		assert.match(compiled.argv[excludeIdx + 1], /talk_to_agent/);
		assert.ok(
			!compiled.argv.includes("-e"),
			"receiver loads via extension auto-discovery, not an explicit -e flag (which double-loaded it)",
		);
	});

	test("explicit allowlists compile as declared; no allowlist keeps Pi defaults", () => {
		const noTools = compile(ValidDefWith(""));
		assert.equal(noTools.toolsCsv, "");
		assert.ok(
			!noTools.argv.includes("--tools"),
			"no --tools restriction: Pi defaults apply",
		);
		const withTools = compile(ValidDefWith("subagent:\n  tools: [read, grep]"));
		assert.equal(withTools.toolsCsv, "read,grep");
		// request_input is rejected as a permanent definition error.
		assert.throws(
			() => compile(ValidDefWith("subagent:\n  tools: [read, request_input]")),
			/retired tool request_input/,
		);
	});

	test("present-but-empty tools means no tools; absent tools keeps defaults", () => {
		const emptyTools = compile(ValidDefWith("subagent:\n  tools: []"));
		assert.ok(emptyTools.argv.includes("--no-tools"));
		assert.ok(!emptyTools.argv.includes("--tools"));
		assert.equal(emptyTools.toolsCsv, "");

		const emptyBoth = compile(
			ValidDefWith("subagent:\n  tools: []\n  mcp: []"),
		);
		assert.ok(emptyBoth.argv.includes("--no-tools"));
		assert.ok(emptyBoth.argv.includes("--no-mcp"));

		const rootEmpty = compileRoot(ValidDefWith("subagent:\n  tools: []"));
		assert.ok(
			!rootEmpty.argv.includes("--no-tools"),
			"root launch ignores the empty tools list like every guardrail",
		);
	});

	test("empty tools with named mcp servers is permanent in both modes; absent tools with mcp stays valid", () => {
		const combo = ValidDefWith("subagent:\n  tools: []\n  mcp: [alpha-srv]");
		throwsPermanent(() => compile(combo), /subagent\.tools is empty/);
		throwsPermanent(() => compileRoot(combo), /subagent\.tools is empty/);

		const ws = makeWorkspace(ValidDefWith("subagent:\n  mcp: [alpha-srv]"), {
			mcpServers: { "alpha-srv": {}, beta: {} },
		});
		const compiled = compileDefinition({
			mode: "subagent",
			agentName: "tester",
			text: readFileSync(
				path.join(ws.root, "agents", "tester", "AGENT.md"),
				"utf8",
			),
			workspaceRoot: ws.root,
			sessionId: "s",
		});
		assert.ok(!compiled.argv.includes("--no-tools"));
		assert.equal(compiled.toolsCsv, "");
	});

	test("codemode excluded unless listed in tools", () => {
		const excluded = (compiled: ReturnType<typeof compile>) =>
			compiled.argv[compiled.argv.indexOf("--exclude-tools") + 1].split(",");
		assert.ok(excluded(compile(VALID_DEF)).includes("codemode"));
		assert.ok(
			excluded(compile(ValidDefWith(""))).includes("codemode"),
			"no-tools definitions keep Pi defaults but still exclude codemode",
		);
		const withCodemode = compile(
			VALID_DEF.replace("tools: [read, grep]", "tools: [read, grep, codemode]"),
		);
		assert.equal(withCodemode.toolsCsv, "read,grep,codemode");
		const ex = excluded(withCodemode);
		assert.ok(!ex.includes("codemode"));
		assert.ok(ex.includes("talk_to_agent"), "delegation stays excluded");
	});

	test("skills present-but-empty disables discovery with --no-skills", () => {
		const compiled = compile(
			VALID_DEF.replace("thinking: low\n", "thinking: low\nskills: []\n"),
		);
		assert.ok(compiled.argv.includes("--no-skills"));
		assert.ok(!compiled.argv.includes("--skill"));
	});

	test("private skills load additively, sorted, alongside discovery", () => {
		const ws = makeWorkspace();
		for (const skill of ["beta", "alpha"]) {
			const dir = path.join(ws.root, "agents", "tester", "skills", skill);
			mkdirSync(dir, { recursive: true });
			writeFileSync(path.join(dir, "SKILL.md"), `# ${skill}\n`);
		}
		writeFileSync(
			path.join(ws.root, "agents", "tester", "skills", "stray.txt"),
			"not a skill\n",
		);
		const compiled = compile(VALID_DEF, ws.root);
		const expected = ["alpha", "beta"].map((skill) =>
			path.join(ws.root, "agents", "tester", "skills", skill),
		);
		assert.deepEqual(compiled.skillPaths, expected);
		assert.ok(!compiled.argv.includes("--no-skills"));
		assert.deepEqual(
			compiled.argv.filter((token) =>
				token.includes(path.join("skills", "alpha")),
			),
			[expected[0]],
		);
	});

	test("private skills still load when skills: disables discovery", () => {
		const ws = makeWorkspace();
		const dir = path.join(ws.root, "agents", "tester", "skills", "alpha");
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "SKILL.md"), "# alpha\n");
		const compiled = compile(
			VALID_DEF.replace("thinking: low\n", "thinking: low\nskills: []\n"),
			ws.root,
		);
		assert.ok(compiled.argv.includes("--no-skills"));
		assert.deepEqual(compiled.skillPaths, [dir]);
		const skillIdx = compiled.argv.indexOf("--skill");
		assert.equal(compiled.argv[skillIdx + 1], dir);
	});

	test("scoped tools load additively in both modes, sorted; stems join the subagent allowlist", () => {
		const ws = makeWorkspace();
		const expected = [
			path.join(ws.root, "agents", "tester", "tools", "alpha_tool.ts"),
			path.join(ws.root, "agents", "tester", "tools", "beta_tool.ts"),
		];
		writeScopedTools(ws.root, ["beta_tool", "alpha_tool"]);
		writeFileSync(
			path.join(ws.root, "agents", "tester", "tools", "stray.txt"),
			"not a tool\n",
		);
		mkdirSync(path.join(ws.root, "agents", "tester", "tools", "nested"), {
			recursive: true,
		});
		writeFileSync(
			path.join(ws.root, "agents", "tester", "tools", "nested", "deep_tool.ts"),
			"export default function deepTool() {}\n",
		);
		const sub = compile(VALID_DEF, ws.root);
		assert.deepEqual(extensionPaths(sub.argv), expected);
		assert.equal(sub.toolsCsv, "read,grep,alpha_tool,beta_tool");
		assert.equal(
			sub.argv[sub.argv.indexOf("--tools") + 1],
			"read,grep,alpha_tool,beta_tool",
		);
		const root = compileRoot(VALID_DEF, ws.root);
		assert.deepEqual(extensionPaths(root.argv), expected);
		assert.ok(!root.argv.includes("--tools"));
		assert.equal(root.toolsCsv, "");
	});

	test("absent subagent.tools keeps Pi defaults in argv; scoped stems still reach the permission allowlist", () => {
		const ws = makeWorkspace();
		const [file] = writeScopedTools(ws.root, ["alpha_tool"]);
		const compiled = compile(
			VALID_DEF.replace("  tools: [read, grep]\n", ""),
			ws.root,
		);
		assert.deepEqual(extensionPaths(compiled.argv), [file]);
		assert.ok(!compiled.argv.includes("--tools"));
		assert.equal(compiled.toolsCsv, "alpha_tool");
	});

	test("present-but-empty tools with scoped tools selects only scoped tools and disables MCP once", () => {
		const ws = makeWorkspace();
		writeScopedTools(ws.root, ["alpha_tool"]);
		const compiled = compile(ValidDefWith("subagent:\n  tools: []"), ws.root);
		assert.ok(!compiled.argv.includes("--no-tools"));
		assert.equal(compiled.argv.filter((t) => t === "--no-mcp").length, 1);
		assert.equal(
			compiled.argv[compiled.argv.indexOf("--tools") + 1],
			"alpha_tool",
		);
		assert.equal(compiled.toolsCsv, "alpha_tool");
		const alsoMcpEmpty = compile(
			ValidDefWith("subagent:\n  tools: []\n  mcp: []"),
			ws.root,
		);
		assert.equal(alsoMcpEmpty.argv.filter((t) => t === "--no-mcp").length, 1);
	});

	test("invalid or reserved scoped tool names are permanent", () => {
		const bad = makeWorkspace();
		writeScopedTools(bad.root, ["BadTool"]);
		throwsPermanent(
			() => compile(VALID_DEF, bad.root),
			/invalid scoped tool name/,
		);
		const prefixed = makeWorkspace();
		writeScopedTools(prefixed.root, ["mcp__alpha"]);
		throwsPermanent(
			() => compile(VALID_DEF, prefixed.root),
			/invalid scoped tool name/,
		);
		const reserved = makeWorkspace();
		writeScopedTools(reserved.root, ["read"]);
		throwsPermanent(() => compile(VALID_DEF, reserved.root), /reserved/);
		const excluded = makeWorkspace();
		writeScopedTools(excluded.root, ["talk_to_agent"]);
		throwsPermanent(() => compile(VALID_DEF, excluded.root), /reserved/);
	});

	test("mcp empty disables servers; selected server augments tools; unknown server is permanent", () => {
		const ws = makeWorkspace(
			VALID_DEF.replace("  tools:", "  mcp: []\n  tools:"),
		);
		const noMcp = compileDefinition({
			mode: "subagent",
			agentName: "tester",
			text: readFileSync(
				path.join(ws.root, "agents", "tester", "AGENT.md"),
				"utf8",
			),
			workspaceRoot: ws.root,
			sessionId: "s",
		});
		assert.ok(noMcp.argv.includes("--no-mcp"));

		const ws2 = makeWorkspace(
			VALID_DEF.replace("  tools:", "  mcp: [alpha-srv]\n  tools:"),
			{
				mcpServers: { "alpha-srv": {}, beta: {} },
			},
		);
		const text2 = readFileSync(
			path.join(ws2.root, "agents", "tester", "AGENT.md"),
			"utf8",
		);
		const compiled2 = compileDefinition({
			mode: "subagent",
			agentName: "tester",
			text: text2,
			workspaceRoot: ws2.root,
			sessionId: "s",
		});
		assert.equal(compiled2.toolsCsv, "read,grep,mcp__alpha_srv__*");

		throwsPermanent(
			() =>
				compile(
					VALID_DEF.replace("  tools:", "  mcp: [ghost]\n  tools:"),
					ws2.root,
				),
			/names unknown MCP server ghost/,
		);
	});

	test("mcp absent disables servers; named MCP tools without a listed server are permanent", () => {
		const servers = { "alpha-srv": {}, beta: {} };
		const ws = makeWorkspace(VALID_DEF, { mcpServers: servers });
		const compiled = compile(VALID_DEF, ws.root);
		assert.ok(compiled.argv.includes("--no-mcp"));
		assert.equal(compiled.toolsCsv, "read,grep");

		throwsPermanent(
			() =>
				compile(
					VALID_DEF.replace(
						"tools: [read, grep]",
						"tools: [read, codemode, mcp__alpha_srv__read]",
					),
					ws.root,
				),
			/does not list its server/,
		);
		throwsPermanent(
			() =>
				compile(
					VALID_DEF.replace(
						"tools: [read, grep]",
						"mcp: [alpha-srv]\n  tools: [read, mcp__beta__read]",
					),
					ws.root,
				),
			/not listed in subagent\.mcp/,
		);
	});

	test("mcp exact tool entries take precedence over the server grant wildcard", () => {
		const servers = { "alpha-srv": {}, beta: {} };
		const withGrant = (tools: string, mcp: string) =>
			VALID_DEF.replace(
				"  tools: [read, grep]",
				`  mcp: ${mcp}\n  tools: ${tools}`,
			);
		const compileWith = (text: string) => {
			const ws = makeWorkspace(text, { mcpServers: servers });
			return compile(text, ws.root);
		};

		// (a) Exact entries + same-server grant: no wildcard appended.
		const exact = compileWith(
			withGrant(
				"[read, codemode, mcp__alpha_srv__read, mcp__alpha_srv__search]",
				"[alpha-srv]",
			),
		);
		assert.equal(
			exact.toolsCsv,
			"read,codemode,mcp__alpha_srv__read,mcp__alpha_srv__search",
		);

		// (b) Mixed servers: wildcard only for the bare-granted server.
		const mixed = compileWith(
			withGrant("[read, mcp__alpha_srv__read]", "[alpha-srv, beta]"),
		);
		assert.equal(mixed.toolsCsv, "read,mcp__alpha_srv__read,mcp__beta__*");

		// (c) User-supplied wildcard + grant: single wildcard entry.
		const wildcard = compileWith(
			withGrant("[read, mcp__alpha_srv__*]", "[alpha-srv]"),
		);
		assert.equal(wildcard.toolsCsv, "read,mcp__alpha_srv__*");

		// (d) Unknown server still permanent-errors despite exact entries.
		const ws = makeWorkspace(VALID_DEF, { mcpServers: servers });
		throwsPermanent(
			() => compile(withGrant("[read, mcp__ghost__read]", "[ghost]"), ws.root),
			/names unknown MCP server ghost/,
		);
	});

	test("root mode: tools/mcp scoping ignored entirely; subagent argv unchanged", () => {
		const root = compileRoot(VALID_DEF);
		assert.equal(root.argv[0], "pi");
		assert.equal(root.toolsCsv, "");
		for (const flag of [
			"--session-id",
			"--tools",
			"--exclude-tools",
			"--no-mcp",
		]) {
			assert.ok(!root.argv.includes(flag), `${flag} leaked into root argv`);
		}
		assert.ok(!root.argv.join(" ").includes("a2a_call"));

		const sub = compile(VALID_DEF);
		assert.equal(sub.toolsCsv, "read,grep");
		assert.deepEqual(sub.argv, [
			"pi",
			"--session-id",
			"agent-tester-ctx",
			"--model",
			"test/model",
			"--thinking",
			"low",
			"--no-mcp",
			"--tools",
			"read,grep",
			"--append-system-prompt",
			"You are tester.",
			"--exclude-tools",
			"talk_to_agent,tool_search,a2a_call,a2a_discover,a2a_peers,a2a_list,a2a_status,a2a_orchestrate,codemode",
		]);
	});

	test("root mode: codemode, mcp selection, and unknown servers do not affect argv", () => {
		for (const text of [
			VALID_DEF.replace("tools: [read, grep]", "tools: [read, codemode]"),
			VALID_DEF.replace("  tools:", "  mcp: []\n  tools:"),
			VALID_DEF.replace("  tools: [read, grep]\n", ""),
			VALID_DEF.replace("  tools:", "  mcp: [ghost]\n  tools:"),
		]) {
			const compiled = compileRoot(text);
			assert.equal(compiled.toolsCsv, "");
			assert.ok(!compiled.argv.includes("--tools"));
			assert.ok(!compiled.argv.includes("--exclude-tools"));
			assert.ok(!compiled.argv.includes("--no-mcp"));
		}

		const ws = makeWorkspace(
			VALID_DEF.replace("  tools:", "  mcp: [alpha-srv]\n  tools:"),
			{ mcpServers: { "alpha-srv": {} } },
		);
		const text = readFileSync(
			path.join(ws.root, "agents", "tester", "AGENT.md"),
			"utf8",
		);
		const withMcp = compileDefinition({
			mode: "root",
			agentName: "tester",
			text,
			workspaceRoot: ws.root,
		});
		assert.equal(withMcp.toolsCsv, "");
		assert.ok(!withMcp.argv.join(" ").includes("mcp__alpha_srv"));
	});
	test("root mode: skills, harness_override, and max_turns validation carry over; private skills load", () => {
		const ws = makeWorkspace();
		const dir = path.join(ws.root, "agents", "tester", "skills", "alpha");
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "SKILL.md"), "# alpha\n");
		const text =
			"---\nname: tester\ndescription: d\nmodel: test/model\n" +
			"skills: []\nharness_override: [--flag, value]\nsubagent:\n  tools: [read]\n---\nbody\n";
		const compiled = compileRoot(text, ws.root);
		assert.ok(compiled.argv.includes("--no-skills"));
		assert.deepEqual(compiled.skillPaths, [dir]);
		const overrideIdx = compiled.argv.indexOf("--flag");
		assert.equal(compiled.argv[overrideIdx + 1], "value");

		throwsPermanent(
			() => compileRoot(VALID_DEF.replace("max_turns: 40", "max_turns: 0")),
			/invalid max_turns 0/,
		);
	});

	test("listAgentDefinitions lists launchable folders sorted, skipping invalid names and missing files", () => {
		const ws = makeWorkspace();
		writeFileSync(
			path.join(ws.root, "agents", "tester", "AGENT.md"),
			VALID_DEF,
		);
		mkdirSync(path.join(ws.root, "agents", "alpha"), { recursive: true });
		writeFileSync(
			path.join(ws.root, "agents", "alpha", "AGENT.md"),
			VALID_DEF.replace("name: tester", "name: alpha"),
		);
		mkdirSync(path.join(ws.root, "agents", "broken"), { recursive: true });
		writeFileSync(
			path.join(ws.root, "agents", "broken", "AGENT.md"),
			"not frontmatter\n",
		);
		mkdirSync(path.join(ws.root, "agents", "Bad Name"), { recursive: true });
		writeFileSync(
			path.join(ws.root, "agents", "Bad Name", "AGENT.md"),
			VALID_DEF,
		);
		mkdirSync(path.join(ws.root, "agents", "empty"), { recursive: true });
		const listed = listAgentDefinitions(ws.root);
		assert.deepEqual(
			listed.map((entry) => entry.name),
			["alpha", "broken", "tester"],
		);
		assert.equal(listed[0].description, "Test subagent");
		assert.equal(listed[1].description, "");
		assert.match(listed[2].definitionPath, /agents\/tester\/AGENT\.md$/);
		assert.deepEqual(listAgentDefinitions(path.join(ws.root, "nope")), []);
	});
});

function gitOk(cwd: string, args: Array<string>) {
	const res = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
}

function makeGitWorktrees() {
	const parent = mkdtempSync(path.join(tmpdir(), "agent-launcher-git-"));
	cleanups.push(() => rmSync(parent, { recursive: true, force: true }));
	const repo = path.join(parent, "repo");
	const worktree = path.join(parent, "repo-feature");
	mkdirSync(repo);
	const git = gitOk;
	git(repo, ["init", "-b", "main"]);
	git(repo, ["config", "user.email", "test@example.com"]);
	git(repo, ["config", "user.name", "Test"]);
	writeFileSync(path.join(repo, "file.txt"), "hi\n");
	git(repo, ["add", "file.txt"]);
	git(repo, ["commit", "-m", "init"]);
	git(repo, ["worktree", "add", "-b", "feat/feature", worktree]);
	return { repo, worktree };
}

async function rejectsPermanent(promise: Promise<unknown>, pattern: RegExp) {
	await assert.rejects(promise, (err: unknown) => {
		assert.ok(
			err instanceof LauncherError,
			`expected LauncherError, got ${String(err)}`,
		);
		assert.equal(err.permanent, true, `expected permanent: ${err.message}`);
		assert.match(err.message, pattern);
		return true;
	});
}

describe("worktree selector", () => {
	test("basename and exact path resolve to the realpathed worktree", async () => {
		const { repo, worktree } = makeGitWorktrees();
		assert.equal(
			await resolveWorktreeSelector("repo-feature", repo),
			realpathSync(worktree),
		);
		assert.equal(
			await resolveWorktreeSelector(worktree, repo),
			realpathSync(worktree),
		);
	});

	test("unknown selector lists candidates; non-git cwd fails clearly", async () => {
		const { repo } = makeGitWorktrees();
		const plain = mkdtempSync(path.join(tmpdir(), "agent-launcher-plain-"));
		cleanups.push(() => rmSync(plain, { recursive: true, force: true }));
		await rejectsPermanent(
			resolveWorktreeSelector("nope", repo),
			/unknown worktree 'nope'; available worktrees: repo, repo-feature/,
		);
		await rejectsPermanent(
			resolveWorktreeSelector("repo-feature", plain),
			/requires a git working tree/,
		);
	});

	test("deleted worktree directory fails permanently instead of a raw fs error", async () => {
		const { repo, worktree } = makeGitWorktrees();
		rmSync(worktree, { recursive: true, force: true });
		await rejectsPermanent(
			resolveWorktreeSelector("repo-feature", repo),
			/not a readable directory/,
		);
	});

	test("pane spawns in the selected worktree, registry records cwd, live mismatch errors without closing", async () => {
		const ws = makeWorkspace();
		const { repo, worktree } = makeGitWorktrees();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
			callerCwd: repo,
			worktree: "repo-feature",
		};
		const info = await ensureSubagent("tester", "ctx-wt", opts);
		const pane = ws.surface.panes.get(info.pane!)!;
		assert.equal(pane.cwd, realpathSync(worktree));
		assert.equal(
			readRegistry(registryPath(ws.stateDir, "ctx-wt")).cwd,
			realpathSync(worktree),
		);

		const reused = await ensureSubagent("tester", "ctx-wt", opts);
		assert.equal(reused.reused, true);
		assert.equal(ws.surface.panes.size, 1);

		const bound = await ensureSubagent("tester", "ctx-wt", {
			...opts,
			worktree: undefined,
		});
		assert.equal(bound.reused, true);
		assert.equal(bound.pane, info.pane);
		assert.equal(ws.surface.panes.size, 1);

		await rejectsPermanent(
			ensureSubagent("tester", "ctx-wt", { ...opts, worktree: "repo" }),
			/is running in .*pass the same worktree/,
		);
		assert.deepEqual(ws.surface.closed, []);
		assert.equal(ws.surface.panes.size, 1);
	});
});

describe("ensureSubagent lifecycle", () => {
	test("spawns, persists registry (0600), returns token; second call reuses", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		const info = await ensureSubagent("tester", "ctx-spawn", opts);
		assert.equal(info.reused, false);
		assert.match(info.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
		assert.match(info.token, /^[0-9a-f]{64}$/);
		assert.equal(info.pane, "terminal_1");

		const pane = ws.surface.panes.get("terminal_1")!;
		assert.equal(pane.env.AGENT_DEPTH, "1");
		assert.equal(pane.env.PI_SUBAGENT_CHILD, "1");
		assert.equal(pane.env.AGENT_TOKEN, info.token);
		assert.equal(pane.env.AGENT_WORKSPACE_DIR, ws.root);
		assert.ok(pane.argv.includes("--session-id"));
		assert.ok(pane.argv.includes("agent-tester-ctx-spawn"));

		const regFile = registryPath(ws.stateDir, "ctx-spawn");
		assert.equal(statSync(regFile).mode & 0o777, 0o600);
		const reg = parseJsonObject(readFileSync(regFile, "utf8"));
		assert.equal(typeof reg.port, "number");
		assert.equal(reg.paneId, "terminal_1");
		assert.equal(reg.name, "tester");
		assert.equal(reg.context, "ctx-spawn");
		assert.ok(
			!existsSync(`${regFile.replace(/\.json$/, "")}.lock.d`),
			"instance lock released",
		);

		// bench agents regression: the node entry parses the TS-written
		// registry through the shared registry lib.
		const agentsEnv: NodeJS.ProcessEnv = {
			...process.env,
			AGENT_WORKSPACE_DIR: ws.root,
			XDG_STATE_HOME: ws.xdg,
		};
		delete agentsEnv.SURFACE_BIN;
		// Async exec: the in-process fake health server must stay able to
		// answer the child's health fetch (sync exec would starve it until
		// the child's 2s fetch timeout, adding ~2s to this test).
		const { stdout: agentsOut } = await execFileAsync(
			path.join(repoRoot, "bin", "bench-commands", "agents"),
			["--json"],
			{ encoding: "utf8", env: agentsEnv },
		);
		const parsedRows: unknown = JSON.parse(agentsOut);
		assert.ok(
			Array.isArray(parsedRows),
			`bench agents output is not a JSON array: ${agentsOut}`,
		);
		const rows = parsedRows.filter(isBenchAgentRow);
		const row = rows.find((r) => r.subagent === "tester--ctx-spawn");
		assert.ok(row, `bench agents row missing: ${agentsOut}`);
		const port = info.endpoint.split(":").at(-1);
		assert.equal(row.name, "tester");
		assert.equal(row.context, "ctx-spawn");
		assert.equal(row.port, port);
		assert.equal(row.pane, "terminal_1");

		const reused = await ensureSubagent("tester", "ctx-spawn", opts);
		assert.equal(reused.reused, true);
		assert.equal(reused.endpoint, info.endpoint);
		assert.equal(ws.surface.panes.size, 1);
	});

	test("definition change reuses the live pane (applies at next fresh launch)", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		const first = await ensureSubagent("tester", "ctx-defchange", opts);
		writeFileSync(
			path.join(ws.root, "agents", "tester", "AGENT.md"),
			VALID_DEF.replace("model: test/model", "model: other/model"),
		);
		const second = await ensureSubagent("tester", "ctx-defchange", opts);
		assert.equal(second.reused, true);
		assert.equal(second.endpoint, first.endpoint);
		assert.equal(second.pane, first.pane);
		assert.deepEqual(ws.surface.closed, []);
		assert.equal(ws.surface.panes.size, 1);
	});

	test("workspace pi/ with auth.json becomes the pane agent dir and is recorded", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		const info = await ensureSubagent("tester", "ctx-agentdir", opts);
		const pane = ws.surface.panes.get(info.pane!)!;
		assert.equal(pane.env.PI_CODING_AGENT_DIR, path.join(ws.root, "pi"));
		const reg = parseJsonObject(
			readFileSync(registryPath(ws.stateDir, "ctx-agentdir"), "utf8"),
		);
		assert.equal(reg.agentDir, path.join(ws.root, "pi"));
	});

	test("workspace pi/ without auth.json fails clearly and spawns nothing", async () => {
		const ws = makeWorkspace();
		rmSync(path.join(ws.root, "pi", "auth.json"));
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		await assert.rejects(
			ensureSubagent("tester", "ctx-noauth", opts),
			(err: unknown) => {
				assert.ok(
					err instanceof LauncherError,
					`expected LauncherError, got ${String(err)}`,
				);
				assert.equal(err.permanent, true);
				assert.match(err.message, /has no auth\.json/);
				return true;
			},
		);
		assert.equal(ws.surface.panes.size, 0);
	});

	test("registry recorded under a foreign agent dir is closed and respawned", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		const first = await ensureSubagent("tester", "ctx-foreign", opts);
		const regFile = registryPath(ws.stateDir, "ctx-foreign");
		const reg = parseJsonObject(readFileSync(regFile, "utf8"));
		reg.agentDir = "/foreign/agent-dir";
		writeFileSync(regFile, `${JSON.stringify(reg, null, 2)}\n`);
		const second = await ensureSubagent("tester", "ctx-foreign", opts);
		assert.equal(second.reused, false);
		assert.equal(second.endpoint, first.endpoint);
		assert.notEqual(second.pane, first.pane);
		assert.ok(ws.surface.closed.includes(first.pane!), "old pane closed");
		assert.equal(ws.surface.panes.size, 1);
		assert.equal(
			ws.surface.panes.get(second.pane!)!.env.PI_CODING_AGENT_DIR,
			path.join(ws.root, "pi"),
		);
	});

	test("parallel distinct contexts get distinct panes, ports, and tokens", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		const [a, b] = await Promise.all([
			ensureSubagent("tester", "ctx-a", opts),
			ensureSubagent("tester", "ctx-b", opts),
		]);
		assert.notEqual(a.endpoint, b.endpoint);
		assert.notEqual(a.pane, b.pane);
		assert.notEqual(a.token, b.token);
		assert.equal(ws.surface.panes.size, 2);
	});

	test("readiness failure closes the pane, removes the registry, and is retryable", async () => {
		const ws = makeWorkspace();
		ws.surface.startServer = false;
		await assert.rejects(
			ensureSubagent("tester", "ctx-noready", {
				workspaceRoot: ws.root,
				surface: ws.surface,
				stateDir: ws.stateDir,
				readyTimeoutMs: 400,
			}),
			(err: unknown) => {
				assert.ok(err instanceof LauncherError);
				assert.equal(err.permanent, false);
				assert.match(err.message, /did not become ready/);
				return true;
			},
		);
		assert.equal(ws.surface.panes.size, 0);
		assert.ok(!existsSync(registryPath(ws.stateDir, "ctx-noready")));
	});

	test("abort while waiting on a live lock leaves the foreign lock untouched", async () => {
		const ws = makeWorkspace();
		const lockDir = path.join(ws.stateDir, "tester--ctx-lock.lock.d");
		mkdirSync(lockDir, { recursive: true });
		writeFileSync(
			path.join(lockDir, "owner"),
			`${process.pid} foreign-token\n`,
		);
		const controller = new AbortController();
		const pending = ensureSubagent("tester", "ctx-lock", {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
			signal: controller.signal,
		});
		pending.catch(() => {});
		await new Promise((r) => {
			setTimeout(r, 200);
		});
		controller.abort();
		await assert.rejects(pending, (err: unknown) => {
			assert.ok(err instanceof LauncherError);
			assert.equal(err.kind, "aborted");
			return true;
		});
		assert.ok(existsSync(lockDir), "foreign lock not removed");
		assert.equal(ws.surface.panes.size, 0);
		rmSync(lockDir, { recursive: true, force: true });
	});

	test("live lock holder past the wait deadline times out (retryable)", async () => {
		const ws = makeWorkspace();
		const lockDir = path.join(ws.stateDir, "tester--ctx-blocked.lock.d");
		mkdirSync(lockDir, { recursive: true });
		writeFileSync(
			path.join(lockDir, "owner"),
			`${process.pid} foreign-token\n`,
		);
		await assert.rejects(
			ensureSubagent("tester", "ctx-blocked", {
				workspaceRoot: ws.root,
				surface: ws.surface,
				stateDir: ws.stateDir,
				lockTimeoutMs: 400,
			}),
			(err: unknown) => {
				assert.ok(err instanceof LauncherError);
				assert.equal(err.permanent, false);
				assert.match(
					err.message,
					/timed out waiting for the tester launch lock/,
				);
				return true;
			},
		);
		rmSync(lockDir, { recursive: true, force: true });
	});

	test("idle instance is reaped on the next launch", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		const old = await ensureSubagent("tester", "ctx-old", opts);
		const oldReg = registryPath(ws.stateDir, "ctx-old");
		const past = new Date(Date.now() - 300_000);
		utimesSync(oldReg, past, past);
		await ensureSubagent("tester", "ctx-new", opts);
		assert.ok(ws.surface.closed.includes(old.pane!), "idle pane closed");
		assert.ok(!existsSync(oldReg), "idle registry removed");
	});

	test("corrupt registry (bad port) does not brick the launch", async () => {
		const ws = makeWorkspace();
		const regFile = registryPath(ws.stateDir, "ctx-corrupt");
		writeFileSync(
			regFile,
			JSON.stringify({
				port: -1,
				paneId: "terminal_99",
				name: "tester",
				context: "ctx-corrupt",
				label: "x",
				token: "t",
			}),
		);
		const info = await ensureSubagent("tester", "ctx-corrupt", {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		});
		assert.equal(info.reused, false);
		const reg = readRegistry(regFile);
		assert.ok(
			reg.port && reg.port >= 9921 && reg.port <= 9999,
			`registry rewritten with a valid port, got ${reg.port}`,
		);
	});

	test("readRegistry rejects malformed shapes", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "registry-test-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const file = path.join(dir, "x.json");
		const valid = {
			port: 9921,
			paneId: "terminal_1",
			name: "tester",
			context: "c",
			label: "l",
			token: "tok",
		};
		writeRegistry(file, valid);
		assert.deepEqual(readRegistry(file), valid);
		for (const bad of [
			"not json",
			JSON.stringify({ ...valid, port: -1 }),
			JSON.stringify({ ...valid, port: "9921" }),
			JSON.stringify({ ...valid, port: 9921.5 }),
			JSON.stringify({ ...valid, paneId: 42 }),
			JSON.stringify({ ...valid, token: "" }),
			JSON.stringify({ port: 9921 }),
			"[1,2]",
		]) {
			writeFileSync(file, bad);
			assert.deepEqual(readRegistry(file), {}, `rejects: ${bad.slice(0, 40)}`);
		}
	});

	test("readRegistry rejects unknown extra fields", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "registry-test-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const file = path.join(dir, "x.json");
		writeFileSync(
			file,
			JSON.stringify({
				port: 9921,
				paneId: "terminal_1",
				name: "tester",
				context: "c",
				label: "l",
				token: "tok",
				mystery: "x",
			}),
		);
		assert.deepEqual(readRegistry(file), {});
	});

	test("validation: depth cap, invalid name/context are permanent", async () => {
		const ws = makeWorkspace();
		const opts = {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
		};
		process.env.AGENT_DEPTH = "1";
		try {
			await assert.rejects(
				ensureSubagent("tester", "ctx-x", opts),
				/depth cap 1/,
			);
		} finally {
			delete process.env.AGENT_DEPTH;
		}
		await assert.rejects(
			ensureSubagent("Bad Name", "ctx-x", opts),
			/invalid agent name/,
		);
		await assert.rejects(
			ensureSubagent("tester", "bad ctx!", opts),
			/invalid --context/,
		);
		await assert.rejects(
			ensureSubagent("tester", "", opts),
			/--context <id> is required/,
		);
		await assert.rejects(
			ensureSubagent("ghost", "ctx-x", opts),
			/no agent definition/,
		);
	});
});

const execFileAsync = promisify(execFile);

/** File-backed fake surface executable (SURFACE_BIN seam) + health server. */
function writeFakeSurface(root: string): string {
	const binDir = path.join(root, "bin");
	mkdirSync(binDir, { recursive: true });
	writeFileSync(
		path.join(binDir, "health-server.cjs"),
		[
			'const http = require("node:http");',
			"const port = Number(process.argv[2]); const name = process.argv[3]; const instanceId = process.argv[4] || 'fake-instance';",
			"http.createServer((req, res) => {",
			'  if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ name, protocol: "local-wire/1", instanceId })); }',
			"  else { res.writeHead(404); res.end(); }",
			'}).listen(port, "127.0.0.1");',
			"",
		].join("\n"),
	);
	const surfacePath = path.join(binDir, "fake-surface");
	writeFileSync(
		surfacePath,
		[
			"#!/usr/bin/env node",
			'const fs = require("node:fs");',
			'const path = require("node:path");',
			'const { spawn } = require("node:child_process");',
			'const dir = path.join(__dirname, "..");',
			"const verb = process.argv[2];",
			"function parseEnv(args) { const map = {}; let i = args.indexOf('env'); if (i >= 0) { i++; while (i < args.length) { if (args[i] === '-u') { i += 2; continue; } if (/^[A-Z_][A-Z0-9_]*=/.test(args[i])) { const eq = args[i].indexOf('='); map[args[i].slice(0, eq)] = args[i].slice(eq + 1); i++; continue; } break; } } return map; }",
			'if (verb === "list") { try { for (const f of fs.readdirSync(path.join(dir, "panes"))) console.log(f.replace(".json", "")); } catch {} process.exit(0); }',
			'if (verb === "close") { const id = process.argv[3]; const pf = path.join(dir, "panes", id + ".json"); try { const rec = JSON.parse(fs.readFileSync(pf, "utf8")); process.kill(rec.pid, "SIGTERM"); } catch {} try { fs.unlinkSync(pf); } catch {} process.exit(0); }',
			'if (verb === "open-stacked") {',
			"  const args = process.argv.slice(3); const env = parseEnv(args);",
			"  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_SURFACE_DELAY_MS ?? 300));",
			'  fs.mkdirSync(path.join(dir, "panes"), { recursive: true });',
			'  const id = "terminal_" + (fs.readdirSync(path.join(dir, "panes")).length + 1);',
			String.raw`  fs.appendFileSync(path.join(dir, "surface.log"), JSON.stringify({ id, argv: process.argv.slice(2) }) + "\n");`,
			"  const child = spawn(process.execPath, [path.join(__dirname, 'health-server.cjs'), String(env.AGENT_LOCAL_PORT), env.AGENT_NAME, env.AGENT_INSTANCE_ID], { detached: true, stdio: 'ignore' });",
			"  child.unref();",
			'  fs.writeFileSync(path.join(dir, "panes", id + ".json"), JSON.stringify({ pid: child.pid }));',
			"  console.log(id); process.exit(0);",
			"}",
			"process.exit(2);",
			"",
		].join("\n"),
	);
	chmodSync(surfacePath, 0o755);
	return surfacePath;
}

function writeRunner(root: string): string {
	const launcherUrl = pathToFileURL(
		path.join(repoRoot, "pi/extensions/subagents/launcher.ts"),
	).href;
	const runnerPath = path.join(root, "runner.mjs");
	writeFileSync(
		runnerPath,
		`import { ensureSubagent } from ${JSON.stringify(launcherUrl)};\nconst [name, contextId, wsRoot, stateDir] = process.argv.slice(2);\nconst info = await ensureSubagent(name, contextId, { workspaceRoot: wsRoot, stateDir, readyPollMs: process.env.READY_POLL_MS ? Number(process.env.READY_POLL_MS) : undefined });\nconsole.log(JSON.stringify(info));\n`,
	);
	return runnerPath;
}

function killFakePanes(root: string) {
	const panesDir = path.join(root, "panes");
	try {
		for (const f of readdirSync(panesDir)) {
			try {
				const rec: unknown = JSON.parse(
					readFileSync(path.join(panesDir, f), "utf8"),
				);
				if (
					typeof rec === "object" &&
					rec !== null &&
					"pid" in rec &&
					typeof rec.pid === "number"
				) {
					process.kill(rec.pid, "SIGTERM");
				}
			} catch {
				// pane record vanished or is unreadable; nothing to kill
			}
		}
	} catch {
		// no panes directory; nothing to kill
	}
}

async function runEnsureChild(
	runnerPath: string,
	root: string,
	stateDir: string,
	context: string,
	surfaceBin: string,
	opts?: { surfaceDelayMs?: number; readyPollMs?: number },
) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		SURFACE_BIN: surfaceBin,
		AGENT_WORKSPACE_DIR: root,
	};
	delete env.AGENT_DEPTH;
	if (opts?.surfaceDelayMs !== undefined) {
		env.FAKE_SURFACE_DELAY_MS = String(opts.surfaceDelayMs);
	}
	if (opts?.readyPollMs !== undefined) {
		env.READY_POLL_MS = String(opts.readyPollMs);
	}
	const { stdout } = await execFileAsync(
		process.execPath,
		[runnerPath, "tester", context, root, stateDir],
		{
			env,
			timeout: 30_000,
			maxBuffer: 4 * 1024 * 1024,
		},
	);
	const lastLine = stdout.trim().split("\n").at(-1) ?? "{}";
	const parsed: unknown = JSON.parse(lastLine);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("reused" in parsed) ||
		typeof parsed.reused !== "boolean" ||
		!("endpoint" in parsed) ||
		typeof parsed.endpoint !== "string" ||
		!("pane" in parsed) ||
		typeof parsed.pane !== "string"
	) {
		throw new Error(`unexpected ensure-child output: ${lastLine}`);
	}
	return {
		reused: parsed.reused,
		endpoint: parsed.endpoint,
		pane: parsed.pane,
	};
}

function closeServer(server: Server): Promise<void> {
	return new Promise<void>((resolve) => {
		server.close(() => resolve());
	});
}

function listenEphemeral(server: Server): Promise<void> {
	return new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve());
	});
}

async function listenOnAgentRangePort(): Promise<{
	server: Server;
	port: number;
}> {
	for (let port = 9921; port <= 9999; port++) {
		const server = createServer();
		try {
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, "127.0.0.1", resolve);
			});
			return { server, port };
		} catch {
			server.close();
		}
	}
	assert.fail("no bindable port in agent range for test dummy");
}

describe("extracted launcher helpers", () => {
	test("loadLaunchTarget compiles and gates on workspace auth.json", () => {
		const ws = makeWorkspace();
		const target = loadLaunchTarget("tester", "ctx-load", ws.root);
		assert.equal(target.effectiveAgentDir, path.join(ws.root, "pi"));
		throwsPermanent(
			() => loadLaunchTarget("missing-agent", "ctx-load", ws.root),
			/no agent definition/,
		);
		rmSync(path.join(ws.root, "pi", "auth.json"));
		throwsPermanent(
			() => loadLaunchTarget("tester", "ctx-load", ws.root),
			/no auth\.json/,
		);
	});

	test("allocatePort skips an occupied preferred port and reserves the new one", async () => {
		const ws = makeWorkspace();
		const dummy = await listenOnAgentRangePort();
		try {
			const registryFile = registryPath(ws.stateDir, "alloc");
			writeRegistry(registryFile, {
				port: dummy.port,
				paneId: null,
				name: "tester",
				context: "alloc",
				label: "tester-alloc",
				token: "old-token",
			});
			const alloc = await allocatePort({
				stateDir: ws.stateDir,
				registryFile,
				allocLockDir: path.join(ws.stateDir, ".alloc.lock.d"),
				lockTimeoutMs: 5000,
				reservation: {
					name: "tester",
					context: "alloc",
					label: "tester-alloc",
					agentDir: "",
				},
			});
			assert.notEqual(alloc.port, dummy.port);
			const reg = readRegistry(registryFile);
			assert.equal(reg.port, alloc.port);
			assert.equal(reg.token, alloc.token);
			assert.equal(reg.instanceId, alloc.instanceId);
			assert.equal(reg.paneId, null);
		} finally {
			await closeServer(dummy.server);
		}
	});

	test("allocatePort throws when the whole range is occupied", async () => {
		const ws = makeWorkspace();
		const dummy = await listenOnAgentRangePort();
		try {
			await assert.rejects(
				allocatePort({
					stateDir: ws.stateDir,
					registryFile: registryPath(ws.stateDir, "alloc-none"),
					allocLockDir: path.join(ws.stateDir, ".alloc.lock.d"),
					lockTimeoutMs: 5000,
					portRange: [dummy.port, dummy.port],
					reservation: {
						name: "tester",
						context: "alloc-none",
						label: "tester-alloc-none",
						agentDir: "",
					},
				}),
				/no free agent port/,
			);
		} finally {
			await closeServer(dummy.server);
		}
	});

	test("waitUntilReady distinguishes ready, timeout, and abort", async () => {
		const server = createServer((req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					name: "tester",
					protocol: "local-wire/1",
					instanceId: "inst-1",
				}),
			);
		});
		await listenEphemeral(server);
		try {
			const address = server.address();
			assert.ok(address && typeof address === "object");
			const ready = await waitUntilReady({
				port: address.port,
				name: "tester",
				instanceId: "inst-1",
				timeoutMs: 2000,
				pollMs: 10,
			});
			assert.equal(ready, true);
		} finally {
			await closeServer(server);
		}
		const freePort = await (async () => {
			const probe = createServer();
			await listenEphemeral(probe);
			const addr = probe.address();
			assert.ok(addr && typeof addr === "object");
			const p = addr.port;
			await closeServer(probe);
			return p;
		})();
		assert.equal(
			await waitUntilReady({
				port: freePort,
				name: "tester",
				instanceId: "inst-1",
				timeoutMs: 80,
				pollMs: 10,
			}),
			false,
		);
		const controller = new AbortController();
		const pending = waitUntilReady({
			port: freePort,
			name: "tester",
			instanceId: "inst-1",
			signal: controller.signal,
			timeoutMs: 5000,
			pollMs: 10,
		});
		pending.catch(() => {});
		setTimeout(() => controller.abort(), 60);
		await assert.rejects(pending, (err: unknown) => {
			assert.ok(err instanceof LauncherError);
			assert.equal(err.kind, "aborted");
			return true;
		});
	});

	test("pane-less registry on an occupied port refuses the launch", async () => {
		const ws = makeWorkspace();
		const dummy = await listenOnAgentRangePort();
		try {
			const target = loadLaunchTarget("tester", "ctx-paneless", ws.root);
			writeRegistry(registryPath(ws.stateDir, "ctx-paneless"), {
				port: dummy.port,
				paneId: null,
				name: "tester",
				context: "ctx-paneless",
				label: "tester-ctx-paneless",
				token: "tok",
				agentDir: target.effectiveAgentDir,
				cwd: realpathSync(process.cwd()),
				instanceId: "inst-paneless",
			});
			await assert.rejects(
				ensureSubagent("tester", "ctx-paneless", {
					workspaceRoot: ws.root,
					surface: ws.surface,
					stateDir: ws.stateDir,
				}),
				/pane-less process; refusing to spawn a duplicate/,
			);
			assert.equal(ws.surface.panes.size, 0, "no pane spawned beside it");
		} finally {
			await closeServer(dummy.server);
		}
	});

	test("abort mid-readiness leaves pane and registry for a retry", async () => {
		const ws = makeWorkspace();
		ws.surface.startServer = false;
		const controller = new AbortController();
		const pending = ensureSubagent("tester", "ctx-abort-ready", {
			workspaceRoot: ws.root,
			surface: ws.surface,
			stateDir: ws.stateDir,
			signal: controller.signal,
			readyTimeoutMs: 10_000,
			readyPollMs: 20,
		});
		pending.catch(() => {});
		for (let i = 0; i < 200 && ws.surface.panes.size === 0; i++) {
			await new Promise<void>((r) => {
				setTimeout(r, 10);
			});
		}
		assert.equal(ws.surface.panes.size, 1, "pane opened before abort");
		controller.abort();
		await assert.rejects(pending, (err: unknown) => {
			assert.ok(err instanceof LauncherError);
			assert.equal(err.kind, "aborted");
			return true;
		});
		assert.equal(ws.surface.panes.size, 1, "pane left in place for retry");
		assert.equal(ws.surface.closed.length, 0);
		const reg = readRegistry(registryPath(ws.stateDir, "ctx-abort-ready"));
		assert.ok(reg.paneId, "registry kept the pane id");
	});
});

describe("default surface adapter", () => {
	test("WORKSPACE_PROVIDER=path disables the mise prefix; default keeps it when mise exists", async () => {
		const ws = makeWorkspace();
		const surfaceBin = writeFakeSurface(ws.root);
		const paneEnv = { AGENT_LOCAL_PORT: "19998", AGENT_NAME: "tester" };
		try {
			const pathSurface = defaultSurface({
				...process.env,
				SURFACE_BIN: surfaceBin,
				WORKSPACE_PROVIDER: "path",
			});
			await pathSurface.openStacked("tester-path", ws.root, paneEnv, [
				"pi",
				"--version",
			]);
			const hasMise =
				spawnSync("mise", ["--version"], { encoding: "utf8" }).status === 0;
			if (hasMise) {
				const plainSurface = defaultSurface({
					...process.env,
					SURFACE_BIN: surfaceBin,
				});
				await plainSurface.openStacked("tester-default", ws.root, paneEnv, [
					"pi",
					"--version",
				]);
			}
			const entries = readFileSync(path.join(ws.root, "surface.log"), "utf8")
				.trim()
				.split("\n")
				.map((l) => {
					const argv = toJsonObject(JSON.parse(l))?.argv;
					return { argv: Array.isArray(argv) ? argv : [] };
				});
			assert.ok(
				!entries[0].argv.includes("mise"),
				"path provider: no mise prefix",
			);
			if (hasMise) {
				const argv = entries[1].argv;
				const i = argv.indexOf("mise");
				assert.ok(
					i >= 0 && argv[i + 1] === "exec",
					"default provider: mise exec prefix",
				);
			}
		} finally {
			killFakePanes(ws.root);
		}
	});

	test("default surface opens the zellij pane unfocused and close-on-exit", async () => {
		const ws = makeWorkspace();
		const binDir = path.join(ws.root, "bin");
		mkdirSync(binDir, { recursive: true });
		const logPath = path.join(ws.root, "zellij.log");
		writeFileSync(
			path.join(binDir, "zellij"),
			`#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(logPath)}\necho terminal_99\n`,
		);
		chmodSync(path.join(binDir, "zellij"), 0o755);
		const savedPath = process.env.PATH;
		process.env.PATH = `${binDir}:${savedPath ?? ""}`;
		try {
			const surface = defaultSurface({
				...process.env,
				SURFACE_BIN: "",
				WORKSPACE_PROVIDER: "path",
			});
			const paneId = await surface.openStacked(
				"tester-zellij",
				ws.root,
				{ AGENT_LOCAL_PORT: "19996", AGENT_NAME: "tester" },
				["pi", "--version"],
			);
			assert.equal(paneId, "terminal_99");
		} finally {
			process.env.PATH = savedPath;
		}
		const logged = readFileSync(logPath, "utf8");
		assert.ok(logged.includes("action new-pane"), logged);
		assert.ok(logged.includes("--stacked"), logged);
		assert.ok(logged.includes("--no-focus"), logged);
		assert.ok(logged.includes("--close-on-exit"), logged);
	});

	test("openStacked fails loudly when the surface returns no pane id", async () => {
		const ws = makeWorkspace();
		const binDir = path.join(ws.root, "bin");
		mkdirSync(binDir, { recursive: true });
		const garbageBin = path.join(binDir, "garbage-surface");
		writeFileSync(garbageBin, "#!/bin/sh\necho not-a-pane-id\n");
		chmodSync(garbageBin, 0o755);
		const surface = defaultSurface({ ...process.env, SURFACE_BIN: garbageBin });
		await assert.rejects(
			surface.openStacked(
				"tester-garbage",
				ws.root,
				{ AGENT_LOCAL_PORT: "19997", AGENT_NAME: "tester" },
				["pi", "--version"],
			),
			(err: unknown) => {
				assert.ok(err instanceof LauncherError);
				assert.match(err.message, /pane id/);
				return true;
			},
		);
	});
});

describe("ensureSubagent across processes", () => {
	test("two processes racing one context spawn exactly one pane", async () => {
		const ws = makeWorkspace();
		const surfaceBin = writeFakeSurface(ws.root);
		const runnerPath = writeRunner(ws.root);
		try {
			const [a, b] = await Promise.all([
				runEnsureChild(
					runnerPath,
					ws.root,
					ws.stateDir,
					"ctx-multi",
					surfaceBin,
				),
				runEnsureChild(
					runnerPath,
					ws.root,
					ws.stateDir,
					"ctx-multi",
					surfaceBin,
				),
			]);
			assert.equal(a.endpoint, b.endpoint);
			assert.equal(a.pane, b.pane);
			assert.deepEqual(
				[a.reused, b.reused].sort((x, y) => Number(x) - Number(y)),
				[false, true],
			);
			const logLines = readFileSync(path.join(ws.root, "surface.log"), "utf8")
				.trim()
				.split("\n");
			assert.equal(logLines.length, 1, "exactly one pane opened");
			const entry: unknown = JSON.parse(logLines[0]);
			const argv: Array<unknown> =
				typeof entry === "object" &&
				entry !== null &&
				"argv" in entry &&
				Array.isArray(entry.argv)
					? entry.argv
					: [];
			assert.ok(argv.includes("open-stacked"));
			assert.ok(
				argv.includes("AGENT_DEPTH=1"),
				"pane env assignments recorded",
			);
			assert.ok(argv.includes("-u"), "scrubbed vars passed via env -u");
			assert.ok(argv.includes("PI_SUBAGENT_PARENT_SESSION"));
			assert.ok(
				argv.includes("agent-tester-ctx-multi"),
				"session id in pane argv",
			);
		} finally {
			killFakePanes(ws.root);
		}
	});

	test("stale lock with dead owner is taken over without the 30s wait", async () => {
		const ws = makeWorkspace();
		const surfaceBin = writeFakeSurface(ws.root);
		const runnerPath = writeRunner(ws.root);
		const lockDir = path.join(ws.stateDir, "tester--ctx-stale.lock.d");
		mkdirSync(lockDir, { recursive: true });
		const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
		writeFileSync(path.join(lockDir, "owner"), `${deadPid} stale-token\n`);
		const past = new Date(Date.now() - 300_000);
		utimesSync(lockDir, past, past);
		try {
			const startedAt = Date.now();
			// No artificial surface delay or poll quantization here: this
			// test pins lock takeover, not spawn timing (the race test
			// keeps the defaults so its contention window stays wide).
			const info = await runEnsureChild(
				runnerPath,
				ws.root,
				ws.stateDir,
				"ctx-stale",
				surfaceBin,
				{ surfaceDelayMs: 0, readyPollMs: 10 },
			);
			assert.ok(Date.now() - startedAt < 15_000, "no 30s lock timeout");
			assert.equal(info.reused, false);
			assert.ok(!existsSync(lockDir), "lock released after launch");
		} finally {
			killFakePanes(ws.root);
		}
	});
});
