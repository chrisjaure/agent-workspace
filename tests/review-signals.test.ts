// Run: sh tests/extension-check.sh, or node --test tests/review-signals.test.ts
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { signalsFromDiff } from "../scripts/review-signals.ts";

function diffFor(
	file: string,
	added: Array<string>,
	removed: Array<string> = [],
): string {
	let text = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,${removed.length + 1} +1,${added.length + 1} @@\n`;
	for (const line of removed) {
		text += `-${line}\n`;
	}
	for (const line of added) {
		text += `+${line}\n`;
	}
	return text;
}

describe("signalsFromDiff", () => {
	test("markdown headings are not code comments", () => {
		const signals = signalsFromDiff(
			diffFor("docs/research/note.md", ["# Heading", "Some prose"]),
			"docs: note",
		);
		assert.equal(signals.commentLinesAdded, 0);
		assert.equal(signals.docsOnly, true);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
		assert.equal(signals.laneHints.comment, false);
	});

	test("code comments in code files feed the comment lane hint", () => {
		const signals = signalsFromDiff(
			diffFor("src/a.ts", ["// why this exists", "export const x = 1;"]),
			"feat: x",
		);
		assert.equal(signals.commentLinesAdded, 1);
		assert.equal(signals.laneHints.comment, true);
		assert.equal(signals.exportedSymbolsAdded, 1);
		assert.equal(signals.hardTierFloor, "tier1_standard");
	});

	test("a one-line permission flip floors at tier2 via the sensitive path", () => {
		const signals = signalsFromDiff(
			diffFor("src/auth/permissions.ts", ["return true;"], ["return false;"]),
			"fix: flip default",
		);
		assert.equal(signals.additions, 1);
		assert.ok(signals.sensitiveTags.includes("permissions"));
		assert.ok(signals.sensitiveTags.includes("auth"));
		assert.equal(signals.hardTierFloor, "tier2_high_risk");
		assert.ok(signals.patternTriggers.includes("sensitive-path:permissions"));
	});

	test("lockfile lines count raw but not effective", () => {
		const diff =
			diffFor(
				"package-lock.json",
				Array.from({ length: 50 }, () => '"x": 1'),
			) + diffFor("src/a.ts", ["export const y = 2;"]);
		const signals = signalsFromDiff(diff, "chore: deps");
		assert.equal(signals.additions, 51);
		assert.equal(signals.effectiveAdditions, 1);
		assert.deepEqual(signals.noiseFiles, ["package-lock.json"]);
		assert.ok(signals.patternTriggers.includes("new-dependency"));
	});

	test("removed tests with code changes floor at tier2", () => {
		const diff =
			diffFor(
				"tests/a.test.ts",
				[],
				Array.from({ length: 20 }, (_, i) => `assert(${i})`),
			) + diffFor("src/a.ts", ["export const z = 3;"]);
		const signals = signalsFromDiff(diff, "feat: z");
		assert.equal(signals.testsRemoved, true);
		assert.equal(signals.hardTierFloor, "tier2_high_risk");
		assert.ok(signals.patternTriggers.includes("tests-removed"));
	});

	test("suppressions and try/catch additions are pattern triggers", () => {
		const signals = signalsFromDiff(
			diffFor("src/a.ts", [
				"// eslint-disable-next-line",
				"try {",
				"} catch (e) {",
			]),
			"fix: wrap",
		);
		assert.equal(signals.suppressionsAdded, 1);
		assert.equal(signals.tryCatchAdded, 2);
		assert.ok(signals.patternTriggers.includes("suppression-added"));
		assert.ok(signals.patternTriggers.includes("try-catch-added"));
	});

	test("breaking subject markers and governing docs feed the architect hint", () => {
		const signals = signalsFromDiff(
			diffFor("docs/architecture.md", ["New claim."]),
			"feat(core)!: reshape primitive",
		);
		assert.equal(signals.breakingMarker, true);
		assert.equal(signals.touchesGoverningDocs, true);
		assert.equal(signals.laneHints.architect, true);
		assert.equal(signals.hardTierFloor, "tier2_high_risk");
	});

	test("deleted files are counted under their own path", () => {
		const diff =
			diffFor("src/keep.ts", ["export const a = 1;"]) +
			"diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-export const b = 2;\n-// dead comment\n";
		const signals = signalsFromDiff(diff, "chore: prune");
		assert.equal(signals.filesChanged, 2);
		assert.ok(signals.paths.includes("src/gone.ts"));
		assert.equal(signals.deletions, 2);
		assert.equal(signals.commentLinesRemoved, 1);
		assert.equal(signals.exportedSymbolsRemoved, 1);
	});

	test("session stores and lockfiles are not auth or concurrency", () => {
		const diff =
			diffFor("pi/extensions/session-search/sqlite-index.ts", [
				"export const s = 1;",
			]) + diffFor("package-lock.json", ['"lockfileVersion": 3']);
		const signals = signalsFromDiff(diff, "chore: touch index");
		assert.ok(!signals.sensitiveTags.includes("auth"));
		assert.ok(!signals.sensitiveTags.includes("concurrency"));
		assert.ok(signals.sensitiveTags.includes("persistence"));
		assert.equal(signals.hardTierFloor, "tier1_standard");
	});

	test("empty diff is tier0 with no lanes", () => {
		const signals = signalsFromDiff("", "empty");
		assert.equal(signals.filesChanged, 0);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
		assert.deepEqual(signals.laneHints, { comment: false, architect: false });
	});
});
