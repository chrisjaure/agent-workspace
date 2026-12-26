// bench agent dispatcher tests: run the real bin/bench with AGENT
// pointed at a recorder script and assert argv/env/exit propagation.
//
// The fzf picker (bare `bench agent` on a TTY) is deliberately not
// PTY-tested. It mirrors bin/bench's picker, its failures are loud and
// recoverable via `bench agent <name>`, and named launch (the primary
// path) shares nothing with it after selection. PTY harnesses proved
// environment-coupled (shell-rc PATH rewriting once hung the gate for
// 14 minutes; util-linux `script` flags and $SHELL leaks). Instead,
// when pickAgent changes, run bare `bench agent` in a terminal and
// pick/cancel manually. The non-TTY exit-2 path is tested below.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { compileDefinition } from "../pi/extensions/subagents/definition.ts";
import { toJsonObject } from "../pi/extensions/subagents/wire.ts";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const benchPath = path.join(workspaceRoot, "bin", "bench");

const cleanups: Array<() => void> = [];
after(() => {
	for (const fn of cleanups) {
		fn();
	}
});

function makeHarness(): Harness {
	const dir = mkdtempSync(path.join(tmpdir(), "bench-agent-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	const cwd = path.join(dir, "my proj");
	mkdirSync(cwd, { recursive: true });
	const recorder = path.join(dir, "recorder.mjs");
	writeFileSync(
		recorder,
		[
			"import { writeFileSync } from 'node:fs';",
			"const out = process.env.RECORDER_OUT;",
			"writeFileSync(out, JSON.stringify({",
			"  argv: process.argv.slice(2),",
			"  workspaceAgentArgs: process.env.WORKSPACE_AGENT_ARGS ?? null,",
			"  agentDir: process.env.PI_CODING_AGENT_DIR ?? null,",
			"  workspaceDir: process.env.AGENT_WORKSPACE_DIR ?? null,",
			"}));",
			"if (process.env.FAKE_SIGNAL) { process.kill(process.pid, process.env.FAKE_SIGNAL); }",
			"process.exit(Number(process.env.FAKE_EXIT || 0));",
			"",
		].join("\n"),
	);
	const out = path.join(dir, "out.json");
	return { dir, cwd, recorder, out };
}

interface Harness {
	dir: string;
	cwd: string;
	recorder: string;
	out: string;
}

function runBench(
	harness: Harness,
	args: Array<string>,
	extraEnv: Record<string, string> = {},
) {
	return spawnSync(benchPath, args, {
		cwd: harness.cwd,
		encoding: "utf8",
		timeout: 20_000,
		env: {
			...process.env,
			AGENT: `node ${harness.recorder} --mark`,
			RECORDER_OUT: harness.out,
			WORKSPACE_AGENT_ARGS: "--model ambient/model --name ambient",
			PI_CODING_AGENT_DIR: "/foreign/agent-dir",
			...extraEnv,
		},
	});
}

interface Recorded {
	argv: Array<string>;
	workspaceAgentArgs: string | null;
	agentDir: string | null;
	workspaceDir: string | null;
}

function nullableString(value: unknown): string | null {
	return value === null || typeof value === "string" ? value : "";
}

function recorderJson(harness: Harness): Recorded {
	const fields = toJsonObject(JSON.parse(readFileSync(harness.out, "utf8")));
	assert.ok(fields);
	assert.ok(Array.isArray(fields.argv));
	return {
		argv: fields.argv.filter((v): v is string => typeof v === "string"),
		workspaceAgentArgs: nullableString(fields.workspaceAgentArgs),
		agentDir: nullableString(fields.agentDir),
		workspaceDir: nullableString(fields.workspaceDir),
	};
}

function expectedAdvisorArgv() {
	const text = readFileSync(
		path.join(workspaceRoot, "agents", "advisor", "AGENT.md"),
		"utf8",
	);
	const compiled = compileDefinition({
		mode: "root",
		agentName: "advisor",
		text,
		workspaceRoot,
	});
	return compiled.argv.slice(1);
}

describe("bench agent", () => {
	test("launches through workspace-agent with definition argv, injections, then passthrough", () => {
		const h = makeHarness();
		const res = runBench(h, [
			"agent",
			"advisor",
			"--continue",
			"--peer-inbox",
			"open",
			"hello $world `tick`",
		]);
		assert.equal(res.status, 0, res.stderr);
		const recorded = recorderJson(h);
		assert.deepEqual(recorded.argv, [
			"--mark",
			...expectedAdvisorArgv(),
			"--peer-inbox",
			"replies",
			"--name",
			"advisor@my proj",
			"--continue",
			"--peer-inbox",
			"open",
			"hello $world `tick`",
		]);
		assert.equal(recorded.workspaceAgentArgs, null);
		assert.equal(recorded.agentDir, path.join(workspaceRoot, "pi"));
		assert.equal(recorded.workspaceDir, workspaceRoot);
	});

	test("propagates child exit code and signal death", () => {
		const h = makeHarness();
		const exitRes = runBench(h, ["agent", "advisor"], { FAKE_EXIT: "7" });
		assert.equal(exitRes.status, 7);

		const sigRes = runBench(h, ["agent", "advisor"], {
			FAKE_SIGNAL: "SIGTERM",
		});
		assert.equal(sigRes.status, null);
		assert.equal(sigRes.signal, "SIGTERM");
	});

	test("AGENT path with node recorder and extra args (AGENT='node recorder --mark') is honored", () => {
		const h = makeHarness();
		const res = runBench(h, ["agent", "advisor", "--help"]);
		// --help after the name is Pi passthrough, not bench help.
		assert.equal(res.status, 0, res.stderr);
		assert.equal(recorderJson(h).argv[0], "--mark");
	});

	test("unknown, invalid, flag-first, and missing names are usage errors (exit 2)", () => {
		const h = makeHarness();
		for (const args of [
			["agent", "nope"],
			["agent", "../escape"],
			["agent", "--model", "x/y"],
			["agent"],
		]) {
			const res = runBench(h, args);
			assert.equal(res.status, 2, `${args.join(" ")}: ${res.stderr}`);
			assert.match(res.stderr, /Usage: bench agent/);
		}
		const unknown = runBench(h, ["agent", "nope"]);
		assert.match(unknown.stderr, /unknown agent nope/);
		assert.match(unknown.stderr, /Available agents:.*advisor/);
		const bare = runBench(h, ["agent"]);
		assert.equal(bare.status, 2);
		assert.match(bare.stderr, /no terminal/);
		assert.throws(() => readFileSync(h.out, "utf8"));
	});

	test("--help as first arg prints usage and launches nothing", () => {
		const h = makeHarness();
		const res = runBench(h, ["agent", "--help"]);
		assert.equal(res.status, 0, res.stderr);
		assert.match(res.stdout, /Usage: bench agent/);
		assert.throws(() => readFileSync(h.out, "utf8"));
	});
});
