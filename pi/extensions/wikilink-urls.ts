// Display-only: render SilverBullet wikilinks ([[Page]], [[Page|alias]])
// as clickable markdown links to the bundled repo-local space, in the
// interactive transcript. Stored messages and model context are unchanged
// (pi.registerMarkdownTransformer is display-only), so code fences and
// inline code keep their literal wikilink text for copy-paste fidelity.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SPACE_URL_BASE = "http://localhost:3001/notes/";

function encodeSegment(segment: string): string {
	// encodeURIComponent leaves parentheses raw; a bare ")" would close
	// the markdown link destination early.
	return encodeURIComponent(segment)
		.replaceAll("(", "%28")
		.replaceAll(")", "%29");
}

function pageUrl(target: string): string {
	const hash = target.indexOf("#");
	const pathPart = hash >= 0 ? target.slice(0, hash) : target;
	const fragment = hash >= 0 ? target.slice(hash + 1) : "";
	const encodedPath = pathPart.split("/").map(encodeSegment).join("/");
	const encodedFragment =
		fragment.length > 0 ? `#${encodeSegment(fragment)}` : "";
	return `${SPACE_URL_BASE}${encodedPath}${encodedFragment}`;
}

function linkifySegment(text: string): string {
	return text.replaceAll(
		/\[\[([^[^\]\n]+)\]\]/g,
		(match, inner: string, offset: number, whole: string) => {
			const before = offset > 0 ? whole[offset - 1] : "";
			if (before === "!" || before === "(" || before === "\\") {
				return match;
			}
			const pipe = inner.indexOf("|");
			const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
			const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : "";
			if (
				target.length === 0 ||
				target.startsWith("#") ||
				target.includes("://")
			) {
				return match;
			}
			return `[${alias.length > 0 ? alias : target}](${pageUrl(target)})`;
		},
	);
}

// CommonMark code spans: a run of N backticks closes only on a run of
// exactly N, and may span lines; unmatched runs are literal text.
function linkifyProse(text: string): string {
	let result = "";
	let cursor = 0;
	let i = 0;
	while (i < text.length) {
		if (text[i] !== "`") {
			i++;
			continue;
		}
		let runEnd = i;
		while (runEnd < text.length && text[runEnd] === "`") {
			runEnd++;
		}
		const runLength = runEnd - i;
		let scan = runEnd;
		let closeStart = -1;
		let closeEnd = -1;
		while (scan < text.length) {
			if (text[scan] !== "`") {
				scan++;
				continue;
			}
			let candidateEnd = scan;
			while (candidateEnd < text.length && text[candidateEnd] === "`") {
				candidateEnd++;
			}
			if (candidateEnd - scan === runLength) {
				closeStart = scan;
				closeEnd = candidateEnd;
				break;
			}
			scan = candidateEnd;
		}
		if (closeStart < 0) {
			i = runEnd;
			continue;
		}
		result += linkifySegment(text.slice(cursor, i));
		result += text.slice(i, closeEnd);
		cursor = closeEnd;
		i = closeEnd;
	}
	result += linkifySegment(text.slice(cursor));
	return result;
}

interface Fence {
	char: string;
	length: number;
}

function parseFenceLine(line: string): Fence | null {
	const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
	if (match === null) {
		return null;
	}
	const [, run, info] = match;
	// A backtick fence whose info string contains a backtick is not a fence.
	if (run[0] === "`" && info.includes("`")) {
		return null;
	}
	return { char: run[0], length: run.length };
}

export function linkifyWikilinks(markdown: string): string {
	// CommonMark fences: the closing run has the opening character, is at
	// least as long as the opening run, and is followed by spaces only.
	const out: Array<string> = [];
	let prose: Array<string> = [];
	let fence: Fence | null = null;
	const flushProse = (): void => {
		if (prose.length > 0) {
			out.push(linkifyProse(prose.join("\n")));
			prose = [];
		}
	};
	for (const line of markdown.split("\n")) {
		const parsed = parseFenceLine(line);
		if (fence === null && parsed !== null) {
			flushProse();
			fence = parsed;
			out.push(line);
			continue;
		}
		if (fence !== null) {
			out.push(line);
			const rest = line.slice(line.indexOf(fence.char));
			const isFenceRun = /^(`{3,}|~{3,}) *$/.test(rest);
			if (
				isFenceRun &&
				parsed !== null &&
				parsed.char === fence.char &&
				parsed.length >= fence.length
			) {
				fence = null;
			}
			continue;
		}
		prose.push(line);
	}
	flushProse();
	return out.join("\n");
}

export default function wikilinkUrlsExtension(pi: ExtensionAPI): void {
	pi.registerMarkdownTransformer((markdown) => linkifyWikilinks(markdown));
}
