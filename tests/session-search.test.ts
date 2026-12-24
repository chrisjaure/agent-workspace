// Run with: node --test tests/session-search.test.ts
// Prerequisite: dependencies installed at the repo root (`npm install`),
// so the extension's "typebox" import resolves outside pi's runtime mapping.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
	appendFileSync,
	mkdtempSync,
	mkdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	createMatcher,
	encodeProjectDirName,
	extractStructuredRecords,
	resolveSessionDirs,
	searchSessions,
} from "../pi/extensions/session-search/core.ts";
import type { SearchOptions } from "../pi/extensions/session-search/core.ts";
import { SessionIndexStore } from "../pi/extensions/session-search/sqlite-index.ts";
import sessionSearchExtension from "../pi/extensions/session-search.ts";

const root = mkdtempSync(path.join(tmpdir(), "session-search-test-"));
const projectDir = path.join(root, "--home-chrisjaure-agent-workspace--");
const otherDir = path.join(root, "--home-chrisjaure-notes--");
mkdirSync(projectDir, { recursive: true });
mkdirSync(otherDir, { recursive: true });

const entry = (
	id: string,
	role: string,
	content: unknown,
	ts = "2026-12-01T00:00:00.000Z",
) =>
	JSON.stringify({
		type: "message",
		id,
		parentId: null,
		timestamp: ts,
		message: { role, content, timestamp: 0 },
	});

interface ObservationExtra {
	supersedes?: Array<string>;
}

function makeObservation(relevance: string) {
	return (id: string, content: string, extra: ObservationExtra = {}) => ({
		id,
		content,
		timestamp: "2026-12-01 10:00",
		relevance,
		sourceEntryIds: ["m1"],
		tokenCount: 5,
		...extra,
	});
}

const obs = makeObservation("high");
const idxObs = makeObservation("medium");
const idxRecorded = (id: string, content: string) =>
	JSON.stringify({
		type: "custom",
		customType: "om.observations.recorded",
		id,
		data: { observations: [idxObs("ffff00000001", content)] },
	});
const sobs = makeObservation("high");
const wobs = makeObservation("high");

function life(content: string): string {
	return (
		JSON.stringify({
			type: "custom",
			customType: "om.observations.recorded",
			id: "cl1",
			data: { observations: [sobs("eeee00000001", content)] },
		}) + "\n"
	);
}

function ctxFor(sessionFile: string) {
	return {
		cwd: "/proj",
		sessionManager: { getSessionFile: () => sessionFile },
	};
}

const currentFile = path.join(
	projectDir,
	"2026-12-16T00-00-00-000Z_current.jsonl",
);
const oldFile = path.join(projectDir, "2026-11-01T00-00-00-000Z_old.jsonl");
const otherFile = path.join(otherDir, "2026-11-02T00-00-00-000Z_other.jsonl");

writeFileSync(
	currentFile,
	[
		JSON.stringify({
			type: "session",
			version: 3,
			id: "cur",
			timestamp: "2026-12-16T00:00:00.000Z",
			cwd: "/home/chrisjaure/agent-workspace",
		}),
		entry("cur1", "user", "did we decide the zebra token approach yet?"),
	].join("\n") + "\n",
);
writeFileSync(
	oldFile,
	[
		JSON.stringify({
			type: "session",
			version: 3,
			id: "old",
			timestamp: "2026-11-01T00:00:00.000Z",
			cwd: "/home/chrisjaure/agent-workspace",
		}),
		entry("a1", "user", "What did we decide about the zebra token caching?"),
		entry("a2", "assistant", [
			{ type: "thinking", thinking: "zebra token in thinking must not match" },
			{ type: "text", text: "We chose per-session tokens, see the notes." },
			{
				type: "toolCall",
				id: "t1",
				name: "bash",
				arguments: { command: "echo zebra token" },
			},
		]),
		entry("a3", "toolResult", [
			{ type: "text", text: "zebra token in tool output must not match" },
		]),
		entry("a4", "assistant", [
			{ type: "text", text: "Second zebra token mention for limits." },
		]),
	].join("\n") + "\n",
);
writeFileSync(
	otherFile,
	[
		JSON.stringify({
			type: "session",
			version: 3,
			id: "other",
			timestamp: "2026-11-02T00:00:00.000Z",
			cwd: "/home/chrisjaure/notes",
		}),
		entry("b1", "user", "zebra token in another project"),
	].join("\n") + "\n",
);

after(() => rmSync(root, { recursive: true, force: true }));

const opts = (over: Partial<SearchOptions> = {}): SearchOptions => ({
	sessionsRoot: root,
	projectDir,
	matcher: createMatcher("literal", "zebra token"),
	currentSessionFile: currentFile,
	...over,
});

