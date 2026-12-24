// Shared display formatting for extension renderers (subagent tool
// results and peer-chat custom messages): one-line previews and char
// counts for collapsed views. Lives outside either extension directory
// because pi auto-discovers extensions/*/index.ts only, so this file
// is imported, never loaded standalone.

const CHARS_PER_KILO = 1000;

/** Whitespace-collapsed one-line preview, ellipsised past maxChars. */
export function previewOneLine(text: string, maxChars: number): string {
	const flat = text.replaceAll(/\s+/g, " ").trim();
	return flat.length <= maxChars
		? flat
		: `${flat.slice(0, maxChars - "...".length)}...`;
}

export function formatCharCount(chars: number): string {
	return chars >= CHARS_PER_KILO
		? `${(chars / CHARS_PER_KILO).toFixed(1)}k chars`
		: `${chars} chars`;
}
