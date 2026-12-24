#!/usr/bin/env node
// Deterministic Layer 0 signals for adaptive PR review triage.
//
// Parses a unified diff into the JSON state a decision model (Jev via
// codemode classify) or a root agent consumes to pick a review tier and
// lanes. This file is the sensor only: it emits facts and hard floors,
// never a final tier. The classifier questions, thresholds, and lane
// dispatch live with the caller. Git adapters (commit, range, working
// tree) are thin wrappers over the pure diff parser.
//
// Usage:
//   node scripts/review-signals.ts [--commit REV | --range A..B |
//                                   --worktree | --diff-file PATH]
//                                   [--subject TEXT]
// Default source is the working tree against HEAD (untracked files
// included as additions). Output is one JSON object on stdout.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

export type ReviewTier = "tier0_trivial" | "tier1_standard" | "tier2_high_risk";

export interface ReviewSignals {
	subject: string;
	subjects?: Array<string>;
	filesChanged: number;
	additions: number;
	deletions: number;
	effectiveAdditions: number;
	effectiveDeletions: number;
	noiseFiles: Array<string>;
	paths: Array<string>;
	pathsTruncated: boolean;
	codeFilesChanged: number;
	docsOnly: boolean;
	touchesTests: boolean;
	testFilesChanged: number;
	testsRemoved: boolean;
	touchesDocs: boolean;
	touchesGoverningDocs: boolean;
	sensitivityTags: Record<string, Array<string>>;
	sensitiveTags: Array<string>;
	commentLinesAdded: number;
	commentLinesRemoved: number;
	suppressionsAdded: number;
	tryCatchAdded: number;
	errorHandlingChanged: number;
	exportedSymbolsAdded: number;
	exportedSymbolsRemoved: number;
	newDependencyFiles: Array<string>;
	breakingMarker: boolean;
	patternTriggers: Array<string>;
	hunkHeadersSample: Array<string>;
	hardTierFloor: ReviewTier;
	laneHints: { comment: boolean; architect: boolean };
}

const MAX_PATHS = 50;
const MAX_HUNK_HEADERS = 8;
const MIN_REMOVED_TEST_LINES = 10;
const LARGE_CHANGE_LINES = 1000;
const LARGE_CHANGE_FILES = 25;
const MAX_SUBJECTS = 20;
const HUNK_MARKER = "@@";

const NOISE_PATTERNS: Array<RegExp> = [
	/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Pipfile\.lock|go\.sum)$/,
	/(^|\/)__snapshots__\//,
	/\.snap$/,
	/(^|\/)generated\//,
	/\.generated\.[^/]+$/,
	/(^|\/)vendor\//,
];

const COMMENT_PREFIXES: Record<string, Array<string>> = {
	".ts": ["//", "/*", "*"],
	".tsx": ["//", "/*", "*"],
	".js": ["//", "/*", "*"],
	".jsx": ["//", "/*", "*"],
	".mjs": ["//", "/*", "*"],
	".cjs": ["//", "/*", "*"],
	".java": ["//", "/*", "*"],
	".go": ["//", "/*", "*"],
	".rs": ["//", "/*", "*"],
	".c": ["//", "/*", "*"],
	".h": ["//", "/*", "*"],
	".cpp": ["//", "/*", "*"],
	".py": ["#"],
	".sh": ["#"],
	".yml": ["#"],
	".yaml": ["#"],
	".toml": ["#"],
	".css": ["/*", "*"],
};

// Token match, not substring: lockfiles must not read as concurrency
// locks, and a session transcript store must not read as auth.
const SENSITIVITY_TOKENS: Record<string, Array<string>> = {
	auth: [
		"auth",
		"authentication",
		"login",
		"token",
		"credential",
		"credentials",
		"password",
		"oauth",
	],
	billing: ["billing", "payment", "payments", "invoice", "charge"],
	permissions: [
		"permission",
		"permissions",
		"acl",
		"rbac",
		"policy",
		"policies",
		"security",
		"sandbox",
	],
	migrations: ["migration", "migrations", "schema"],
	concurrency: ["mutex", "atomic", "race"],
	persistence: ["database", "sqlite", "db"],
	"ci-infra": ["workflow", "workflows", "dockerfile", "terraform"],
	"public-api": ["public"],
	"shared-core": ["core", "shared"],
};

const SENSITIVITY_STEMS: Record<string, Array<string>> = {
	migrations: ["migrat"],
	concurrency: ["concurr"],
	persistence: ["persist"],
};

