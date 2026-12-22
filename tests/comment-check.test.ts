// Tests for the comment-ratio reporter (scripts/comment-check.ts): line
// classification (comment-only vs code vs inline) and the warn threshold.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assess, scan } from "../scripts/comment-check.ts";

describe("scan", () => {
	test("counts comment-only, code, and inline lines", () => {
		const counts = scan(
			[
				"// header",
				"const a = 1;",
				"const b = 2; // inline",
				"/* block",
				"   still block */",
				"const c = 3;",
				"",
			].join("\n"),
		);
		assert.deepEqual(counts, { commentOnly: 3, code: 3 });
	});

	test("does not treat // inside a string as a comment", () => {
		const counts = scan('const url = "https://example.com";\n// real\n');
		assert.deepEqual(counts, { commentOnly: 1, code: 1 });
	});
});

describe("assess", () => {
	test("flags files over the ratio and ignores small files", () => {
		const flagged = assess([
			{ file: "a.ts", commentOnly: 20, code: 100, ratio: 0.2 },
			{ file: "b.ts", commentOnly: 40, code: 10, ratio: 4 },
			{ file: "c.ts", commentOnly: 5, code: 100, ratio: 0.05 },
		]);
		assert.deepEqual(
			flagged.map((f) => f.file),
			["a.ts"],
		);
	});
});
