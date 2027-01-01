// Run: sh tests/extension-check.sh, or node --test tests/mcp-config.test.ts
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");

interface McpServer {
	url?: string;
}

function mcpServersOf(text: string): { [name: string]: McpServer } {
	const parsed: unknown = JSON.parse(text);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("mcpServers" in parsed)
	) {
		throw new Error("config has no mcpServers object");
	}
	const rawServers: unknown = parsed.mcpServers;
	if (typeof rawServers !== "object" || rawServers === null) {
		throw new Error("mcpServers is not an object");
	}
	const servers: { [name: string]: McpServer } = {};
	for (const [name, value] of Object.entries(rawServers)) {
		if (typeof value !== "object" || value === null || !("url" in value)) {
			servers[name] = {};
			continue;
		}
		const url: unknown = value.url;
		servers[name] = typeof url === "string" ? { url } : {};
	}
	return servers;
}

function memoryServers(): { [name: string]: McpServer } {
	return mcpServersOf(readFileSync(path.join(repoRoot, "pi/mcp.json"), "utf8"));
}

describe("pi/mcp.json memory server", () => {
	test("points memory at the repo-local SilverBullet port", () => {
		assert.equal(memoryServers().memory?.url, "http://localhost:3001/.mcp");
	});

	test("uses no server name colliding with the personal notes connector", () => {
		assert.equal("silverbullet" in memoryServers(), false);
	});
});

describe("agent definitions grant the memory server", () => {
	test("every agents/*/AGENT.md lists memory under subagent.mcp", () => {
		const agentsDir = path.join(repoRoot, "agents");
		const definitions = readdirSync(agentsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => path.join(agentsDir, entry.name, "AGENT.md"))
			.sort();
		assert.ok(definitions.length > 0);
		for (const definition of definitions) {
			const text = readFileSync(definition, "utf8");
			const match = text.match(/^ {2}mcp: \[(.*)\]$/m);
			assert.ok(
				match,
				`${path.relative(repoRoot, definition)} has no subagent.mcp list`,
			);
			const granted = (match[1] ?? "")
				.split(",")
				.map((name) => name.trim())
				.filter(Boolean);
			assert.ok(
				granted.includes("memory"),
				`${path.relative(repoRoot, definition)} does not grant the memory server`,
			);
		}
	});
});
