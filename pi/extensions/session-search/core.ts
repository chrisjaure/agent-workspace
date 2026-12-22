// Pure core for the session_search extension: no pi imports, no registration.
// Lives in a subdirectory because pi auto-discovers extensions/*.ts at the top level;
// only index.ts inside subdirectories is loaded as an extension, so this file is not.
// Tests import this module directly (tests/session-search.test.ts).

import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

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
	if (!query.trim()) {
		throw new Error("query must not be empty");
	}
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

function isTextBlock(block: unknown): block is { type: "text"; text: string } {
	return (
		typeof block === "object" &&
		block !== null &&
		"type" in block &&
		block.type === "text" &&
		"text" in block &&
		typeof block.text === "string"
	);
}

/** Text of a user/assistant message entry, or null for anything else. */
export function extractMessageText(message: unknown): string | null {
	if (!message || typeof message !== "object") {
		return null;
	}
	const m = message as { role?: unknown; content?: unknown };
	if (m.role !== "user" && m.role !== "assistant") {
		return null;
	}
	if (typeof m.content === "string") {
		return m.content;
	}
	if (Array.isArray(m.content)) {
		const parts: Array<string> = [];
		for (const block of m.content) {
			if (isTextBlock(block)) {
				parts.push(block.text);
			}
		}
		return parts.length > 0 ? parts.join("\n") : null;
	}
	return null;
}

const DEFAULT_SNIPPET_RADIUS = 160;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;
const DEFAULT_MAX_TOTAL_CHARS = 12_000;

export function makeSnippet(
	text: string,
	index: number,
	matchLength: number,
	radius = DEFAULT_SNIPPET_RADIUS,
): string {
	const start = Math.max(0, index - radius);
	const end = Math.min(text.length, index + Math.max(matchLength, 1) + radius);
	const slice = text.slice(start, end).replaceAll(/\s+/g, " ").trim();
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
	const stripped = cwd.replace(/^[/\\]+/, "").replaceAll(/[/\\:]/g, "-");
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
	return {
		sessionsRoot,
		projectDir: path.join(sessionsRoot, encodeProjectDirName(opts.cwd)),
	};
}

// ---------------------------------------------------------------------------
// Structured compaction records (pi-blackhole observational memory)
//
// Blackhole distills sessions into observations/reflections persisted as:
//   - custom entries: om.observations.recorded / om.observations.unanchored
//     (data.observations[]), om.reflections.recorded (data.reflections[]),
//     om.observations.dropped (data.observationIds[]), legacy om.observation
//     (data.records[])
//   - compaction entries whose details are an "om.folded" MemoryDetails
//     (details.type === "om.folded", or nested details["om.folded"]), holding
//     observations[] + reflections[] re-stated at every compaction
//   - compaction entries without OM details: plain summary text
// Extraction is lenient (indexing must never lose a usable record over a
// cosmetic field) but malformed individual records are skipped.

export type StructuredKind =
	| "observation"
	| "reflection"
	| "compaction_summary";
export type StructuredOrigin = "recorded" | "folded" | "summary";

export interface StructuredRecord {
	memoryId: string;
	kind: StructuredKind;
	content: string;
	relevance: string | null;
	timestamp: string | null;
	/** Observation: sourceEntryIds. Reflection: supportingObservationIds. */
	linkedIds: Array<string>;
	supersedes: Array<string>;
	origin: StructuredOrigin;
	/** Id of the session entry this record was extracted from. */
	entryId: string;
}

export interface StructuredExtraction {
	records: Array<StructuredRecord>;
	droppedIds: Array<string>;
}

const RELEVANCE_VALUES = new Set(["low", "medium", "high", "critical"]);

type JsonValue =
	| string
	| number
	| boolean
	| null
	| Array<JsonValue>
	| JsonObject;

interface JsonObject {
	[key: string]: JsonValue;
}

function isJsonValue(
	value: unknown,
	seen: Set<object> = new Set(),
): value is JsonValue {
	if (value === null) {
		return true;
	}
	switch (typeof value) {
		case "string":
		case "number":
		case "boolean": {
			return true;
		}
		case "object": {
			if (seen.has(value)) {
				return false;
			}
			seen.add(value);
			const ok = Array.isArray(value)
				? value.every((item) => isJsonValue(item, seen))
				: Object.values(value).every((item) => isJsonValue(item, seen));
			seen.delete(value);
			return ok;
		}
		default: {
			return false;
		}
	}
}

