#!/usr/bin/env node
// Comment-ratio report for production TypeScript.
//
// Usage: node scripts/comment-check.ts
//
// Prints one warning per production file whose comment-only lines exceed
// WARN_RATIO of its code lines (files under MIN_CODE_LINES are ignored).
// Reporting only: exit code is always 0. Promote to a gate failure once
// the current over-threshold files have been reviewed. The scanner is
// approximate (template holes and regex literals are not parsed
// precisely); strings are tracked so `//` inside one is not a comment.
//
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const SCAN_DIRS = ["pi/extensions", "scripts", ".pi/extensions"];
const WARN_RATIO = 0.15;
const MIN_CODE_LINES = 50;
const PERCENT = 100;

export type Counts = { commentOnly: number; code: number };
export type FileReport = Counts & { file: string; ratio: number };

/** Counts comment-only and code lines; lines with both count as code. */
export function scan(text: string): Counts {
	let commentOnly = 0;
	let code = 0;
	let inBlock = false;
	let inTemplate = false;
	for (const line of text.split("\n")) {
		let hasCode = false;
		let hasComment = inBlock;
		let inString: string | null = null;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i] ?? "";
			const next = line[i + 1] ?? "";
			if (inBlock) {
				if (ch === "*" && next === "/") {
					inBlock = false;
					i++;
				}
				continue;
			}
			if (inTemplate) {
				hasCode = true;
				if (ch === "\\") {
					i++;
				} else if (ch === "`") {
					inTemplate = false;
				}
				continue;
			}
			if (inString !== null) {
				hasCode = true;
				if (ch === "\\") {
					i++;
				} else if (ch === inString) {
					inString = null;
				}
				continue;
			}
			if (ch === "/" && next === "/") {
				hasComment = true;
				break;
			}
			if (ch === "/" && next === "*") {
				hasComment = true;
				inBlock = true;
				i++;
				continue;
			}
			if (ch === '"' || ch === "'") {
				hasCode = true;
				inString = ch;
			} else if (ch === "`") {
				hasCode = true;
				inTemplate = true;
			} else if (!/\s/.test(ch)) {
				hasCode = true;
			}
		}
		if (hasCode) {
			code++;
		} else if (hasComment) {
			commentOnly++;
		}
	}
	return { commentOnly, code };
}

/** Reports files over the warn ratio, ignoring files too small to judge. */
export function assess(
	files: Array<FileReport>,
	ratio: number = WARN_RATIO,
	minCode: number = MIN_CODE_LINES,
): Array<FileReport> {
	return files
		.filter((f) => f.code >= minCode && f.ratio > ratio)
		.sort((a, b) => b.ratio - a.ratio);
}

function listTsFiles(dir: string): Array<string> {
	const out: Array<string> = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...listTsFiles(full));
		} else if (entry.isFile() && entry.name.endsWith(".ts")) {
			out.push(full);
		}
	}
	return out;
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const reports: Array<FileReport> = [];
	let totalComment = 0;
	let totalCode = 0;
	for (const dir of SCAN_DIRS) {
		for (const file of listTsFiles(path.join(repoRoot, dir))) {
			const counts = scan(readFileSync(file, "utf8"));
			totalComment += counts.commentOnly;
			totalCode += counts.code;
			reports.push({
				file: path.relative(repoRoot, file),
				...counts,
				ratio: counts.code === 0 ? 0 : counts.commentOnly / counts.code,
			});
		}
	}
	for (const f of assess(reports)) {
		process.stderr.write(
			`comment-check: warning: ${f.file} is ${(f.ratio * PERCENT).toFixed(1)}% comments (${f.commentOnly} comment-only / ${f.code} code lines)\n`,
		);
	}
	const pct =
		totalCode === 0 ? "0.0" : ((totalComment / totalCode) * PERCENT).toFixed(1);
	process.stdout.write(
		`comment-check: production TypeScript is ${pct}% comment-only (${totalComment}/${totalCode} lines); reporting only, threshold ${(WARN_RATIO * PERCENT).toFixed(0)}%\n`,
	);
}
