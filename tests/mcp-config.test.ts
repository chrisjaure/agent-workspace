// Run: sh tests/extension-check.sh, or node --test tests/mcp-config.test.ts
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");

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