function isRecordValue(v: unknown): v is JsonObject {
	return (
		typeof v === "object" &&
		v !== null &&
		!Array.isArray(v) &&
		Object.values(v).every((item) => isJsonValue(item))
	);
}

function nonEmptyString(v: unknown): string | null {
	return typeof v === "string" && v.trim().length > 0 ? v : null;
}

function stringArray(v: unknown): Array<string> {
	if (!Array.isArray(v)) {
		return [];
	}
	return v.filter((x): x is string => typeof x === "string");
}

function normalizeRelevance(v: unknown): string | null {
	return typeof v === "string" && RELEVANCE_VALUES.has(v) ? v : null;
}

function parseObservation(
	raw: unknown,
	origin: StructuredOrigin,
	entryId: string,
	entryTs: string | null,
): StructuredRecord | null {
	if (!isRecordValue(raw)) {
		return null;
	}
	const memoryId = nonEmptyString(raw.id);
	const content = nonEmptyString(raw.content);
	if (!memoryId || !content) {
		return null;
	}
	return {
		memoryId,
		kind: "observation",
		content,
		relevance: normalizeRelevance(raw.relevance) ?? "low",
		timestamp: nonEmptyString(raw.timestamp) ?? entryTs,
		linkedIds: stringArray(raw.sourceEntryIds),
		supersedes: stringArray(raw.supersedes).filter((id) => id !== memoryId),
		origin,
		entryId,
	};
}

function parseReflection(
	raw: unknown,
	origin: StructuredOrigin,
	entryId: string,
	entryTs: string | null,
): StructuredRecord | null {
	if (!isRecordValue(raw)) {
		return null;
	}
	const memoryId = nonEmptyString(raw.id);
	const content = nonEmptyString(raw.content);
	if (!memoryId || !content) {
		return null;
	}
	return {
		memoryId,
		kind: "reflection",
		content,
		relevance: normalizeRelevance(raw.relevance),
		timestamp: nonEmptyString(raw.timestamp) ?? entryTs,
		linkedIds: stringArray(raw.supportingObservationIds),
		supersedes: stringArray(raw.supersedes).filter((id) => id !== memoryId),
		origin,
		entryId,
	};
}

function recordsFromMemoryLists(
	observations: unknown,
	reflections: unknown,
	origin: StructuredOrigin,
	entryId: string,
	entryTs: string | null,
): Array<StructuredRecord> {
	const out: Array<StructuredRecord> = [];
	if (Array.isArray(observations)) {
		for (const o of observations) {
			const r = parseObservation(o, origin, entryId, entryTs);
			if (r) {
				out.push(r);
			}
		}
	}
	if (Array.isArray(reflections)) {
		for (const r of reflections) {
			const parsed = parseReflection(r, origin, entryId, entryTs);
			if (parsed) {
				out.push(parsed);
			}
		}
	}
	return out;
}

/** om.folded MemoryDetails at details itself or nested one level (blackhole unwrap). */
function memoryDetailsOf(details: unknown): JsonObject | null {
	if (!isRecordValue(details)) {
		return null;
	}
	if (details.type === "om.folded") {
		return details;
	}
	const nested = details["om.folded"];
	if (isRecordValue(nested) && nested.type === "om.folded") {
		return nested;
	}
	return null;
}

