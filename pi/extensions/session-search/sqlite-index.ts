// SQLite index over structured compaction records extracted from pi session
// files (see extractStructuredRecords in ./core.ts). Uses node:sqlite
// (built into Node >= 22.5, FTS5 included); no external dependency.
//
// Schema:
//   files        one row per indexed session file (size/mtime drive freshness)
//   records      one canonical row per (session_file, kind, memory_id); the
//                FTS5 table indexes this row once, however many folded copies
//                of the record exist in the session
//   occurrences  every place a record appears in a session file (the recorded
//                custom entry and each folded compaction copy), so provenance
//                selection is deterministic and per-file deletion is clean
//   records_fts  standalone FTS5 over records.content, kept in sync manually
//                inside the same transaction as each records change
//
// A record's identity is scoped to its session file: identical memory ids in
// different sessions are different records (blackhole does not guarantee
// global uniqueness). Dropped/superseded status is computed canonically from
// drop markers and supersedes lists within the same session file.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { extractStructuredRecords } from "./core.ts";
import type { StructuredRecord } from "./core.ts";

export const INDEX_SCHEMA_VERSION = 1;

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
const MIN_PHRASE_QUERY_LENGTH = 3;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
	path TEXT PRIMARY KEY,
	project_dir TEXT NOT NULL,
	size INTEGER NOT NULL,
	mtime_ms REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	record_key TEXT NOT NULL UNIQUE,
	session_file TEXT NOT NULL,
	kind TEXT NOT NULL,
	memory_id TEXT NOT NULL,
	content TEXT NOT NULL,
	relevance TEXT,
	timestamp TEXT,
	linked_ids_json TEXT NOT NULL,
	supersedes_json TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'active',
	superseded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS records_session_file ON records(session_file);
