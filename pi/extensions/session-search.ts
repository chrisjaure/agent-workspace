// Thin wiring for session_search: registers the tool and adapts pi context to the core.
// All search logic lives in ./session-search/core.ts (raw text scanner + structured
// extraction) and ./session-search/sqlite-index.ts (FTS5 index over distilled
// blackhole memory). The tool API is deliberately small: query, scope, limit.
// Intent is inferred (quoted = phrase, otherwise ranked keywords), the current
// session is always excluded (use vcc_recall for it), and infrastructure
// failures fall back to unranked raw-text search instead of surfacing as errors.
import { existsSync } from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	createMatcher,
	resolveSessionDirs,
	searchSessions,
} from "./session-search/core.ts";
import type { Matcher, SessionDirs } from "./session-search/core.ts";

const INDEX_FILENAME = "session-search.sqlite";

export default function sessionSearchExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "session_search",
		label: "Session Search",
		description:
			"Search previous pi sessions' distilled memory (blackhole observations, reflections, compaction summaries), ranked by relevance. Quoted query = exact phrase; otherwise keywords: all words must match in one record, and if none does the search automatically retries matching any word and labels those results 'relaxed' in the header. Current project by default; scope \"all\" searches every project. The current session is excluded (use vcc_recall for it). Hits carry the session file and entry id; use rg/read there for full context. If the structured index is unavailable, falls back to unranked raw user/assistant text search and says so.",
		parameters: Type.Object({
			query: Type.String({
				description:
					'Words to search for, or a "quoted phrase" for exact phrase matching. Unquoted words are keywords (see tool description for the relaxed any-word retry).',
			}),
			scope: Type.Optional(
				Type.Union([Type.Literal("project"), Type.Literal("all")], {
					description:
						"project (default): current project's sessions. all: every project.",
				}),
			),
			limit: Type.Optional(
				Type.Number({ description: "Max hits. Default 20, max 50." }),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const query = params.query.trim();
			if (!query) {
				return textResult(
					'Provide a search query (words, or a "quoted phrase").',
					{},
				);
			}
			const cwd = ctx.cwd ?? process.cwd();
			const dirs = resolveSessionDirs({
				sessionFile: ctx.sessionManager.getSessionFile(),
				agentDirEnv: process.env.PI_CODING_AGENT_DIR,
				cwd,
			});
			if (!existsSync(dirs.sessionsRoot)) {
				return textResult(
					`No sessions directory found at ${dirs.sessionsRoot}`,
					{},
				);
			}
			let fallbackReason: string | undefined;
			const scope = params.scope ?? "project";
			const limit = params.limit;
			const currentSessionFile = ctx.sessionManager.getSessionFile();

			// Structured path. Any infrastructure failure (sqlite unavailable,
			// index unopenable/unwritable) falls through to raw search below;
			// zero hits is a valid structured answer and never falls through.
			try {
				const { SessionIndexStore } =
					await import("./session-search/sqlite-index.ts");
				const store = SessionIndexStore.open(
					path.join(dirs.sessionsRoot, INDEX_FILENAME),
				);
				try {
					if (signal?.aborted) {
						throw new Error("aborted");
					}
					store.ensureFresh(dirs.sessionsRoot, {
						excludePath: currentSessionFile,
					});
					const outcome = store.searchStructured({
						query,
						scope,
						projectDir: dirs.projectDir,
						limit,
						currentSessionFile,
					});
					if (outcome.hits.length === 0) {
						return textResult(
							`No matches in distilled memory for ${JSON.stringify(query)} (${outcome.sessionsWithRecords} session(s) with structured records, scope: ${scopeLabel(scope)}).`,
							{
								hits: 0,
								sessionsWithRecords: outcome.sessionsWithRecords,
								mode: outcome.mode,
								relaxed: outcome.relaxed,
								source: "structured",
							},
						);
					}
					const lines = outcome.hits.map(
						(h) =>
							`[${h.timestamp ?? ""}] ${h.kind} ${h.memoryId}${h.superseded ? " (superseded)" : ""} · entry ${h.entryId}\n  file: ${h.sessionFile}\n  "${h.snippet}"`,
					);
					const modeLabel = outcome.relaxed
						? `${outcome.mode} (relaxed: no record matched all words, showing any-word matches)`
						: outcome.mode;
					const header = `${outcome.hits.length} match${outcome.hits.length === 1 ? "" : "es"} in distilled memory (${outcome.sessionsWithRecords} session(s) with structured records, scope: ${scopeLabel(scope)}, mode: ${modeLabel})`;
					return textResult(`${header}\n\n${lines.join("\n\n")}`, {
						hits: outcome.hits,
						sessionsWithRecords: outcome.sessionsWithRecords,
						mode: outcome.mode,
						relaxed: outcome.relaxed,
						source: "structured",
					});
				} finally {
					store.close();
				}
			} catch (error) {
				// Fall through to raw text search. The result text stays a plain
				// label, but the cause is kept in details so a recurring index
				// failure is diagnosable instead of silently invisible.
				fallbackReason = error instanceof Error ? error.message : String(error);
			}

			let matcher: Matcher;
			try {
				matcher = createMatcher("literal", unquote(query));
			} catch {
				return textResult(
					'Provide a search query (words, or a "quoted phrase").',
					{},
				);
			}
			const outcome = await searchSessions(
				{
					sessionsRoot: dirs.sessionsRoot,
					projectDir: dirs.projectDir,
					matcher,
					scope,
					limit,
					includeCurrent: false,
					currentSessionFile,
					signal,
				},
				dirs satisfies SessionDirs,
			);
			const note =
				"Structured index unavailable; showing unranked raw-text matches.";
			if (outcome.hits.length === 0) {
				return textResult(
					`${note} None for ${JSON.stringify(query)} (${outcome.filesSearched} session files searched).`,
					{
						hits: 0,
						filesSearched: outcome.filesSearched,
						source: "raw-fallback",
						fallbackReason,
					},
				);
			}
			const lines = outcome.hits.map(
				(h) =>
					`[${h.timestamp}] ${h.role} · entry ${h.entryId}\n  file: ${h.sessionFile}\n  "${h.snippet}"`,
			);
			const header = `${outcome.hits.length} match${outcome.hits.length === 1 ? "" : "es"} in ${outcome.filesSearched} session files (scope: ${scopeLabel(scope)})${outcome.truncated ? " [truncated: limit reached]" : ""}`;
			return textResult(`${note}\n${header}\n\n${lines.join("\n\n")}`, {
				hits: outcome.hits,
				filesSearched: outcome.filesSearched,
				truncated: outcome.truncated,
				source: "raw-fallback",
				fallbackReason,
			});
		},
	});
}

const MIN_PHRASE_QUERY_LENGTH = 3;

function textResult<T extends object>(text: string, details: T) {
	return { content: [{ type: "text" as const, text }], details };
}

function scopeLabel(scope?: string): string {
	return scope === "all" ? "all projects" : "current project";
}

/** Raw fallback semantics: exact substring of the query, quotes stripped if quoted. */
function unquote(query: string): string {
	const trimmed = query.trim();
	if (
		trimmed.length >= MIN_PHRASE_QUERY_LENGTH &&
		trimmed.startsWith('"') &&
		trimmed.endsWith('"')
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed || query;
}
