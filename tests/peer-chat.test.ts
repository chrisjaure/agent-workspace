// Peer-chat tests: two fake attended sessions (stub
// ExtensionAPI/context, real loopback HTTP through the same extension
// code) covering load gating, opt-in settings/commands, the grant
// economy, /kick, sessionId-bound identity, and discovery-file
// posture. No real pi process, no model. Fake sessions use a private
// discovery dir (below), so they can never address real panes.
//
// Run: node --test tests/peer-chat.test.ts
import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, describe, test } from "node:test";
import type { PeerEntry } from "../pi/extensions/peer-chat/index.ts";

// Private discovery roster and a port range disjoint from the subagent
// launcher's (9921..9999), set before importing the extension: fake
// sessions must never see or address real panes, and parallel test files
// must not race for the same ports.
process.env.PI_PEER_PORT_BASE = "39921";
process.env.PI_PEER_DISCOVERY_DIR = mkdtempSync(
	path.join(tmpdir(), "peer-chat-discovery-"),
);
const { default: factory, DISCOVERY_DIR } =
	await import("../pi/extensions/peer-chat/index.ts");

after(() => {
	rmSync(DISCOVERY_DIR, { recursive: true, force: true });
});

type Handler = (event: unknown, ctx: unknown) => Promise<void> | void;

interface ToolDef {
	name: string;
	defaultActive?: boolean;
	execute: (
		id: string,
		params: { peer: string; text: string },
		signal?: AbortSignal,
	) => Promise<{ content: Array<{ text: string }> }>;
}

interface FakeMouseEvent {
	type: string;
	button: string;
	x: number;
	y: number;
	screenX: number;
	screenY: number;
	width: number;
	height: number;
	shift: boolean;
	alt: boolean;
	ctrl: boolean;
}

interface FakeMouseResult {
	handled?: boolean;
}

interface RenderedComponent {
	render: (width: number) => ReadonlyArray<string>;
	handleMouse?: (event: FakeMouseEvent) => FakeMouseResult | undefined;
}

type MessageRendererFn = (
	message: { content: string; details?: unknown },
	options: {
		expanded: boolean;
		outputPad: number;
		keyHint: (action: string, fallback: string) => string;
	},
	theme: {
		fg: (color: string, text: string) => string;
		bg: (color: string, text: string) => string;
	},
) => RenderedComponent | undefined;

interface SentMessage {
	content: string;
	from: string;
	invite: boolean;
	triggerTurn: boolean;
}

interface FakeSettings {
	peerChat?: { inbox?: string };
}

class FakeSession {
	handlers = new Map<string, Array<Handler>>();
	tools = new Map<string, ToolDef>();
	commands = new Map<
		string,
		{ handler: (args: string, ctx: unknown) => Promise<void> }
	>();
	messageRenderers = new Map<string, MessageRendererFn>();
	sent: Array<SentMessage> = [];
	notices: Array<string> = [];
	inputTitles: Array<string> = [];
	selectResult: string | undefined = undefined;
	inputResult = "";
	confirmResult = true;
	flagDefs = new Map<string, { default?: boolean | string }>();
	flagValues = new Map<string, boolean | string>();
	activeTools = new Set<string>();
	cwdDir = process.cwd();
	settings: FakeSettings = {};
	readonly sessionId: string;
	readonly label: string;
	sessionName: string | undefined;

	constructor(sessionId: string) {
		this.sessionId = sessionId;
		this.label = `test-${sessionId.slice(-6)}`;
		this.sessionName = this.label;
		// ctx.cwd was snapshotted at field-init time; keep it live so
		// loadSession can point a session at a temp project dir.
		const self = this;
		Object.defineProperty(this.ctx, "cwd", {
			enumerable: true,
			get: () => self.cwdDir,
		});
	}