/** Structured records carried by one session entry; empty for ordinary messages. */
export function extractStructuredRecords(entry: unknown): StructuredExtraction {
	const empty: StructuredExtraction = { records: [], droppedIds: [] };
	if (!isRecordValue(entry)) {
		return empty;
	}
	const entryId = typeof entry.id === "string" ? entry.id : "";
	const entryTs = nonEmptyString(entry.timestamp);
	const data = isRecordValue(entry.data) ? entry.data : {};

	if (entry.type === "custom") {
		if (
			entry.customType === "om.observations.recorded" ||
			entry.customType === "om.observations.unanchored"
		) {
			return {
				records: recordsFromMemoryLists(
					data.observations,
					undefined,
					"recorded",
					entryId,
					entryTs,
				),
				droppedIds: [],
			};
		}
		if (entry.customType === "om.observation") {
			return {
				records: recordsFromMemoryLists(
					data.records,
					undefined,
					"recorded",
					entryId,
					entryTs,
				),
				droppedIds: [],
			};
		}
		if (entry.customType === "om.reflections.recorded") {
			return {
				records: recordsFromMemoryLists(
					undefined,
					data.reflections,
					"recorded",
					entryId,
					entryTs,
				),
				droppedIds: [],
			};
		}
		if (entry.customType === "om.observations.dropped") {
			return { records: [], droppedIds: stringArray(data.observationIds) };
		}
		return empty;
	}

	if (entry.type === "compaction") {
		const folded = memoryDetailsOf(entry.details);
		if (folded) {
			return {
				records: recordsFromMemoryLists(
					folded.observations,
					folded.reflections,
					"folded",
					entryId,
					entryTs,
				),
				droppedIds: [],
			};
		}
		// No OM details: index the provider-visible summary text as one record.
		// Blackhole V2 details carry segment.summary/trailingSummary when the
		// top-level summary is absent (defensive; not observed in current data).
		let content = nonEmptyString(entry.summary);
		if (
			!content &&
			isRecordValue(entry.details) &&
			isRecordValue(entry.details.segment)
		) {
			const seg = nonEmptyString(entry.details.segment.summary);
			const trail = nonEmptyString(entry.details.trailingSummary);
			content = [seg, trail].filter(Boolean).join("\n") || null;
		}
		if (!content) {
			return empty;
		}
		return {
			records: [
				{
					memoryId: entryId,
					kind: "compaction_summary",
					content,
					relevance: null,
					timestamp: entryTs,
					linkedIds: [],
					supersedes: [],
					origin: "summary",
					entryId,
				},
			],
			droppedIds: [],
		};
	}
	return empty;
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
	hits: Array<SearchHit>;
	filesSearched: number;
	truncated: boolean;
}

async function collectSessionFiles(dir: string): Promise<Array<string>> {
	let names: Array<string>;
	try {
		names = await readdir(dir);
	} catch {
		return [];
	}
	return names
		.filter((n) => n.endsWith(".jsonl"))
		.map((n) => path.join(dir, n));
}

async function listSessionFiles(
	dirs: SessionDirs,
	scope: SearchScope,
): Promise<Array<string>> {
	let files: Array<string>;
	if (scope === "all") {
		files = [];
		let projects: Array<string>;
		try {
			projects = await readdir(dirs.sessionsRoot, { withFileTypes: true }).then(
				(es) =>
					es
						.filter((e) => e.isDirectory())
						.map((e) => path.join(dirs.sessionsRoot, e.name)),
			);
		} catch {
			projects = [];
		}
		for (const p of projects) {
			files.push(...(await collectSessionFiles(p)));
		}
	} else {
		files = await collectSessionFiles(dirs.projectDir);
	}
	// Filenames are timestamp-prefixed, so descending order is newest first.
	return files.sort((a, b) => path.basename(b).localeCompare(path.basename(a)));
}

export async function searchSessions(
	opts: SearchOptions,
	dirs?: SessionDirs,
): Promise<SearchOutcome> {
	const resolvedDirs: SessionDirs = dirs ?? {
		sessionsRoot: opts.sessionsRoot,
		projectDir: opts.projectDir,
	};
	const scope = opts.scope ?? "project";
	const limit = Math.min(
		Math.max(opts.limit ?? DEFAULT_SEARCH_LIMIT, 1),
		MAX_SEARCH_LIMIT,
	);
	const maxTotalChars = opts.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;
	const current = opts.currentSessionFile
		? path.resolve(opts.currentSessionFile)
		: null;

	const files = await listSessionFiles(resolvedDirs, scope);
	const hits: Array<SearchHit> = [];
	let filesSearched = 0;
	let totalChars = 0;
	let truncated = false;

	outer: for (const file of files) {
		if (current && !opts.includeCurrent && path.resolve(file) === current) {
			continue;
		}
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
			if (!opts.matcher.testRaw(line)) {
				continue;
			}
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			if (
				typeof entry !== "object" ||
				entry === null ||
				!("type" in entry) ||
				entry.type !== "message"
			) {
				continue;
			}
			const message: unknown = "message" in entry ? entry.message : undefined;
			const text = extractMessageText(message);
			if (!text) {
				continue;
			}
			const index = opts.matcher.find(text);
			if (index < 0) {
				continue;
			}
			const role =
				typeof message === "object" &&
				message !== null &&
				"role" in message &&
				typeof message.role === "string"
					? message.role
					: "";
			const snippet = makeSnippet(
				text,
				index,
				opts.matcher.matchLength(text, index),
			);
			hits.push({
				sessionFile: file,
				timestamp:
					"timestamp" in entry && typeof entry.timestamp === "string"
						? entry.timestamp
						: "",
				entryId: "id" in entry && typeof entry.id === "string" ? entry.id : "",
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
