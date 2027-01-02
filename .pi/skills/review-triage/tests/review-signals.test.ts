// Run: sh tests/extension-check.sh, or node --test .pi/skills/review-triage/tests/review-signals.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	signalsFromDiff,
	signalsFromRecords,
} from "../scripts/review-signals.ts";
import { recordsFromAddedEntries } from "../scripts/review-records.ts";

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
		);
		assert.equal(signals.commentLinesAdded, 0);
		assert.equal(signals.docsOnly, true);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
		assert.equal(signals.laneHints.comment, false);
	});

	test("code comments in code files feed the comment lane hint", () => {
		const signals = signalsFromDiff(
			diffFor("src/a.ts", ["// why this exists", "export const x = 1;"]),
		);
		assert.equal(signals.commentLinesAdded, 1);
		assert.equal(signals.laneHints.comment, true);
		assert.equal(signals.exportedSymbolsAdded, 1);
		assert.equal(signals.hardTierFloor, "tier1_standard");
	});

	test("a one-line permission flip floors at tier2 via the sensitive path", () => {
		const signals = signalsFromDiff(
			diffFor("src/auth/permissions.ts", ["return true;"], ["return false;"]),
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
		const signals = signalsFromDiff(diff);
		assert.equal(signals.additions, 51);
		assert.equal(signals.effectiveAdditions, 1);
		assert.deepEqual(signals.noiseFiles, ["package-lock.json"]);
		assert.ok(signals.patternTriggers.includes("new-dependency"));
	});

	test("removed tests are a hint, not a floor (mostly benign cleanup)", () => {
		const diff =
			diffFor(
				"tests/a.test.ts",
				[],
				Array.from({ length: 20 }, (_, i) => `assert(${i})`),
			) + diffFor("src/a.ts", ["export const z = 3;"]);
		const signals = signalsFromDiff(diff);
		assert.equal(signals.testsRemoved, true);
		assert.equal(signals.hardTierFloor, "tier1_standard");
		assert.ok(signals.patternTriggers.includes("tests-removed"));
	});

	test("suppressions and try/catch additions are pattern triggers", () => {
		const signals = signalsFromDiff(
			diffFor("src/a.ts", [
				"// eslint-disable-next-line",
				"try {",
				"} catch (e) {",
			]),
		);
		assert.equal(signals.suppressionsAdded, 1);
		assert.equal(signals.tryCatchAdded, 2);
		assert.ok(signals.patternTriggers.includes("suppression-added"));
		assert.ok(signals.patternTriggers.includes("try-catch-added"));
	});

	test("breaking markers come from diff text, and governing docs feed the architect hint", () => {
		const signals = signalsFromDiff(
			diffFor("docs/architecture.md", [
				"BREAKING CHANGE: the primitive moved.",
			]),
		);
		assert.equal(signals.breakingMarker, true);
		assert.equal(signals.touchesGoverningDocs, true);
		assert.equal(signals.laneHints.architect, true);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
	});

	test("a subject-style marker in diff text is not a breaking signal", () => {
		const signals = signalsFromDiff(
			diffFor("docs/notes.md", ["feat(core)!: reshape primitive"]),
		);
		assert.equal(signals.breakingMarker, false);
		assert.equal(signals.subjectBreakingMarker, false);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
	});

	test("an opt-in adapter subject marker is a hint, not a floor", () => {
		const signals = signalsFromDiff(diffFor("docs/notes.md", ["Note."]), {
			subjectBreakingMarker: true,
		});
		assert.equal(signals.subjectBreakingMarker, true);
		assert.equal(signals.breakingMarker, true);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
	});

	test("deleted files are counted under their own path", () => {
		const diff =
			diffFor("src/keep.ts", ["export const a = 1;"]) +
			"diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-export const b = 2;\n-// dead comment\n";
		const signals = signalsFromDiff(diff);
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
		const signals = signalsFromDiff(diff);
		assert.ok(!signals.sensitiveTags.includes("auth"));
		assert.ok(!signals.sensitiveTags.includes("concurrency"));
		assert.ok(signals.sensitiveTags.includes("persistence"));
		assert.equal(signals.hardTierFloor, "tier1_standard");
	});

	test("rename-only diffs are a mechanical skip fact at tier0", () => {
		const diff =
			"diff --git a/src/old.ts b/src/new.ts\n" +
			"similarity index 100%\n" +
			"rename from src/old.ts\n" +
			"rename to src/new.ts\n";
		const signals = signalsFromDiff(diff);
		assert.equal(signals.filesChanged, 1);
		assert.equal(signals.skipFacts.renameOnly, true);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
	});

	test("latest.ts is not a test file (token match, not substring)", () => {
		const signals = signalsFromDiff(
			diffFor("src/latest.ts", ["export const v = 2;"]),
		);
		assert.equal(signals.testFilesChanged, 0);
		assert.equal(signals.touchesTests, false);
	});

	test("a rename with modifications counts once under the new path", () => {
		const diff =
			"diff --git a/src/old.ts b/src/new.ts\n" +
			"similarity index 88%\nrename from src/old.ts\nrename to src/new.ts\n" +
			"--- a/src/old.ts\n+++ b/src/new.ts\n@@ -1,1 +1,2 @@\n export const kept = 1;\n+export const added = 2;\n";
		const signals = signalsFromDiff(diff);
		assert.equal(signals.filesChanged, 1);
		assert.deepEqual(signals.paths, ["src/new.ts"]);
		assert.deepEqual(signals.renames, [
			{ from: "src/old.ts", to: "src/new.ts" },
		]);
		assert.equal(signals.additions, 1);
		assert.equal(signals.exportedSymbolsAdded, 1);
	});

	test("untracked records count a spaced path without touching the worktree", () => {
		const signals = signalsFromRecords(
			recordsFromAddedEntries([
				{ path: "src/new file.ts", content: "export const spaced = 1;\n" },
			]),
		);
		assert.equal(signals.filesChanged, 1);
		assert.deepEqual(signals.paths, ["src/new file.ts"]);
		assert.equal(signals.exportedSymbolsAdded, 1);
	});

	test("skipped untracked files are reported, not dropped", () => {
		const signals = signalsFromDiff("", {
			untrackedSkippedFiles: ["assets/logo.png"],
		});
		assert.deepEqual(signals.untrackedSkippedFiles, ["assets/logo.png"]);
	});

	test("empty diff is tier0 with no lanes", () => {
		const signals = signalsFromDiff("");
		assert.equal(signals.filesChanged, 0);
		assert.equal(signals.hardTierFloor, "tier0_trivial");
		assert.deepEqual(signals.laneHints, { comment: false, architect: false });
	});
});

