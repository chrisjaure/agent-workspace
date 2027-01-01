// Run: sh tests/extension-check.sh, or node --test tests/mcp-config.test.ts
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");

function parseList(text: string, key: string): Array<string> {
	const lines = text.split("\n");
	const start = lines.findIndex((line) =>
		new RegExp(`^ {2}${key}:`).test(line),
	);
	assert.ok(start >= 0, `definition has no subagent.${key} list`);
	// Lists may be inline, wrapped to the next line, or one item per line;
	// all three are a bracketed span starting at or after the key line.
	const joined = lines.slice(start, start + 40).join("\n");
	const open = joined.indexOf("[");
	const close = joined.indexOf("]", open);
	assert.ok(
		open >= 0 && close > open,
		`definition has no subagent.${key} list`,
	);
	return joined
		.slice(open + 1, close)
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
}

interface Definition {
	path: string;
	tools: Array<string>;
	mcp: Array<string>;
}

function definitions(): Array<Definition> {
	const agentsDir = path.join(repoRoot, "agents");
	return readdirSync(agentsDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => path.join(agentsDir, entry.name, "AGENT.md"))
		.sort()
		.map((definitionPath) => {
			const text = readFileSync(definitionPath, "utf8");
			return {
				path: path.relative(repoRoot, definitionPath),
				tools: parseList(text, "tools"),
				mcp: parseList(text, "mcp"),
			};
		});
}

describe("agent definitions grant the memory server", () => {
	test("every agents/*/AGENT.md lists memory under subagent.mcp", () => {
		const defs = definitions();
		assert.ok(defs.length > 0);
		for (const def of defs) {
			assert.ok(
				def.mcp.includes("memory"),
				`${def.path} does not grant the memory server`,
			);
		}
	});

	test("read-only definitions narrow memory to the named read tools", () => {
		for (const def of definitions()) {
			const readOnly =
				!def.tools.includes("edit") && !def.tools.includes("write");
			if (!readOnly) {
				continue;
			}
			assert.ok(
				def.tools.includes("mcp__memory__read"),
				`${def.path} is read-only but lacks mcp__memory__read`,
			);
			assert.ok(
				def.tools.includes("mcp__memory__search"),
				`${def.path} is read-only but lacks mcp__memory__search`,
			);
		}
	});
});