	pi = {
		on: (name: string, cb: Handler) => {
			this.handlers.set(name, [...(this.handlers.get(name) ?? []), cb]);
		},
		registerTool: (def: ToolDef) => {
			this.tools.set(def.name, def);
		},
		registerCommand: (
			name: string,
			def: { handler: (args: string, ctx: unknown) => Promise<void> },
		) => {
			this.commands.set(name, def);
		},
		registerMessageRenderer: (
			customType: string,
			renderer: MessageRendererFn,
		) => {
			this.messageRenderers.set(customType, renderer);
		},
		registerFlag: (name: string, def: { default?: boolean | string }) => {
			this.flagDefs.set(name, def);
		},
		getFlag: (name: string) => {
			return this.flagValues.get(name) ?? this.flagDefs.get(name)?.default;
		},
		getSettings: () => this.settings,
		getSessionName: () => this.sessionName,
		getActiveTools: () => [...this.activeTools],
		setActiveTools: (names: Array<string>) => {
			this.activeTools = new Set(names);
		},
		sendMessage: (
			message: {
				content: string;
				details?: { peerChat?: { from?: string; invite?: boolean } };
			},
			options?: { triggerTurn?: boolean },
		) => {
			this.sent.push({
				content: message.content,
				from: message.details?.peerChat?.from ?? "",
				invite: message.details?.peerChat?.invite ?? false,
				triggerTurn: options?.triggerTurn ?? false,
			});
		},
	};

	ctx = {
		hasUI: true,
		cwd: this.cwdDir,
		sessionManager: { getSessionId: () => this.sessionId },
		ui: {
			notify: (text: string) => {
				this.notices.push(text);
			},
			select: async () => this.selectResult,
			input: async (title: string) => {
				this.inputTitles.push(title);
				return this.inputResult;
			},
			confirm: async () => this.confirmResult,
		},
	};

	async fire(name: string, event: unknown = {}): Promise<void> {
		for (const cb of this.handlers.get(name) ?? []) {
			await cb(event, this.ctx);
		}
	}

	async send(peer: string, text: string): Promise<string> {
		const tool = this.tools.get("peer_send");
		assert.ok(tool, "peer_send tool registered");
		const res = await tool.execute("id", { peer, text });
		return res.content[0]?.text ?? "";
	}

	async command(name: string, args: string): Promise<void> {
		const cmd = this.commands.get(name);
		assert.ok(cmd, `${name} command registered`);
		await cmd.handler(args, this.ctx);
	}

	entry(): PeerEntry {
		const raw: unknown = JSON.parse(
			readFileSync(path.join(DISCOVERY_DIR, `${this.sessionId}.json`), "utf8"),
		);
		assert.ok(
			typeof raw === "object" && raw !== null && !Array.isArray(raw),
			"discovery entry is a JSON object",
		);
		const fields = new Map(Object.entries(raw));
		const label = fields.get("label");
		const sessionId = fields.get("sessionId");
		const pid = fields.get("pid");
		const port = fields.get("port");
		const token = fields.get("token");
		const cwd = fields.get("cwd");
		const startedAt = fields.get("startedAt");
		const inbox = fields.get("inbox");
		if (
			typeof label !== "string" ||
			typeof sessionId !== "string" ||
			typeof pid !== "number" ||
			typeof port !== "number" ||
			typeof token !== "string" ||
			typeof cwd !== "string" ||
			typeof startedAt !== "number"
		) {
			throw new Error("discovery entry field types do not match PeerEntry");
		}
		const inboxMode: "open" | "replies" = inbox === "open" ? "open" : "replies";
		return {
			label,
			sessionId,
			pid,
			port,
			token,
			cwd,
			startedAt,
			inbox: inboxMode,
		};
	}
}

let idCounter = 0;
const runTag = randomBytes(2).toString("hex");
function nextId(): string {
	idCounter++;
	return `01a2a2e9-${runTag}-7000-8000-${String(idCounter).padStart(12, "0")}`;
}

function loadFactory(s: FakeSession): void {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub pi implements only the registration surface the extension uses
	factory(s.pi as never);
}

const live: Array<FakeSession> = [];
afterEach(async () => {
	for (const s of live.splice(0)) {
		if (s.cwdDir !== process.cwd()) {
			rmSync(s.cwdDir, { recursive: true, force: true });
		}
		await s.fire("session_shutdown");
		rmSync(path.join(DISCOVERY_DIR, `${s.sessionId}.json`), { force: true });
	}
});