describe("encodeProjectDirName / resolveSessionDirs", () => {
	test("matches pi's observed directory encoding", () => {
		assert.equal(
			encodeProjectDirName("/home/chrisjaure/agent-workspace"),
			"--home-chrisjaure-agent-workspace--",
		);
	});
	test("derives dirs from the session file, no encoding needed", () => {
		const dirs = resolveSessionDirs({
			sessionFile: currentFile,
			cwd: "/anywhere",
		});
		assert.equal(dirs.projectDir, projectDir);
		assert.equal(dirs.sessionsRoot, root);
	});
	test("relative agent dir env resolves against cwd", () => {
		const dirs = resolveSessionDirs({
			agentDirEnv: "pi",
			cwd: "/home/chrisjaure/agent-workspace",
		});
		assert.equal(
			dirs.sessionsRoot,
			"/home/chrisjaure/agent-workspace/pi/sessions",
		);
		assert.equal(
			dirs.projectDir,
			"/home/chrisjaure/agent-workspace/pi/sessions/--home-chrisjaure-agent-workspace--",
		);
	});
});

describe("createMatcher", () => {
	test("invalid regex throws", () => {
		assert.throws(() => createMatcher("regex", "(unclosed"));
	});
	test("empty query throws", () => {
		assert.throws(() => createMatcher("literal", "  "));
	});
});

describe("searchSessions", () => {
	test("project scope: user hits only, thinking/toolCall/toolResult ignored, current excluded", async () => {
		const out = await searchSessions(opts());
		const ids = new Set(out.hits.map((h) => h.entryId));
		assert.ok(ids.has("a1"), "a1 user hit present");
		assert.ok(ids.has("a4"), "a4 assistant hit present");
		assert.ok(
			!ids.has("a2"),
			"a2 text has no match; thinking/toolCall ignored",
		);
		assert.ok(!ids.has("a3"), "a3 toolResult role ignored");
		assert.ok(!ids.has("cur1"), "cur1 current session excluded by default");
		assert.ok(!ids.has("b1"), "b1 other project excluded");
		assert.ok(
			out.hits[0].snippet.includes("zebra token"),
			"snippet contains match",
		);
		assert.equal(out.hits[0].sessionFile, oldFile);
	});
	test("scope all includes other projects", async () => {
		const out = await searchSessions(opts({ scope: "all" }));
		assert.ok(
			out.hits.map((h) => h.entryId).includes("b1"),
			"b1 present in all scope",
		);
	});
	test("includeCurrent finds the current session", async () => {
		const out = await searchSessions(opts({ includeCurrent: true }));
		assert.ok(out.hits.map((h) => h.entryId).includes("cur1"), "cur1 present");
	});
	test("regex mode works", async () => {
		const out = await searchSessions(
			opts({ matcher: createMatcher("regex", String.raw`zebr.\s+token`) }),
		);
		assert.ok(
			out.hits.map((h) => h.entryId).includes("a1"),
			"a1 matched by regex",
		);
	});
	test("limit is respected and flags truncation", async () => {
		const out = await searchSessions(opts({ limit: 1 }));
		assert.equal(out.hits.length, 1);
		assert.equal(out.truncated, true);
	});
	test("no matches returns empty hits", async () => {
		const out = await searchSessions(
			opts({ matcher: createMatcher("literal", "nonexistent phrase") }),
		);
		assert.equal(out.hits.length, 0);
	});
});

describe("extractStructuredRecords", () => {
	test("recorded observations and reflections", () => {
		const o = extractStructuredRecords({
			type: "custom",
			customType: "om.observations.recorded",
			id: "c1",
			timestamp: "2026-12-01T10:00:00.000Z",
			data: {
				observations: [
					obs("aaaa00000001", "zebra deployed"),
					{ id: "bad" },
					{ content: "no id" },
				],
			},
		});
		assert.equal(o.records.length, 1, "malformed records skipped");
		assert.equal(o.records[0].kind, "observation");
		assert.equal(o.records[0].origin, "recorded");
		assert.deepEqual(o.records[0].linkedIds, ["m1"]);
		const r = extractStructuredRecords({
			type: "custom",
			customType: "om.reflections.recorded",
			id: "c2",
			data: {
				reflections: [
					{
						id: "bbbb00000001",
						content: "durable fact",
						supportingObservationIds: ["aaaa00000001"],
						tokenCount: 3,
					},
				],
			},
		});
		assert.equal(r.records[0].kind, "reflection");
		assert.deepEqual(r.records[0].linkedIds, ["aaaa00000001"]);
	});
	test("dropped markers and legacy observation entries", () => {
		const d = extractStructuredRecords({
			type: "custom",
			customType: "om.observations.dropped",
			id: "c3",
			data: { observationIds: ["aaaa00000002"], coversUpToId: "m9" },
		});
		assert.deepEqual(d.droppedIds, ["aaaa00000002"]);
		const legacy = extractStructuredRecords({
			type: "custom",
			customType: "om.observation",
			id: "c4",
			data: { records: [obs("aaaa00000003", "legacy")] },
		});
		assert.equal(legacy.records.length, 1);
	});
	test("folded details top-level and nested; summary fallback", () => {
		const folded = {
			type: "om.folded",
			version: 1,
			fullFold: false,
			observations: [obs("aaaa00000001", "folded copy")],
			reflections: [],
		};
		const top = extractStructuredRecords({
			type: "compaction",
			id: "k1",
			details: folded,
			summary: "x",
		});
		assert.equal(top.records[0].origin, "folded");
		const nested = extractStructuredRecords({
			type: "compaction",
			id: "k2",
			details: { "om.folded": folded },
			summary: "x",
		});
		assert.equal(nested.records.length, 1);
		const plain = extractStructuredRecords({
			type: "compaction",
			id: "k3",
			summary: "legacy summary text",
			details: { readFiles: [] },
		});
		assert.equal(plain.records[0].kind, "compaction_summary");
		assert.equal(plain.records[0].content, "legacy summary text");
	});
	test("ordinary message entries yield nothing", () => {
		assert.deepEqual(
			extractStructuredRecords({
				type: "message",
				id: "m1",
				message: { role: "user", content: "hi" },
			}),
			{
				records: [],
				droppedIds: [],
			},
		);
	});
});

