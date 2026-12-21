#!/usr/bin/env node
// Derived test selection: which tests/*.test.ts files reach a changed path.
//
// Usage: node pi/scripts/affected.ts <changed-path...>
//
// Output (stdout): "FULL" when the graph cannot answer safely, an empty line
// when no TypeScript input changed, otherwise space-separated test files.
// Reasons and unresolved imports go to stderr.
//
// Imports are not the whole dependency graph. The rule is deliberately
// conservative: configuration inputs, unresolved relative imports, opaque
// dynamic imports, and TypeScript files no test reaches all escalate to a
// full run.
//
// Temporary location: it lives under pi/ because pi/node_modules is the only
// node_modules in the repository. It moves to scripts/ once package.json moves
// to the repository root.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { init, parse } from "es-module-lexer";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const testsDir = path.join(repoRoot, "tests");

// Inputs whose change invalidates every selection.
const FULL_INPUTS = new Set<string>([
	"mise.toml",
	"pi/package.json",
	"pi/package-lock.json",
	"pi/tsconfig.json",
	"pi/oxlint.config.ts",
	"pi/scripts/affected.ts",
	"tests/check-fast.sh",
	"tests/extension-check.sh",
]);

export type Selection = { full: true; reason: string } | { full: false; tests: Array<string> };

export interface ImportScan {
	specifiers: Array<string>;
	opaque: boolean;
}

export interface Graph {
	graph: Map<string, Set<string>>;
	unresolved: Array<string>;
	opaque: Set<string>;
}

export interface SelectOptions {
	fullInputs?: Set<string>;
	root?: string;
	opaque?: Set<string>;
}

export function listTestFiles(dir: string = testsDir): Array<string> {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".test.ts"))
		.sort()
		.map((name) => path.join(dir, name));
}

/**
 * Import specifiers in source order, plus whether any import is opaque: a
 * dynamic import whose specifier is not a literal, so its dependency cannot
 * be known statically. `import.meta` is not an import and is ignored.
 */
export function importSpecifiers(source: string): ImportScan {
	const [imports] = parse(source);
	const specifiers: Array<string> = [];
	let opaque = false;
	for (const entry of imports) {
		if (typeof entry.specifier === "string") {
			specifiers.push(entry.specifier);
		} else if (entry.type !== "import-meta") {
			opaque = true;
		}
	}
	return { specifiers, opaque };
}

/** Absolute path for a relative specifier (query removed), or undefined for packages and builtins. */
export function resolveSpecifier(fromFile: string, specifier: string): string | undefined {
	const bare = specifier.split("?")[0];
	if (!bare.startsWith(".")) {
		return undefined;
	}
	return path.resolve(path.dirname(fromFile), bare);
}

/**
 * Reachable file set per test file, following relative imports only.
 * Package imports are out of scope (the dependency is pinned by the lockfile),
 * but a relative import that does not exist means the graph is incomplete.
 */
export async function buildGraph(
	testFiles: Array<string>,
	options: { read?: (file: string) => string | undefined } = {},
): Promise<Graph> {
	const read =
		options.read ??
		((file: string): string | undefined => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				return undefined;
			}
		});
	await init;
	const graph = new Map<string, Set<string>>();
	const unresolved: Array<string> = [];
	// Tests whose dependency set is not fully known (opaque dynamic imports).
	const opaque = new Set<string>();
	for (const testFile of testFiles) {
		const seen = new Set<string>();
		const queue: Array<string> = [testFile];
		while (queue.length > 0) {
			const file = queue.pop() as string;
			if (seen.has(file)) {
				continue;
			}
			seen.add(file);
			const source = read(file);
			if (source === undefined) {
				unresolved.push(path.relative(repoRoot, file));
				continue;
			}
			const scan = importSpecifiers(source);
			if (scan.opaque) {
				opaque.add(testFile);
			}
			for (const specifier of scan.specifiers) {
				const target = resolveSpecifier(file, specifier);
				if (target === undefined) {
					continue;
				}
				if (!existsSync(target)) {
					unresolved.push(`${path.relative(repoRoot, file)} imports missing ${specifier}`);
					continue;
				}
				if (!seen.has(target)) {
					queue.push(target);
				}
			}
		}
		graph.set(testFile, seen);
	}
	return { graph, unresolved, opaque };
}

/**
 * Which tests to run for a set of changed paths.
 * Anything the graph cannot attribute returns full instead.
 */
export function select(
	changed: Array<string>,
	graph: Map<string, Set<string>>,
	options: SelectOptions = {},
): Selection {
	const fullInputs = options.fullInputs ?? FULL_INPUTS;
	const root = options.root ?? repoRoot;
	const opaque = options.opaque ?? new Set<string>();
	const tests = new Set<string>();
	const typescriptFiles: Array<string> = [];
	for (const changedPath of changed) {
		const rel = path.relative(root, path.resolve(root, changedPath));
		if (fullInputs.has(rel)) {
			return { full: true, reason: `configuration input ${rel}` };
		}
		if (rel.endsWith(".test.ts")) {
			tests.add(path.join(root, rel));
			continue;
		}
		if (rel.endsWith(".ts")) {
			typescriptFiles.push(rel);
			continue;
		}
		// A non-imported file under tests/ (fixture, data) may be read at runtime.
		if (rel.startsWith("tests/") && !rel.endsWith(".sh")) {
			return { full: true, reason: `non-imported test input ${rel}` };
		}
	}
	for (const rel of typescriptFiles) {
		const abs = path.join(root, rel);
		let reached = false;
		for (const [testFile, reachable] of graph) {
			if (reachable.has(abs)) {
				tests.add(testFile);
				reached = true;
			}
		}
		if (!reached) {
			return { full: true, reason: `no test reaches ${rel}` };
		}
	}
	// A test with an opaque import may depend on any changed TypeScript file.
	if (typescriptFiles.length > 0) {
		for (const testFile of opaque) {
			tests.add(testFile);
		}
	}
	return { full: false, tests: [...tests].sort() };
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
	const changed = process.argv.slice(2);
	if (changed.length === 0) {
		console.error("usage: node pi/scripts/affected.ts <changed-path...>");
		process.exit(2);
	}
	const built = await buildGraph(listTestFiles());
	if (built.unresolved.length > 0) {
		console.error(`affected: full run, incomplete graph:\n  ${built.unresolved.join("\n  ")}`);
		console.log("FULL");
	} else {
		const result = select(changed, built.graph, { opaque: built.opaque });
		if (result.full) {
			console.error(`affected: full run (${result.reason})`);
			console.log("FULL");
		} else {
			console.log(result.tests.map((file) => path.relative(repoRoot, file)).join(" "));
		}
	}
}
