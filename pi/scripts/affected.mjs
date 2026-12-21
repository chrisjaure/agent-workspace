#!/usr/bin/env node
// Derived test selection: which tests/*.test.ts files reach a changed path.
//
// Usage: node pi/scripts/affected.mjs [changed-path...]
// With no arguments, changed paths come from git (working tree vs HEAD,
// including untracked files).
//
// Output (stdout): "FULL" when the graph cannot answer safely, an empty line
// when no TypeScript input changed, otherwise space-separated test files.
// Reasons and unresolved imports go to stderr.
//
// Imports are not the whole dependency graph. The rule is deliberately
// conservative: configuration inputs, unresolved relative imports, and
// TypeScript files no test reaches all escalate to a full run.
//
// This lives under pi/ because it imports es-module-lexer, and pi/node_modules
// is the only node_modules in the repository.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { init, parse } from "es-module-lexer";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const testsDir = path.join(repoRoot, "tests");

// Inputs whose change invalidates every selection.
const FULL_INPUTS = new Set([
	"mise.toml",
	"pi/package.json",
	"pi/package-lock.json",
	"pi/tsconfig.json",
	"pi/scripts/affected.mjs",
	"tests/check-fast.sh",
	"tests/extension-check.sh",
]);

export function listTestFiles(dir = testsDir) {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".test.ts"))
		.sort()
		.map((name) => path.join(dir, name));
}

/** Import specifiers in source order, including dynamic imports with literal specifiers. */
export function importSpecifiers(source) {
	const [imports] = parse(source);
	return imports.map((entry) => entry.specifier).filter((spec) => typeof spec === "string");
}

/** Absolute path for a relative specifier (query removed), or undefined for packages and builtins. */
export function resolveSpecifier(fromFile, specifier) {
	const bare = specifier.split("?")[0];
	if (!bare.startsWith(".")) return undefined;
	return path.resolve(path.dirname(fromFile), bare);
}

/**
 * Reachable file set per test file, following relative imports only.
 * Package imports are out of scope (the dependency is pinned by the lockfile),
 * but a relative import that does not exist means the graph is incomplete.
 */
export async function buildGraph(
	testFiles,
	{
		read = (file) => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				return undefined;
			}
		},
	} = {},
) {
	await init;
	const graph = new Map();
	const unresolved = [];
	for (const testFile of testFiles) {
		const seen = new Set();
		const queue = [testFile];
		while (queue.length > 0) {
			const file = queue.pop();
			if (seen.has(file)) continue;
			seen.add(file);
			const source = read(file);
			if (source === undefined) {
				unresolved.push(path.relative(repoRoot, file));
				continue;
			}
			for (const specifier of importSpecifiers(source)) {
				const target = resolveSpecifier(file, specifier);
				if (target === undefined) continue;
				if (!existsSync(target)) {
					unresolved.push(`${path.relative(repoRoot, file)} imports missing ${specifier}`);
					continue;
				}
				if (!seen.has(target)) queue.push(target);
			}
		}
		graph.set(testFile, seen);
	}
	return { graph, unresolved };
}

/**
 * Which tests to run for a set of changed paths.
 * Anything the graph cannot attribute returns full instead.
 */
export function select(changed, graph, { fullInputs = FULL_INPUTS, root = repoRoot } = {}) {
	const tests = new Set();
	const typescriptFiles = [];
	for (const changedPath of changed) {
		const rel = path.relative(root, path.resolve(root, changedPath));
		if (fullInputs.has(rel)) return { full: true, reason: `configuration input ${rel}` };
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
		if (!reached) return { full: true, reason: `no test reaches ${rel}` };
	}
	return { full: false, tests: [...tests].sort() };
}

function gitChanged() {
	const diff = execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
	const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	return [...new Set([...diff.split("\n"), ...untracked.split("\n")].filter(Boolean))].sort();
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
	const changed = process.argv.length > 2 ? process.argv.slice(2) : gitChanged();
	if (changed.length === 0) {
		console.log("");
	} else {
		const { graph, unresolved } = await buildGraph(listTestFiles());
		if (unresolved.length > 0) {
			console.error(`affected: full run, incomplete graph:\n  ${unresolved.join("\n  ")}`);
			console.log("FULL");
		} else {
			const result = select(changed, graph);
			if (result.full) {
				console.error(`affected: full run (${result.reason})`);
				console.log("FULL");
			} else {
				console.log(result.tests.map((file) => path.relative(repoRoot, file)).join(" "));
			}
		}
	}
}
