#!/usr/bin/env node
// Deterministic prep for review triage: pin the fixed point, list
// commits, write the lane diff file, inventory gates, and run any
// maintainer-configured block-gate commands before anything reaches
// the classifier. Step 1 runs this; its JSON is the single source
// for the label, BLOCK decision, and snippet TARGET. Block-gate
// policy (secret scanning included) is deliberately outsourced:
// maintainers pass --gate-cmd '<tool invocation>' per repo practice
// instead of this script growing its own scanners.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const RANGE_SEPARATOR = "..";
const SHORT_SHA_LENGTH = 7;
const MAX_CHILD_OUTPUT_BYTES = 67_108_864; // 64 MiB
const GATE_TIMEOUT_MS = 120_000;
// Shell-quote one word for the command strings prep emits: refs and
// paths are operator-controlled and may contain spaces or shell
// metacharacters, and the step-2 glue executes these strings verbatim.
export function shellQuote(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

const SIGNALS_SCRIPT = ".pi/skills/review-triage/scripts/review-signals.ts";
const PACK_SCRIPT = ".pi/skills/review-triage/scripts/review-pack.ts";
const GATE_DETAIL_MAX_CHARS = 200;

export type PrepTarget =
	| { kind: "range"; base: string; head: string }
	| { kind: "commit"; rev: string }
	| { kind: "worktree" };

export interface PrepGate {
	name: string;
	bucket: string;
	// First useful output line from a gate command; absent for PR/
	// canonical-check gates, which carry no captured output.
	detail?: string;
}

export interface ReviewPrep {
	// Absolute repo root prep ran in; the step-2 codemode script cds here.
	repo: string;
	target: PrepTarget;
	label: string;
	mergeBase: string | null;
	commits: Array<string>;
	diffPath: string;
	empty: boolean;
	// Ready-to-run shell for step 2 glue, so the codemode snippet
	// never re-derives per-target command construction.
	commands: { signals: string; pack: string };
	gates: Array<PrepGate>;
	blocked: boolean;
	blockReasons: Array<string>;
}

const BLOCKING_BUCKETS = new Set(["fail", "failure", "cancel", "cancelled"]);

export function isBlockingBucket(bucket: string): boolean {
	return BLOCKING_BUCKETS.has(bucket.toLowerCase());
}

export function parseChecks(jsonText: string): Array<PrepGate> {
	const parsed: unknown = JSON.parse(jsonText);
	if (!Array.isArray(parsed)) {
		return [];
	}
	return parsed.map((entry) => {
		const fields = fieldMap(entry);
		const name = stringField(fields, "name") || "(unnamed)";
		const bucket = (
			stringField(fields, "bucket") ||
			stringField(fields, "conclusion") ||
			stringField(fields, "state") ||
			"unknown"
		).toLowerCase();
		return { name, bucket };
	});
}

// gh exits non-zero both when checks fail (JSON still on stdout) and on
// errors (message on stderr, no JSON). Only the first case is parseable;
// "no checks" is a missing gate, every other error is a failed gate, so
// a broken inventory blocks instead of silently unblocking the run.
export function gatesFromGhResult(
	stdout: string | null,
	stderr: string,
): Array<PrepGate> {
	if (stdout !== null && stdout.trim() !== "") {
		return parseChecks(stdout);
	}
	const detail =
		stderr
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line !== "") ?? "gh pr checks failed";
	if (/no checks/i.test(detail)) {
		return [{ name: "pr checks", bucket: "missing" }];
	}
	return [{ name: "pr checks", bucket: "fail", detail }];
}

function ghChecks(pr: string, repo: string): Array<PrepGate> {
	try {
		return gatesFromGhResult(
			run("gh", ["pr", "checks", pr, "--json", "name,bucket,state"], repo),
			"",
		);
	} catch (error) {
		const fields = fieldMap(error);
		const stdout = fields.get("stdout");
		const stderr = fields.get("stderr");
		return gatesFromGhResult(
			typeof stdout === "string" ? stdout : null,
			typeof stderr === "string" ? stderr : "",
		);
	}
}

function run(cmd: string, args: Array<string>, cwd: string): string {
	return execFileSync(cmd, args, {
		cwd,
		encoding: "utf8",
		maxBuffer: MAX_CHILD_OUTPUT_BYTES,
	});
}

interface PrepOptions {
	pr?: string;
	range?: string;
	branch?: string;
	commit?: string;
	worktree: boolean;
	diffOut: string;
	checkStatus: string;
	gateCmds: Array<string>;
	repo: string;
}

