// Session-scoped agentId handles for delegated conversations: maps the
// short handle returned by talk_to_agent (worker-1) to its canonical
// contextId and owning agent name, persisted per root session under
// the agent state dir. Canonical IDs and job state stay in the watcher
// and wire layers; this module owns handle assignment and lookup only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { toJsonObject } from "./wire.ts";
import { safePathSegment } from "./safe-path-segment.ts";

/** Stored handle record: canonical context plus the agent definition name. */
export interface SessionAgentIdRecord {
	name: string;
	contextId: string;
}

/** Session-scoped agentIds (worker-1, worker-2) for canonical contextIds. */
export interface SessionAgentIds {
	/** Exact handle lookup; unknown handles return undefined (no pass-through). */
	lookup(
		sessionId: string | undefined,
		agentId: string,
	): SessionAgentIdRecord | undefined;
	/** Return the context's existing agentId or assign the next one; undefined without a sessionId. */
	register(
		sessionId: string | undefined,
		name: string,
		contextId: string,
	): string | undefined;
	agentIdFor(
		sessionId: string | undefined,
		contextId: string,
	): string | undefined;
	/** Keep only the latest dispatched jobId per context for stop_agent resolution. */
	recordJob(
		sessionId: string | undefined,
		contextId: string,
		jobId: string,
	): void;
	jobFor(sessionId: string | undefined, contextId: string): string | undefined;
}

interface AgentIdFileData {
	byAgentId: Map<string, SessionAgentIdRecord>;
	byContext: Map<string, string>;
	counters: Map<string, number>;
	latestJobByContext: Map<string, string>;
}

function stringMapFrom(value: unknown): Map<string, string> {
	const map = new Map<string, string>();
	const obj = toJsonObject(value);
	if (obj) {
		for (const [key, entry] of Object.entries(obj)) {
			if (typeof entry === "string") {
				map.set(key, entry);
			}
		}
	}
	return map;
}

function emptyAgentIdData(): AgentIdFileData {
	return {
		byAgentId: new Map(),
		byContext: new Map(),
		counters: new Map(),
		latestJobByContext: new Map(),
	};
}

export function createSessionAgentIds(
	getStateDir: () => string | undefined,
): SessionAgentIds {
	const cache = new Map<string, AgentIdFileData>();
	function fileFor(sessionId: string): string | undefined {
		const base = getStateDir();
		if (!base) {
			return undefined;
		}
		return path.join(base, "agent-ids", `${safePathSegment(sessionId)}.json`);
	}
	function load(sessionId: string): AgentIdFileData {
		const cached = cache.get(sessionId);
		if (cached) {
			return cached;
		}
		let data = emptyAgentIdData();
		const file = fileFor(sessionId);
		if (file) {
			try {
				const parsed = toJsonObject(JSON.parse(readFileSync(file, "utf8")));
				if (parsed) {
					const counters = new Map<string, number>();
					const rawCounters = toJsonObject(parsed.counters);
					if (rawCounters) {
						for (const [key, entry] of Object.entries(rawCounters)) {
							if (typeof entry === "number") {
								counters.set(key, entry);
							}
						}
					}
					const byAgentId = new Map<string, SessionAgentIdRecord>();
					const byContext = new Map<string, string>();
					const rawRecords = toJsonObject(parsed.byAgentId);
					if (rawRecords) {
						for (const [agentId, entry] of Object.entries(rawRecords)) {
							const record = toJsonObject(entry);
							if (
								record &&
								typeof record.name === "string" &&
								typeof record.contextId === "string"
							) {
								byAgentId.set(agentId, {
									name: record.name,
									contextId: record.contextId,
								});
								byContext.set(record.contextId, agentId);
							}
						}
					}
					data = {
						byAgentId,
						byContext,
						counters,
						latestJobByContext: stringMapFrom(parsed.latestJobByContext),
					};
				}
			} catch {
				// Corrupt or missing agentId file: start empty, ids still work raw.
			}
		}
		cache.set(sessionId, data);
		return data;
	}
	function save(sessionId: string, data: AgentIdFileData): void {
		const file = fileFor(sessionId);
		if (!file) {
			return;
		}
		try {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(
				file,
				JSON.stringify({
					byAgentId: Object.fromEntries(data.byAgentId),
					counters: Object.fromEntries(data.counters),
					latestJobByContext: Object.fromEntries(data.latestJobByContext),
				}),
			);
		} catch {
			// Persistence is best-effort; in-memory agentIds still resolve.
		}
	}
	return {
		lookup(sessionId, agentId) {
			if (!sessionId) {
				return undefined;
			}
			return load(sessionId).byAgentId.get(agentId);
		},
		register(sessionId, name, contextId) {
			if (!sessionId) {
				return undefined;
			}
			const data = load(sessionId);
			const existing = data.byContext.get(contextId);
			if (existing) {
				return existing;
			}
			let agentId: string;
			do {
				const next = (data.counters.get(name) ?? 0) + 1;
				data.counters.set(name, next);
				agentId = `${name}-${next}`;
			} while (data.byAgentId.has(agentId));
			data.byAgentId.set(agentId, { name, contextId });
			data.byContext.set(contextId, agentId);
			save(sessionId, data);
			return agentId;
		},
		agentIdFor(sessionId, contextId) {
			if (!sessionId) {
				return undefined;
			}
			return load(sessionId).byContext.get(contextId);
		},
		recordJob(sessionId, contextId, jobId) {
			if (!sessionId) {
				return;
			}
			const data = load(sessionId);
			data.latestJobByContext.set(contextId, jobId);
			save(sessionId, data);
		},
		jobFor(sessionId, contextId) {
			if (!sessionId) {
				return undefined;
			}
			return load(sessionId).latestJobByContext.get(contextId);
		},
	};
}
