#!/usr/bin/env node
// Fail closed on dirty files no check component claims. Compares
// the dirty set against paths mise's own --affected selection
// explains, so the task definitions stay the only source of truth
// for claims.
import { execFileSync } from "node:child_process";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");

const NON_COMPONENT_INPUTS = new Set([
	".gitignore",
	// Bundled checker for the skill-writing skill; exercised manually and
	// by that skill's own validation, with no leaf check component.
	"pi/skills/skill-writing/scripts/check_skill.py",
	// Permission-system allowlist config; no leaf validates it, and its
	// behavior is exercised live in sessions (see ADR-0018's live test).
	"pi/extensions/pi-permission-system/config.json",
	// Tracked HTML snapshot deleted in CP3; generated output is now
	// gitignored under surfaces/concept-map/output/. Retained so the
	// pre-commit deletion is claimed; dead once the checkpoint commits.
	"docs/research/workspace-concept-map.html",
	// .mjs sources deleted by the TS conversion; retained so the
	// pre-commit deletions are claimed; dead once that commit lands.
	"surfaces/concept-map/build.mjs",
	"surfaces/concept-map/extract.mjs",
	"surfaces/concept-map/hop2.mjs",
	"surfaces/concept-map/prompts.mjs",
	"surfaces/concept-map/skills.mjs",
	// Concept-map generator sources with no Node-test coverage; exercised
	// by regenerating the output HTML and checking it in a headless browser.
	// The TS modules (extract/prompts/skills/hop2/build .ts) are claimed by
	// check:extension (**/*.ts) instead; README.md is claimed by check:docs (**/*.md).
	"surfaces/concept-map/style.css",
	"surfaces/concept-map/concept-data.json",
	"surfaces/concept-map/client.js",
	"surfaces/concept-map/verify.mjs",
	"surfaces/concept-map/test-extract.mjs",
	// Concept-map promotion plan; the surface home under surfaces/ does not
	// exist yet, so no check component claims this path.
	"surfaces/concept-map/PLAN.md",
	"surfaces/concept-map/WORKFLOW.md",
]);

// The leaf tasks tasks.check executes, in order. Pinned against
// mise.toml by tests/check-audit.test.ts so the audit's claim set
// cannot drift from the execution set.
export const LEAF_TASKS: Array<string> = [
	"check:shellcheck",
	"check:portability",
	"check:commit-provenance",
	"check:precommit-hook",
	"check:docs",
	"check:extension",
	"check:audit",
];

export interface AffectedSelection {
	tasks?: Array<{ reasons?: Array<{ path?: string }> }>;
}

export function claimedPaths(selection: AffectedSelection): Array<string> {
	const claimed = new Set<string>();
	for (const task of selection.tasks ?? []) {
		for (const reason of task.reasons ?? []) {
			if (reason.path) {
				claimed.add(reason.path);
			}
		}
	}
	return [...claimed].sort();
}

export function unclaimedPaths(
	dirty: Array<string>,
	claimed: Array<string>,
): Array<string> {
	const claimedSet = new Set(claimed);
	return dirty.filter(
		(file) => !claimedSet.has(file) && !NON_COMPONENT_INPUTS.has(file),
	);
}

function gitLines(args: Array<string>): Array<string> {
	return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).split(
		"\n",
	);
}

function dirtyPaths(): Array<string> {
	const dirty = new Set<string>();
	for (const line of [
		...gitLines(["diff", "--name-only", "HEAD"]),
		...gitLines(["ls-files", "--others", "--exclude-standard"]),
	]) {
		const trimmed = line.trim();
		if (trimmed) {
			dirty.add(trimmed);
		}
	}
	return [...dirty].sort();
}

type JsonValue =
	| string
	| number
	| boolean
	| null
	| Array<JsonValue>
	| { [key: string]: JsonValue };

function toJsonValue(value: unknown): JsonValue | undefined {
	switch (typeof value) {
		case "string":
		case "number":
		case "boolean": {
			return value;
		}
		case "object": {
			if (value === null) {
				return null;
			}
			if (Array.isArray(value)) {
				const out: Array<JsonValue> = [];
				for (const item of value) {
					const parsed = toJsonValue(item);
					if (parsed === undefined) {
						return undefined;
					}
					out.push(parsed);
				}
				return out;
			}
			const entries: Array<[string, JsonValue]> = [];
			for (const [key, entry] of Object.entries(value)) {
				const parsed = toJsonValue(entry);
				if (parsed === undefined) {
					return undefined;
				}
				entries.push([key, parsed]);
			}
			return Object.fromEntries(entries);
		}
		default: {
			return undefined;
		}
	}
}

function toJsonObject(
	value: unknown,
): { [key: string]: JsonValue } | undefined {
	const parsed = toJsonValue(value);
	return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? parsed
		: undefined;
}

export function parseAffectedSelection(
	value: unknown,
): AffectedSelection | undefined {
	const root = toJsonObject(value);
	if (!root || !Array.isArray(root.tasks)) {
		return undefined;
	}
	const tasks: AffectedSelection["tasks"] = [];
	for (const rawTask of root.tasks) {
		const task = toJsonObject(rawTask);
		if (!task) {
			return undefined;
		}
		if (task.reasons === undefined) {
			tasks.push({});
			continue;
		}
		if (!Array.isArray(task.reasons)) {
			return undefined;
		}
		const reasons: Array<{ path?: string }> = [];
		for (const rawReason of task.reasons) {
			const reason = toJsonObject(rawReason);
			if (!reason) {
				return undefined;
			}
			if (reason.path !== undefined && typeof reason.path !== "string") {
				return undefined;
			}
			reasons.push(reason.path === undefined ? {} : { path: reason.path });
		}
		tasks.push({ reasons });
	}
	return { tasks };
}

function affectedSelection(): AffectedSelection {
	const json = execFileSync(
		"mise",
		[
			"run",
			"--affected",
			"--affected-uncommitted",
			"--affected-untracked",
			"--affected-json",
			...LEAF_TASKS.flatMap((task, index) =>
				index === 0 ? [task] : [":::", task],
			),
		],
		{ cwd: repoRoot, encoding: "utf8" },
	);
	const parsed = parseAffectedSelection(JSON.parse(json));
	if (!parsed) {
		throw new Error("mise --affected-json returned an unexpected shape");
	}
	return parsed;
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const unclaimed = unclaimedPaths(
		dirtyPaths(),
		claimedPaths(affectedSelection()),
	);
	if (unclaimed.length > 0) {
		process.stderr.write(
			"check-audit: dirty files claimed by no check component:\n" +
				unclaimed.map((file) => `  ${file}\n`).join("") +
				"Add each path to a component's sources in mise.toml (or to NON_COMPONENT_INPUTS in scripts/check-audit.ts if it needs no check).\n",
		);
		process.exit(1);
	}
	process.stdout.write("check-audit: all dirty files claimed\n");
}