describe("SessionIndexStore", () => {
	const idxRoot = mkdtempSync(path.join(tmpdir(), "session-index-test-"));
	const idxProject = path.join(idxRoot, "--proj--");
	mkdirSync(idxProject, { recursive: true });
	const fileA = path.join(idxProject, "2026-12-01T00-00-00-000Z_a.jsonl");
	const fileB = path.join(idxProject, "2026-12-02T00-00-00-000Z_b.jsonl");
	writeFileSync(
		fileA,
		[
			JSON.stringify({
				type: "session",
				version: 3,
				id: "sess-a",
				timestamp: "2026-12-01T00:00:00.000Z",
				cwd: "/proj",
			}),
			JSON.stringify({
				type: "custom",
				customType: "om.observations.recorded",
				id: "c1",
				timestamp: "2026-12-01T01:00:00.000Z",
				data: {
					observations: [
						idxObs("aaaa00000001", "zebra token deployed"),
						idxObs("aaaa00000002", "plain thing"),
					],
				},
			}),
			JSON.stringify({
				type: "custom",
				customType: "om.reflections.recorded",
				id: "c2",
				data: {
					reflections: [
						{
							id: "bbbb00000001",
							content: "durable zebra fact",
							supportingObservationIds: ["aaaa00000001"],
							tokenCount: 3,
						},
					],
				},
			}),
			JSON.stringify({
				type: "custom",
				customType: "om.observations.dropped",
				id: "c3",
				data: { observationIds: ["aaaa00000002"], coversUpToId: "m9" },
			}),
			"{ malformed line",
			JSON.stringify({
				type: "compaction",
				id: "k1",
				details: {
					type: "om.folded",
					version: 1,
					fullFold: false,
					observations: [
						idxObs("aaaa00000001", "zebra token deployed"),
						idxObs("aaaa00000003", "newest zebra state", {
							supersedes: ["aaaa00000001"],
						}),
					],
					reflections: [
						{
							id: "bbbb00000001",
							content: "durable zebra fact",
							supportingObservationIds: ["aaaa00000001"],
							tokenCount: 3,
						},
					],
				},
			}),
			JSON.stringify({
				type: "compaction",
				id: "k2",
				summary: "legacy summary zebra",
				details: { readFiles: [] },
			}),
		].join("\n") + "\n",
	);
	writeFileSync(
		fileB,
		[
			JSON.stringify({
				type: "custom",
				customType: "om.observations.recorded",
				id: "c9",
				data: { observations: [idxObs("aaaa00000001", "other session zebra")] },
			}),
		].join("\n") + "\n",
	);
	const store = SessionIndexStore.open(path.join(idxRoot, "index.sqlite"));
	const one = (sql: string, ...args: Array<string>) =>
		store.db.prepare(sql).get(...args) ?? {};

	after(() => {
		store.close();
		rmSync(idxRoot, { recursive: true, force: true });
	});

	test("indexes canonical records, dedups folded copies, applies drop/supersede", () => {
		const fresh = store.ensureFresh(idxRoot);
		assert.equal(fresh.indexedFiles, 2);
		assert.equal(
			fresh.records,
			6,
			"A: 3 obs + 1 refl + 1 summary; B: same-id obs separate",
		);
		assert.equal(
			Number(
				one("SELECT COUNT(*) c FROM records WHERE memory_id = 'aaaa00000001'")
					.c,
			),
			2,
		);
		assert.equal(
			Number(
				one(
					"SELECT COUNT(*) c FROM occurrences o JOIN records r ON r.record_key = o.record_key WHERE r.memory_id = 'aaaa00000001' AND r.session_file = ? AND o.origin = 'recorded'",
					fileA,
				).c,
			),
			1,
		);
		assert.equal(
			Number(
				one(
					"SELECT COUNT(*) c FROM occurrences o JOIN records r ON r.record_key = o.record_key WHERE r.memory_id = 'aaaa00000001' AND r.session_file = ?",
					fileA,
				).c,
			),
			2,
			"recorded + folded occurrences",
		);
		assert.equal(
			one("SELECT status s FROM records WHERE memory_id = 'aaaa00000002'").s,
			"dropped",
		);
		assert.equal(
			Number(
				one(
					"SELECT superseded s FROM records WHERE memory_id = 'aaaa00000001' AND session_file = ?",
					fileA,
				).s,
			),
			1,
		);
		const fts = store.db
			.prepare("SELECT COUNT(*) c FROM records_fts WHERE records_fts MATCH ?")
			.get('"zebra token"');
		assert.equal(
			Number(fts?.c ?? 0),
			1,
			"only canonical obs in A matches the phrase",
		);
	});

	test("unchanged files are skipped; changed file re-indexed; deleted pruned", () => {
		const again = store.ensureFresh(idxRoot);
		assert.equal(again.indexedFiles, 0);
		assert.equal(again.skippedFiles, 2);
		appendFileSync(
			fileA,
			JSON.stringify({
				type: "custom",
				customType: "om.observations.recorded",
				id: "c8",
				data: { observations: [idxObs("aaaa00000009", "late addition")] },
			}) + "\n",
		);
		const afterChange = store.ensureFresh(idxRoot);
		assert.equal(afterChange.indexedFiles, 1);
		assert.equal(afterChange.records, 7);
		rmSync(fileB);
		const afterDelete = store.ensureFresh(idxRoot);
		assert.equal(afterDelete.prunedFiles, 1);
		assert.equal(afterDelete.records, 6);
		assert.equal(
			Number(
				one("SELECT COUNT(*) c FROM records WHERE memory_id = 'aaaa00000001'")
					.c,
			),
			1,
		);
	});

	test("excludePath skips the live file until a later call includes it", () => {
		const before = Number(one("SELECT COUNT(*) c FROM records").c);
		appendFileSync(
			fileA,
			JSON.stringify({
				type: "custom",
				customType: "om.observations.recorded",
				id: "c7",
				data: { observations: [idxObs("aaaa00000007", "excluded while live")] },
			}) + "\n",
		);
		const skipped = store.ensureFresh(idxRoot, { excludePath: fileA });
		assert.equal(skipped.indexedFiles, 0);
		assert.equal(Number(one("SELECT COUNT(*) c FROM records").c), before);
		const included = store.ensureFresh(idxRoot);
		assert.equal(included.indexedFiles, 1);
		assert.equal(
			Number(
				one("SELECT COUNT(*) c FROM records WHERE memory_id = 'aaaa00000007'")
					.c,
			),
			1,
		);
	});

	test("recorded copy beats conflicting folded copy; drop before target still applies", () => {
		const fileC = path.join(idxProject, "2026-12-03T00-00-00-000Z_c.jsonl");
		writeFileSync(
			fileC,
			[
				JSON.stringify({
					type: "custom",
					customType: "om.observations.dropped",
					id: "d0",
					data: { observationIds: ["eeee00000001"], coversUpToId: "m1" },
				}),
				JSON.stringify({
					type: "compaction",
					id: "k1",
					details: {
						type: "om.folded",
						version: 1,
						fullFold: false,
						observations: [idxObs("dddd00000001", "stale folded wordingzzold")],
						reflections: [],
					},
				}),
				JSON.stringify({
					type: "custom",
					customType: "om.observations.recorded",
					id: "c1",
					data: {
						observations: [
							idxObs("dddd00000001", "fresh recorded wordingzznew"),
							idxObs("eeee00000001", "dropped despite order"),
						],
					},
				}),
			].join("\n") + "\n",
		);
		const fresh = store.ensureFresh(idxRoot);
		assert.equal(fresh.indexedFiles, 1);
		assert.equal(
			one("SELECT content FROM records WHERE memory_id = 'dddd00000001'")
				.content,
			"fresh recorded wordingzznew",
		);
		assert.equal(
			one("SELECT status s FROM records WHERE memory_id = 'eeee00000001'").s,
			"dropped",
		);
		const count = (term: string) =>
			Number(
				store.db
					.prepare(
						"SELECT COUNT(*) c FROM records_fts WHERE records_fts MATCH ?",
					)
					.get(term)?.c ?? 0,
			);
		assert.equal(count("wordingzzold"), 0, "stale folded text never indexed");
		assert.equal(count("wordingzznew"), 1);
	});

	test("conflicting recorded copies resolve the same way in either JSONL order", () => {
		const fileD = path.join(idxProject, "2026-12-04T00-00-00-000Z_d.jsonl");
		const fileE = path.join(idxProject, "2026-12-05T00-00-00-000Z_e.jsonl");
		writeFileSync(
			fileD,
			[
				idxRecorded("c3", "beta recorded copyzztwo"),
				idxRecorded("c2", "alpha recorded copyzzone"),
			].join("\n") + "\n",
		);
		writeFileSync(
			fileE,
			[
				idxRecorded("c2", "alpha recorded copyzzone"),
				idxRecorded("c3", "beta recorded copyzztwo"),
			].join("\n") + "\n",
		);
		const fresh = store.ensureFresh(idxRoot);
		assert.equal(fresh.indexedFiles, 2);
		for (const file of [fileD, fileE]) {
			assert.equal(
				one(
					`SELECT content FROM records WHERE memory_id = 'ffff00000001' AND session_file = '${file}'`,
				).content,
				"alpha recorded copyzzone",
				`${path.basename(file)}: smallest entryId wins regardless of order`,
			);
		}
	});
});

