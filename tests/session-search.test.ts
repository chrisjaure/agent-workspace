// Run with: node --test tests/session-search.test.ts
// Prerequisite: dependencies installed in pi/ (`npm --prefix pi install`),
// so the extension's "typebox" import resolves outside pi's runtime mapping.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	createMatcher,
	encodeProjectDirName,
	resolveSessionDirs,
	searchSessions,
} from "../pi/extensions/session-search/core.ts";

const root = mkdtempSync(path.join(tmpdir(), "session-search-test-"));
const projectDir = path.join(root, "--home-chrisjaure-agent-workspace--");
const otherDir = path.join(root, "--home-chrisjaure-notes--");
mkdirSync(projectDir, { recursive: true });
mkdirSync(otherDir, { recursive: true });

const entry = (id: string, role: string, content: unknown, ts = "2026-12-01T00:00:00.000Z") =>
	JSON.stringify({
		type: "message",
		id,
		parentId: null,
		timestamp: ts,
		message: { role, content, timestamp: 0 },
	});

const currentFile = path.join(projectDir, "2026-12-16T00-00-00-000Z_current.jsonl");
const oldFile = path.join(projectDir, "2026-11-01T00-00-00-000Z_old.jsonl");
const otherFile = path.join(otherDir, "2026-11-02T00-00-00-000Z_other.jsonl");

writeFileSync(
	currentFile,
	[
		JSON.stringify({ type: "session", version: 3, id: "cur", timestamp: "2026-12-16T00:00:00.000Z", cwd: "/home/chrisjaure/agent-workspace" }),
		entry("cur1", "user", "did we decide the zebra token approach yet?"),
	].join("\n") + "\n",
);
writeFileSync(
	oldFile,
	[
		JSON.stringify({ type: "session", version: 3, id: "old", timestamp: "2026-11-01T00:00:00.000Z", cwd: "/home/chrisjaure/agent-workspace" }),
		entry("a1", "user", "What did we decide about the zebra token caching?"),
		entry("a2", "assistant", [
			{ type: "thinking", thinking: "zebra token in thinking must not match" },
			{ type: "text", text: "We chose per-session tokens, see the notes." },
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo zebra token" } },
		]),
		entry("a3", "toolResult", [{ type: "text", text: "zebra token in tool output must not match" }]),
		entry("a4", "assistant", [{ type: "text", text: "Second zebra token mention for limits." }]),
	].join("\n") + "\n",
);
writeFileSync(
	otherFile,
	[
		JSON.stringify({ type: "session", version: 3, id: "other", timestamp: "2026-11-02T00:00:00.000Z", cwd: "/home/chrisjaure/notes" }),
		entry("b1", "user", "zebra token in another project"),
	].join("\n") + "\n",
);

after(() => rmSync(root, { recursive: true, force: true }));

const opts = (over: Record<string, unknown> = {}) => ({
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
		const dirs = resolveSessionDirs({ sessionFile: currentFile, cwd: "/anywhere" });
		assert.equal(dirs.projectDir, projectDir);
		assert.equal(dirs.sessionsRoot, root);
	});
	test("relative agent dir env resolves against cwd", () => {
		const dirs = resolveSessionDirs({ agentDirEnv: "pi", cwd: "/home/chrisjaure/agent-workspace" });
		assert.equal(dirs.sessionsRoot, "/home/chrisjaure/agent-workspace/pi/sessions");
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
		const ids = out.hits.map((h) => h.entryId);
		assert.ok(ids.includes("a1"), "a1 user hit present");
		assert.ok(ids.includes("a4"), "a4 assistant hit present");
		assert.ok(!ids.includes("a2"), "a2 text has no match; thinking/toolCall ignored");
		assert.ok(!ids.includes("a3"), "a3 toolResult role ignored");
		assert.ok(!ids.includes("cur1"), "cur1 current session excluded by default");
		assert.ok(!ids.includes("b1"), "b1 other project excluded");
		assert.ok(out.hits[0].snippet.includes("zebra token"), "snippet contains match");
		assert.equal(out.hits[0].sessionFile, oldFile);
	});
	test("scope all includes other projects", async () => {
		const out = await searchSessions(opts({ scope: "all" }));
		assert.ok(out.hits.map((h) => h.entryId).includes("b1"), "b1 present in all scope");
	});
	test("includeCurrent finds the current session", async () => {
		const out = await searchSessions(opts({ includeCurrent: true }));
		assert.ok(out.hits.map((h) => h.entryId).includes("cur1"), "cur1 present");
	});
	test("regex mode works", async () => {
		const out = await searchSessions(
			opts({ matcher: createMatcher("regex", "zebr.\\s+token") }),
		);
		assert.ok(out.hits.map((h) => h.entryId).includes("a1"), "a1 matched by regex");
	});
	test("limit is respected and flags truncation", async () => {
		const out = await searchSessions(opts({ limit: 1 }));
		assert.equal(out.hits.length, 1);
		assert.equal(out.truncated, true);
	});
	test("no matches returns empty hits", async () => {
		const out = await searchSessions(opts({ matcher: createMatcher("literal", "nonexistent phrase") }));
		assert.equal(out.hits.length, 0);
	});
});