async function loadSession(
	opts: {
		cwdDir?: string;
		settings?: FakeSettings;
		flags?: Map<string, string>;
	} = {},
): Promise<FakeSession> {
	const s = new FakeSession(nextId());
	if (opts.cwdDir !== undefined) {
		s.cwdDir = opts.cwdDir;
	} else {
		s.cwdDir = mkdtempSync(path.join(tmpdir(), "peer-chat-session-"));
	}
	if (opts.settings !== undefined) {
		s.settings = opts.settings;
	}
	for (const [name, value] of opts.flags ?? []) {
		s.flagValues.set(name, value);
	}
	loadFactory(s);
	await s.fire("session_start");
	live.push(s);
	return s;
}

// Listening session: opt in via the command, as a human would.
async function startSession(): Promise<FakeSession> {
	const s = await loadSession();
	await s.command("peer-inbox", "replies");
	return s;
}

async function startPair(): Promise<[FakeSession, FakeSession]> {
	const a = await startSession();
	const b = await startSession();
	return [a, b];
}

const fileMode = (sessionId: string): number =>
	statSync(path.join(DISCOVERY_DIR, `${sessionId}.json`)).mode & 0o777;

interface RawPeerChat {
	fromSessionId?: string;
	fromLabel?: string;
	invite?: boolean;
	notice?: boolean;
	as?: string;
}

async function rawSend(
	to: FakeSession,
	peerChat: RawPeerChat,
): Promise<string> {
	const entry = to.entry();
	let res: Response;
	// A pooled keep-alive socket to a previous pair's recycled port can
	// fail once with "other side closed"; retry on a fresh socket. A
	// retry after server-side processing could double-deliver; benign
	// for these probes, and unreachable for honest sends (the extension
	// retries only its card fetch, never the POST).
	for (let attempt = 0; ; attempt++) {
		try {
			res = await fetch(`http://127.0.0.1:${entry.port}/`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"A2A-Version": "1.0",
					authorization: `Bearer ${entry.token}`,
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "SendMessage",
					params: {
						message: {
							messageId: crypto.randomUUID(),
							contextId: "chat-test000000",
							taskId: "",
							role: "ROLE_USER",
							parts: [
								{
									content: { $case: "text", value: "probe" },
									metadata: {},
									filename: "",
									mediaType: "text/plain",
								},
							],
							metadata: { peerChat },
							extensions: [],
							referenceTaskIds: [],
						},
						configuration: { returnImmediately: true },
					},
				}),
			});
			break;
		} catch (error) {
			if (attempt >= 2) {
				throw error;
			}
		}
	}
	return JSON.stringify(await res.json());
}

describe("peer-chat load gating", () => {
	test("registers nothing under subagent-pane env, full surface without", () => {
		const savedPort = process.env.AGENT_LOCAL_PORT;
		const savedInstance = process.env.AGENT_INSTANCE_ID;
		const savedDepth = process.env.AGENT_DEPTH;
		try {
			for (const env of [
				{ AGENT_LOCAL_PORT: "9921" },
				{ AGENT_INSTANCE_ID: "inst-1" },
				{ AGENT_LOCAL_PORT: "" },
				{ AGENT_DEPTH: "1" },
			]) {
				delete process.env.AGENT_LOCAL_PORT;
				delete process.env.AGENT_INSTANCE_ID;
				delete process.env.AGENT_DEPTH;
				Object.assign(process.env, env);
				const gated = new FakeSession(nextId());
				loadFactory(gated);
				assert.equal(gated.tools.size, 0);
				assert.equal(gated.commands.size, 0);
				assert.equal(gated.handlers.size, 0);
			}
			delete process.env.AGENT_LOCAL_PORT;
			delete process.env.AGENT_INSTANCE_ID;
			delete process.env.AGENT_DEPTH;
			const root = new FakeSession(nextId());
			loadFactory(root);
			assert.deepEqual([...root.tools.keys()], ["peer_send"]);
			assert.equal(root.tools.get("peer_send")?.defaultActive, false);
			assert.equal(root.activeTools.has("peer_send"), false);
			assert.deepEqual(
				new Set(root.commands.keys()),
				new Set(["peers", "peer-inbox", "kick", "invite"]),
			);
		} finally {
			if (savedPort === undefined) {
				delete process.env.AGENT_LOCAL_PORT;
			} else {
				process.env.AGENT_LOCAL_PORT = savedPort;
			}
			if (savedInstance === undefined) {
				delete process.env.AGENT_INSTANCE_ID;
			} else {
				process.env.AGENT_INSTANCE_ID = savedInstance;
			}
			if (savedDepth === undefined) {
				delete process.env.AGENT_DEPTH;
			} else {
				process.env.AGENT_DEPTH = savedDepth;
			}
		}
	});
});

