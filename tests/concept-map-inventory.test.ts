// Inventory loader against synthetic fixture workspaces: extension tools,
// commands, conditional tools, load errors, and env-scrub invariance.
// Activation analysis is covered by tests/concept-map-activations.test.ts.
//
// Run: node --test tests/concept-map-inventory.test.ts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
	loadInventory,
	loadScopedToolInventory,
} from "../surfaces/concept-map/inventory.ts";

const dirs: Array<string> = [];
after(() => {
	for (const dir of dirs) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function fixture(files: Record<string, string>): string {
	const dir = mkdtempSync(path.join(tmpdir(), "inventory-"));
	dirs.push(dir);
	for (const [name, src] of Object.entries(files)) {
		const full = path.join(dir, name);
		mkdirSync(path.dirname(full), { recursive: true });
		writeFileSync(full, src);
	}
	mkdirSync(path.join(dir, "pi"), { recursive: true });
	writeFileSync(path.join(dir, "pi/settings.json"), "{}");
	return dir;
}

const tool = (name: string, extra = "") =>
	`pi.registerTool({ name: "${name}", ${extra}parameters: { type: "object", properties: {} }, execute: async () => {} });`;

describe("loadInventory", () => {
	test("discovers tools and commands, including name-not-first and single-file entries", async () => {
		const root = fixture({
			"pi/extensions/demo/index.ts": `
export default (pi: any) => {
	${tool("demo_tool")}
	${tool("lazy_tool", "defaultActive: false, ")}
	pi.registerCommand("demo", { handler: async () => {} });
};
`,
			"pi/extensions/sneaky.ts": `
export default (pi: any) => {
	pi.registerTool({ description: "d", name: "sneaky_tool", parameters: { type: "object", properties: {} }, execute: async () => {} });
};
`,
		});
		const inv = await loadInventory(root);
		assert.deepEqual(inv.errors, []);
		assert.deepEqual(
			inv.extensions.map((e) => e.name),
			["demo", "sneaky"],
		);
		assert.deepEqual(inv.extensions[0].tools, [
			{ name: "demo_tool", defaultActive: true },
			{ name: "lazy_tool", defaultActive: false },
		]);
		assert.deepEqual(inv.extensions[0].commands, ["demo"]);
		assert.equal(inv.extensions[1].entryPath, "pi/extensions/sneaky.ts");
	});

	test("broken registrations surface as errors, not absence", async () => {
		const root = fixture({
			"pi/extensions/broken/index.ts": `
export default (pi: any) => {
	pi.registerTool({ name: "broken_tool", execute: async () => {} });
};
`,
		});
		const inv = await loadInventory(root);
		assert.deepEqual(inv.extensions, []);
		assert.equal(inv.errors.length, 1);
		assert.equal(inv.errors[0].path, "pi/extensions/broken/index.ts");
		assert.match(inv.errors[0].error, /broken_tool/);
	});

	test("skills come from the loader; invalid frontmatter becomes an error", async () => {
		const root = fixture({
			"pi/skills/alpha/SKILL.md":
				"---\nname: alpha\ndescription: alpha skill\n---\nBody\n",
			"pi/skills/beta/SKILL.md": "---\nname: beta\n---\nBody\n",
		});
		const inv = await loadInventory(root);
		assert.deepEqual(
			inv.skills.map((s) => [s.name, s.dirName]),
			[["alpha", "alpha"]],
		);
		assert.ok(
			inv.errors.some((e) => e.path.includes("beta")),
			`beta diagnostic in errors: ${JSON.stringify(inv.errors)}`,
		);
	});

	test("two dirs claiming one skill name collide as an error", async () => {
		const root = fixture({
			"pi/skills/one/SKILL.md":
				"---\nname: same\ndescription: first\n---\nBody\n",
			"pi/skills/two/SKILL.md":
				"---\nname: same\ndescription: second\n---\nBody\n",
		});
		const inv = await loadInventory(root);
		assert.equal(inv.skills.length, 1);
		assert.ok(
			inv.errors.some((e) => /collision/i.test(e.error)),
			`collision in errors: ${JSON.stringify(inv.errors)}`,
		);
	});

	test("scoped tool pass returns registered names, not file stems", async () => {
		const root = fixture({
			"agents/a/tools/stem_name.ts": `
export default (pi: any) => {
	${tool("actual_name")}
};
`,
		});
		const inv = await loadScopedToolInventory(root, [
			path.join(root, "agents/a/tools/stem_name.ts"),
		]);
		assert.deepEqual(inv.errors, []);
		assert.deepEqual(
			inv.extensions[0]?.tools.map((t) => t.name),
			["actual_name"],
		);
		assert.equal(inv.extensions[0]?.entryPath, "agents/a/tools/stem_name.ts");
	});

	test("agent env gates are scrubbed during load and restored after", async () => {
		const root = fixture({
			"pi/extensions/gated/index.ts": `
export default (pi: any) => {
	if (process.env.AGENT_DEPTH === "1") return;
	${tool("gated_tool")}
};
`,
		});
		const prior = process.env.AGENT_DEPTH;
		process.env.AGENT_DEPTH = "1";
		try {
			const inv = await loadInventory(root);
			assert.deepEqual(
				inv.extensions[0]?.tools.map((t) => t.name),
				["gated_tool"],
			);
			assert.equal(process.env.AGENT_DEPTH, "1");
		} finally {
			if (prior === undefined) {
				delete process.env.AGENT_DEPTH;
			} else {
				process.env.AGENT_DEPTH = prior;
			}
		}
	});
});