describe("searchStructured (Checkpoint 2)", () => {
	const sRoot = mkdtempSync(path.join(tmpdir(), "session-search-structured-"));
	const sProj = path.join(sRoot, "--proj--");
	const sOther = path.join(sRoot, "--other--");
	mkdirSync(sProj, { recursive: true });
	mkdirSync(sOther, { recursive: true });
	const sFileP = path.join(sProj, "2026-12-01T00-00-00-000Z_p.jsonl");
	const sFileC = path.join(sProj, "2026-12-03T00-00-00-000Z_cur.jsonl");
	const sFileO = path.join(sOther, "2026-12-02T00-00-00-000Z_o.jsonl");
	writeFileSync(
		sFileP,
		[
			JSON.stringify({
				type: "custom",
				customType: "om.observations.recorded",
				id: "c1",
				data: {
					observations: [
						sobs("aaaa00000001", "zebra token deployed in production"),
						sobs("aaaa00000002", "zebra token recordlater dropped"),
					],
				},
			}),
			JSON.stringify({
				type: "custom",
				customType: "om.reflections.recorded",
				id: "c2",
				data: {
					reflections: [
						{
							id: "bbbb00000001",
							content: "zebra token durable decision",
							supportingObservationIds: ["aaaa00000001"],
							tokenCount: 3,
						},
					],
				},
			}),
			JSON.stringify({
				type: "custom",
				customType: "om.observations.dropped",
				id: "c3",
				data: { observationIds: ["aaaa00000002"], coversUpToId: "m9" },
			}),
			JSON.stringify({
				type: "compaction",
				id: "k1",
				details: {
					type: "om.folded",
					version: 1,
					fullFold: false,
					observations: [
						sobs("aaaa00000001", "zebra token deployed in production"),
						sobs("aaaa00000003", "zebra token superseded successor", {
							supersedes: ["aaaa00000001"],
						}),
					],
					reflections: [
						{
							id: "bbbb00000001",
							content: "zebra token durable decision",
							supportingObservationIds: ["aaaa00000001"],
							tokenCount: 3,
						},
					],
				},
			}),
			JSON.stringify({
				type: "compaction",
				id: "k2",
				summary: "zebra token legacy summary",
				details: { readFiles: [] },
			}),
		].join("\n") + "\n",
	);
	writeFileSync(
		sFileC,
		JSON.stringify({
			type: "custom",
			customType: "om.observations.recorded",
			id: "c9",
			data: {
				observations: [sobs("cccc00000001", "zebra token current session")],
			},
		}) + "\n",
	);
	writeFileSync(
		sFileO,
		JSON.stringify({
			type: "custom",
			customType: "om.observations.recorded",
			id: "c8",
			data: {
				observations: [sobs("dddd00000001", "zebra token other project")],
			},
		}) + "\n",
	);
	const sStore = SessionIndexStore.open(path.join(sRoot, "index.sqlite"));
	sStore.ensureFresh(sRoot);
	type StructuredOpts = Parameters<SessionIndexStore["searchStructured"]>[0];
	const search = (over: Partial<StructuredOpts> = {}) =>
		sStore.searchStructured({
			query: "zebra token",
			projectDir: sProj,
			currentSessionFile: sFileC,
			...over,
		});
	after(() => {
		sStore.close();
		rmSync(sRoot, { recursive: true, force: true });
	});

	test("keywords: canonical once despite folded copies, dropped excluded, superseded flagged", () => {
		const out = search();
		const ids = out.hits.map((h) => h.memoryId);
		assert.equal(
			ids.filter((id) => id === "aaaa00000001").length,
			1,
			"folded copy does not duplicate the hit",
		);
		assert.ok(ids.includes("bbbb00000001"), "reflection hit");
		assert.ok(ids.includes("aaaa00000003"), "superseding observation hit");
		assert.ok(
			!ids.includes("aaaa00000002"),
			"dropped observation excluded though present in FTS",
		);
		assert.ok(
			out.hits.some((h) => h.kind === "compaction_summary"),
			"summary record hit",
		);
		assert.equal(
			out.hits.find((h) => h.memoryId === "aaaa00000001")?.superseded,
			true,
		);
		assert.equal(
			out.hits.find((h) => h.memoryId === "aaaa00000001")?.entryId,
			"c1",
			"preferred provenance is the recorded entry",
		);
		assert.ok(
			out.hits[0].snippet.includes("zebra"),
			"snippet contains a matched term",
		);
		assert.ok(out.sessionsWithRecords >= 1);
		assert.equal(
			out.relaxed,
			false,
			"strict AND hits are never labeled relaxed",
		);
	});
	test("phrase intent: quoted order matters", () => {
		assert.ok(search({ query: '"zebra token"' }).hits.length > 0);
		assert.equal(
			search({ query: '"token zebra"' }).hits.length,
			0,
			"zero hits is a result, not a fallback trigger",
		);
		assert.equal(
			search({ query: '"token zebra"' }).relaxed,
			false,
			"phrase mode never relaxes",
		);
		assert.equal(search({ query: '"zebra token"' }).mode, "phrase");
	});
	test("FTS-hostile input cannot throw", () => {
		for (const q of [
			'zebra "',
			"AND OR NEAR zebra",
			'"""',
			"zebra* (token)",
			"***",
			"' ; DROP TABLE records; --",
		]) {
			const out = search({ query: q });
			assert.ok(Array.isArray(out.hits), `no throw for ${JSON.stringify(q)}`);
		}
		assert.equal(
			search({ query: "recordlater" }).hits.length,
			0,
			"dropped record content unreachable",
		);
	});
	test("scope and current-session rules", () => {
		assert.ok(
			!search().hits.some((h) => h.memoryId === "dddd00000001"),
			"other project excluded in project scope",
		);
		assert.ok(
			search({ scope: "all" }).hits.some((h) => h.memoryId === "dddd00000001"),
			"scope all includes other project",
		);
		assert.ok(
			!search().hits.some((h) => h.memoryId === "cccc00000001"),
			"current excluded by default",
		);
		assert.ok(
			search({ includeCurrent: true }).hits.some(
				(h) => h.memoryId === "cccc00000001",
			),
			"includeCurrent finds it",
		);
		assert.equal(search({ limit: 1 }).hits.length, 1);
	});
	test("keywords: strict AND first, labeled any-word relaxation only on zero strict hits", () => {
		const base = new Set(search().hits.map((h) => h.memoryId));
		const reordered = search({ query: "token zebra" });
		assert.deepEqual(
			new Set(reordered.hits.map((h) => h.memoryId)),
			base,
			"strict keyword order does not matter",
		);
		assert.equal(reordered.relaxed, false);
		// Strict AND misses (no record has the absent term), so the relaxed
		// any-word pass runs and must say so; its hits are the zebra records.
		const relaxedMiss = search({ query: "zebra nonexistenttermzz" });
		assert.equal(
			relaxedMiss.relaxed,
			true,
			"zero strict hits triggers the labeled relaxation",
		);
		assert.ok(
			relaxedMiss.hits.length > 0,
			"relaxed pass returns partial matches",
		);
		assert.ok(
			relaxedMiss.hits.every((h) => base.has(h.memoryId)),
			"relaxed hits stay within the same scope/drop/current rules",
		);
		assert.ok(
			relaxedMiss.hits.every((h) => h.content.toLowerCase().includes("zebra")),
			"relaxed hits match at least one remaining term",
		);
		// "OR" in user input is a word token, never FTS syntax: it cannot
		// resurrect dropped, current-session, or other-project records.
		const orToken = search({ query: "zebra OR token" });
		assert.equal(
			orToken.relaxed,
			true,
			"strict pass with literal OR token misses, then relaxes",
		);
		assert.ok(
			orToken.hits.every((h) => base.has(h.memoryId)),
			"OR token broadens nothing beyond the relaxed any-word rules",
		);
		assert.equal(search({ query: "*" }).hits.length, 0);
		assert.equal(search({ query: "*" }).relaxed, false);
		const singleMiss = search({ query: "nonexistenttermzz" });
		assert.equal(singleMiss.hits.length, 0);
		assert.equal(
			singleMiss.relaxed,
			false,
			"single-token queries have nothing to relax",
		);
	});
	test("sibling project dir does not overmatch the scope prefix", () => {
		const sibling = path.join(sRoot, "--proj-other--");
		mkdirSync(sibling, { recursive: true });
		writeFileSync(
			path.join(sibling, "2026-12-05T00-00-00-000Z_s.jsonl"),
			JSON.stringify({
				type: "custom",
				customType: "om.observations.recorded",
				id: "cs1",
				data: {
					observations: [sobs("999900000001", "zebra token sibling project")],
				},
			}) + "\n",
		);
		sStore.ensureFresh(sRoot);
		assert.ok(
			!search().hits.some((h) => h.memoryId === "999900000001"),
			"--proj-other-- excluded from --proj-- scope",
		);
		assert.ok(
			search({ scope: "all" }).hits.some((h) => h.memoryId === "999900000001"),
		);
	});
	test("lifecycle: reindex replaces FTS text; prune removes it", () => {
		const lifeFile = path.join(sProj, "2026-12-04T00-00-00-000Z_life.jsonl");
		writeFileSync(lifeFile, life("lifecycleoldtoken alpha"));
		sStore.ensureFresh(sRoot);
		assert.equal(search({ query: "lifecycleoldtoken" }).hits.length, 1);
		// Different size on purpose: freshness keys on (size, mtime), and a
		// same-size rewrite can land in the same mtime tick and be skipped.
		writeFileSync(lifeFile, life("lifecyclenewtoken beta"));
		sStore.ensureFresh(sRoot);
		assert.equal(
			search({ query: "lifecycleoldtoken" }).hits.length,
			0,
			"old text gone after reindex",
		);
		assert.equal(
			search({ query: "lifecyclenewtoken" }).hits.length,
			1,
			"new text indexed",
		);
		rmSync(lifeFile);
		sStore.ensureFresh(sRoot);
		assert.equal(
			search({ query: "lifecyclenewtoken" }).hits.length,
			0,
			"pruned file leaves no FTS rows",
		);
	});
	test("mid-transaction failure rolls back records and freshness", () => {
		const rRoot = mkdtempSync(path.join(tmpdir(), "session-search-rollback-"));
		const rProj = path.join(rRoot, "--p--");
		mkdirSync(rProj, { recursive: true });
		const rFile = path.join(rProj, "2026-12-01T00-00-00-000Z_r.jsonl");
		const rStore = SessionIndexStore.open(path.join(rRoot, "index.sqlite"));
		try {
			writeFileSync(
				rFile,
				JSON.stringify({
					type: "custom",
					customType: "om.observations.recorded",
					id: "cr1",
					data: { observations: [sobs("ffff00000001", "rollback original")] },
				}) + "\n",
			);
			rStore.ensureFresh(rRoot);
			const before = Number(
				rStore.db.prepare("SELECT COUNT(*) c FROM records").get()?.c ?? 0,
			);
			rStore.db.exec("DROP TABLE records_fts");
			appendFileSync(
				rFile,
				JSON.stringify({
					type: "custom",
					customType: "om.observations.recorded",
					id: "cr2",
					data: { observations: [sobs("ffff00000002", "rollback newcomer")] },
				}) + "\n",
			);
			assert.throws(() => rStore.ensureFresh(rRoot));
			const afterCount = Number(
				rStore.db.prepare("SELECT COUNT(*) c FROM records").get()?.c ?? 0,
			);
			assert.equal(afterCount, before, "failed reindex left records unchanged");
			assert.equal(
				Number(
					rStore.db
						.prepare(
							"SELECT COUNT(*) c FROM records WHERE memory_id = 'ffff00000001'",
						)
						.get()?.c ?? 0,
				),
				1,
				"original record survived rollback",
			);
		} finally {
			rStore.close();
			rmSync(rRoot, { recursive: true, force: true });
		}
	});
});