describe("peer-chat grant economy and kick", () => {
	test("cold start refused, invite mints, reply spends, kick cuts both ways", async () => {
		const [a, b] = await startPair();
		const labelA = a.entry().label;
		const labelB = b.entry().label;

		// Cold model start to a replies-default peer: refused locally.
		const cold = await b.send(labelA, "cold start");
		assert.ok(cold.includes("replies-only"), cold);
		assert.equal(a.sent.length, 0);

		// Receiver backstop: a raw cold start (modified sender ignoring
		// the local refusal) is refused by A itself, nothing delivered.
		const rawCold = await rawSend(a, {
			fromSessionId: b.sessionId,
			fromLabel: labelB,
			invite: false,
			as: "start",
		});
		assert.ok(rawCold.includes("replies-only"), rawCold);
		assert.equal(a.sent.length, 0);

		// /invite is the first start and mints the peer's reply grant.
		await a.command("invite", `${labelB} come look at this`);
		assert.equal(b.sent.length, 1);
		assert.equal(b.sent[0]?.invite, true);

		// B's reply spends the grant; a second send is refused.
		const reply = await b.send(labelA, "here is the thing");
		assert.ok(reply.includes("as reply"), reply);
		assert.equal(a.sent.length, 1);
		const second = await b.send(labelA, "another one");
		assert.ok(second.includes("replies-only"), second);
		assert.equal(a.sent.length, 1);

		// Typed /kick cuts both directions and notices the kicked pane.
		await a.command("kick", labelB);
		assert.equal(b.sent.length, 2);
		assert.ok(b.sent[1]?.content.includes("removed you from this chat"));
		// Sender-side, B's spent grant makes this a local replies-only
		// refusal; the receiver backstop is asserted raw below.
		const afterKick = await b.send(labelA, "still there?");
		assert.ok(afterKick.includes("replies-only"), afterKick);
		const rawKick = await rawSend(a, {
			fromSessionId: b.sessionId,
			fromLabel: labelB,
			invite: false,
			as: "start",
		});
		assert.ok(rawKick.includes("kicked"), rawKick);
		assert.equal(a.sent.length, 1);

		// Only a fresh /invite from A restores the chat.
		await a.command("invite", `${labelB} back again`);
		assert.equal(b.sent.length, 3);
		const restored = await b.send(labelA, "thanks for re-inviting");
		assert.ok(restored.includes("as reply"), restored);
		assert.equal(a.sent.length, 2);
	});

	test("kick revokes a peer still holding unspent reply credit", async () => {
		const [a, b] = await startPair();
		const labelA = a.entry().label;
		const labelB = b.entry().label;
		await a.command("invite", `${labelB} come look at this`);
		assert.equal(b.sent.length, 1);
		// B now holds reply credit but has not spent it. A kicks B.
		await a.command("kick", labelB);
		// B's send goes out on its credit; A's receiver backstop refuses
		// it as kicked and nothing is delivered.
		const refused = await b.send(labelA, "still there?");
		assert.ok(refused.includes("kicked"), refused);
		assert.equal(a.sent.length, 0);
	});

	test("bare /kick uses the picker and confirms before cutting", async () => {
		const [a, b] = await startPair();
		const labelB = b.entry().label;
		await a.command("invite", `${labelB} hi`);

		// Declining the confirmation leaves the chat intact.
		a.confirmResult = false;
		a.selectResult = labelB;
		await a.command("kick", "");
		const stillOk = await b.send(a.entry().label, "still friends");
		assert.ok(stillOk.includes("as reply"), stillOk);

		// Confirming kicks.
		a.confirmResult = true;
		await a.command("kick", "");
		const blocked = await b.send(a.entry().label, "anyone there");
		assert.ok(blocked.includes("replies-only"), blocked);
		const rawBlocked = await rawSend(a, {
			fromSessionId: b.sessionId,
			fromLabel: labelB,
			invite: false,
			as: "start",
		});
		assert.ok(rawBlocked.includes("kicked"), rawBlocked);
	});
});