function runGateCmds(
	cmds: Array<string>,
	repo: string,
	diffPath: string,
	label: string,
): Array<PrepGate> {
	return cmds.map((cmd, index) => {
		const name = `gate-cmd ${index + 1}: ${cmd}`;
		const result = spawnSync("sh", ["-c", cmd], {
			cwd: repo,
			env: {
				...process.env,
				REVIEW_TRIAGE_DIFF_PATH: diffPath,
				REVIEW_TRIAGE_LABEL: label,
				REVIEW_TRIAGE_REPO: repo,
			},
			encoding: "utf8",
			timeout: GATE_TIMEOUT_MS,
			maxBuffer: MAX_CHILD_OUTPUT_BYTES,
		});
		if (result.error !== undefined) {
			return { name, bucket: "fail", detail: result.error.message };
		}
		if (result.status === 0) {
			return { name, bucket: "pass" };
		}
		const output = `${result.stderr}\n${result.stdout}`;
		const detail =
			output
				.split("\n")
				.map((line) => line.trim())
				.find((line) => line !== "")
				?.slice(0, GATE_DETAIL_MAX_CHARS) ?? `exit ${result.status}`;
		return { name, bucket: "fail", detail };
	});
}

function parseArgs(argv: Array<string>, repo: string): PrepOptions {
	const options: PrepOptions = {
		worktree: false,
		diffOut: "/tmp/review-triage/diff.patch",
		checkStatus: "not-run",
		gateCmds: [],
		repo,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = argv[i + 1];
		const take = (): string => {
			if (next === undefined) {
				throw new Error(`${arg} needs a value`);
			}
			i++;
			return next;
		};
		switch (arg) {
			case "--pr":
				options.pr = take();
				break;
			case "--range":
				options.range = take();
				break;
			case "--branch":
				options.branch = take();
				break;
			case "--commit":
				options.commit = take();
				break;
			case "--worktree":
				options.worktree = true;
				break;
			case "--diff-out":
				options.diffOut = take();
				break;
			case "--check-status":
				options.checkStatus = take();
				break;
			case "--gate-cmd":
				options.gateCmds.push(take());
				break;
			case "--repo":
				options.repo = take();
				break;
			default:
				throw new Error(`unknown argument ${arg}`);
		}
	}
	const forms =
		[options.pr, options.range, options.branch, options.commit].filter(
			(v) => v !== undefined,
		).length + (options.worktree ? 1 : 0);
	if (forms !== 1) {
		throw new Error(
			"usage: review-prep.ts (--pr N | --range A..B | --branch REF | --commit REV | --worktree) [--check-status pass|fail|not-run] [--gate-cmd CMD]... [--diff-out PATH]",
		);
	}
	return options;
}