const HARD_FLOOR_TAGS = new Set([
	"auth",
	"billing",
	"permissions",
	"migrations",
]);

const SUPPRESSION_PATTERN =
	/(eslint-disable|@ts-ignore|ts-expect-error|shellcheck disable|noqa|type:\s*ignore|oxlint-disable)/;

function sensitivityTagsFor(filePath: string): Array<string> {
	const segments = filePath.toLowerCase().split("/");
	const tokens = filePath.toLowerCase().split(/[^a-z0-9]+/);
	const tags: Array<string> = [];
	for (const [tag, words] of Object.entries(SENSITIVITY_TOKENS)) {
		if (tokens.some((token) => words.includes(token))) {
			tags.push(tag);
		}
	}
	for (const [tag, stems] of Object.entries(SENSITIVITY_STEMS)) {
		if (tokens.some((token) => stems.some((stem) => token.startsWith(stem)))) {
			tags.push(tag);
		}
	}
	if (filePath.startsWith(".github/workflows/") || filePath === "mise.toml") {
		tags.push("ci-infra");
	}
	if (segments.includes("api")) {
		tags.push("public-api");
	}
	if (
		filePath === "docs/architecture.md" ||
		filePath === "docs/philosophy.md" ||
		filePath === "docs/glossary.md" ||
		filePath === "CONTRIBUTING.md" ||
		filePath.startsWith("docs/adr/") ||
		path.basename(filePath) === "AGENTS.md"
	) {
		tags.push("governing-docs");
	}
	return [...new Set(tags)];
}

function isNoise(filePath: string): boolean {
	return NOISE_PATTERNS.some((pattern) => pattern.test(filePath));
}

function isTestFile(filePath: string): boolean {
	const lower = filePath.toLowerCase();
	return (
		lower.includes("test") ||
		lower.includes("spec") ||
		lower.startsWith("tests/")
	);
}

function isCodeFile(filePath: string): boolean {
	return path.extname(filePath) in COMMENT_PREFIXES;
}

function isCommentOnlyLine(filePath: string, text: string): boolean {
	const prefixes = COMMENT_PREFIXES[path.extname(filePath)];
	if (prefixes === undefined) {
		return false;
	}
	const trimmed = text.trimStart();
	return prefixes.some((prefix) => trimmed.startsWith(prefix));
}

interface FileCounts {
	added: number;
	removed: number;
	commentAdded: number;
	commentRemoved: number;
	testRemovedLines: number;
}

function emptyCounts(): FileCounts {
	return {
		added: 0,
		removed: 0,
		commentAdded: 0,
		commentRemoved: 0,
		testRemovedLines: 0,
	};
}

