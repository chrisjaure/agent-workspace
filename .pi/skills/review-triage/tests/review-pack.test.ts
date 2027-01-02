// Run: node --test .pi/skills/review-triage/tests/review-pack.test.ts
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { packDiff } from "../scripts/review-pack.ts";

function sectionFor(file: string, filler: string): string {
	return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n+${filler}\n`;
}

describe("packDiff", () => {
	test("small diff fits unchanged apart from the summary trailer", () => {
		const diff = sectionFor("src/a.ts", "export const a = 1;");
		const result = packDiff(diff, 28_000);
		assert.ok(result.packed.startsWith(diff.trimEnd()));
		assert.deepEqual(result.includedFiles, ["src/a.ts"]);
		assert.equal(result.omitted.length, 0);
		assert.match(
			result.packed,
			/\[REVIEW_PACK_SUMMARY included_files=1 omitted_files=0/,
		);
	});

	test("oversized diff packs whole files and names omissions", () => {
		const big = "x".repeat(4000);
		const diff =
			sectionFor("src/big.ts", big) +
			sectionFor("src/small.ts", "export const s = 1;") +
			sectionFor("package-lock.json", big);
		const result = packDiff(diff, 1000); // 3500 char budget
		assert.ok(result.includedFiles.includes("src/small.ts"));
		assert.ok(!result.includedFiles.includes("package-lock.json"));
		assert.ok(result.omitted.some((o) => o.path === "package-lock.json"));
		assert.match(result.packed, /file omitted: package-lock\.json/);
		assert.match(result.packed, /reason=deprioritized\+token_budget/);
		assert.ok(result.estimatedTokens <= 1000);
	});

	test("non-diff text passes through untouched", () => {
		const result = packDiff("not a diff\n", 100);
		assert.equal(result.packed, "not a diff\n");
		assert.equal(result.includedFiles.length, 0);
	});
});
