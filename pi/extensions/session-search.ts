import { existsSync } from "node:fs";
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Cross-session search over pi's JSONL session files.
//
// Scope: the current project's session directory by default ("project"),
// or every project under the sessions root ("all"). Only user and
// assistant text is searched; tool results, thinking blocks, tool calls
// and images are ignored (they are large, noisy, and can carry secrets).
// Results are snippets with a pointer (session file, entry id,
// timestamp, role). For full context, follow up with targeted rg/read
// on the named session file, mirroring how vcc_recall hands off to the
// raw session file for the current session.
//
// Matching is isolated behind createMatcher() so a ranked/keyword mode
// can be added later without touching the scanner.

export type MatchMode = "literal" | "regex";
export type SearchScope = "project" | "all";

export interface Matcher {
	mode: MatchMode;
	query: string;
	/** Cheap check against a raw JSONL line, before JSON parsing. */
	testRaw(line: string): boolean;
	/** Index of the first match in extracted message text, or -1. */
	find(text: string): number;
	/** Length of the match starting at `index` in `text` (0 if none). */
	matchLength(text: string, index: number): number;
}

export function createMatcher(mode: MatchMode, query: string): Matcher {
	if (!query.trim()) throw new Error("query must not be empty");
	if (mode === "regex") {
		// Throws on invalid patterns; callers turn this into a tool error.
		const re = new RegExp(query, "i");
		return {
			mode,
			query,
			testRaw: (line) => re.test(line),
			find: (text) => {
				const m = re.exec(text);
				return m ? m.index : -1;
			},
			matchLength: (text, index) => {
				// Re-run anchored at index via a sticky copy to size the match.
				const sticky = new RegExp(query, "iy");
				sticky.lastIndex = index;
				const m = sticky.exec(text);
				return m ? m[0].length : 0;
			},
		};
	}
	const needle = query.toLowerCase();
	return {
		mode: "literal",
		query,
		testRaw: (line) => line.toLowerCase().includes(needle),
		find: (text) => text.toLowerCase().indexOf(needle),
		matchLength: () => query.length,
	};
}

/** Text of a user/assistant message entry, or null for anything else. */
export function extractMessageText(message: unknown): string | null {
	if (!message || typeof message !== "object") return null;
	const m = message as { role?: unknown; content?: unknown };
	if (m.role !== "user" && m.role !== "assistant") return null;
	if (typeof m.content === "string") return m.content;
	if (Array.isArray(m.content)) {
		const parts: string[] = [];
		for (const block of m.content) {
			if (
				block &&
				typeof block === "object" &&
				(block as { type?: unknown }).type === "text" &&
				typeof (block as { text?: unknown }).text === "string"
			) {
				parts.push((block as { text: string }).text);
			}
		}
		return parts.length > 0 ? parts.join("\n") : null;
	}
	return null;
}

export function makeSnippet(text: string, index: number, matchLength: number, radius = 160): string {
	const start = Math.max(0, index - radius);
	const end = Math.min(text.length, index + Math.max(matchLength, 1) + radius);
	const slice = text.slice(start, end).replace(/\s+/g, " ").trim();
	const prefix = start > 0 ? "..." : "";
	const suffix = end < text.length ? "..." : "";
	return `${prefix}${slice}${suffix}`;
}

/**
 * Pi encodes a project cwd as a sessions subdirectory: the leading path
 * separator is stripped, remaining `/`, `\` and `:` become `-`, and the
 * result is wrapped in `--` on both sides. Only used as a fallback when
 * the current session file is unavailable (the primary path derives the
 * directory from the session file itself).
 */
export function encodeProjectDirName(cwd: string): string {
	const stripped = cwd.replace(/^[/\\]+/, "").replace(/[/\\:]/g, "-");
	return `--${stripped}--`;
}

export interface SessionDirs {
	sessionsRoot: string;
	projectDir: string;
}

