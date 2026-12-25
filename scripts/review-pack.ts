// Per-file diff packing for classifier input: whole files under a token
// budget, deprioritized paths last, omissions named instead of silent
// truncation. Adapted from DiffJury's preparePrState strategy.
// Sections come from scripts/review-records.ts (shared with the signal
// extractor); noise classification is the shared isNoisePath plus the
// pack-only priorities below.
import { readFileSync } from "node:fs";
import { isNoisePath, splitDiffSections } from "./review-records.ts";

export interface PackedDiff {
	packed: string;
	includedFiles: Array<string>;
	omitted: Array<{ path: string; chars: number; reason: string }>;
	estimatedTokens: number;
}

// Beyond shared noise: build outputs and binary/media payloads carry no
// review signal in a packed diff, so they pack last and omit first.
const PACK_ONLY_PRIORITY =
	/(^|\/)(dist|build|coverage)\/|\.min\.|\.map$|\.(png|jpe?g|gif|webp|ico|pdf|zip|woff2?|ttf|eot|mp[34]|wasm)$/;

const CHARS_PER_TOKEN = 3.5;
const DEFAULT_TOKEN_BUDGET = 28_000;

function isDeprioritized(filePath: string): boolean {
	return isNoisePath(filePath) || PACK_ONLY_PRIORITY.test(filePath);
}

export function packDiff(
	diffText: string,
	tokenBudget = DEFAULT_TOKEN_BUDGET,
): PackedDiff {
	const budgetChars = Math.floor(tokenBudget * CHARS_PER_TOKEN);
	if (!/^diff --git /m.test(diffText)) {
		return {
			packed: diffText,
			includedFiles: [],
			omitted: [],
			estimatedTokens: Math.ceil(diffText.length / CHARS_PER_TOKEN),
		};
	}
	const sections = splitDiffSections(diffText);
	const ordered = [...sections].sort((a, b) => {
		const da = isDeprioritized(a.path) ? 1 : 0;
		const db = isDeprioritized(b.path) ? 1 : 0;
		if (da !== db) {
			return da - db;
		}
		return a.text.length - b.text.length;
	});
	const included: Array<{ path: string; text: string }> = [];
	const omitted: Array<{ path: string; chars: number; reason: string }> = [];
	let used = 0;
	for (const section of ordered) {
		if (used + section.text.length <= budgetChars) {
			included.push(section);
			used += section.text.length;
		} else {
			omitted.push({
				path: section.path,
				chars: section.text.length,
				reason: isDeprioritized(section.path)
					? "deprioritized+token_budget"
					: "token_budget",
			});
		}
	}
	const estimatedTokens = Math.ceil(used / CHARS_PER_TOKEN);
	const notes = omitted.map(
		(o) => `...[file omitted: ${o.path}; ${o.chars} chars; reason=${o.reason}]`,
	);
	const trailer = `[REVIEW_PACK_SUMMARY included_files=${included.length} omitted_files=${omitted.length} estimated_tokens=${estimatedTokens}]`;
	const packed = [...included.map((s) => s.text), ...notes, trailer].join("\n");
	return {
		packed,
		includedFiles: included.map((s) => s.path),
		omitted,
		estimatedTokens,
	};
}

if (import.meta.main) {
	const [, , file] = process.argv;
	const text = file ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
	process.stdout.write(`${packDiff(text).packed}\n`);
}
