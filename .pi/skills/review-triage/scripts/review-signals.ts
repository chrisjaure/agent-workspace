// Layer 0 sensor for adaptive PR review triage: per-file records in,
// facts, pattern triggers, lane hints, and a hard tier floor out. It
// never emits a final tier; review-merge.ts and the classifier
// caller combine the floor with judgment. Records and plumbing parsing
// live in review-records.ts.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
	applyPlumbing,
	isNoisePath,
	parseNumstatZ,
	recordsFromAddedEntries,
	splitDiffSections,
} from "./review-records.ts";
import type { FileRecord } from "./review-records.ts";

export type ReviewTier = "tier0_trivial" | "tier1_standard" | "tier2_high_risk";

export interface ReviewSignals {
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
	subjectBreakingMarker: boolean;
	patternTriggers: Array<string>;
	hunkHeadersSample: Array<string>;
	renames: Array<{ from: string; to: string }>;
	untrackedSkippedFiles: Array<string>;
	skipFacts: { renameOnly: boolean; allNoise: boolean; commentOnly: boolean };
	hardTierFloor: ReviewTier;
	laneHints: { comment: boolean; architect: boolean };
}

const MAX_PATHS = 50;
const MAX_HUNK_HEADERS = 8;
const MIN_REMOVED_TEST_LINES = 10;
const LARGE_CHANGE_LINES = 1000;
const LARGE_CHANGE_FILES = 25;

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
// Categories and their evidence in this repo: auth (peer-client auth,
// launcher auth.json credential gate), permissions (receiver permission
// surfaces), migrations (session-search index schema), concurrency
// (launcher/registry locks), persistence (sqlite index), ci-infra
// (.github/workflows, mise.toml), public-api (api segment), shared-core
// (core modules), governing-docs (exact paths in sensitivityTagsFor).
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

const HARD_FLOOR_TAGS = new Set(["auth", "permissions", "migrations"]);

const SUPPRESSION_PATTERN =
	/(eslint-disable|@ts-ignore|ts-expect-error|shellcheck disable|noqa|type:\s*ignore|oxlint-disable)/;