function defaultBranch(git: (args: Array<string>) => string): string {
	try {
		const ref = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
			.trim()
			.replace(/^origin\//, "");
		if (ref !== "") {
			return ref;
		}
	} catch {
		// origin/HEAD absent or not symbolic in this clone; fall through.
	}
	try {
		git(["rev-parse", "--verify", "-q", "main"]);
		return "main";
	} catch {
		return "origin/main";
	}
}

export function buildPrep(options: PrepOptions): ReviewPrep {
	const { repo } = options;
	const git = (args: Array<string>): string => run("git", args, repo);
	let target: PrepTarget;
	let label: string;
	let mergeBase: string | null;
	let commits: Array<string>;
	let diffText: string;

	if (options.pr !== undefined) {
		const parsed: unknown = JSON.parse(
			run(
				"gh",
				[
					"pr",
					"view",
					options.pr,
					"--json",
					"baseRefOid,headRefOid,baseRefName,headRefName",
				],
				repo,
			),
		);
		const fields = fieldMap(parsed);
		const base = stringField(fields, "baseRefOid");
		const head = stringField(fields, "headRefOid");
		if (base === "" || head === "") {
			throw new Error(`gh pr view ${options.pr} missing base/head SHAs`);
		}
		mergeBase = git(["merge-base", base, head]).trim();
		target = { kind: "range", base: mergeBase, head };
		label = `${stringField(fields, "baseRefName") || base}..${stringField(fields, "headRefName") || head}`;
		commits = git(["log", "--oneline", `${mergeBase}..${head}`])
			.split("\n")
			.filter((line) => line !== "");
		diffText = git(["diff", "--find-renames", mergeBase, head]);
	} else if (options.range !== undefined || options.branch !== undefined) {
		let base: string;
		let head: string;
		if (options.range !== undefined) {
			const sep = options.range.indexOf(RANGE_SEPARATOR);
			if (sep < 0) {
				throw new Error("--range needs A..B");
			}
			base = options.range.slice(0, sep);
			head = options.range.slice(sep + RANGE_SEPARATOR.length);
		} else {
			head = options.branch ?? "";
			base = defaultBranch(git);
		}
		mergeBase = git(["merge-base", base, head]).trim();
		label = `${base}..${head}`;
		// Pin the head to a commit SHA: a branch ref left floating
		// would let sensor/pack drift past the diff prep pinned.
		head = git(["rev-parse", `${head}^{commit}`]).trim();
		target = { kind: "range", base: mergeBase, head };
		commits = git(["log", "--oneline", `${mergeBase}..${head}`])
			.split("\n")
			.filter((line) => line !== "");
		diffText = git(["diff", "--find-renames", mergeBase, head]);
	} else if (options.commit !== undefined) {
		const rev = git(["rev-parse", options.commit]).trim();
		target = { kind: "commit", rev };
		label = rev;
		let parent = "";
		try {
			parent = git(["rev-parse", `${rev}^`]).trim();
		} catch {
			// Root commit: no parent, the diff below falls back to git show.
		}
		mergeBase = parent === "" ? null : parent;
		commits = [
			`${rev.slice(0, SHORT_SHA_LENGTH)} ${git(["log", "-1", "--format=%s", rev]).trim()}`,
		];
		diffText =
			parent === ""
				? git(["show", "--format=", "--unified=0", rev])
				: git(["diff", "--find-renames", parent, rev]);
	} else {
		target = { kind: "worktree" };
		label = "worktree vs HEAD";
		mergeBase = git(["rev-parse", "HEAD"]).trim();
		commits = [];
		// Untracked files are part of the change (the sensor counts
		// them), so the pinned diff must carry them too; git diff
		// --no-index against /dev/null exits 1 with the diff on stdout.
		const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"])
			.split("\0")
			.filter((file) => file !== "");
		const untrackedDiffs = untracked.map((file) => {
			try {
				return git(["diff", "--no-index", "--", "/dev/null", file]);
			} catch (error) {
				const stdout = fieldMap(error).get("stdout");
				if (typeof stdout !== "string") {
					throw error;
				}
				return stdout;
			}
		});
		diffText =
			git(["diff", "--find-renames", "HEAD"]) + untrackedDiffs.join("");
	}

	let gates: Array<PrepGate>;
	if (options.pr !== undefined) {
		gates = ghChecks(options.pr, repo);
	} else {
		gates = [
			{
				name: "canonical-check",
				bucket:
					options.checkStatus === "pass" || options.checkStatus === "fail"
						? options.checkStatus
						: "not-run",
			},
		];
	}

	// Pack reads the diff file prep just pinned, for every target
	// form, so lane diff, sensor input, and model input cannot drift
	// into three different definitions of the change.
	const packCommand = `node ${PACK_SCRIPT} ${shellQuote(options.diffOut)}`;
	const repoArg = `--repo ${shellQuote(path.resolve(repo))}`;
	const commands =
		target.kind === "range"
			? {
					signals: `node ${SIGNALS_SCRIPT} --range ${shellQuote(`${target.base}..${target.head}`)} ${repoArg}`,
					pack: packCommand,
				}
			: target.kind === "commit"
				? {
						signals: `node ${SIGNALS_SCRIPT} --commit ${shellQuote(target.rev)} ${repoArg}`,
						pack: packCommand,
					}
				: {
						signals: `node ${SIGNALS_SCRIPT} --worktree ${repoArg}`,
						pack: packCommand,
					};

	mkdirSync(path.dirname(options.diffOut), { recursive: true });
	writeFileSync(options.diffOut, diffText);

	// Maintainer-configured block gates run after the diff file exists
	// so commands can consume it via $REVIEW_TRIAGE_DIFF_PATH.
	gates.push(...runGateCmds(options.gateCmds, repo, options.diffOut, label));

	const blockReasons: Array<string> = [];
	for (const gate of gates) {
		if (isBlockingBucket(gate.bucket)) {
			const why =
				gate.detail ??
				(gate.bucket === "fail" ? undefined : `bucket: ${gate.bucket}`);
			blockReasons.push(
				why === undefined
					? `gate failed: ${gate.name}`
					: `gate failed: ${gate.name} (${why})`,
			);
		}
	}

	return {
		repo: path.resolve(repo),
		target,
		label,
		mergeBase,
		commits,
		diffPath: options.diffOut,
		empty: diffText.trim() === "",
		commands,
		gates,
		blocked: blockReasons.length > 0,
		blockReasons,
	};
}

function fieldMap(value: unknown): Map<string, unknown> {
	const map = new Map<string, unknown>();
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return map;
	}
	for (const [key, entry] of Object.entries(value)) {
		map.set(key, entry);
	}
	return map;
}

function stringField(map: Map<string, unknown>, key: string): string {
	const value = map.get(key);
	return typeof value === "string" ? value : "";
}

function main(argv: Array<string>): void {
	// Skill layout: .pi/skills/review-triage/scripts/, repo root 4 up.
	const defaultRepo = path.resolve(import.meta.dirname, "../../../..");
	const options = parseArgs(argv, defaultRepo);
	const prep = buildPrep(options);
	process.stdout.write(`${JSON.stringify(prep, null, "\t")}\n`);
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const [, , ...args] = process.argv;
	main(args);
}
