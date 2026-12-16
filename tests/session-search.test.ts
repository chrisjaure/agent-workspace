// Run with: bun test tests/session-search.test.ts
// (or: bun run tests/session-search.test.ts via the test() shim below)
import { afterAll, describe, expect, mock, test } from "bun:test";

// pi provides the real "typebox" module at extension load time; outside pi
// it does not resolve, so stub just enough schema builders for the import.
mock.module("typebox", () => ({
	Type: {
		Object: (o: unknown) => o,
		String: () => ({}),
		Number: () => ({}),
		Boolean: () => ({}),
		Literal: (v: unknown) => v,
		Union: (arr: unknown) => arr,
		Optional: (x: unknown) => x,
	},
}));
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const { createMatcher, encodeProjectDirName, resolveSessionDirs, searchSessions } =
	await import("../pi/extensions/session-search.ts");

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

afterAll(() => rmSync(root, { recursive: true, force: true }));

const opts = (over: Record<string, unknown> = {}) => ({
	sessionsRoot: root,
	projectDir,
	matcher: createMatcher("literal", "zebra token"),
	currentSessionFile: currentFile,
	...over,
});

describe("encodeProjectDirName / resolveSessionDirs", () => {
	test("matches pi's observed directory encoding", () => {
		expect(encodeProjectDirName("/home/chrisjaure/agent-workspace")).toBe(
			"--home-chrisjaure-agent-workspace--",
		);
	});
	test("derives dirs from the session file, no encoding needed", () => {
		const dirs = resolveSessionDirs({ sessionFile: currentFile, cwd: "/anywhere" });
		expect(dirs.projectDir).toBe(projectDir);
		expect(dirs.sessionsRoot).toBe(root);
	});
	test("relative agent dir env resolves against cwd", () => {
		const dirs = resolveSessionDirs({ agentDirEnv: "pi", cwd: "/home/chrisjaure/agent-workspace" });
		expect(dirs.sessionsRoot).toBe("/home/chrisjaure/agent-workspace/pi/sessions");
		expect(dirs.projectDir).toBe(
			"/home/chrisjaure/agent-workspace/pi/sessions/--home-chrisjaure-agent-workspace--",
		);
	});
});

describe("createMatcher", () => {
	test("invalid regex throws", () => {
		expect(() => createMatcher("regex", "(unclosed")).toThrow();
	});
	test("empty query throws", () => {
		expect(() => createMatcher("literal", "  ")).toThrow();
	});
});

describe("searchSessions", () => {
	test("project scope: user hits only, thinking/toolCall/toolResult ignored, current excluded", async () => {
		const out = await searchSessions(opts());
		const ids = out.hits.map((h) => h.entryId);
		expect(ids).toContain("a1");
		expect(ids).toContain("a4");
		expect(ids).not.toContain("a2"); // text has no match; thinking/toolCall ignored
		expect(ids).not.toContain("a3"); // toolResult role ignored
		expect(ids).not.toContain("cur1"); // current session excluded by default
		expect(ids).not.toContain("b1"); // other project excluded
		expect(out.hits[0].snippet).toContain("zebra token");
		expect(out.hits[0].sessionFile).toBe(oldFile);
	});
	test("scope all includes other projects", async () => {
		const out = await searchSessions(opts({ scope: "all" }));
		expect(out.hits.map((h) => h.entryId)).toContain("b1");
	});
	test("includeCurrent finds the current session", async () => {
		const out = await searchSessions(opts({ includeCurrent: true }));
		expect(out.hits.map((h) => h.entryId)).toContain("cur1");
	});
	test("regex mode works", async () => {
		const out = await searchSessions(
			opts({ matcher: createMatcher("regex", "zebr.\\s+token") }),
		);
		expect(out.hits.map((h) => h.entryId)).toContain("a1");
	});
	test("limit is respected and flags truncation", async () => {
		const out = await searchSessions(opts({ limit: 1 }));
		expect(out.hits).toHaveLength(1);
		expect(out.truncated).toBe(true);
	});
	test("no matches returns empty hits", async () => {
		const out = await searchSessions(opts({ matcher: createMatcher("literal", "nonexistent phrase") }));
		expect(out.hits).toHaveLength(0);
	});
});