describe("SessionIndexStore.open failure modes", () => {
	test("corrupt database is rebuilt; unrelated failure throws without deleting", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "session-index-open-"));
		try {
			const dbPath = path.join(dir, "index.sqlite");
			writeFileSync(dbPath, "this is not a sqlite database\0\0\0");
			const store = SessionIndexStore.open(dbPath);
			store.ensureFresh(dir);
			store.close();
			// A directory where the DB file should be: opening fails for an
			// unrelated reason; open() must rethrow, not delete/retry blindly.
			const dirAsDb = path.join(dir, "a-directory");
			mkdirSync(dirAsDb);
			assert.throws(() => SessionIndexStore.open(dirAsDb));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("session_search tool wiring (Checkpoint 3)", () => {
	type AnyTool = {
		execute: (
			id: string,
			params: { query?: string; scope?: string; limit?: number },
			signal: undefined,
			onUpdate: undefined,
			ctx: { cwd: string; sessionManager: { getSessionFile: () => string } },
		) => Promise<{
			content: Array<{ text: string }>;
			details: { source?: string; relaxed?: boolean; fallbackReason?: string };
			isError?: boolean;
		}>;
	};
	let tool: AnyTool;
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fake pi implements only the used surface
	sessionSearchExtension({
		registerTool: (t: AnyTool) => {
			tool = t;
		},
	} as never);
	const wRoot = mkdtempSync(path.join(tmpdir(), "session-search-wiring-"));
	const wProj = path.join(wRoot, "--proj--");
	mkdirSync(wProj, { recursive: true });
	const wCurrent = path.join(wProj, "2026-12-03T00-00-00-000Z_cur.jsonl");
	const wOld = path.join(wProj, "2026-12-01T00-00-00-000Z_old.jsonl");
	writeFileSync(
		wCurrent,
		JSON.stringify({
			type: "custom",
			customType: "om.observations.recorded",
			id: "cw0",
			data: {
				observations: [wobs("abcd00000009", "zebra token in current session")],
			},
		}) + "\n",
	);
	writeFileSync(
		wOld,
		JSON.stringify({
			type: "custom",
			customType: "om.observations.recorded",
			id: "cw1",
			data: { observations: [wobs("abcd00000001", "zebra token deployed")] },
		}) + "\n",
	);
	after(() => rmSync(wRoot, { recursive: true, force: true }));
	const run = (
		params: { query?: string; scope?: string; limit?: number },
		ctx: { cwd: string; sessionManager: { getSessionFile: () => string } },
	) => tool.execute("t1", params, undefined, undefined, ctx);

	test("structured search through the tool: defaults inferred, current excluded", async () => {
		const res = await run({ query: "zebra token" }, ctxFor(wCurrent));
		assert.equal(res.isError, undefined);
		assert.equal(res.details.source, "structured");
		assert.ok(
			res.content[0].text.includes("abcd00000001"),
			"hit memory id in text",
		);
		assert.ok(res.content[0].text.includes(wOld), "hit session file in text");
		assert.ok(
			!res.content[0].text.includes("abcd00000009"),
			"current session excluded by default",
		);
	});
	test("relaxed keyword retry is labeled in header text and details", async () => {
		const strict = await run({ query: "zebra token" }, ctxFor(wCurrent));
		assert.equal(strict.details.source, "structured");
		assert.equal(strict.details.relaxed, false);
		assert.ok(
			!strict.content[0].text.includes("(relaxed"),
			"strict results carry no relaxed label",
		);
		const relaxed = await run(
			{ query: "zebra absenttermzz" },
			ctxFor(wCurrent),
		);
		assert.equal(relaxed.details.source, "structured");
		assert.equal(relaxed.details.relaxed, true);
		assert.ok(
			relaxed.content[0].text.includes("(relaxed:"),
			"header labels the any-word retry",
		);
		assert.ok(
			relaxed.content[0].text.includes("abcd00000001"),
			"relaxed hit is the zebra record",
		);
		assert.ok(
			!relaxed.content[0].text.includes("abcd00000009"),
			"relaxation still excludes the current session",
		);
	});
	test("quoted phrase and zero structured hits stay structured (no raw fallback)", async () => {
		const phrase = await run(
			{ query: '"zebra token"', scope: "all", limit: 1 },
			ctxFor(wCurrent),
		);
		assert.equal(phrase.content[0].text.includes("match"), true);
		const zero = await run({ query: "nonexistenttermzz" }, ctxFor(wCurrent));
		assert.equal(zero.details.source, "structured");
		assert.ok(zero.content[0].text.includes("No matches in distilled memory"));
		assert.equal(zero.isError, undefined);
	});
	test("empty query and missing sessions root are non-error hints", async () => {
		const empty = await run({ query: "   " }, ctxFor(wCurrent));
		assert.equal(empty.isError, undefined);
		assert.ok(empty.content[0].text.includes("Provide a search query"));
		const missing = await run(
			{ query: "zebra" },
			ctxFor("/no/such/root/--x--/cur.jsonl"),
		);
		assert.equal(missing.isError, undefined);
		assert.ok(missing.content[0].text.includes("No sessions directory"));
	});
	test("index unavailable falls back to labeled raw search without error", async () => {
		mkdirSync(path.join(root, "session-search.sqlite"), { recursive: true });
		const res = await run({ query: "zebra token" }, ctxFor(currentFile));
		assert.equal(res.isError, undefined);
		assert.equal(res.details.source, "raw-fallback");
		assert.equal(
			typeof res.details.fallbackReason,
			"string",
			"fallback cause preserved in details for diagnosability",
		);
		assert.ok((res.details.fallbackReason ?? "").length > 0);
		assert.ok(res.content[0].text.includes("Structured index unavailable"));
		assert.ok(
			res.content[0].text.includes("a1"),
			"raw hit from existing fixtures",
		);
	});
});
