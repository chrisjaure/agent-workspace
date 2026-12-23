// Run: sh tests/extension-check.sh, or node --test tests/check-audit.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
	claimedPaths,
	LEAF_TASKS,
	parseAffectedSelection,
	unclaimedPaths,
} from "../scripts/check-audit.ts";

describe("claimedPaths", () => {
	test("collects sorted unique reason paths, skipping pathless reasons", () => {
		const claimed = claimedPaths({
			tasks: [
				{
					reasons: [{ path: "b.md" }, { path: "a.ts" }, {}, { path: "b.md" }],
				},
				{ reasons: [{ path: "mise.toml" }] },
				{},
			],
		});
		assert.deepEqual(claimed, ["a.ts", "b.md", "mise.toml"]);
	});

	test("tolerates a selection with no tasks", () => {
		assert.deepEqual(claimedPaths({}), []);
	});
});

describe("parseAffectedSelection", () => {
	test("parses the mise --affected-json shape into reason paths", () => {
		const parsed = parseAffectedSelection({
			tasks: [
				{
					reasons: [
						{ type: "changed-source", path: "a.md" },
						{ type: "no-sources" },
					],
				},
				{},
			],
		});
		assert.deepEqual(parsed, {
			tasks: [{ reasons: [{ path: "a.md" }, {}] }, {}],
		});
	});

	test("rejects non-objects, missing tasks, and non-string paths", () => {
		assert.equal(parseAffectedSelection(null), undefined);
		assert.equal(parseAffectedSelection({}), undefined);
		assert.equal(
			parseAffectedSelection({ tasks: [{ reasons: [{ path: 1 }] }] }),
			undefined,
		);
	});
});

describe("LEAF_TASKS", () => {
	test("matches the leaf tasks tasks.check executes in mise.toml", () => {
		const miseToml = readFileSync(
			path.join(import.meta.dirname, "..", "mise.toml"),
			"utf8",
		);
		const run = /run = "sh tests\/check-report\.sh mise run [^"]+"/.exec(
			miseToml,
		);
		assert.ok(run !== null, "tasks.check run command not found in mise.toml");
		const declared = (run[0] ?? "")
			.split("--affected-untracked")[1]
			.split(":::")
			.map((task) => task.trim().replace(/"$/, ""))
			.filter((task) => task.length > 0);
		assert.deepEqual(declared, LEAF_TASKS);
	});
});

describe("unclaimedPaths", () => {
	test("returns dirty files no claim explains", () => {
		assert.deepEqual(unclaimedPaths(["a.ts", "mystery.txt"], ["a.ts"]), [
			"mystery.txt",
		]);
	});

	test("ignores .gitignore", () => {
		assert.deepEqual(unclaimedPaths([".gitignore"], []), []);
	});

	test("empty dirty set is fully claimed", () => {
		assert.deepEqual(unclaimedPaths([], []), []);
	});
});