describe("peer-chat sessionId-bound identity", () => {
	test("claimed label resolves from discovery; identity-less sends refused", async () => {
		const [a, b] = await startPair();
		const labelA = a.entry().label;

		// Forged fromLabel with A's real sessionId: display uses A's
		// discovery label, never the claim.
		const ack1 = await rawSend(b, {
			fromSessionId: a.sessionId,
			fromLabel: "spoofed-name",
			invite: true,
			as: "start",
		});
		assert.equal(b.sent.length, 1, ack1);
		assert.equal(b.sent[0]?.from, labelA);
		assert.ok(!(b.sent[0]?.content.includes("spoofed-name") ?? true));

		// No sessionId: refused as unidentified, nothing delivered.
		const ack2 = await rawSend(b, {
			fromLabel: "anon",
			invite: true,
			as: "start",
		});
		assert.equal(b.sent.length, 1, ack2);
		assert.ok(ack2.includes("unidentified"), ack2);

		// A notice without a sessionId is likewise refused: identity is
		// checked before notice handling, so kick notices cannot be
		// evaded by omitting the sender id.
		const ack3 = await rawSend(b, { fromLabel: "anon", notice: true });
		assert.equal(b.sent.length, 1, ack3);
		assert.ok(ack3.includes("unidentified"), ack3);
	});
});

describe("peer-chat invite prompt and discovery posture", () => {
	test("single-peer invite prompt names the peer", async () => {
		const [a, b] = await startPair();
		a.selectResult = b.entry().label;
		a.inputResult = "hello picker";
		await a.command("invite", "");
		// Other live sessions on this machine (if any) may add picker
		// choices; the prompt title must still name whoever was picked.
		assert.equal(a.inputTitles.length, 1);
		assert.ok(
			a.inputTitles[0]?.startsWith("Invite message to "),
			a.inputTitles[0],
		);
	});

	test("discovery file is 0600 and a stale loose file is rewritten 0600", async () => {
		const s = new FakeSession(nextId());
		const file = path.join(DISCOVERY_DIR, `${s.sessionId}.json`);
		writeFileSync(file, "{}", { mode: 0o644 });
		chmodSync(file, 0o644);
		loadFactory(s);
		await s.fire("session_start");
		await s.command("peer-inbox", "replies");
		live.push(s);
		assert.equal(fileMode(s.sessionId), 0o600);
		const dirMode = statSync(DISCOVERY_DIR).mode & 0o777;
		assert.equal(dirMode, 0o700);
	});

	test("loop guard wakes at most six consecutive peer turns", async () => {
		const [a, b] = await startPair();
		await a.command("invite", `${b.entry().label} hi`);
		await b.fire("input", { source: "interactive" });
		b.sent.length = 0;
		// A spends its minted grant on the first reply, then re-invites are
		// needed; use invite-framed sends via /invite for the flood instead.
		for (let i = 0; i < 8; i++) {
			await a.command("invite", `${b.entry().label} flood ${i}`);
		}
		const triggers = b.sent.map((m) => m.triggerTurn);
		assert.equal(triggers.filter(Boolean).length, 6);
		assert.equal(triggers[6], false);
		assert.equal(triggers[7], false);
		// Human input resets the counter: the next peer message wakes again.
		await b.fire("input", { source: "interactive" });
		await a.command("invite", `${b.entry().label} after reset`);
		assert.equal(b.sent.at(-1)?.triggerTurn, true);
	});

	test("session_shutdown removes the discovery file", async () => {
		const [a] = await startPair();
		const file = path.join(DISCOVERY_DIR, `${a.sessionId}.json`);
		assert.ok(existsSync(file));
		await a.fire("session_shutdown");
		assert.ok(!existsSync(file));
	});
});

const discoveryFile = (s: FakeSession): string =>
	path.join(DISCOVERY_DIR, `${s.sessionId}.json`);

