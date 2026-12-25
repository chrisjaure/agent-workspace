// Per-file diff packing for classifier input: whole files under a token
// budget, deprioritized paths last, omissions named instead of silent
// truncation. Adapted from DiffJury's preparePrState strategy.
import { readFileSync } from "node:fs";

export interface PackedDiff {
	packed: string;
	includedFiles: Array<string>;
	omitted: Array<{ path: string; chars: number; reason: string }>;
	estimatedTokens: number;
}

const DEPRIORITIZED =
	/(^|\/)(vendor|generated|dist|build|coverage)\/|\.(min\.|map$)|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum$|\.(png|jpe?g|gif|webp|ico|pdf|zip|woff2?|ttf|eot|mp[34]|wasm)$/;

const CHARS_PER_TOKEN = 3.5;
const DEFAULT_TOKEN_BUDGET = 28_000;

function splitSections(
	diffText: string,
): Array<{ path: string; text: string }> {
	const sections: Array<{ path: string; text: string }> = [];
	const re = /^diff --git a\/(?<from>.*?) b\/(?<to>.*?)$/gm;
	let match: RegExpExecArray | null;
	const headers: Array<{ start: number; path: string }> = [];
	while ((match = re.exec(diffText)) !== null) {
		headers.push({
			start: match.index,
			path: match.groups?.to ?? match.groups?.from ?? "?",
		});
	}
	for (let i = 0; i < headers.length; i++) {
		const start = headers[i]?.start ?? 0;
		const end = headers[i + 1]?.start ?? diffText.length;
		sections.push({
			path: headers[i]?.path ?? "?",
			text: diffText.slice(start, end),
		});
	}
	return sections;
}

export function packDiff(
	diffText: string,
	tokenBudget = DEFAULT_TOKEN_BUDGET,
): PackedDiff {
	const budgetChars = Math.floor(tokenBudget * CHARS_PER_TOKEN);
	const sections = splitSections(diffText);
	if (sections.length === 0) {
		return {
			packed: diffText,
			includedFiles: [],
			omitted: [],
			estimatedTokens: Math.ceil(diffText.length / CHARS_PER_TOKEN),
		};
	}
	const ordered = [...sections].sort((a, b) => {
		const da = DEPRIORITIZED.test(a.path) ? 1 : 0;
		const db = DEPRIORITIZED.test(b.path) ? 1 : 0;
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
				reason: DEPRIORITIZED.test(section.path)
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
