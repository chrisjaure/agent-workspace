// Per-file diff records: the shared S-type substrate under the signal
// extractor (scripts/review-signals.ts) and the diff packer
// (scripts/review-pack.ts). Structure (paths, renames, binary, counts)
// is authoritative from git plumbing (`diff/show --numstat -z`,
// `apply --numstat -z`) where available; section text supplies content
// lines. Pure text splitting exists for diff-file inputs and tests.
import path from "node:path";

export interface FileRecord {
	path: string;
	fromPath?: string;
	binary: boolean;
	additions: number;
	deletions: number;
	addedLines: Array<string>;
	removedLines: Array<string>;
	hunkHeaders: Array<string>;
	text: string;
}

export interface PlumbRecord {
	path: string;
	fromPath?: string;
	binary: boolean;
	additions: number;
	deletions: number;
}

export const NOISE_PATTERNS: Array<RegExp> = [
	/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Pipfile\.lock|go\.sum)$/,
	/(^|\/)__snapshots__\//,
	/\.snap$/,
	/(^|\/)generated\//,
	/\.generated\.[^/]+$/,
	/(^|\/)vendor\//,
];

export function isNoisePath(filePath: string): boolean {
	return NOISE_PATTERNS.some((pattern) => pattern.test(filePath));
}

function unquoteDiffPath(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed === "string") {
				return parsed;
			}
		} catch {
			// Fall through to manual unquoting below.
		}
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

const HEADER_RE = /^diff --git a\/(?<from>.*) b\/(?<to>.*)$/;
const RENAME_PATH_TOKENS = 2;

/** Splits unified diff text into per-file records (counts from lines). */
export function splitDiffSections(diffText: string): Array<FileRecord> {
	const starts: Array<number> = [];
	const headerRe = /^diff --git /gm;
	let match: RegExpExecArray | null;
	while ((match = headerRe.exec(diffText)) !== null) {
		starts.push(match.index);
	}
	const bounds: Array<[number, number]> =
		starts.length === 0
			? diffText.trim() === ""
				? []
				: [[0, diffText.length]]
			: [
					...(starts[0] !== undefined && starts[0] > 0
						? [[0, starts[0]] as [number, number]]
						: []),
					...starts.map(
						(start, i) =>
							[start, starts[i + 1] ?? diffText.length] as [number, number],
					),
				];
	return bounds.map(([start, end]) =>
		sectionRecord(diffText.slice(start, end)),
	);
}