describe("peer-chat opt-in", () => {
	test("inert by default; /peer-inbox enables, off disables", async () => {
		const s = await loadSession();
		assert.ok(!existsSync(discoveryFile(s)));
		assert.ok(!s.activeTools.has("peer_send"));
		await s.command("peer-inbox", "replies");
		assert.ok(existsSync(discoveryFile(s)));
		assert.ok(s.activeTools.has("peer_send"));
		await s.command("peer-inbox", "off");
		assert.ok(!existsSync(discoveryFile(s)));
		assert.ok(!s.activeTools.has("peer_send"));
	});

	test("settings replies listens at startup; tool activates on first inbound", async () => {
		const b = await loadSession({
			settings: { peerChat: { inbox: "replies" } },
		});
		assert.equal(b.entry().inbox, "replies");
		assert.ok(!b.activeTools.has("peer_send"));
		const a = await startSession();
		await a.command("invite", `${b.entry().label} hi`);
		assert.equal(b.sent.length, 1);
		assert.ok(b.activeTools.has("peer_send"));
	});

	test("flag beats settings; invalid settings value stays off", async () => {
		const settings = { peerChat: { inbox: "open" } };
		const flagged = await loadSession({
			settings,
			flags: new Map([["peer-inbox", "replies"]]),
		});
		assert.equal(flagged.entry().inbox, "replies");
		const flagOff = await loadSession({
			settings,
			flags: new Map([["peer-inbox", "off"]]),
		});
		assert.ok(!existsSync(discoveryFile(flagOff)));
		const bogus = await loadSession({
			settings: { peerChat: { inbox: "bogus" } },
		});
		assert.ok(!existsSync(discoveryFile(bogus)));
	});

	test("/invite enables the inviting pane", async () => {
		const a = await loadSession();
		const b = await startSession();
		assert.ok(!existsSync(discoveryFile(a)));
		await a.command("invite", `${b.entry().label} hello from inert`);
		assert.equal(b.sent.length, 1);
		assert.ok(existsSync(discoveryFile(a)));
		assert.ok(a.activeTools.has("peer_send"));
	});
	test("reload re-fire keeps command opt-in without shutdown", async () => {
		const s = await loadSession();
		await s.command("peer-inbox", "open");
		assert.equal(s.entry().inbox, "open");
		await s.fire("session_start");
		assert.ok(existsSync(discoveryFile(s)));
		assert.equal(s.entry().inbox, "open");
	});

	test("reload after shutdown reapplies command opt-in", async () => {
		const s = await loadSession();
		await s.command("peer-inbox", "replies");
		await s.fire("session_shutdown");
		assert.ok(!existsSync(discoveryFile(s)));
		assert.ok(!s.activeTools.has("peer_send"));
		await s.fire("session_start");
		assert.ok(existsSync(discoveryFile(s)));
		assert.ok(s.activeTools.has("peer_send"));
	});
});

async function listenBlocker(
	port: number,
): Promise<{ close: () => Promise<void> }> {
	const srv = createNetServer();
	await new Promise<void>((resolve, reject) => {
		srv.once("error", reject);
		srv.listen(port, "127.0.0.1", () => resolve());
	});
	return {
		close: () =>
			new Promise<void>((resolve) => {
				srv.close(() => resolve());
			}),
	};
}

const CARD_FETCH_ATTEMPTS = 3;

