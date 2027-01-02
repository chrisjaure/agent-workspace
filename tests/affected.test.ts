// Tests for the derived test selector (scripts/affected.ts): import
// extraction, specifier resolution, graph building, and the conservative
// selection rule. The last group runs it against this repository's real
// test files, so a parser or resolver regression shows up here.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
	buildGraph,
	importSpecifiers,
	listSkillTestFiles,
	listTestFiles,
	resolveSpecifier,
	select,
} from "../scripts/affected.ts";

const dirs: Array<string> = [];
after(() => {
	for (const dir of dirs) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function fixture(files: Record<string, string>): string {
	const root = mkdtempSync(path.join(tmpdir(), "affected-"));
	dirs.push(root);
	for (const [name, content] of Object.entries(files)) {
		const file = path.join(root, name);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
	}
	return root;
}

const noInputs = new Set<string>();
const sorted = (values: Array<string>) => [...values].sort();

describe("importSpecifiers", () => {
	test("static, type-only, side-effect, and literal dynamic imports", () => {
		const { specifiers, opaque } = importSpecifiers(`
import { a } from "./a.ts";
import type { B } from "./b.ts";
import "side-effect.ts";
const c = await import("./c.ts?v=1");
`);
		assert.deepEqual(sorted(specifiers), [
			"./a.ts",
			"./b.ts",
			"./c.ts?v=1",
			"side-effect.ts",
		]);
		assert.equal(opaque, false);
	});

	test("flags non-literal dynamic imports as opaque and ignores import.meta", () => {
		assert.equal(
			importSpecifiers("const name = './x.ts'; await import(name);").opaque,
			true,
		);
		assert.equal(
			importSpecifiers("console.log(import.meta.url);").opaque,
			false,
		);
	});
});

describe("resolveSpecifier", () => {
	test("package and builtin specifiers are not followed", () => {
		assert.equal(resolveSpecifier("/r/tests/a.test.ts", "node:fs"), undefined);
		assert.equal(
			resolveSpecifier("/r/tests/a.test.ts", "@a2a-js/sdk"),
			undefined,
		);
	});

	test("relative specifiers resolve from the importing file, query removed", () => {
		assert.equal(
			resolveSpecifier("/r/tests/a.test.ts", "../pi/x.ts?v=2"),
			"/r/pi/x.ts",
		);
		assert.equal(
			resolveSpecifier("/r/pi/a.ts", "./sub/b.ts"),
			"/r/pi/sub/b.ts",
		);
	});
});

describe("listSkillTestFiles", () => {
	test("discovers colocated skill tests and skips skills without them", () => {
		const root = fixture({
			"skills/alpha/tests/a.test.ts": "export const a = 1;",
			"skills/alpha/scripts/a.ts": "export const a = 1;",
			"skills/beta/SKILL.md": "# beta",
		});
		assert.deepEqual(listSkillTestFiles(path.join(root, "skills")), [
			path.join(root, "skills/alpha/tests/a.test.ts"),
		]);
		assert.deepEqual(listSkillTestFiles(path.join(root, "missing")), []);
	});
});

describe("buildGraph", () => {
	test("follows relative imports transitively", async () => {
		const root = fixture({
			"tests/one.test.ts": 'import "../src/a.ts";',
			"src/a.ts": 'import "./b.ts";',
			"src/b.ts": "export const b = 1;",
		});
		const { graph, unresolved } = await buildGraph(
			listTestFiles(path.join(root, "tests")),
		);
		assert.deepEqual(unresolved, []);
		const reachable = graph.get(path.join(root, "tests/one.test.ts"));
		assert.ok(reachable?.has(path.join(root, "src/a.ts")));
		assert.ok(reachable?.has(path.join(root, "src/b.ts")));
	});

	test("reports a relative import that does not exist", async () => {
		const root = fixture({
			"tests/one.test.ts": 'import "../src/missing.ts";',
		});
		const { unresolved } = await buildGraph(
			listTestFiles(path.join(root, "tests")),
		);
		assert.equal(unresolved.length, 1);
		assert.match(unresolved[0], /missing\.ts/);
	});

	test("attributes an opaque import to the test that reaches it", async () => {
		const root = fixture({
			"tests/one.test.ts": 'import "../src/a.ts";',
			"src/a.ts": 'const spec = "./dyn.ts"; await import(spec);',
		});
		const { opaque } = await buildGraph(
			listTestFiles(path.join(root, "tests")),
		);
		assert.ok(opaque.has(path.join(root, "tests/one.test.ts")));
	});
});

const selectRoot = fixture({
	"tests/one.test.ts": 'import "../src/a.ts";',
	"tests/two.test.ts": 'import "../src/b.ts";',
	"src/a.ts": 'import "./shared.ts";',
	"src/b.ts": 'import "./shared.ts";',
	"src/shared.ts": "export const shared = 1;",
	"src/orphan.ts": "export const orphan = 1;",
});
const selectBuilt = await buildGraph(
	listTestFiles(path.join(selectRoot, "tests")),
);
const selectGraph = selectBuilt.graph;

describe("select", () => {
	const root = selectRoot;
	const graph = selectGraph;
	const one = path.join(root, "tests/one.test.ts");
	const two = path.join(root, "tests/two.test.ts");
	const selectedTests = (
		changed: Array<string>,
		options: { fullInputs?: Set<string>; opaque?: Set<string> } = {},
	): Array<string> => {
		const result = select(changed, graph, { root, ...options });
		if (result.full) {
			assert.fail(result.reason);
		}
		return result.tests;
	};

	test("extensionless bench node entries select the tests that run them", () => {
		assert.deepEqual(selectedTests(["bin/bench-commands/agent"]), [
			path.join(root, "tests/bench-agent.test.ts"),
		]);
		assert.deepEqual(selectedTests(["bin/bench-commands/agents"]), [
			path.join(root, "tests/agent-launcher.test.ts"),
		]);
	});

	test("agent definitions select the mcp-config test that reads them", () => {
		assert.deepEqual(selectedTests(["agents/worker/AGENT.md"]), [
			path.join(root, "tests/mcp-config.test.ts"),
		]);
	});

	test("a changed test file selects itself", () => {
		assert.deepEqual(selectedTests(["tests/one.test.ts"]), [one]);
	});

	test("a shared dependency selects every test that reaches it", () => {
		assert.deepEqual(selectedTests(["src/shared.ts"]), sorted([one, two]));
	});

	test("a test with an opaque import runs whenever a TS file changed", () => {
		const opaque = new Set([one]);
		assert.deepEqual(selectedTests(["src/b.ts"]), [two]);
		assert.deepEqual(
			selectedTests(["src/b.ts"], { opaque }),
			sorted([one, two]),
		);
	});

	test("a TS file no test reaches escalates to full", () => {
		assert.deepEqual(
			select(["src/orphan.ts"], graph, { root, fullInputs: noInputs }),
			{
				full: true,
				reason: "no test reaches src/orphan.ts",
			},
		);
	});

	test("configuration inputs escalate to full", () => {
		assert.equal(select(["mise.toml"], graph, { root }).full, true);
	});

	test("a non-imported file under tests/ escalates to full", () => {
		assert.equal(
			select(["tests/data.json"], graph, { root, fullInputs: noInputs }).full,
			true,
		);
	});

	test("unrelated changes select nothing", () => {
		assert.deepEqual(
			select(["docs/readme.md"], graph, { root, fullInputs: noInputs }),
			{
				full: false,
				tests: [],
			},
		);
		assert.deepEqual(
			select(["tests/portability.sh"], graph, { root, fullInputs: noInputs }),
			{
				full: false,
				tests: [],
			},
		);
	});
});

describe("this repository's graph", () => {
	test("every relative import in every test resolves", async () => {
		const { unresolved } = await buildGraph(listTestFiles());
		assert.deepEqual(unresolved, []);
	});

	test("dynamic imports are attributed to their test", async () => {
		const { opaque } = await buildGraph(listTestFiles());
		// agent-receiver.ts loads a module through a computed specifier.
		assert.ok(
			[...opaque]
				.map((file) => path.basename(file))
				.includes("agent-receiver.test.ts"),
		);
	});

	test("source changes select the tests that reach them", async () => {
		const { graph, opaque } = await buildGraph(listTestFiles());
		const selected = (changed: string) => {
			const result = select([changed], graph, { opaque });
			assert.equal(result.full, false);
			return result.tests.map((file) => path.basename(file));
		};
		assert.ok(
			selected("pi/extensions/subagents/async.ts").includes("lib.test.ts"),
		);
		assert.ok(
			selected("pi/extensions/subagents/agent-tools.ts").includes(
				"agent-tools.test.ts",
			),
		);
		assert.ok(
			selected("pi/extensions/session-search.ts").includes(
				"session-search.test.ts",
			),
		);
		assert.ok(
			selected(".pi/extensions/session-provenance.ts").includes(
				"session-provenance.test.ts",
			),
		);
		assert.deepEqual(selected("tests/lib.test.ts"), ["lib.test.ts"]);
	});
});
