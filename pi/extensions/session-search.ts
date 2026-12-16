// Thin wiring for session_search: registers the tool and adapts pi context to the core.
// All search logic lives in ./session-search/core.ts (pure, node-testable).
import { existsSync } from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	createMatcher,
	resolveSessionDirs,
	searchSessions,
	type Matcher,
} from "./session-search/core.ts";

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