// A pooled socket to a previous test's server on the same port can be
// stale by the time this fetch runs (undici reuses it, the old server
// is gone): retry like sendToPeer's card fetch does.
async function fetchCard(port: number): Promise<Response> {
	let lastError: unknown;
	for (let attempt = 0; attempt < CARD_FETCH_ATTEMPTS; attempt++) {
		try {
			return await fetch(
				`http://127.0.0.1:${port}/.well-known/agent-card.json`,
				{ headers: { connection: "close" } },
			);
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError;
}

async function cardUrl(port: number): Promise<string> {
	const res = await fetchCard(port);
	const raw: unknown = await res.json();
	assert.ok(
		typeof raw === "object" && raw !== null && !Array.isArray(raw),
		"agent card is a JSON object",
	);
	const ifaces: unknown = new Map(Object.entries(raw)).get(
		"supportedInterfaces",
	);
	assert.ok(Array.isArray(ifaces) && ifaces.length > 0, "card has interfaces");
	const first: unknown = ifaces[0];
	assert.ok(
		typeof first === "object" && first !== null && !Array.isArray(first),
		"card interface is an object",
	);
	const url: unknown = new Map(Object.entries(first)).get("url");
	if (typeof url !== "string") {
		assert.fail("card interface url is a string");
	}
	return url;
}

describe("peer-chat naming, bind retry, and off-mode inertness", () => {
	test("/name labels verbatim, cleared name falls back, rename rewrites record and card", async () => {
		const b = await loadSession({
			settings: { peerChat: { inbox: "replies" } },
		});
		assert.equal(b.entry().label, b.label);
		b.sessionName = "spaced name";
		await b.fire("session_info_changed", { name: "spaced name" });
		assert.equal(b.entry().label, "spaced name");
		const cardRes = await fetchCard(b.entry().port);
		const cardRaw: unknown = await cardRes.json();
		assert.ok(
			typeof cardRaw === "object" &&
				cardRaw !== null &&
				!Array.isArray(cardRaw),
			"agent card is a JSON object",
		);
		assert.equal(new Map(Object.entries(cardRaw)).get("name"), "spaced name");
		b.sessionName = undefined;
		await b.fire("session_info_changed", { name: undefined });
		assert.equal(
			b.entry().label,
			`${path.basename(b.cwdDir)}-${b.sessionId.replaceAll("-", "").slice(-6)}`,
		);
	});

	test("typed /invite refuses spaced or duplicate labels; picker picks duplicates by index", async () => {
		const a = await loadSession();
		const b = await loadSession();
		a.sessionName = "spaced name";
		b.sessionName = "spaced name";
		await a.command("peer-inbox", "replies");
		await b.command("peer-inbox", "replies");
		await a.command("invite", "spaced hello");
		assert.ok(
			a.notices.some(
				(n) => n.includes("ambiguous") && n.includes('"spaced name"'),
			),
			a.notices.join("\n"),
		);
		assert.equal(b.sent.length, 0);
		// Duplicate exact labels among the other peers are ambiguous
		// typed (the roster excludes self), fine via picker.
		const c = await loadSession();
		c.sessionName = "dup";
		await c.command("peer-inbox", "replies");
		await a.fire("session_info_changed", { name: "dup" });
		await b.fire("session_info_changed", { name: "dup" });
		a.sessionName = "dup";
		b.sessionName = "dup";
		await a.command("invite", "dup hello");
		assert.ok(a.notices.some((n) => n.includes("ambiguous")));
		assert.equal(b.sent.length, 0);
		a.selectResult = `dup (${b.entry().cwd}:${b.entry().port})`;
		a.inputResult = "hello dup";
		await a.command("invite", "");
		assert.equal(b.sent.length, 1);
		assert.equal(a.inputTitles[0], 'Invite message to "dup"');
	});

	test("peer_send refuses a duplicated label instead of picking one", async () => {
		const a = await loadSession();
		const b = await loadSession();
		const c = await loadSession();
		a.sessionName = "dup";
		b.sessionName = "dup";
		c.sessionName = "dup";
		await a.command("peer-inbox", "replies");
		await b.command("peer-inbox", "replies");
		await c.command("peer-inbox", "replies");
		const refused = await a.send("dup", "hello?");
		assert.ok(refused.includes("ambiguous"), refused);
		assert.equal(b.sent.length, 0);
		assert.equal(c.sent.length, 0);
	});

	test("occupied ports retry to the next port and the card advertises the bound port", async () => {
		const blockers = [await listenBlocker(39_921), await listenBlocker(39_922)];
		try {
			const s = await loadSession({
				settings: { peerChat: { inbox: "replies" } },
			});
			assert.equal(s.entry().port, 39_923);
			assert.equal(await cardUrl(39_923), "http://127.0.0.1:39923/");
		} finally {
			for (const blocker of blockers) {
				await blocker.close();
			}
		}
	});

	test("off-mode /peers, /kick, and peer_send never scan or prune the roster", async () => {
		const off = await loadSession();
		const child = spawnSync(process.execPath, ["-e", ""]);
		assert.equal(typeof child.pid, "number");
		const sentinel = path.join(DISCOVERY_DIR, "dead-sentinel.json");
		writeFileSync(
			sentinel,
			JSON.stringify({
				label: "dead",
				sessionId: "dead-sentinel",
				pid: child.pid,
				port: 39_999,
				token: "sentinel-token",
				cwd: "/tmp",
				startedAt: 1,
			}),
		);
		await off.command("peers", "");
		await off.command("kick", "dead");
		const refused = await off.send("dead", "anyone there");
		assert.ok(refused.includes("not listening"), refused);
		assert.ok(existsSync(sentinel), "off-mode session pruned the roster");
		await off.command("peer-inbox", "replies");
		await off.command("peers", "");
		assert.ok(
			!existsSync(sentinel),
			"listening scan should prune the dead entry",
		);
	});
});

const click = (button: string): FakeMouseEvent => ({
	type: "click",
	button,
	x: 2,
	y: 1,
	screenX: 2,
	screenY: 1,
	width: 80,
	height: 3,
	shift: false,
	alt: false,
	ctrl: false,
});

describe("peer-msg rendering", () => {
	const recordingTheme = {
		fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
		bg: (_color: string, text: string) => text,
	};

	test("collapsed shows preview only; left click toggles full body", async () => {
		const s = await loadSession();
		const renderer = s.messageRenderers.get("peer-msg");
		assert.ok(renderer, "peer-msg renderer registered");
		const rawText = `${"hello ".repeat(40)}TAIL-MARKER`;
		const content = `[Message from peer session "peer-x" (not your human), A2A context chat-1:\n\n${rawText}\n\nIf this is addressed to you and needs a response, reply with peer_send.]`;
		const component = renderer(
			{
				content,
				details: {
					peerChat: {
						from: "peer-x",
						contextId: "chat-1",
						invite: false,
						text: rawText,
					},
				},
			},
			{ expanded: false, outputPad: 1, keyHint: (_a, fallback) => fallback },
			recordingTheme,
		);
		assert.ok(component, "renderer returned a component");
		const rendered = () =>
			component.render(80).join("\n").replaceAll(/\s+/g, " ");
		const collapsed = rendered();
		assert.match(collapsed, /peer message from "peer-x"/);
		assert.ok(collapsed.includes("chat-1"));
		assert.ok(collapsed.includes("hello hello"));
		assert.ok(!collapsed.includes("TAIL-MARKER"));
		assert.ok(collapsed.includes("or click to expand"));
		assert.ok(component.handleMouse, "component handles mouse events");
		component.handleMouse(click("right"));
		assert.ok(!rendered().includes("TAIL-MARKER"));
		component.handleMouse(click("left"));
		const expanded = rendered();
		assert.ok(expanded.includes("TAIL-MARKER"));
		assert.ok(expanded.includes("A2A context chat-1"));
		component.handleMouse(click("left"));
		assert.ok(!rendered().includes("TAIL-MARKER"));
	});

	test("global expanded starts expanded; invite kind and missing details fall back", async () => {
		const s = await loadSession();
		const renderer = s.messageRenderers.get("peer-msg");
		assert.ok(renderer, "peer-msg renderer registered");
		const options = {
			expanded: true,
			outputPad: 1,
			keyHint: (_a: string, fallback: string) => fallback,
		};
		const invite = renderer(
			{
				content: "[Peer session invited you]\n\nSECRET-INVITE",
				details: {
					peerChat: {
						from: "peer-y",
						contextId: "chat-2",
						invite: true,
						text: "SECRET-INVITE",
					},
				},
			},
			options,
			recordingTheme,
		);
		assert.ok(invite, "invite renderer returned a component");
		assert.ok(invite.render(80).join("\n").includes("SECRET-INVITE"));
		const legacy = renderer(
			{ content: "legacy body without details" },
			{ ...options, expanded: false },
			recordingTheme,
		);
		assert.ok(legacy, "legacy renderer returned a component");
		const legacyText = legacy.render(80).join("\n").replaceAll(/\s+/g, " ");
		assert.ok(legacyText.includes("unknown peer"));
		assert.ok(legacyText.includes("legacy body without details"));
	});
});
