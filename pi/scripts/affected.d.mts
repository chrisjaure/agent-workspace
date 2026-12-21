// Types for affected.mjs. Kept beside the implementation because the test
// suite imports it directly.

export type Selection = { full: true; reason: string } | { full: false; tests: Array<string> };

export function listTestFiles(dir?: string): Array<string>;
export function importSpecifiers(source: string): { specifiers: Array<string>; opaque: boolean };
export function resolveSpecifier(fromFile: string, specifier: string): string | undefined;
export function buildGraph(
	testFiles: Array<string>,
	options?: { read?: (file: string) => string | undefined },
): Promise<{
	graph: Map<string, Set<string>>;
	unresolved: Array<string>;
	opaque: Set<string>;
}>;
export function select(
	changed: Array<string>,
	graph: Map<string, Set<string>>,
	options?: { fullInputs?: Set<string>; root?: string; opaque?: Set<string> },
): Selection;
