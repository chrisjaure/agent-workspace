#!/usr/bin/env node
// Derived test selection: which test files (tests/*.test.ts plus
// skill-colocated */skills/*/tests/*.test.ts in either skill home,
// pi/skills or .pi/skills) reach a changed path.
//
// Usage: node scripts/affected.ts <changed-path...>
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
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { init, parse } from "es-module-lexer";

const repoRoot = path.resolve(import.meta.dirname, "..");

const EXIT_USAGE = 2;
const testsDir = path.join(repoRoot, "tests");
const skillDirs = [
	path.join(repoRoot, "pi", "skills"),
	path.join(repoRoot, ".pi", "skills"),
];

const FULL_INPUTS = new Set<string>([
	".oxfmtrc.json",
	".github/workflows/check.yml",
	".github/workflows/update-versions.yml",
	"mise.toml",
	"package.json",
	"package-lock.json",
	"tsconfig.json",
	"tests/tsconfig.json",
	"oxlint.config.ts",
	"scripts/affected.ts",
	"tests/extension-check.sh",
]);

// Extensionless bench Node entries and the tests that execute them.
const BENCH_ENTRY_TESTS = new Map<string, Array<string>>([
	["bin/bench-commands/agent", ["tests/bench-agent.test.ts"]],
	["bin/bench-commands/agents", ["tests/agent-launcher.test.ts"]],
	["bin/bench-commands/map", ["tests/concept-map.test.ts"]],
]);

export type Selection =
	| { full: true; reason: string }
	| { full: false; tests: Array<string> };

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

// Self-contained skills colocate tests under <skill>/tests/; discover
// them by the same *.test.ts convention so colocated code is selected
// and run like tests/ code. Skills without a tests/ directory (or with
// a non-directory entry under skills/) contribute nothing.
export function listSkillTestFiles(dir?: string): Array<string> {
	return (dir ? [dir] : skillDirs)
		.filter((d) => existsSync(d))
		.flatMap((d) =>
			readdirSync(d, { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.flatMap((entry) => {
					const skillTests = path.join(d, entry.name, "tests");
					return existsSync(skillTests) ? listTestFiles(skillTests) : [];
				}),
		)
		.sort();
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
export function resolveSpecifier(
	fromFile: string,
	specifier: string,
): string | undefined {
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
	await init();
	const graph = new Map<string, Set<string>>();
	const unresolved: Array<string> = [];
	const opaque = new Set<string>();
	for (const testFile of testFiles) {
		const seen = new Set<string>();
		const queue: Array<string> = [testFile];
		while (queue.length > 0) {
			const file = queue.pop();
			if (file === undefined) {
				continue;
			}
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
					unresolved.push(
						`${path.relative(repoRoot, file)} imports missing ${specifier}`,
					);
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
		// Extensionless bench Node entries are invisible to the import
		// graph (nothing imports them); map each to the tests that run it.
		const entryTests = BENCH_ENTRY_TESTS.get(rel);
		if (entryTests) {
			for (const t of entryTests) {
				tests.add(path.join(root, t));
			}
			continue;
		}
		// Agent definitions are read at runtime by the mcp-config test,
		// not imported; map them to it like the bench entries above.
		if (rel.startsWith("agents/") && rel.endsWith("/AGENT.md")) {
			tests.add(path.join(root, "tests/mcp-config.test.ts"));
			continue;
		}
		// A non-imported file under tests/ (fixture, data) may be read at runtime.
		if (
			(rel.startsWith("pi/skills/") || rel.startsWith(".pi/skills/")) &&
			!rel.endsWith(".ts")
		) {
			return { full: true, reason: `non-imported skill input ${rel}` };
		}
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
	if (typescriptFiles.length > 0) {
		for (const testFile of opaque) {
			tests.add(testFile);
		}
	}
	return { full: false, tests: [...tests].sort() };
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const [, , ...changed] = process.argv;
	if (changed.length === 0) {
		process.stderr.write("usage: node scripts/affected.ts <changed-path...>\n");
		process.exit(EXIT_USAGE);
	}
	const built = await buildGraph([...listTestFiles(), ...listSkillTestFiles()]);
	if (built.unresolved.length > 0) {
		process.stderr.write(
			`affected: full run, incomplete graph:\n  ${built.unresolved.join("\n  ")}\n`,
		);
		process.stdout.write("FULL\n");
	} else {
		const result = select(changed, built.graph, { opaque: built.opaque });
		if (result.full) {
			process.stderr.write(`affected: full run (${result.reason})\n`);
			process.stdout.write("FULL\n");
		} else {
			process.stdout.write(
				`${result.tests.map((file) => path.relative(repoRoot, file)).join(" ")}\n`,
			);
		}
	}
}