/** Parses unified diff text; the only entry point fed by every git adapter. */
export function signalsFromDiff(
	diffText: string,
	subject = "",
	subjects?: Array<string>,
): ReviewSignals {
	const counts = new Map<string, FileCounts>();
	const hunkHeaders: Array<string> = [];
	let current: string | undefined;
	let suppressionsAdded = 0;
	let tryCatchAdded = 0;
	let errorHandlingChanged = 0;
	let exportedAdded = 0;
	let exportedRemoved = 0;
	const ensure = (file: string): FileCounts => {
		const existing = counts.get(file);
		if (existing !== undefined) {
			return existing;
		}
		const created = emptyCounts();
		counts.set(file, created);
		return created;
	};

	for (const line of diffText.split("\n")) {
		if (line.startsWith("diff --git ")) {
			const match = /^diff --git a\/.* b\/(?<target>.*)$/.exec(line.trim());
			current = match?.groups?.target ?? current;
			if (current !== undefined) {
				ensure(current);
			}
			continue;
		}
		if (line.startsWith("--- ")) {
			const source = line.replace(/^--- /, "").trim().replace(/^a\//, "");
			if (source !== "/dev/null") {
				current = source;
				ensure(current);
			}
			continue;
		}
		if (line.startsWith("+++ ")) {
			const target = line.replace(/^\+\+\+ /, "").trim();
			if (target !== "/dev/null") {
				current = target.replace(/^b\//, "");
				ensure(current);
			}
			continue;
		}
		if (line.startsWith(HUNK_MARKER)) {
			const markerEnd =
				line.indexOf(HUNK_MARKER, HUNK_MARKER.length) + HUNK_MARKER.length;
			const header = line.slice(markerEnd).trim();
			if (header !== "" && hunkHeaders.length < MAX_HUNK_HEADERS) {
				hunkHeaders.push(header);
			}
			continue;
		}
		if (current === undefined || (line[0] !== "+" && line[0] !== "-")) {
			continue;
		}
		const body = line.slice(1);
		const fileCounts = ensure(current);
		const inCode = isCodeFile(current);
		if (line[0] === "+") {
			fileCounts.added++;
			if (isCommentOnlyLine(current, body)) {
				fileCounts.commentAdded++;
			}
			if (inCode && SUPPRESSION_PATTERN.test(body)) {
				suppressionsAdded++;
			}
			if (inCode && /\btry\s*\{|\bcatch\s*(\(|\{)/.test(body)) {
				tryCatchAdded++;
			}
			if (inCode && /^\s*export\b/.test(body)) {
				exportedAdded++;
			}
		} else {
			fileCounts.removed++;
			if (isCommentOnlyLine(current, body)) {
				fileCounts.commentRemoved++;
			}
			if (inCode && /^\s*export\b/.test(body)) {
				exportedRemoved++;
			}
			if (isTestFile(current)) {
				fileCounts.testRemovedLines++;
			}
		}
		if (inCode && /\b(catch|throw|try)\b/.test(body)) {
			errorHandlingChanged++;
		}
	}

	const paths = [...counts.keys()].sort();
	let additions = 0;
	let deletions = 0;
	let effectiveAdditions = 0;
	let effectiveDeletions = 0;
	let commentLinesAdded = 0;
	let commentLinesRemoved = 0;
	let testFilesChanged = 0;
	let testLinesAdded = 0;
	let testLinesRemoved = 0;
	const noiseFiles: Array<string> = [];
	const sensitivityTags: Record<string, Array<string>> = {};
	for (const file of paths) {
		const fileCounts = counts.get(file) ?? emptyCounts();
		additions += fileCounts.added;
		deletions += fileCounts.removed;
		if (isNoise(file)) {
			noiseFiles.push(file);
		} else {
			effectiveAdditions += fileCounts.added;
			effectiveDeletions += fileCounts.removed;
		}
		commentLinesAdded += fileCounts.commentAdded;
		commentLinesRemoved += fileCounts.commentRemoved;
		if (isTestFile(file)) {
			testFilesChanged++;
			testLinesAdded += fileCounts.added;
			testLinesRemoved += fileCounts.removed;
		}
		for (const tag of sensitivityTagsFor(file)) {
			(sensitivityTags[tag] ??= []).push(file);
		}
	}

	const codeFiles = paths.filter((file) => isCodeFile(file));
	const docsFiles = paths.filter((file) => file.endsWith(".md"));
	const dependencyFiles = paths.filter((file) =>
		/(^|\/)(package\.json|package-lock\.json|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|requirements[^/]*\.txt|mise\.toml)$/.test(
			file,
		),
	);
	const sensitiveTags = Object.keys(sensitivityTags).sort();
	const breakingMarker =
		/!:\s/.test(subject) ||
		/\bBREAKING\b/.test(subject) ||
		subjects?.some((s) => /!:\s/.test(s) || /\bBREAKING\b/.test(s)) === true;
	const testsRemoved =
		testFilesChanged > 0 &&
		testLinesRemoved > testLinesAdded &&
		testLinesRemoved >= MIN_REMOVED_TEST_LINES;

	const patternTriggers: Array<string> = [];
	for (const tag of sensitiveTags) {
		patternTriggers.push(`sensitive-path:${tag}`);
	}
	if (suppressionsAdded > 0) {
		patternTriggers.push("suppression-added");
	}
	if (tryCatchAdded > 0) {
		patternTriggers.push("try-catch-added");
	}
	if (errorHandlingChanged > 0) {
		patternTriggers.push("error-handling-changed");
	}
	if (testsRemoved) {
		patternTriggers.push("tests-removed");
	}
	if (dependencyFiles.length > 0) {
		patternTriggers.push("new-dependency");
	}
	if (breakingMarker) {
		patternTriggers.push("breaking-marker");
	}
	if (exportedRemoved > 0) {
		patternTriggers.push("exported-surface-removed");
	}
	if (
		effectiveAdditions + effectiveDeletions > LARGE_CHANGE_LINES ||
		paths.length > LARGE_CHANGE_FILES
	) {
		patternTriggers.push("large-change");
	}

	// Floor, not verdict: a cheap caller may raise the tier, never lower it
	// below this without an explicit human override.
	const hasSensitiveCode = codeFiles.some((file) =>
		sensitivityTagsFor(file).some((tag) => HARD_FLOOR_TAGS.has(tag)),
	);
	let hardTierFloor: ReviewTier = "tier0_trivial";
	if (codeFiles.length > 0) {
		hardTierFloor = "tier1_standard";
	}
	const floorTier2 =
		hasSensitiveCode ||
		breakingMarker ||
		(testsRemoved && codeFiles.length > 0) ||
		(exportedRemoved > 0 && (sensitivityTags["public-api"]?.length ?? 0) > 0);
	if (floorTier2) {
		hardTierFloor = "tier2_high_risk";
	}

	const signals: ReviewSignals = {
		subject,
		filesChanged: paths.length,
		additions,
		deletions,
		effectiveAdditions,
		effectiveDeletions,
		noiseFiles,
		paths: paths.slice(0, MAX_PATHS),
		pathsTruncated: paths.length > MAX_PATHS,
		codeFilesChanged: codeFiles.length,
		docsOnly: paths.length > 0 && docsFiles.length === paths.length,
		touchesTests: testFilesChanged > 0,
		testFilesChanged,
		testsRemoved,
		touchesDocs: docsFiles.length > 0,
		touchesGoverningDocs: (sensitivityTags["governing-docs"]?.length ?? 0) > 0,
		sensitivityTags,
		sensitiveTags,
		commentLinesAdded,
		commentLinesRemoved,
		suppressionsAdded,
		tryCatchAdded,
		errorHandlingChanged,
		exportedSymbolsAdded: exportedAdded,
		exportedSymbolsRemoved: exportedRemoved,
		newDependencyFiles: dependencyFiles,
		breakingMarker,
		patternTriggers,
		hunkHeadersSample: hunkHeaders,
		hardTierFloor,
		laneHints: {
			comment: commentLinesAdded + commentLinesRemoved > 0,
			architect:
				breakingMarker ||
				(sensitivityTags["governing-docs"]?.length ?? 0) > 0 ||
				(sensitivityTags["public-api"]?.length ?? 0) > 0 ||
				dependencyFiles.length > 0,
		},
	};
	if (subjects !== undefined) {
		signals.subjects = subjects;
	}
	return signals;
}

const repoRoot = path.resolve(import.meta.dirname, "..");

function git(args: Array<string>): string {
	return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

function untrackedDiff(): string {
	const listed = git(["ls-files", "--others", "--exclude-standard"])
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
	let diff = "";
	for (const file of listed) {
		let content: string;
		try {
			content = readFileSync(path.join(repoRoot, file), "utf8");
		} catch {
			continue;
		}
		if (content.includes("\0")) {
			continue;
		}
		const lines = content.split("\n");
		if (lines.at(-1) === "") {
			lines.pop();
		}
		diff += `diff --git a/${file} b/${file}\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n`;
		for (const line of lines) {
			diff += `+${line}\n`;
		}
	}
	return diff;
}

function main(argv: Array<string>): void {
	let source = "worktree";
	let value: string | undefined;
	let subjectOverride: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--commit" || arg === "--range" || arg === "--diff-file") {
			source = arg.replace(/^--/, "");
			value = argv[++i];
		} else if (arg === "--worktree") {
			source = "worktree";
		} else if (arg === "--subject") {
			subjectOverride = argv[++i];
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}

	let signals: ReviewSignals;
	if (source === "commit") {
		if (value === undefined) {
			throw new Error("--commit needs a revision");
		}
		const subject =
			subjectOverride ?? git(["log", "-1", "--format=%s", value]).trim();
		signals = signalsFromDiff(git(["show", "--format=", value]), subject);
	} else if (source === "range") {
		if (value === undefined) {
			throw new Error("--range needs A..B");
		}
		const subjects = git(["log", "--format=%s", value])
			.trim()
			.split("\n")
			.filter(Boolean);
		signals = signalsFromDiff(
			git(["diff", value]),
			subjects[0] ?? "",
			subjects.slice(0, MAX_SUBJECTS),
		);
	} else if (source === "diff-file") {
		if (value === undefined) {
			throw new Error("--diff-file needs a path");
		}
		signals = signalsFromDiff(
			readFileSync(value, "utf8"),
			subjectOverride ?? "diff file",
		);
	} else {
		const diff = git(["diff", "HEAD"]) + untrackedDiff();
		signals = signalsFromDiff(diff, subjectOverride ?? "working tree");
	}
	process.stdout.write(`${JSON.stringify(signals, null, "\t")}\n`);
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const [, , ...args] = process.argv;
	main(args);
}