export function resolveSessionDirs(opts: {
	sessionFile?: string | null;
	agentDirEnv?: string | null;
	cwd: string;
	home?: string;
}): SessionDirs {
	if (opts.sessionFile) {
		const projectDir = path.dirname(path.resolve(opts.sessionFile));
		return { sessionsRoot: path.dirname(projectDir), projectDir };
	}
	const home = opts.home ?? homedir();
	let agentDir: string;
	if (opts.agentDirEnv) {
		agentDir = path.isAbsolute(opts.agentDirEnv)
			? opts.agentDirEnv
			: path.resolve(opts.cwd, opts.agentDirEnv);
	} else {
		agentDir = path.join(home, ".pi", "agent");
	}
	const sessionsRoot = path.join(agentDir, "sessions");
	return { sessionsRoot, projectDir: path.join(sessionsRoot, encodeProjectDirName(opts.cwd)) };
}

export interface SearchHit {
	sessionFile: string;
	timestamp: string;
	entryId: string;
	role: string;
	snippet: string;
}

export interface SearchOptions {
	sessionsRoot: string;
	projectDir: string;
	matcher: Matcher;
	scope?: SearchScope;
	limit?: number;
	includeCurrent?: boolean;
	currentSessionFile?: string | null;
	signal?: AbortSignal;
	maxTotalChars?: number;
}

export interface SearchOutcome {
	hits: SearchHit[];
	filesSearched: number;
	truncated: boolean;
}

async function listSessionFiles(dirs: SessionDirs, scope: SearchScope): Promise<string[]> {
	const collect = async (dir: string): Promise<string[]> => {
		let names: string[];
		try {
			names = await readdir(dir);
		} catch {
			return [];
		}
		return names
			.filter((n) => n.endsWith(".jsonl"))
			.map((n) => path.join(dir, n));
	};
	let files: string[];
	if (scope === "all") {
		files = [];
		let projects: string[];
		try {
			projects = await readdir(dirs.sessionsRoot, { withFileTypes: true }).then((es) =>
				es.filter((e) => e.isDirectory()).map((e) => path.join(dirs.sessionsRoot, e.name)),
			);
		} catch {
			projects = [];
		}
		for (const p of projects) files.push(...(await collect(p)));
	} else {
		files = await collect(dirs.projectDir);
	}
	// Filenames are timestamp-prefixed, so descending order is newest first.
	return files.sort((a, b) => path.basename(b).localeCompare(path.basename(a)));
}

export async function searchSessions(opts: SearchOptions, dirs?: SessionDirs): Promise<SearchOutcome> {
	const resolvedDirs: SessionDirs = dirs ?? {
		sessionsRoot: opts.sessionsRoot,
		projectDir: opts.projectDir,
	};
	const scope = opts.scope ?? "project";
	const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
	const maxTotalChars = opts.maxTotalChars ?? 12_000;
	const current = opts.currentSessionFile ? path.resolve(opts.currentSessionFile) : null;

	const files = await listSessionFiles(resolvedDirs, scope);
	const hits: SearchHit[] = [];
	let filesSearched = 0;
	let totalChars = 0;
	let truncated = false;

	outer: for (const file of files) {
		if (current && !opts.includeCurrent && path.resolve(file) === current) continue;
		if (opts.signal?.aborted) {
			truncated = true;
			break;
		}
		filesSearched++;
		const rl = createInterface({
			input: createReadStream(file, { encoding: "utf8" }),
			crlfDelay: Infinity,
		});
		for await (const line of rl) {
			if (!opts.matcher.testRaw(line)) continue;
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			const e = entry as {
				type?: unknown;
				id?: unknown;
				timestamp?: unknown;
				message?: unknown;
			};
			if (e.type !== "message") continue;
			const text = extractMessageText(e.message);
			if (!text) continue;
			const index = opts.matcher.find(text);
			if (index < 0) continue;
			const role = (e.message as { role: string }).role;
			const snippet = makeSnippet(
				text,
				index,
				opts.matcher.matchLength(text, index),
			);
			hits.push({
				sessionFile: file,
				timestamp: typeof e.timestamp === "string" ? e.timestamp : "",
				entryId: typeof e.id === "string" ? e.id : "",
				role,
				snippet,
			});
			totalChars += snippet.length;
			if (hits.length >= limit || totalChars >= maxTotalChars) {
				truncated = true;
				rl.close();
				break outer;
			}
		}
	}
	return { hits, filesSearched, truncated };
}

