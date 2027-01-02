// Run: node --test .pi/skills/review-triage/tests/review-records.test.ts
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	applyPlumbing,
	parseNumstatZ,
	splitDiffSections,
} from "../scripts/review-records.ts";

describe("parseNumstatZ", () => {
	test("plain, rename, and binary entries", () => {
		const output =
			"3\t0\tsrc/a.ts\0" +
			"2\t1\t\0src/old.ts\0src/new.ts\0" +
			"-\t-\tassets/logo.png\0";
		const records = parseNumstatZ(output);
		assert.equal(records.length, 3);
		assert.deepEqual(records[0], {
			path: "src/a.ts",
			binary: false,
			additions: 3,
			deletions: 0,
		});
		assert.deepEqual(records[1], {
			path: "src/new.ts",
			fromPath: "src/old.ts",
			binary: false,
			additions: 2,
			deletions: 1,
		});
		assert.equal(records[2]?.binary, true);
		assert.equal(records[2]?.path, "assets/logo.png");
	});
});

describe("splitDiffSections", () => {
	test("rename with edits is one section under the new path", () => {
		const diff =
			"diff --git a/src/old.ts b/src/new.ts\n" +
			"similarity index 88%\nrename from src/old.ts\nrename to src/new.ts\n" +
			"--- a/src/old.ts\n+++ b/src/new.ts\n@@ -1,1 +1,2 @@ kept\n+export const added = 2;\n";
		const sections = splitDiffSections(diff);
		assert.equal(sections.length, 1);
		assert.equal(sections[0]?.path, "src/new.ts");
		assert.equal(sections[0]?.fromPath, "src/old.ts");
		assert.deepEqual(sections[0]?.addedLines, ["export const added = 2;"]);
		assert.deepEqual(sections[0]?.hunkHeaders, ["kept"]);
	});

	test("deletion keeps its own path; binary sections have no lines", () => {
		const diff =
			"diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-export const b = 2;\n" +
			"diff --git a/assets/logo.png b/assets/logo.png\nBinary files a/assets/logo.png and b/assets/logo.png differ\n";
		const sections = splitDiffSections(diff);
		assert.equal(sections.length, 2);
		assert.equal(sections[0]?.path, "src/gone.ts");
		assert.equal(sections[1]?.binary, true);
		assert.equal(sections[1]?.additions, 0);
	});

	test("empty text yields no sections", () => {
		assert.deepEqual(splitDiffSections(""), []);
	});
});

describe("applyPlumbing", () => {
	test("plumbing counts win; count mismatch fails closed", () => {
		const sections = splitDiffSections(
			"diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1,1 @@\n+x\n",
		);
		const plumbed = applyPlumbing(sections, [
			{ path: "src/a.ts", binary: false, additions: 5, deletions: 0 },
		]);
		assert.equal(plumbed[0]?.additions, 5);
		assert.throws(
			() => applyPlumbing(sections, []),
			/plumbing\/section count mismatch/,
		);
	});
});