describe("sensor CLI on a merge commit (temp git repo)", () => {
	test("merge commits diff the first parent instead of empty combined diff", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "review-signals-merge-"));
		const sh = (script: string): string =>
			execFileSync("sh", ["-c", script], { cwd: dir, encoding: "utf8" });
		sh(
			String.raw`git init -q -b main && git config user.email t@example.invalid && git config user.name T && printf 'export const a = 1;\n' > app.ts && git add . && git commit -qm base && git checkout -qb feature && printf 'export const b = 2;\n' >> app.ts && git commit -qam feature && git checkout -q main && printf 'export const c = 3;\n' >> other.ts && git add other.ts && git commit -qm mainwork && git merge -q --no-ff feature -m merge-feature`,
		);
		const mergeSha = sh("git rev-parse HEAD").trim();
		const script = path.join(
			import.meta.dirname,
			"../scripts/review-signals.ts",
		);
		const out = execFileSync(
			process.execPath,
			[script, "--commit", mergeSha, "--repo", dir],
			{
				cwd: dir,
				encoding: "utf8",
			},
		);
		const parsed: unknown = JSON.parse(out);
		if (typeof parsed !== "object" || parsed === null) {
			throw new Error("sensor CLI output must be an object");
		}
		const fields = new Map(Object.entries(parsed));
		assert.equal(fields.get("filesChanged"), 1);
		assert.deepEqual(fields.get("paths"), ["app.ts"]);
	});
});