CREATE INDEX IF NOT EXISTS records_memory_id ON records(session_file, memory_id);
CREATE TABLE IF NOT EXISTS occurrences (
	record_key TEXT NOT NULL,
	session_file TEXT NOT NULL,
	entry_id TEXT NOT NULL,
	origin TEXT NOT NULL,
	PRIMARY KEY (record_key, session_file, entry_id, origin)
);
CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(content);
`;

export type StructuredSearchMode = "keywords" | "phrase";

export interface StructuredHit {
	memoryId: string;
	kind: string;
	content: string;
	snippet: string;
	relevance: string | null;
	timestamp: string | null;
	superseded: boolean;
	sessionFile: string;
	/** Entry of the preferred occurrence (recorded beats folded). */
	entryId: string;
	origin: string;
	score: number;
}

export interface StructuredSearchOutcome {
	hits: Array<StructuredHit>;
	mode: StructuredSearchMode;
	/**
	 * True when the strict pass (all words in one record) found nothing and
	 * hits come from the relaxed any-word pass instead. Callers must surface
	 * this: relaxed results have different semantics than strict ones.
	 */
	relaxed: boolean;
	/** Sessions in scope carrying at least one non-dropped record. */
	sessionsWithRecords: number;
}

/**
 * Safe intent assumption: a fully quoted query is an exact phrase,
 * anything else is keywords (ANDed, with a labeled any-word relaxation
 * when AND finds nothing; see searchStructured). Input is reduced to word
 * tokens before
 * building the FTS5 MATCH expression, so quotes, operators (AND/OR/NEAR),
 * and punctuation can never throw or act as FTS syntax.
 */
export function parseQueryIntent(query: string): {
	mode: StructuredSearchMode;
	tokens: Array<string>;
} {
	const trimmed = query.trim();
	const quoted =
		trimmed.length >= MIN_PHRASE_QUERY_LENGTH &&
		trimmed.startsWith('"') &&
		trimmed.endsWith('"');
	const body = quoted ? trimmed.slice(1, -1) : trimmed;
	const tokens = body.match(/[\p{L}\p{N}_]+/gu) ?? [];
	return { mode: quoted ? "phrase" : "keywords", tokens };
}

function toMatchExpression(
	mode: StructuredSearchMode,
	tokens: Array<string>,
	joiner: "AND" | "OR" = "AND",
): string | null {
	if (tokens.length === 0) {
		return null;
	}
	if (mode === "phrase") {
		return `"${tokens.join(" ")}"`;
	}
	return tokens.map((t) => `"${t}"`).join(` ${joiner} `);
}

export interface IndexFreshness {
	indexedFiles: number;
	skippedFiles: number;
	prunedFiles: number;
	records: number;
}

export function recordKeyFor(
	sessionFile: string,
	record: Pick<StructuredRecord, "kind" | "memoryId" | "entryId">,
): string {
	return `${sessionFile}\0${record.kind}\0${record.memoryId || record.entryId}`;
}

/** All .jsonl session files under the sessions root (project subdirs, plus any at the root). */
export function listAllSessionFiles(sessionsRoot: string): Array<string> {
	const out: Array<string> = [];
	let entries;
	try {
		entries = readdirSync(sessionsRoot, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of entries) {
		const p = path.join(sessionsRoot, e.name);
		if (e.isDirectory()) {
			let names: Array<string>;
			try {
				names = readdirSync(p);
			} catch {
				continue;
			}
			for (const n of names) {
				if (n.endsWith(".jsonl")) {
					out.push(path.join(p, n));
				}
			}
		} else if (e.isFile() && e.name.endsWith(".jsonl")) {
			out.push(p);
		}
	}
	return out.sort();
}

/** Only these failures justify deleting and rebuilding the derived index. */
function isRebuildableIndexError(err: unknown): boolean {
	const message =
		typeof err === "object" &&
		err !== null &&
		"message" in err &&
		typeof err.message === "string"
			? err.message.toLowerCase()
			: "";
	if (message.includes("schema mismatch")) {
		return true;
	}
	if (message.includes("malformed") || message.includes("not a database")) {
		return true;
	}
	const errcode =
		typeof err === "object" && err !== null && "errcode" in err
			? err.errcode
			: undefined;
	return errcode === SQLITE_CORRUPT || errcode === SQLITE_NOTADB;
}

export class SessionIndexStore {
	readonly db: DatabaseSync;
	readonly dbPath: string;

	constructor(dbPath: string) {
		this.dbPath = dbPath;
		this.db = new DatabaseSync(dbPath);
		try {
			this.initSchema();
		} catch (error) {
			try {
				this.db.close();
			} catch {
				/* already closed */
			}
			throw error;
		}
	}

	private initSchema(): void {
		this.db.exec("PRAGMA journal_mode = WAL");
		this.db.exec("PRAGMA busy_timeout = 5000");
		this.db.exec("PRAGMA synchronous = NORMAL");
		this.db.exec(SCHEMA);
		const row = this.db
			.prepare("SELECT value FROM meta WHERE key = 'schema_version'")
			.get();
		if (row === undefined) {
			this.db
				.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)")
				.run(String(INDEX_SCHEMA_VERSION));
		} else if (String(row.value) !== String(INDEX_SCHEMA_VERSION)) {
			throw new Error(
				`session-search index schema mismatch: ${String(row.value)} != ${INDEX_SCHEMA_VERSION}`,
			);
		}
	}

	/**
	 * Open the index, rebuilding once from scratch only for recognized
	 * corruption or an incompatible schema version. Other failures (locked,
	 * unwritable, programming errors) are rethrown untouched so a healthy
	 * derived index is never deleted over a transient problem.
	 */
	static open(dbPath: string): SessionIndexStore {
		try {
			return new SessionIndexStore(dbPath);
		} catch (error) {
			if (!isRebuildableIndexError(error)) {
				throw error;
			}
			for (const suffix of ["", "-wal", "-shm"]) {
				try {
					rmSync(dbPath + suffix, { force: true });
				} catch {
					/* best effort */
				}
			}
			return new SessionIndexStore(dbPath);
		}
	}

	close(): void {
		this.db.close();
	}

	private deleteFileRows(filePath: string): void {
		const rows = this.db
			.prepare("SELECT id FROM records WHERE session_file = ?")
			.all(filePath);
		const delFts = this.db.prepare("DELETE FROM records_fts WHERE rowid = ?");
		for (const r of rows) {
			const id = Number(r.id);
			if (Number.isInteger(id)) {
				delFts.run(id);
			}
		}
		this.db
			.prepare("DELETE FROM occurrences WHERE session_file = ?")
			.run(filePath);
		this.db.prepare("DELETE FROM records WHERE session_file = ?").run(filePath);
	}

	private indexFile(filePath: string, size: number, mtimeMs: number): number {
		let text: string;
		try {
			text = readFileSync(filePath, "utf8");
		} catch {
			return 0;
		}
		const extracted = [];
		const droppedIds: Array<string> = [];
		for (const line of text.split("\n")) {
			if (!line.trim()) {
				continue;
			}
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue; // malformed / truncated trailing line (writer crashed)
			}
			const { records, droppedIds: dropped } = extractStructuredRecords(entry);
			extracted.push(...records);
			droppedIds.push(...dropped);
		}

		this.db.exec("BEGIN");
		try {
			this.deleteFileRows(filePath);
			// Canonical copy per record_key, chosen before insert so precedence
			// does not depend on JSONL order: a recorded custom entry beats a
			// folded compaction copy of the same record.
			const canonical = new Map<string, StructuredRecord>();
			for (const r of extracted) {
				const key = recordKeyFor(filePath, r);
				const prev = canonical.get(key);
				if (!prev || (prev.origin === "folded" && r.origin === "recorded")) {
					canonical.set(key, r);
				}
			}
			const insertRecord = this.db.prepare(
				`INSERT INTO records
					(record_key, session_file, kind, memory_id, content, relevance,
					 timestamp, linked_ids_json, supersedes_json)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(record_key) DO NOTHING`,
			);
			const insertFts = this.db.prepare(
				"INSERT INTO records_fts (rowid, content) VALUES (?, ?)",
			);
			const insertOccurrence = this.db.prepare(
				"INSERT OR IGNORE INTO occurrences (record_key, session_file, entry_id, origin) VALUES (?, ?, ?, ?)",
			);
			let inserted = 0;
			for (const r of canonical.values()) {
				const key = recordKeyFor(filePath, r);
				const info = insertRecord.run(
					key,
					filePath,
					r.kind,
					r.memoryId,
					r.content,
					r.relevance,
					r.timestamp,
					JSON.stringify(r.linkedIds),
					JSON.stringify(r.supersedes),
				);
				if (Number(info.changes) === 1) {
					insertFts.run(Number(info.lastInsertRowid), r.content);
					inserted++;
				}
			}
			for (const r of extracted) {
				insertOccurrence.run(
					recordKeyFor(filePath, r),
					filePath,
					r.entryId,
					r.origin,
				);
			}
			// Canonical status: drops suppress every copy of the record.
			const dropStmt = this.db.prepare(
				"UPDATE records SET status = 'dropped' WHERE session_file = ? AND memory_id = ?",
			);
			for (const id of droppedIds) {
				dropStmt.run(filePath, id);
			}
			// Canonical superseded flags from supersedes lists in this session.
			this.db
				.prepare("UPDATE records SET superseded = 0 WHERE session_file = ?")
				.run(filePath);
			const supStmt = this.db.prepare(
				"UPDATE records SET superseded = 1 WHERE session_file = ? AND memory_id = ? AND memory_id != ?",
			);
			for (const r of extracted) {
				for (const target of r.supersedes) {
					supStmt.run(filePath, target, r.memoryId);
				}
			}
			this.db
				.prepare(
					`INSERT INTO files (path, project_dir, size, mtime_ms) VALUES (?, ?, ?, ?)
					 ON CONFLICT(path) DO UPDATE SET project_dir = excluded.project_dir,
					 size = excluded.size, mtime_ms = excluded.mtime_ms`,
				)
				.run(filePath, path.basename(path.dirname(filePath)), size, mtimeMs);
			this.db.exec("COMMIT");
			return inserted;
		} catch (error) {
			try {
				this.db.exec("ROLLBACK");
			} catch {
				/* no transaction active */
			}
			throw error;
		}
	}

	/**
	 * Ranked search over canonical records. Dropped records are excluded;
	 * superseded records are returned flagged. The caller owns freshness
	 * (ensureFresh), scope, and current-session exclusion (mirroring
	 * searchSessions in core.ts).
	 *
	 * Keyword semantics: strict AND first (all words in one record). Only
	 * when that returns zero hits does an any-word (OR) pass run, reported
	 * via `relaxed` so callers can label it; making words optional on a
	 * miss is the standard query-relaxation fallback, while OR-always
	 * would let partial matches outrank exact ones. Phrase mode never
	 * relaxes. Zero hits after both passes is a valid result, never a
	 * signal to fall back to raw text.
	 */
	searchStructured(opts: {
		query: string;
		scope?: "project" | "all";
		projectDir?: string;
		limit?: number;
		includeCurrent?: boolean;
		currentSessionFile?: string | null;
	}): StructuredSearchOutcome {
		const { mode, tokens } = parseQueryIntent(opts.query);
		const limit = Math.min(
			Math.max(opts.limit ?? DEFAULT_SEARCH_LIMIT, 1),
			MAX_SEARCH_LIMIT,
		);
		const where: Array<string> = ["r.status != 'dropped'"];
		const params: Array<string | number> = [];
		if ((opts.scope ?? "project") === "project" && opts.projectDir) {
			const prefix = path.resolve(opts.projectDir) + path.sep;
			where.push("substr(r.session_file, 1, ?) = ?");
			params.push(prefix.length, prefix);
		}
		if (!opts.includeCurrent && opts.currentSessionFile) {
			where.push("r.session_file != ?");
			params.push(path.resolve(opts.currentSessionFile));
		}
		const whereSql = where.join(" AND ");
		const sessionsRow = this.db
			.prepare(
				`SELECT COUNT(DISTINCT session_file) c FROM records r WHERE ${whereSql}`,
			)
			.get(...params);
		const sessionsWithRecords = Number(sessionsRow?.c ?? 0);
		const runMatch = (match: string): Array<StructuredHit> => {
			const rows = this.db
				.prepare(
					`SELECT r.memory_id, r.kind, r.content, r.relevance, r.timestamp,
				        r.superseded, r.session_file,
				        snippet(records_fts, 0, '', '', '...', 40) AS snippet,
				        bm25(records_fts) AS score,
				        (SELECT o.entry_id FROM occurrences o WHERE o.record_key = r.record_key
				          ORDER BY CASE o.origin WHEN 'recorded' THEN 0 WHEN 'summary' THEN 1 ELSE 2 END, o.entry_id LIMIT 1) AS pref_entry,
				        (SELECT o.origin FROM occurrences o WHERE o.record_key = r.record_key
				          ORDER BY CASE o.origin WHEN 'recorded' THEN 0 WHEN 'summary' THEN 1 ELSE 2 END, o.entry_id LIMIT 1) AS pref_origin
				   FROM records_fts
				   JOIN records r ON r.id = records_fts.rowid
				   WHERE records_fts MATCH ? AND ${whereSql}
				   ORDER BY bm25(records_fts), r.timestamp DESC, r.memory_id
				   LIMIT ?`,
				)
				.all(match, ...params, limit);
			return rows.map((r) => ({
				memoryId: String(r.memory_id),
				kind: String(r.kind),
				content: String(r.content),
				snippet: String(r.snippet),
				relevance: typeof r.relevance === "string" ? r.relevance : null,
				timestamp: typeof r.timestamp === "string" ? r.timestamp : null,
				superseded: Number(r.superseded) === 1,
				sessionFile: String(r.session_file),
				entryId: typeof r.pref_entry === "string" ? r.pref_entry : "",
				origin: typeof r.pref_origin === "string" ? r.pref_origin : "",
				score: Number(r.score),
			}));
		};
		const strictMatch = toMatchExpression(mode, tokens);
		if (!strictMatch) {
			return { hits: [], mode, relaxed: false, sessionsWithRecords };
		}
		let hits = runMatch(strictMatch);
		let relaxed = false;
		if (hits.length === 0 && mode === "keywords" && tokens.length > 1) {
			const relaxedMatch = toMatchExpression(mode, tokens, "OR");
			if (relaxedMatch) {
				hits = runMatch(relaxedMatch);
				relaxed = hits.length > 0;
			}
		}
		return { hits, mode, relaxed, sessionsWithRecords };
	}

	/**
	 * Re-index changed/new session files under sessionsRoot; prune deleted
	 * ones. excludePath (the actively-written current session) is skipped:
	 * its records are excluded from search anyway, and re-parsing a large
	 * live file on every query would block the host. Its stale rows are
	 * left for the next call after it stops being current.
	 */
	ensureFresh(
		sessionsRoot: string,
		opts?: { excludePath?: string | null },
	): IndexFreshness {
		const files = listAllSessionFiles(sessionsRoot);
		const seen = new Set(files.map((f) => path.resolve(f)));
		const excluded = opts?.excludePath ? path.resolve(opts.excludePath) : null;
		let indexedFiles = 0;
		let skippedFiles = 0;
		const getFile = this.db.prepare(
			"SELECT path, size, mtime_ms FROM files WHERE path = ?",
		);
		for (const file of files) {
			const resolved = path.resolve(file);
			let st;
			try {
				st = statSync(file);
			} catch {
				continue;
			}
			if (excluded && resolved === excluded) {
				skippedFiles++;
				continue;
			}
			const row = getFile.get(resolved);
			if (
				row &&
				Number(row.size) === st.size &&
				Number(row.mtime_ms) === st.mtimeMs
			) {
				skippedFiles++;
				continue;
			}
			this.indexFile(resolved, st.size, st.mtimeMs);
			indexedFiles++;
		}
		// Prune rows for session files that no longer exist.
		const known = this.db.prepare("SELECT path FROM files").all();
		let prunedFiles = 0;
		for (const k of known) {
			const knownPath = String(k.path);
			if (seen.has(path.resolve(knownPath))) {
				continue;
			}
			this.db.exec("BEGIN");
			try {
				this.deleteFileRows(knownPath);
				this.db.prepare("DELETE FROM files WHERE path = ?").run(knownPath);
				this.db.exec("COMMIT");
				prunedFiles++;
			} catch (error) {
				try {
					this.db.exec("ROLLBACK");
				} catch {
					/* no transaction active */
				}
				throw error;
			}
		}
		const count = this.db.prepare("SELECT COUNT(*) AS c FROM records").get();
		return {
			indexedFiles,
			skippedFiles,
			prunedFiles,
			records: Number(count?.c ?? 0),
		};
	}
}
