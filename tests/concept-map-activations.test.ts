// Activation analyzer fixtures: each test builds a synthetic extension
// directory and runs discoverActivations over it. No pi runtime is involved;
// fixtures are parsed, never executed. SDK loading is covered by
// tests/concept-map-inventory.test.ts and graph projection by
// surfaces/concept-map/test-extract.mjs.
//
// Run: node --test tests/concept-map-activations.test.ts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { discoverActivations } from "../surfaces/concept-map/activations.ts";
import type { ActivationDiscovery } from "../surfaces/concept-map/activations.ts";

const dirs: Array<string> = [];
after(() => {
	for (const dir of dirs) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function syncFixture(tool: string, cmd: string): string {
	return `
const setIt = (active: boolean): void => {
	const cur = pi.getActiveTools();
	pi.setActiveTools(active ? [...cur, "${tool}"] : cur.filter((n) => n !== "${tool}"));
};
function sync(): void { setIt(true); }
pi.registerCommand("${cmd}", { handler: () => sync() });
pi.registerTool({ name: "${tool}", defaultActive: false });
`;
}

function fixture(files: Record<string, string>): string {
	const dir = mkdtempSync(path.join(tmpdir(), "activations-"));
	dirs.push(dir);
	for (const [name, src] of Object.entries(files)) {
		const full = path.join(dir, name);
		mkdirSync(path.dirname(full), { recursive: true });
		writeFileSync(full, src);
	}
	return dir;
}

function summaries(r: ActivationDiscovery): Array<string> {
	return [
		...new Set(
			r.edges.map((e) => `${e.source}|${e.direction}|${e.targetTool}`),
		),
	].sort();
}

const BOOL_HELPER = `
const setOn = (active: boolean): void => {
	const cur = pi.getActiveTools();
	pi.setActiveTools(
		active ? [...cur, "TOOL"] : cur.filter((n) => n !== "TOOL"),
	);
};
`;

describe("activation discovery", () => {
	test("canonical: zero-arg additive helper on session_start, conditional covered", () => {
		const dir = fixture({
			"index.ts": `
const setOn = (): void => {
	const cur = pi.getActiveTools();
	if (!cur.includes("tool_c")) pi.setActiveTools([...cur, "tool_c"]);
};
pi.on("session_start", () => setOn());
pi.registerTool({ name: "tool_c", defaultActive: false });
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), ["event:session_start|activate|tool_c"]);
		assert.deepEqual(r.diagnostics, []);
	});

	test("cross-file deps: member call resolves through wiring to helper", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_x")}
pi.registerTool({ name: "tool_x", defaultActive: false });
registerCommands(pi, { setActive: setOn });
`,
			"commands.ts": `
export function registerCommands(pi: any, deps: any): void {
	pi.registerCommand("invite", {
		handler: () => deps.setActive(true),
	});
}
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), ["command:invite|activate|tool_x"]);
		assert.deepEqual(r.diagnostics, []);
	});

	test("diamond: direct and indirect callers both reach the helper edge", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_d")}
pi.registerTool({ name: "tool_d", defaultActive: false });
function f(): void { setOn(true); }
function g(): void { f(); }
pi.registerCommand("a", { handler: () => f() });
pi.registerCommand("b", { handler: () => g() });
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), [
			"command:a|activate|tool_d",
			"command:b|activate|tool_d",
		]);
	});

	test("cycle: mutual recursion terminates and preserves the caller edge", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_y")}
pi.registerTool({ name: "tool_y", defaultActive: false });
function f(): void { g(); setOn(true); }
function g(): void { f(); }
pi.registerCommand("c", { handler: () => f() });
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), ["command:c|activate|tool_y"]);
	});

	test("self-loop with no caller: edge survives as residual fn: with diagnostic", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_s")}
pi.registerTool({ name: "tool_s", defaultActive: false });
function spin(): void { spin(); setOn(true); }
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), ["fn:spin|activate|tool_s"]);
		assert.ok(
			r.diagnostics.some((d) => d.includes("unresolved source fn:spin")),
			r.diagnostics.join("; "),
		);
	});

	test("same-named functions in two files do not share callers", () => {
		const dir = fixture({
			"a.ts": syncFixture("tool_a", "ca"),
			"b.ts": syncFixture("tool_b", "cb"),
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), [
			"command:ca|activate|tool_a",
			"command:cb|activate|tool_b",
		]);
	});

	test("host binding: same prop name wired to two helpers does not cross-match", () => {
		const dir = fixture({
			"index.ts": `
const activateOne = (active: boolean): void => {
	const cur = pi.getActiveTools();
	pi.setActiveTools(active ? [...cur, "tool_one"] : cur.filter((n) => n !== "tool_one"));
};
const activateTwo = (active: boolean): void => {
	const cur = pi.getActiveTools();
	pi.setActiveTools(active ? [...cur, "tool_two"] : cur.filter((n) => n !== "tool_two"));
};
function hostOne(pi: any, deps: any): void {
	pi.registerCommand("one", { handler: () => deps.activate(true) });
}
function hostTwo(pi: any, deps: any): void {
	pi.registerCommand("two", { handler: () => deps.activate(true) });
}
function stray(other: any): void { other.activate(true); }
pi.registerTool({ name: "tool_one", defaultActive: false });
pi.registerTool({ name: "tool_two", defaultActive: false });
hostOne(pi, { activate: activateOne });
hostTwo(pi, { activate: activateTwo });
stray({});
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), [
			"command:one|activate|tool_one",
			"command:two|activate|tool_two",
		]);
	});

	test("deactivation only: direction recorded and tool reported uncovered", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_off")}
pi.registerTool({ name: "tool_off", defaultActive: false });
pi.on("session_shutdown", () => setOn(false));
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), [
			"event:session_shutdown|deactivate|tool_off",
		]);
		assert.ok(
			r.diagnostics.some((d) =>
				d.includes("uncovered conditional tool tool_off"),
			),
			r.diagnostics.join("; "),
		);
	});

	test("non-literal tool names: helper known but tool-less, direct dynamic recorded", () => {
		const dir = fixture({
			"index.ts": `
const TOOLS = ["tool_dyn"];
const setOn = (): void => { pi.setActiveTools(TOOLS); };
pi.on("session_start", () => setOn());
pi.registerTool({ name: "tool_dyn", defaultActive: false });
pi.registerCommand("dyn", { handler: () => pi.setActiveTools(getTools()) });
`,
		});
		const r = discoverActivations([dir]);
		assert.equal(r.helpers.length, 1);
		assert.deepEqual(r.helpers[0].tools, []);
		assert.equal(r.direct.length, 1);
		assert.deepEqual(r.direct[0].tools, []);
		assert.equal(r.edges.length, 0);
		assert.ok(
			r.diagnostics.some((d) => d.includes("has no literal tool names")),
			r.diagnostics.join("; "),
		);
		assert.ok(
			r.diagnostics.some((d) =>
				d.includes("uncovered conditional tool tool_dyn"),
			),
			r.diagnostics.join("; "),
		);
	});

	test("non-pi emitter .on is not a pi event", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_e")}
pi.registerTool({ name: "tool_e", defaultActive: false });
function ext(emitter: any): void {
	emitter.on("message", () => setOn(true));
}
`,
		});
		const r = discoverActivations([dir]);
		assert.ok(!summaries(r).some((s) => s.startsWith("event:message")));
		assert.deepEqual(summaries(r), ["fn:ext|activate|tool_e"]);
	});

	test("passed-as root: callback-prop wiring is terminal and counts as coverage", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_p")}
pi.registerTool({ name: "tool_p", defaultActive: false });
function onMessage(): void { setOn(true); }
function ext(): void { listen({ onExternal: onMessage }); }
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), ["passed-as:onExternal|activate|tool_p"]);
		assert.equal(r.edges.length, 1);
		assert.deepEqual(r.diagnostics, []);
	});

	test("dynamic boolean argument: direction unknown with diagnostic", () => {
		const dir = fixture({
			"index.ts": `
${BOOL_HELPER.replaceAll("TOOL", "tool_u")}
pi.registerTool({ name: "tool_u", defaultActive: false });
registerCommands(pi, { setActive: setOn });
`,
			"commands.ts": `
export function registerCommands(pi: any, deps: any, flag: boolean): void {
	pi.registerCommand("maybe", { handler: () => deps.setActive(flag) });
}
`,
		});
		const r = discoverActivations([dir]);
		assert.deepEqual(summaries(r), ["command:maybe|unknown|tool_u"]);
		assert.ok(
			r.diagnostics.some((d) => d.includes("unknown direction")),
			r.diagnostics.join("; "),
		);
	});
});