function sectionRecord(text: string): FileRecord {
	let fromHeader: string | undefined;
	let toHeader: string | undefined;
	let fromPath: string | undefined;
	let renameTo: string | undefined;
	let minusPath: string | undefined;
	let plusPath: string | undefined;
	let binary = false;
	let inHunk = false;
	const addedLines: Array<string> = [];
	const removedLines: Array<string> = [];
	const hunkHeaders: Array<string> = [];
	for (const line of text.split("\n")) {
		if (line.startsWith("diff --git ")) {
			const m = HEADER_RE.exec(line.trim());
			if (m !== null) {
				fromHeader = unquoteDiffPath(m.groups?.from ?? "");
				toHeader = unquoteDiffPath(m.groups?.to ?? "");
			}
			continue;
		}
		if (line.startsWith("rename from ")) {
			fromPath = unquoteDiffPath(line.slice("rename from ".length));
			continue;
		}
		if (line.startsWith("rename to ")) {
			renameTo = unquoteDiffPath(line.slice("rename to ".length));
			continue;
		}
		if (line.startsWith("Binary files ")) {
			binary = true;
			continue;
		}
		if (line.startsWith("--- ")) {
			minusPath = unquoteDiffPath(
				line.slice("--- ".length).replace(/^(a|b)\//, ""),
			);
			continue;
		}
		if (line.startsWith("+++ ")) {
			plusPath = unquoteDiffPath(
				line.slice("+++ ".length).replace(/^(a|b)\//, ""),
			);
			continue;
		}
		if (line.startsWith("@@")) {
			inHunk = true;
			const markerEnd = line.indexOf("@@", "@@".length) + "@@".length;
			const header = line.slice(markerEnd).trim();
			if (header !== "") {
				hunkHeaders.push(header);
			}
			continue;
		}
		if (!inHunk) {
			continue;
		}
		if (line.startsWith("+")) {
			addedLines.push(line.slice(1));
		} else if (line.startsWith("-")) {
			removedLines.push(line.slice(1));
		}
	}
	const named =
		plusPath !== undefined && plusPath !== "/dev/null"
			? plusPath
			: minusPath !== undefined && minusPath !== "/dev/null"
				? minusPath
				: undefined;
	const recordPath =
		renameTo ??
		toHeader ??
		fromHeader ??
		named ??
		path.posix.basename(text.trim() || "?");
	return {
		path: recordPath,
		fromPath,
		binary,
		additions: addedLines.length,
		deletions: removedLines.length,
		addedLines,
		removedLines,
		hunkHeaders,
		text,
	};
}

/** Parses `git diff/show/apply --numstat -z` output. */
export function parseNumstatZ(output: string): Array<PlumbRecord> {
	const tokens = output.split("\0").filter((t) => t !== "");
	const records: Array<PlumbRecord> = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] ?? "";
		const firstTab = token.indexOf("\t");
		const secondTab = token.indexOf("\t", firstTab + 1);
		if (firstTab < 0 || secondTab < 0) {
			continue;
		}
		const addsRaw = token.slice(0, firstTab);
		const delsRaw = token.slice(firstTab + 1, secondTab);
		const rest = token.slice(secondTab + 1);
		const binary = addsRaw === "-" || delsRaw === "-";
		const additions = binary ? 0 : Number(addsRaw);
		const deletions = binary ? 0 : Number(delsRaw);
		if (rest === "") {
			// Rename: the next two NUL tokens are from-path and to-path.
			const [from, to] = tokens.slice(i + 1, i + 1 + RENAME_PATH_TOKENS);
			i += RENAME_PATH_TOKENS;
			if (from !== undefined && to !== undefined) {
				records.push({
					path: to,
					fromPath: from,
					binary,
					additions,
					deletions,
				});
			}
			continue;
		}
		records.push({ path: rest, binary, additions, deletions });
	}
	return records;
}

/**
 * Zips plumbing records onto text sections by position (both sides emit
 * files in the same diff order). Plumbing wins for structure; section
 * rename headers fill gaps (git apply --numstat has no from-path).
 */
export function applyPlumbing(
	sections: Array<FileRecord>,
	plumbing: Array<PlumbRecord>,
): Array<FileRecord> {
	if (sections.length !== plumbing.length) {
		throw new Error(
			`plumbing/section count mismatch: ${plumbing.length} plumbed, ${sections.length} sections`,
		);
	}
	return sections.map((section, i) => {
		const plumbed = plumbing[i];
		if (plumbed === undefined) {
			return section;
		}
		return {
			...section,
			path: plumbed.path,
			fromPath: plumbed.fromPath ?? section.fromPath,
			binary: plumbed.binary || section.binary,
			additions: plumbed.additions,
			deletions: plumbed.deletions,
		};
	});
}

/** Records for untracked text files, without staging or synthesizing text. */
export function recordsFromAddedEntries(
	entries: Array<{ path: string; content: string }>,
): Array<FileRecord> {
	return entries.map((entry) => {
		const lines = entry.content.split("\n");
		if (lines.at(-1) === "") {
			lines.pop();
		}
		const added = lines.map((line) => `+${line}\n`).join("");
		return {
			path: entry.path,
			binary: false,
			additions: lines.length,
			deletions: 0,
			addedLines: lines,
			removedLines: [],
			hunkHeaders: [],
			text: `diff --git a/${entry.path} b/${entry.path}\n+++ b/${entry.path}\n@@ -0,0 +1,${lines.length} @@\n${added}`,
		};
	});
}
