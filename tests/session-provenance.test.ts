// Project-local session-provenance extension (.pi/extensions/):
// on session_start it injects core.hooksPath=<repo>/.githooks via
// GIT_CONFIG_* env when the session repo has .githooks/prepare-commit-msg.
//
// Run: sh tests/extension-check.sh, or node --test tests/session-provenance.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import sessionProvenanceExtension from "../.pi/extensions/session-provenance.ts";

type Handler = (_event: unknown, ctx: { cwd: string }) => Promise<void>;

const savedEnv = { ...process.env };
after(() => {
	for (const key of Object.keys(process.env)) {
		if (!(key in savedEnv)) {
			delete process.env[key];
		}
	}
	Object.assign(process.env, savedEnv);
});

function captureHandler(): Handler {
	let handler: Handler | undefined;
	const fakePi = {
		on: (_event: string, fn: Handler) => {
			handler = fn;
		},
	};
	sessionProvenanceExtension(
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fake pi implements only the used surface
		fakePi as Parameters<typeof sessionProvenanceExtension>[0],
	);
	assert.ok(handler, "extension registered no session_start handler");
	return handler;
}

function gitRepo(withHooks: boolean): string {
	const dir = mkdtempSync(path.join(tmpdir(), "session-provenance-"));
	execFileSync("git", ["init", "-q", dir]);
	if (withHooks) {
		mkdirSync(path.join(dir, ".githooks"));
		writeFileSync(
			path.join(dir, ".githooks", "prepare-commit-msg"),
			"#!/bin/sh\n",
		);
	}
	return dir;
}

function clearGitConfigEnv() {
	for (const key of Object.keys(process.env)) {
		if (key.startsWith("GIT_CONFIG_")) {
			delete process.env[key];
		}
	}
}

describe("session-provenance extension", () => {
	test("injects core.hooksPath for a repo with .githooks/", async () => {
		const repo = gitRepo(true);
		try {
			clearGitConfigEnv();
			await captureHandler()(null, { cwd: repo });
			assert.equal(process.env.GIT_CONFIG_COUNT, "1");
			assert.equal(process.env.GIT_CONFIG_KEY_0, "core.hooksPath");
			assert.equal(
				process.env.GIT_CONFIG_VALUE_0,
				path.join(repo, ".githooks"),
			);
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});

	test("preserves existing GIT_CONFIG_* entries by appending", async () => {
		const repo = gitRepo(true);
		try {
			clearGitConfigEnv();
			process.env.GIT_CONFIG_COUNT = "1";
			process.env.GIT_CONFIG_KEY_0 = "user.name";
			process.env.GIT_CONFIG_VALUE_0 = "Someone";
			await captureHandler()(null, { cwd: repo });
			assert.equal(process.env.GIT_CONFIG_COUNT, "2");
			assert.equal(process.env.GIT_CONFIG_KEY_1, "core.hooksPath");
			assert.equal(
				process.env.GIT_CONFIG_VALUE_1,
				path.join(repo, ".githooks"),
			);
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});

	test("no-ops in a repo without .githooks/prepare-commit-msg", async () => {
		const repo = gitRepo(false);
		try {
			clearGitConfigEnv();
			await captureHandler()(null, { cwd: repo });
			assert.equal(process.env.GIT_CONFIG_COUNT, undefined);
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});

	test("no-ops outside a git repo", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "session-provenance-plain-"));
		try {
			clearGitConfigEnv();
			await captureHandler()(null, { cwd: dir });
			assert.equal(process.env.GIT_CONFIG_COUNT, undefined);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
