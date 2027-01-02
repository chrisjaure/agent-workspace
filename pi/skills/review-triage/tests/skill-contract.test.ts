// Run: sh tests/extension-check.sh, or node --test pi/skills/review-triage/tests/skill-contract.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

const skill = readFileSync(
	path.join(import.meta.dirname, "../SKILL.md"),
	"utf8",
);

describe("review-triage SKILL.md decision-model contract", () => {
	test("pins a codemode classifier call with provider and model id", () => {
		assert.match(skill, /models\.getModelOfType\(/);
		assert.match(skill, /"classifier"/);
		assert.match(skill, /models\.classify\(/);
		assert.match(skill, /"opencode-go"/);
		assert.match(skill, /"jev-1\.16"/);
	});

	test("calls bundled scripts directly inside codemode, no temp-file cat", () => {
		assert.match(skill, /tools\.bash/);
		assert.match(skill, /review-signals\.ts/);
		assert.match(skill, /review-pack\.ts/);
		assert.doesNotMatch(skill, /cat \/tmp\/review-triage/);
	});

	test("forbids agent reasoning over the packed diff", () => {
		assert.doesNotMatch(skill, /reason over the packed diff yourself/);
		assert.match(skill, /never sees the packed diff/);
		assert.match(skill, /never supplies its own tier/);
	});

	test("fails closed to floor-only when the classifier call fails", () => {
		assert.match(skill, /stopReason` not `stop`/);
		assert.match(skill, /proceed to step 5 with no model block \(floor only\)/);
	});
});