const TRY_CATCH_PATTERN = /\btry\s*\{|\bcatch\s*(\(|\{)/;
const ERROR_HANDLING_PATTERN = /\b(catch|throw|try)\b/;
const BREAKING_PATTERN = /\bBREAKING[ -]CHANGE\b/;
const EXPORT_PATTERN = /^\s*export\b/;
const DEPENDENCY_FILE_PATTERN =
	/(^|\/)(package\.json|package-lock\.json|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|requirements[^/]*\.txt|mise\.toml)$/;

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

function isTestFile(filePath: string): boolean {
	const lower = filePath.toLowerCase();
	const segments = lower.split("/");
	if (
		segments.some((s) => s === "tests" || s === "test" || s === "__tests__")
	) {
		return true;
	}
	const base = segments.at(-1) ?? "";
	return (
		base.startsWith("test-") ||
		base.startsWith("test_") ||
		base.includes(".test.") ||
		base.includes(".spec.") ||
		base.includes("_test.")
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

export interface SignalOptions {
	untrackedSkippedFiles?: Array<string>;
	/** Adapter-computed from subjects; only set under explicit opt-in. */
	subjectBreakingMarker?: boolean;
}

/** Signals from diff text alone (tests and plumbing-free callers). */
export function signalsFromDiff(
	diffText: string,
	options: SignalOptions = {},
): ReviewSignals {
	return signalsFromRecords(splitDiffSections(diffText), options);
}

/** Signals from per-file records (git adapters supply plumbing-backed ones). */
export function signalsFromRecords(
	records: Array<FileRecord>,
	options: SignalOptions = {},
): ReviewSignals {
	const paths = [...new Set(records.map((r) => r.path))].sort();
	let additions = 0;
	let deletions = 0;
	let effectiveAdditions = 0;
	let effectiveDeletions = 0;
	let commentLinesAdded = 0;
	let commentLinesRemoved = 0;
	let suppressionsAdded = 0;
	let tryCatchAdded = 0;
	let errorHandlingChanged = 0;
	let exportedAdded = 0;
	let exportedRemoved = 0;
	let breakingInDiff = false;
	const hunkHeaders: Array<string> = [];
	for (const record of records) {
		additions += record.additions;
		deletions += record.deletions;
		if (!isNoisePath(record.path)) {
			effectiveAdditions += record.additions;
			effectiveDeletions += record.deletions;
		}
		for (const header of record.hunkHeaders) {
			if (hunkHeaders.length < MAX_HUNK_HEADERS) {
				hunkHeaders.push(header);
			}
		}
		const inCode = isCodeFile(record.path);
		for (const line of record.addedLines) {
			if (isCommentOnlyLine(record.path, line)) {
				commentLinesAdded++;
			}
			if (BREAKING_PATTERN.test(line)) {
				breakingInDiff = true;
			}
			if (inCode) {
				if (SUPPRESSION_PATTERN.test(line)) {
					suppressionsAdded++;
				}
				if (TRY_CATCH_PATTERN.test(line)) {
					tryCatchAdded++;
				}
				if (EXPORT_PATTERN.test(line)) {
					exportedAdded++;
				}
				if (ERROR_HANDLING_PATTERN.test(line)) {
					errorHandlingChanged++;
				}
			}
		}
		for (const line of record.removedLines) {
			if (isCommentOnlyLine(record.path, line)) {
				commentLinesRemoved++;
			}
			if (inCode) {
				if (EXPORT_PATTERN.test(line)) {
					exportedRemoved++;
				}
				if (ERROR_HANDLING_PATTERN.test(line)) {
					errorHandlingChanged++;
				}
			}
		}
	}

	const renames = records.flatMap((r) =>
		r.fromPath === undefined ? [] : [{ from: r.fromPath, to: r.path }],
	);
	const noiseFiles = paths.filter((file) => isNoisePath(file));
	let testFilesChanged = 0;
	let testLinesAdded = 0;
	let testLinesRemoved = 0;
	const sensitivityTags: Record<string, Array<string>> = {};
	for (const file of paths) {
		if (isTestFile(file)) {
			testFilesChanged++;
			for (const record of records) {
				if (record.path === file) {
					testLinesAdded += record.additions;
					testLinesRemoved += record.deletions;
				}
			}
		}
		for (const tag of sensitivityTagsFor(file)) {
			(sensitivityTags[tag] ??= []).push(file);
		}
	}

	const codeFiles = paths.filter((file) => isCodeFile(file));
	const docsFiles = paths.filter((file) => file.endsWith(".md"));
	const dependencyFiles = paths.filter((file) =>
		DEPENDENCY_FILE_PATTERN.test(file),
	);
	const sensitiveTags = Object.keys(sensitivityTags).sort();
	const breakingMarker =
		breakingInDiff || options.subjectBreakingMarker === true;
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
	// below this without an explicit human override. Floors are policy, not
	// prediction: only primary sensitive paths and public-api removal floor
	// tier2. testsRemoved and breakingMarker stay as hints (pattern triggers
	// above): both are mostly benign in the empirical literature.
	const skipFacts = {
		renameOnly:
			paths.length > 0 &&
			paths.every((p) => renames.some((r) => r.to === p)) &&
			effectiveAdditions + effectiveDeletions === 0,
		allNoise: paths.length > 0 && noiseFiles.length === paths.length,
		commentOnly:
			codeFiles.length > 0 &&
			effectiveAdditions + effectiveDeletions > 0 &&
			commentLinesAdded + commentLinesRemoved >=
				effectiveAdditions + effectiveDeletions,
	};
	const mechanicalSkip =
		skipFacts.renameOnly || skipFacts.allNoise || skipFacts.commentOnly;
	const hasSensitiveCode = codeFiles.some((file) =>
		sensitivityTagsFor(file).some((tag) => HARD_FLOOR_TAGS.has(tag)),
	);
	let hardTierFloor: ReviewTier = "tier0_trivial";
	if (codeFiles.length > 0 && !mechanicalSkip) {
		hardTierFloor = "tier1_standard";
	}
	const floorTier2 =
		hasSensitiveCode ||
		(exportedRemoved > 0 && (sensitivityTags["public-api"]?.length ?? 0) > 0);
	if (floorTier2) {
		hardTierFloor = "tier2_high_risk";
	}

	return {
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
		subjectBreakingMarker: options.subjectBreakingMarker === true,
		patternTriggers,
		hunkHeadersSample: hunkHeaders,
		renames,
		untrackedSkippedFiles: options.untrackedSkippedFiles ?? [],
		skipFacts,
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
}

// Skill layout: .pi/skills/review-triage/scripts/, so the repo root is
// four levels up; a different nesting must adjust this one line.
// --repo overrides it (prep passes its target repo explicitly); the
// default keeps the skill working standalone in this repo.
const repoRoot = path.resolve(import.meta.dirname, "../../../..");
let activeRepoRoot = repoRoot;

function git(args: Array<string>): string {
	return execFileSync("git", args, { cwd: activeRepoRoot, encoding: "utf8" });
}

function plumbedRecords(
	textArgs: Array<string>,
	numstatArgs: Array<string>,
): Array<FileRecord> {
	return applyPlumbing(
		splitDiffSections(git(textArgs)),
		parseNumstatZ(git(numstatArgs)),
	);
}

function untrackedEntries(): {
	entries: Array<{ path: string; content: string }>;
	skipped: Array<string>;
} {
	const listed = git(["ls-files", "--others", "--exclude-standard"])
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
	const entries: Array<{ path: string; content: string }> = [];
	const skipped: Array<string> = [];
	for (const file of listed) {
		let content: string;
		try {
			content = readFileSync(path.join(activeRepoRoot, file), "utf8");
		} catch {
			skipped.push(file);
			continue;
		}
		if (content.includes("\0")) {
			skipped.push(file);
			continue;
		}
		entries.push({ path: file, content });
	}
	return { entries, skipped };
}

function subjectHasBreakingMarker(subjects: Array<string>): boolean {
	return subjects.some((s) => /!:\s/.test(s) || /\bBREAKING\b/.test(s));
}

function main(argv: Array<string>): void {
	let source = "worktree";
	let value: string | undefined;
	let allowSubjectBreakingMarker = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--commit" || arg === "--range" || arg === "--diff-file") {
			source = arg.replace(/^--/, "");
			value = argv[++i];
		} else if (arg === "--worktree") {
			source = "worktree";
		} else if (arg === "--subject-breaking-marker") {
			allowSubjectBreakingMarker = true;
		} else if (arg === "--repo") {
			const repoArg = argv[++i];
			if (repoArg === undefined) {
				throw new Error("--repo needs a path");
			}
			activeRepoRoot = path.resolve(repoArg);
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}

	let signals: ReviewSignals;
	if (source === "commit") {
		if (value === undefined) {
			throw new Error("--commit needs a revision");
		}
		const subjectBreakingMarker = allowSubjectBreakingMarker
			? subjectHasBreakingMarker([
					git(["log", "-1", "--format=%s", value]).trim(),
				])
			: undefined;
		// git show on a merge commit emits a combined diff (empty
		// without conflict resolutions), which would floor a merge at
		// tier0; diff the first parent instead.
		const parents = git(["rev-list", "--parents", "-n", "1", value])
			.trim()
			.split(/\s+/)
			.filter(Boolean);
		const firstParent = parents[1] ?? "";
		// rev-list --parents tokens: the rev itself plus each parent;
		// a merge has at least two parents.
		const mergeParentTokens = 3;
		const isMerge = parents.length >= mergeParentTokens;
		signals = signalsFromRecords(
			isMerge && firstParent !== ""
				? plumbedRecords(
						["diff", "--find-renames", `${firstParent}..${value}`],
						[
							"diff",
							"--numstat",
							"-z",
							"--find-renames",
							`${firstParent}..${value}`,
						],
					)
				: plumbedRecords(
						["show", "--format=", value],
						["show", "--numstat", "-z", "--find-renames", "--format=", value],
					),
			{ subjectBreakingMarker },
		);
	} else if (source === "range") {
		if (value === undefined) {
			throw new Error("--range needs A..B");
		}
		const subjectBreakingMarker = allowSubjectBreakingMarker
			? subjectHasBreakingMarker(
					git(["log", "--format=%s", value]).split("\n").filter(Boolean),
				)
			: undefined;
		signals = signalsFromRecords(
			plumbedRecords(
				["diff", "--find-renames", value],
				["diff", "--numstat", "-z", "--find-renames", value],
			),
			{ subjectBreakingMarker },
		);
	} else if (source === "diff-file") {
		if (value === undefined) {
			throw new Error("--diff-file needs a path");
		}
		const plumbing = parseNumstatZ(
			execFileSync("git", ["apply", "--numstat", "-z", value], {
				cwd: process.cwd(),
				encoding: "utf8",
			}),
		);
		signals = signalsFromRecords(
			applyPlumbing(splitDiffSections(readFileSync(value, "utf8")), plumbing),
		);
	} else {
		const untracked = untrackedEntries();
		const tracked = plumbedRecords(
			["diff", "HEAD"],
			["diff", "--numstat", "-z", "--find-renames", "HEAD"],
		);
		signals = signalsFromRecords(
			[...tracked, ...recordsFromAddedEntries(untracked.entries)],
			{ untrackedSkippedFiles: untracked.skipped },
		);
	}
	process.stdout.write(`${JSON.stringify(signals, null, "\t")}\n`);
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const [, , ...args] = process.argv;
	main(args);
}
