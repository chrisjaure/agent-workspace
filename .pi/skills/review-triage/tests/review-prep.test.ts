// Run: sh tests/extension-check.sh, or node --test .pi/skills/review-triage/tests/review-prep.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	buildPrep,
	gatesFromGhResult,
	isBlockingBucket,
	parseChecks,
	shellQuote,
} from "../scripts/review-prep.ts";

describe("shellQuote", () => {
	test("wraps one shell word and escapes embedded quotes", () => {
		assert.equal(shellQuote("plain"), "'plain'");
		assert.equal(shellQuote("a'b"), `'a'\\''b'`);
		assert.equal(
			shellQuote("/tmp/dir with space/d.patch"),
			"'/tmp/dir with space/d.patch'",
		);
	});
});

describe("gatesFromGhResult", () => {
	test("failing-check JSON recovered from stdout blocks", () => {
		const gates = gatesFromGhResult('[{"name":"ci","bucket":"fail"}]', "");
		assert.equal(gates[0]?.bucket, "fail");
		assert.equal(isBlockingBucket(gates[0]?.bucket ?? ""), true);
	});

	test("no checks reported is a missing gate, not a silent empty list", () => {
		assert.deepEqual(
			gatesFromGhResult("", "no checks reported on this pull request"),
			[{ name: "pr checks", bucket: "missing" }],
		);
	});

	test("any other gh error is a failed gate with the first line as detail", () => {
		const gates = gatesFromGhResult(
			null,
			"\nUnknown JSON field: conclusion\nmore",
		);
		assert.deepEqual(gates, [
			{
				name: "pr checks",
				bucket: "fail",
				detail: "Unknown JSON field: conclusion",
			},
		]);
	});

	test("cancelled and uppercase failure buckets block", () => {
		assert.equal(isBlockingBucket("cancel"), true);
		assert.equal(isBlockingBucket("FAILURE"), true);
		assert.equal(isBlockingBucket("pending"), false);
	});
});

describe("parseChecks", () => {
	test("maps gh bucket, falling back to conclusion and state", () => {
		const gates = parseChecks(
			JSON.stringify([
				{ name: "check", bucket: "pass" },
				{ name: "lint", bucket: "fail" },
				{ name: "slow", conclusion: "SUCCESS" },
				{ name: "queued", state: "PENDING" },
			]),
		);
		assert.deepEqual(gates, [
			{ name: "check", bucket: "pass" },
			{ name: "lint", bucket: "fail" },
			{ name: "slow", bucket: "success" },
			{ name: "queued", bucket: "pending" },
		]);
	});
});

function scratchRepo(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "review-prep-repo-"));
	const git = (...args: Array<string>): void => {
		execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	};
	git("init", "-b", "main");
	git("config", "user.email", "test@example.invalid");
	git("config", "user.name", "Prep Test");
	execFileSync("mkdir", ["-p", path.join(dir, "src")]);
	execFileSync(
		"sh",
		[
			"-c",
			String.raw`printf 'export const a = 1;\n' > src/app.ts && git add . && git commit -m base`,
		],
		{ cwd: dir },
	);
	return dir;
}

describe("buildPrep integration (temp git repo)", () => {
	test("range form pins merge-base, lists commits, writes diff", () => {
		const dir = scratchRepo();
		execFileSync(
			"sh",
			[
				"-c",
				String.raw`printf 'export const z = 9;\n' >> src/app.ts && git add . && git commit -m 'add app'`,
			],
			{ cwd: dir },
		);
		const prep = buildPrep({
			worktree: false,
			diffOut: path.join(dir, "diff.patch"),
			checkStatus: "not-run",
			gateCmds: [],
			repo: dir,
			range: "main~1..main",
		});
		assert.equal(prep.blocked, false);
		assert.equal(prep.commits.length, 1);
		assert.match(prep.commits[0] ?? "", /add app/);
		assert.equal(prep.empty, false);
		assert.ok(existsSync(prep.diffPath));
		assert.match(readFileSync(prep.diffPath, "utf8"), /export const z = 9/);
		assert.deepEqual(prep.target.kind, "range");
		assert.match(
			prep.commands.signals,
			/review-signals\.ts --range \S+\.\.\S+/,
		);
		assert.match(prep.commands.pack, /node .*review-pack\.ts .*diff\.patch/);
	});

	test("gate commands receive the diff path; non-zero exit blocks with its output", () => {
		const dir = scratchRepo();
		execFileSync(
			"sh",
			[
				"-c",
				String.raw`printf 'export const z = 9;\n' >> src/app.ts && git add . && git commit -m 'add app'`,
			],
			{ cwd: dir },
		);
		const prep = buildPrep({
			worktree: false,
			diffOut: path.join(dir, "diff.patch"),
			checkStatus: "not-run",
			gateCmds: [
				'test -f ""$REVIEW_TRIAGE_DIFF_PATH""',
				"echo blocked-by-configured-gate >&2; exit 3",
			],
			repo: dir,
			range: "main~1..main",
		});
		assert.equal(prep.blocked, true);
		assert.match(prep.blockReasons.join(" "), /blocked-by-configured-gate/);
		const gateResults = prep.gates.filter((g) => g.name.startsWith("gate-cmd"));
		assert.deepEqual(
			gateResults.map((g) => g.bucket),
			["pass", "fail"],
		);
	});

	test("branch form falls back to main when origin/HEAD is not symbolic", () => {
		const dir = scratchRepo();
		execFileSync(
			"sh",
			[
				"-c",
				String.raw`git checkout -b feature && printf 'export const c = 3;\n' >> src/app.ts && git add . && git commit -m 'add c'`,
			],
			{ cwd: dir },
		);
		const prep = buildPrep({
			worktree: false,
			diffOut: path.join(dir, "diff.patch"),
			checkStatus: "not-run",
			gateCmds: [],
			repo: dir,
			branch: "feature",
		});
		assert.equal(prep.label, "main..feature");
		assert.equal(prep.commits.length, 1);
		assert.match(prep.commits[0] ?? "", /add c/);
	});

	test("clean range with passing check status is not blocked", () => {
		const dir = scratchRepo();
		execFileSync(
			"sh",
			[
				"-c",
				String.raw`printf 'export const b = 2;\n' >> src/app.ts && git add . && git commit -m 'add b'`,
			],
			{ cwd: dir },
		);
		const prep = buildPrep({
			worktree: false,
			diffOut: path.join(dir, "diff.patch"),
			checkStatus: "pass",
			gateCmds: [],
			repo: dir,
			range: "main~1..main",
		});
		assert.equal(prep.blocked, false);
		assert.deepEqual(prep.gates, [{ name: "canonical-check", bucket: "pass" }]);
	});

	test("worktree form includes untracked files in the pinned diff", () => {
		const dir = scratchRepo();
		execFileSync(
			"sh",
			["-c", String.raw`printf 'export const fresh = 1;\n' > src/fresh.ts`],
			{ cwd: dir },
		);
		const prep = buildPrep({
			worktree: true,
			diffOut: path.join(dir, "diff.patch"),
			checkStatus: "not-run",
			gateCmds: [],
			repo: dir,
		});
		assert.equal(prep.empty, false);
		assert.match(readFileSync(prep.diffPath, "utf8"), /src\/fresh\.ts/);
		assert.match(readFileSync(prep.diffPath, "utf8"), /fresh = 1/);
		assert.match(prep.commands.pack, /review-pack\.ts .*diff\.patch/);
	});
});