export default function sessionSearchExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "session_search",
		label: "Session Search",
		description:
			"Search previous pi sessions for a literal string or regex. Searches user and assistant text only (not tool results) in the current project's sessions by default; pass scope \"all\" to search every project. Returns short snippets with the session file path; use rg/read on that file for full context. The current session is excluded unless includeCurrent is true (use vcc_recall for the current session).",
		parameters: Type.Object({
			query: Type.String({ description: "Literal text (default) or regex pattern (mode \"regex\") to search for." }),
			mode: Type.Optional(
				Type.Union([Type.Literal("literal"), Type.Literal("regex")], {
					description: "Matching mode. Default literal.",
				}),
			),
			scope: Type.Optional(
				Type.Union([Type.Literal("project"), Type.Literal("all")], {
					description: "project (default): only sessions for the current working directory. all: every project under the sessions root.",
				}),
			),
			limit: Type.Optional(
				Type.Number({ description: "Max hits to return. Default 20, max 50." }),
			),
			includeCurrent: Type.Optional(
				Type.Boolean({ description: "Also search the current session file. Default false." }),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			let matcher: Matcher;
			try {
				matcher = createMatcher(params.mode ?? "literal", params.query);
			} catch (err) {
				return {
					content: [{ type: "text", text: `Invalid query: ${err instanceof Error ? err.message : String(err)}` }],
					details: {},
					isError: true,
				};
			}
			const cwd = ctx.cwd ?? process.cwd();
			const dirs = resolveSessionDirs({
				sessionFile: ctx.sessionManager.getSessionFile(),
				agentDirEnv: process.env.PI_CODING_AGENT_DIR,
				cwd,
			});
			if (!existsSync(dirs.sessionsRoot)) {
				return {
					content: [{ type: "text", text: `No sessions directory found at ${dirs.sessionsRoot}` }],
					details: {},
					isError: true,
				};
			}
			const outcome = await searchSessions(
				{
					sessionsRoot: dirs.sessionsRoot,
					projectDir: dirs.projectDir,
					matcher,
					scope: params.scope ?? "project",
					limit: params.limit,
					includeCurrent: params.includeCurrent ?? false,
					currentSessionFile: ctx.sessionManager.getSessionFile(),
					signal,
				},
				dirs,
			);
			if (outcome.hits.length === 0) {
				return {
					content: [
						{
							type: "text",
							text: `No matches for ${JSON.stringify(params.query)} in ${scopeLabel(params.scope)} (${outcome.filesSearched} session files searched).`,
						},
					],
					details: { hits: 0, filesSearched: outcome.filesSearched },
				};
			}
			const lines = outcome.hits.map(
				(h) =>
					`[${h.timestamp}] ${h.role} · entry ${h.entryId}\n  file: ${h.sessionFile}\n  "${h.snippet}"`,
			);
			const header = `${outcome.hits.length} match${outcome.hits.length === 1 ? "" : "es"} in ${outcome.filesSearched} session files (scope: ${scopeLabel(params.scope)})${outcome.truncated ? " [truncated: limit reached]" : ""}`;
			return {
				content: [{ type: "text", text: `${header}\n\n${lines.join("\n\n")}` }],
				details: { hits: outcome.hits, filesSearched: outcome.filesSearched, truncated: outcome.truncated },
			};
		},
	});
}

function scopeLabel(scope?: string): string {
	return scope === "all" ? "all projects" : "current project";
}
