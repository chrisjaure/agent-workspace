// Standalone experiment: attended pi sessions chat with each other over
// A2A. Deliberately shares no code with pi/extensions/subagents/ (no
// launcher, registry, or job engine): an opted-in root session listens on
// loopback, announces itself in a tmpdir discovery file, and exposes a
// peer_send tool plus /invite and /peers commands. Opt-in is off by
// default: --peer-inbox/peer-chat.json config, /peer-inbox, or /invite
// (all startup defaults only; the commands override for the session).
// Loaded inside a
// launched subagent pane (AGENT_LOCAL_PORT / AGENT_INSTANCE_ID set) the
// extension registers nothing: subagents never peer sideways or down.
// Security posture: loopback only; discovery files are 0600 in a 0700
// tmpdir subdir and carry that session's bearer token, so the trust
// boundary is the local uid. The agent card is unauthenticated and
// reveals only the label (default labels embed the cwd basename).
// SessionId binding keys ledgers and resolves labels from live
// discovery records (unknown ids fall back to claimed labels); it is
// not authentication against a same-uid process.
// Load explicitly with
// `pi -e experiments/peer-chat/extension.ts` (env PEER_MVP_NAME=<label>
// per pane); delete this folder to end the experiment.
//
// On the wire this is a message-mode A2A agent: SendMessage is acked
// immediately with a Message, the text is injected into the live session
// as a followUp custom message, and the model replies later with its own
// SendMessage in the same contextId.
import {
	createHash,
	randomBytes,
	randomUUID,
	timingSafeEqual,
} from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { Type } from "typebox";
import { Role } from "@a2a-js/sdk";
import type { AgentCard, Message } from "@a2a-js/sdk";
import {
	AgentEvent,
	DefaultRequestHandler,
	InMemoryTaskStore,
} from "@a2a-js/sdk/server";
import type { AgentExecutor } from "@a2a-js/sdk/server";
import {
	agentCardHandler,
	jsonRpcHandler,
	UserBuilder,
} from "@a2a-js/sdk/server/express";
import {
	ClientFactory,
	DefaultAgentCardResolver,
	JsonRpcTransportFactory,
	createAuthenticatingFetchWithRetry,
} from "@a2a-js/sdk/client";
import type {
	AuthenticationHandler,
	Client,
	HttpHeaders,
} from "@a2a-js/sdk/client";
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

/**
 * Discovery dir shared by all local sessions (exported for tests).
 * PI_PEER_DISCOVERY_DIR overrides it so the test suite can run fake
 * sessions against a private roster, invisible to real panes.
 */
export const DISCOVERY_DIR =
	process.env.PI_PEER_DISCOVERY_DIR ?? path.join(tmpdir(), "pi-peer-mvp");
// PI_PEER_PORT_BASE overrides the bind range start (tests use a range
// disjoint from the subagent launcher's, which also probes from 9921;
// parallel test files otherwise race for the same ports).
const PORT_BASE = ((): number => {
	const parsed = Number(process.env.PI_PEER_PORT_BASE);
	return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65_435
		? parsed
		: 9921;
})();
const PORT_SPAN = 100;
const MAX_TEXT_CHARS = 8_000;
const LOOP_CAP = 6;
const SEND_TIMEOUT_MS = 5_000;

type InboxMode = "open" | "replies";
/** Startup inbox setting: a mode, or off (do not listen). */
type InboxSetting = InboxMode | "off";

export interface PeerEntry {
	label: string;
	sessionId: string;
	pid: number;
	port: number;
	token: string;
	cwd: string;
	startedAt: number;
	/** Who may start a conversation with this session. Legacy files: replies. */
	inbox?: InboxMode;
}

interface PeerLedger {
	/** Reply grants this session may spend sending to the peer. */
	credit: number;
	/** Reply grants the peer may spend sending to this session. */
	owed: number;
}

interface PeerChatMeta {
	fromLabel?: string;
	fromSessionId?: string;
	contextId?: string;
	invite?: boolean;
	as?: "start" | "reply";
	refused?: string;
	/** System-style notice (kick): delivered without touching the ledger. */
	notice?: boolean;
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function writeDiscoveryFile(file: string, entry: PeerEntry): void {
	mkdirSync(DISCOVERY_DIR, { recursive: true, mode: 0o700 });
	try {
		chmodSync(DISCOVERY_DIR, 0o700);
	} catch {
		// Another uid pre-created the shared dir: keep going; the write
		// below fails closed (no entry) rather than the listener dying.
	}
	// Temp-write + rename: replaces the inode, so the 0600 create mode
	// wins over a stale loose-mode file with no missing-entry window.
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
	renameSync(tmp, file);
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

function listPeers(excludeSessionId: string): Array<PeerEntry> {
	let names: Array<string>;
	try {
		names = readdirSync(DISCOVERY_DIR);
	} catch {
		return [];
	}
	const peers: Array<PeerEntry> = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const file = path.join(DISCOVERY_DIR, name);
		let entry: PeerEntry;
		try {
			entry = JSON.parse(readFileSync(file, "utf8")) as PeerEntry;
		} catch {
			continue;
		}
		if (!pidAlive(entry.pid)) {
			// Crashed or killed sessions never run session_shutdown.
			rmSync(file, { force: true });
			continue;
		}
		if (entry.sessionId !== excludeSessionId) peers.push(entry);
	}
	return peers;
}

function findFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const tryPort = (port: number): void => {
			if (port >= PORT_BASE + PORT_SPAN) {
				reject(
					new Error(
						`no free port in ${PORT_BASE}..${PORT_BASE + PORT_SPAN - 1}`,
					),
				);
				return;
			}
			const probe = createNetServer();
			probe.once("error", (err: NodeJS.ErrnoException) => {
				if (err.code === "EADDRINUSE") tryPort(port + 1);
				else reject(err);
			});
			// Probe-and-reuse has a small race window; fine for this experiment.
			probe.listen(port, "127.0.0.1", () => {
				probe.close(() => resolve(port));
			});
		};
		tryPort(PORT_BASE);
	});
}

function pairContextId(a: string, b: string): string {
	// Hash the full pair: session IDs are time-ordered (UUIDv7), so any
	// prefix slice collides for sessions started in the same millisecond.
	const [x, y] = [a, b].sort();
	const hash = createHash("sha256")
		.update(`${x}:${y}`)
		.digest("hex")
		.slice(0, 12);
	return `chat-${hash}`;
}

function textReply(text: string) {
	return { content: [{ type: "text" as const, text }], details: {} };
}

export default function (pi: ExtensionAPI) {
	// Load gating: launched subagent panes carry the local-wire env the
	// launcher sets; peer surface stays off there regardless of how the
	// extension was loaded.
	if (
		process.env.AGENT_LOCAL_PORT !== undefined ||
		process.env.AGENT_INSTANCE_ID !== undefined
	) {
		return;
	}
	pi.registerFlag("peer-inbox", {
		description: "Peer-chat inbox at startup: off (default), replies, or open",
		type: "string",
	});
	let me: PeerEntry | null = null;
	let server: Server | null = null;
	let discoveryPath: string | null = null;
	const roster = new Map<string, string>(); // peer sessionId -> contextId
	let consecutivePeerTurns = 0;
	// Grant economy, local per-pair ledger derived from observed traffic
	// (only our side is built; no counterpart cooperation required).
	const ledgers = new Map<string, PeerLedger>(); // peer sessionId -> ledger
	const startedBefore = new Set<string>(); // peers we successfully started to
	const knownStarters = new Set<string>(); // peers whose starts we accepted
	// Scope: sessionId binding stops label spoofing and ledger splitting,
	// it is not authentication. A same-uid process can read every
	// discovery token and claim any sessionId (borrowing knownStarter
	// status or injecting notices); defending that needs a different
	// boundary (separate uids or out-of-band per-pair secrets).
	const kicked = new Set<string>(); // peer sessionIds a human booted from this chat
	let inboxMode: InboxMode = "replies";
	// In-session opt-in from /peer-inbox or /invite; beats the startup
	// default when session_start re-fires (reload) on this instance.
	let sessionOverride: InboxSetting | null = null;
	let uiRef: ExtensionContext["ui"] | null = null;

	// peer_send registers inactive; human opt-in gestures activate it.
	const setPeerSendActive = (active: boolean): void => {
		try {
			const current = pi.getActiveTools();
			if (current.includes("peer_send") === active) return;
			pi.setActiveTools(
				active
					? [...current, "peer_send"]
					: current.filter((name) => name !== "peer_send"),
			);
		} catch {
			// Hosts without tool-registry access simply never activate it.
		}
	};

	const ledgerFor = (peerSessionId: string): PeerLedger => {
		let entry = ledgers.get(peerSessionId);
		if (!entry) {
			entry = { credit: 0, owed: 0 };
			ledgers.set(peerSessionId, entry);
		}
		return entry;
	};

	const contextFor = (peer: PeerEntry): string => {
		if (!me) return pairContextId(peer.sessionId, peer.sessionId);
		let ctxId = roster.get(peer.sessionId);
		if (!ctxId) {
			ctxId = pairContextId(me.sessionId, peer.sessionId);
			roster.set(peer.sessionId, ctxId);
		}
		return ctxId;
	};

	const findPeer = (label: string): PeerEntry | undefined =>
		listPeers(me?.sessionId ?? "").find((p) => p.label === label);

	const sendToPeer = async (
		peer: PeerEntry,
		text: string,
		meta: PeerChatMeta,
		signal?: AbortSignal,
	): Promise<{ text: string; refused?: string }> => {
		if (!me) throw new Error("this session is not listening yet");
		const auth: AuthenticationHandler = {
			headers: async (): Promise<HttpHeaders> => ({
				Authorization: `Bearer ${peer.token}`,
			}),
			shouldRetryWithHeaders: async () => undefined,
		};
		const factory = new ClientFactory({
			transports: [
				new JsonRpcTransportFactory({
					fetchImpl: createAuthenticatingFetchWithRetry(fetch, auth),
				}),
			],
			cardResolver: new DefaultAgentCardResolver({ fetchImpl: fetch }),
		});
		// createFromUrl fetches the agent card (idempotent GET): retry it
		// once, since a pooled keep-alive socket to a recycled port can
		// fail the first attempt. The SendMessage POST below is never
		// retried, so a delivered message cannot duplicate.
		const url = `http://127.0.0.1:${peer.port}`;
		let client: Client;
		try {
			client = await factory.createFromUrl(url);
		} catch {
			await new Promise((resolve) => {
				setTimeout(resolve, 50);
			});
			client = await factory.createFromUrl(url);
		}
		const timeout = AbortSignal.timeout(SEND_TIMEOUT_MS);
		const callSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
		const message: Message = {
			messageId: randomUUID(),
			contextId: meta.contextId ?? "",
			taskId: "",
			role: Role.ROLE_USER,
			parts: [
				{
					content: { $case: "text", value: text },
					metadata: {},
					filename: "",
					mediaType: "text/plain",
				},
			],
			metadata: {
				peerChat: {
					fromLabel: me.label,
					fromSessionId: me.sessionId,
					invite: meta.invite ?? false,
					notice: meta.notice ?? false,
					as: meta.as ?? "start",
				},
			},
			extensions: [],
			referenceTaskIds: [],
		};
		const result = await client.sendMessage(
			{
				tenant: "",
				metadata: {},
				message,
				configuration: {
					returnImmediately: true,
					acceptedOutputModes: ["text/plain"],
					taskPushNotificationConfig: undefined,
					historyLength: 0,
				},
			},
			{ signal: callSignal },
		);
		if ("parts" in result) {
			const ack = result.parts
				.map((p) => (p.content?.$case === "text" ? p.content.value : ""))
				.filter(Boolean)
				.join("\n");
			const refused = ((result.metadata?.peerChat ?? {}) as PeerChatMeta)
				.refused;
			return { text: ack || "queued", refused };
		}
		return { text: "queued" };
	};

	// Send under the grant economy: a send spending held credit is a reply
	// (mints nothing); any other send is a start (mints one reply grant
	// for the peer). A replies-mode peer we never started to cannot be
	// started by the model: refused locally so the reason is visible.
	const sendWithGrants = async (
		peer: PeerEntry,
		text: string,
		opts: { invite?: boolean; signal?: AbortSignal },
	): Promise<{ text: string; refused?: string; as: "start" | "reply" }> => {
		if (kicked.has(peer.sessionId) && !opts.invite) {
			return { text: "refused", refused: "kicked", as: "start" };
		}
		const ledger = ledgerFor(peer.sessionId);
		const isReply = ledger.credit > 0;
		if (!isReply && !opts.invite) {
			const peerMode = peer.inbox ?? "replies";
			if (peerMode === "replies" && !startedBefore.has(peer.sessionId)) {
				return {
					text: "refused",
					refused: "replies-only",
					as: "start",
				};
			}
		}
		const as = isReply ? "reply" : "start";
		if (isReply) ledger.credit--;
		try {
			const ack = await sendToPeer(
				peer,
				text,
				{ contextId: contextFor(peer), invite: opts.invite ?? false, as },
				opts.signal,
			);
			if (ack.refused) {
				if (isReply) ledger.credit++;
				return { text: ack.text, refused: ack.refused, as };
			}
			if (as === "start") {
				ledger.owed++;
				startedBefore.add(peer.sessionId);
			}
			if (opts.invite) kicked.delete(peer.sessionId);
			return { text: ack.text, as };
		} catch (err) {
			if (isReply) ledger.credit++;
			throw err;
		}
	};

	const bearerAuth =
		(token: string) => (req: Request, res: Response, next: NextFunction) => {
			const header = String(req.headers.authorization ?? "");
			const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
			const a = Buffer.from(provided);
			const b = Buffer.from(token);
			if (a.length !== b.length || !timingSafeEqual(a, b)) {
				res.status(401).json({
					jsonrpc: "2.0",
					id: null,
					error: { code: -32004, message: "unauthorized" },
				});
				return;
			}
			next();
		};

	const deliverInbound = (
		text: string,
		meta: PeerChatMeta,
		contextId: string,
	): void => {
		setPeerSendActive(true);
		const from = meta.fromLabel ?? "unknown peer";
		const waking = consecutivePeerTurns < LOOP_CAP;
		if (waking) consecutivePeerTurns++;
		const body = meta.notice
			? `[Notice from peer session "${from}" (not your human): ${text} Your peer_send calls to "${from}" will be refused until a human re-opens the chat with /invite.]`
			: meta.invite
				? `[Peer session "${from}" invited you into a chat (A2A context ${contextId}). ` +
					`This is from another agent session, not your human.\n\n${text}\n\n` +
					`Reply or share by calling peer_send("${from}", ...). Your human can interject in this pane at any time.]`
				: `[Message from peer session "${from}" (not your human), A2A context ${contextId}:\n\n${text}\n\n` +
					`If this is addressed to you and needs a response, reply with peer_send("${from}", "<reply>"). ` +
					`Send only substantive replies or questions, never acknowledgements. ` +
					`If no reply is needed, end your turn without calling peer_send.]` +
					(waking
						? ""
						: "\n[Loop guard: queued without waking you; it joins your next turn.]");
		pi.sendMessage(
			{
				customType: "peer-msg",
				content: body,
				display: true,
				details: {
					peerChat: { from, contextId, invite: meta.invite ?? false, text },
				},
			},
			{ deliverAs: "followUp", triggerTurn: waking },
		);
	};

	pi.on("input", (event) => {
		if (event.source === "interactive") consecutivePeerTurns = 0;
	});

	const startListening = async (ctx: ExtensionContext): Promise<boolean> => {
		if (server) return true; // already listening
		const sessionId = ctx.sessionManager.getSessionId();
		const label =
			process.env.PEER_MVP_NAME?.trim() ||
			// Tail, not prefix: session IDs are time-ordered, prefixes collide.
			`${path.basename(ctx.cwd)}-${sessionId.replace(/-/g, "").slice(-6)}`;
		const token = randomBytes(24).toString("hex");
		let port: number;
		try {
			port = await findFreePort();
		} catch (err) {
			ctx.ui.notify(`peer-chat: ${errorMessage(err)}`, "error");
			return false;
		}

		const executor: AgentExecutor = {
			async execute(requestContext, eventBus) {
				const msg = requestContext.userMessage;
				const text = msg.parts
					.map((p) => (p.content?.$case === "text" ? p.content.value : ""))
					.filter(Boolean)
					.join("\n")
					.slice(0, MAX_TEXT_CHARS);
				const meta = (msg.metadata?.peerChat ?? {}) as PeerChatMeta;
				const contextId = msg.contextId || requestContext.contextId;
				// Identity is the claimed sessionId; the display label comes
				// from that session's discovery record, never from the
				// sender's self-asserted fromLabel (fallback only when no
				// live discovery entry resolves).
				const senderId =
					typeof meta.fromSessionId === "string" && meta.fromSessionId
						? meta.fromSessionId
						: undefined;
				const senderEntry = senderId
					? listPeers(me?.sessionId ?? "").find((p) => p.sessionId === senderId)
					: undefined;
				const fromLabel =
					senderEntry?.label ?? meta.fromLabel ?? "unknown peer";
				const identifiedMeta: PeerChatMeta = { ...meta, fromLabel };
				if (senderId) {
					roster.set(senderId, contextId);
				}
				// Receiver backstop: this ledger is authoritative over the
				// sender's claimed start/reply. Owed grant present => this
				// is a reply (spend it); otherwise it is a start, allowed
				// only in open mode, by a known starter, or by /invite.
				// No sessionId means no ledger identity to charge: refuse
				// before notice handling so kicks cannot be evaded by
				// omitting it.
				if (!senderId) {
					uiRef?.notify(
						`peer-chat: dropped a message with no peer session identity (claimed "${fromLabel}")`,
						"warning",
					);
					eventBus.publish(
						AgentEvent.message({
							messageId: randomUUID(),
							contextId,
							taskId: "",
							role: Role.ROLE_AGENT,
							parts: [
								{
									content: {
										$case: "text",
										value: `refused (unidentified): peer messages must carry the sender session id`,
									},
									metadata: {},
									filename: "",
									mediaType: "text/plain",
								},
							],
							metadata: {
								peerChat: {
									refused: "unidentified",
									fromLabel: me?.label ?? label,
								},
							},
							extensions: [],
							referenceTaskIds: msg.taskId ? [msg.taskId] : [],
						}),
					);
					return;
				}
				if (meta.notice) {
					deliverInbound(text, identifiedMeta, contextId);
					eventBus.publish(
						AgentEvent.message({
							messageId: randomUUID(),
							contextId,
							taskId: "",
							role: Role.ROLE_AGENT,
							parts: [
								{
									content: { $case: "text", value: "notice delivered" },
									metadata: {},
									filename: "",
									mediaType: "text/plain",
								},
							],
							metadata: { peerChat: { fromLabel: me?.label ?? label } },
							extensions: [],
							referenceTaskIds: msg.taskId ? [msg.taskId] : [],
						}),
					);
					return;
				}
				const ledger = ledgerFor(senderId);
				let refused: string | undefined;
				if (kicked.has(senderId)) {
					refused = "kicked";
				} else if (ledger.owed > 0) {
					ledger.owed--;
				} else if (
					inboxMode === "replies" &&
					!meta.invite &&
					!knownStarters.has(senderId)
				) {
					refused = "replies-only";
				} else {
					ledger.credit++;
					ledger.owed = 0;
					knownStarters.add(senderId);
				}
				if (refused) {
					uiRef?.notify(
						refused === "kicked"
							? `peer-chat: dropped a message from kicked peer "${fromLabel}"`
							: `peer-chat: dropped a start from "${fromLabel}" (replies-only; use /invite or /peer-inbox open)`,
						"warning",
					);
					eventBus.publish(
						AgentEvent.message({
							messageId: randomUUID(),
							contextId,
							taskId: "",
							role: Role.ROLE_AGENT,
							parts: [
								{
									content: {
										$case: "text",
										value:
											refused === "kicked"
												? `refused (kicked): a human in ${me?.label ?? label}'s pane removed this chat; stop sending until a human re-opens it`
												: `refused (${refused}): ${me?.label ?? label} only accepts replies or starts from known peers`,
									},
									metadata: {},
									filename: "",
									mediaType: "text/plain",
								},
							],
							metadata: {
								peerChat: { refused, fromLabel: me?.label ?? label },
							},
							extensions: [],
							referenceTaskIds: msg.taskId ? [msg.taskId] : [],
						}),
					);
					return;
				}
				deliverInbound(text, identifiedMeta, contextId);
				eventBus.publish(
					AgentEvent.message({
						messageId: randomUUID(),
						contextId,
						taskId: "",
						role: Role.ROLE_AGENT,
						parts: [
							{
								content: {
									$case: "text",
									value: `queued for ${me?.label ?? label} to read in its live session`,
								},
								metadata: {},
								filename: "",
								mediaType: "text/plain",
							},
						],
						metadata: {
							peerChat: { queued: true, fromLabel: me?.label ?? label },
						},
						extensions: [],
						referenceTaskIds: msg.taskId ? [msg.taskId] : [],
					}),
				);
			},
			async cancelTask() {
				// Message-mode: nothing runs server-side to cancel.
			},
		};

		const card: AgentCard = {
			name: label,
			description:
				"Experiment: an attended pi session reachable for peer chat over A2A",
			supportedInterfaces: [
				{
					url: `http://127.0.0.1:${port}/`,
					protocolBinding: "JSONRPC",
					protocolVersion: "1.0",
					tenant: "",
				},
			],
			provider: undefined,
			version: "1.0.0",
			capabilities: {
				streaming: true,
				pushNotifications: false,
				extensions: [],
			},
			securitySchemes: {},
			securityRequirements: [],
			defaultInputModes: ["text/plain"],
			defaultOutputModes: ["text/plain"],
			skills: [],
			signatures: [],
		};
		const requestHandler = new DefaultRequestHandler(
			card,
			new InMemoryTaskStore(),
			executor,
		);
		const cardHandler = agentCardHandler({
			agentCardProvider: async () => card,
		});
		const app = express();
		// Card stays open on loopback; RPC requires this session's token.
		// Callers read it from the same-uid discovery files (experiment only).
		app.use("/.well-known/agent-card.json", cardHandler);
		app.use(bearerAuth(token));
		app.use(express.json({ limit: 1_048_576 }));
		app.use(
			jsonRpcHandler({
				requestHandler,
				userBuilder: UserBuilder.noAuthentication,
			}),
		);
		try {
			server = await new Promise<Server>((resolve, reject) => {
				const srv = app.listen(port, "127.0.0.1", () => resolve(srv));
				srv.once("error", reject);
			});
		} catch (err) {
			ctx.ui.notify(
				`peer-chat: failed to listen on 127.0.0.1:${port}: ${errorMessage(err)}`,
				"error",
			);
			return false;
		}

		me = {
			label,
			sessionId,
			pid: process.pid,
			port,
			token,
			cwd: ctx.cwd,
			startedAt: Date.now(),
			inbox: inboxMode,
		};
		discoveryPath = path.join(DISCOVERY_DIR, `${sessionId}.json`);
		writeDiscoveryFile(discoveryPath, me);
		ctx.ui.notify(
			`peer-chat: listening as "${label}" on 127.0.0.1:${port}`,
			"info",
		);
		return true;
	};

	const stopListening = async (): Promise<void> => {
		if (discoveryPath) rmSync(discoveryPath, { force: true });
		discoveryPath = null;
		me = null;
		const current = server;
		server = null;
		if (current) {
			await new Promise<void>((resolve) => current.close(() => resolve()));
		}
		setPeerSendActive(false);
	};

	// Startup default only: CLI flag beats project config; the
	// /peer-inbox and /invite commands override it for the session and
	// never write back. Unset everywhere means off (inert).
	const resolveInboxSetting = (ctx: ExtensionContext): InboxSetting => {
		const flag = pi.getFlag("peer-inbox");
		if (flag === "off" || flag === "replies" || flag === "open") return flag;
		if (typeof flag === "string" && flag !== "") {
			uiRef?.notify(
				`peer-chat: ignoring invalid --peer-inbox "${flag}"; treating as off.`,
				"warning",
			);
			return "off";
		}
		if (ctx.isProjectTrusted?.()) {
			try {
				const raw: unknown = JSON.parse(
					readFileSync(
						path.join(ctx.cwd, CONFIG_DIR_NAME, "peer-chat.json"),
						"utf8",
					),
				);
				if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
					const value = new Map(Object.entries(raw)).get("peerInbox");
					if (value === "off" || value === "replies" || value === "open") {
						return value;
					}
				}
			} catch {
				// Absent or malformed config falls through to off.
			}
		}
		return "off";
	};

	pi.on("session_start", async (_event, ctx) => {
		uiRef = ctx.ui;
		const setting = sessionOverride ?? resolveInboxSetting(ctx);
		if (setting === "off") {
			if (server) await stopListening();
			return;
		}
		inboxMode = setting;
		if (server) {
			// Re-fire while listening: keep the discovery record in
			// sync with the mode the executor enforces.
			if (me && me.inbox !== inboxMode) {
				me = { ...me, inbox: inboxMode };
				if (discoveryPath) writeDiscoveryFile(discoveryPath, me);
			}
			return;
		}
		if (await startListening(ctx)) {
			// A prior command opt-in survives a same-instance
			// session_start re-fire with its tool. (A /reload that
			// builds a fresh extension instance resets to config.)
			if (sessionOverride !== null) setPeerSendActive(true);
		}
	});

	pi.on("session_shutdown", async () => {
		await stopListening();
	});

	pi.registerTool({
		name: "peer_send",
		label: "Peer Send",
		defaultActive: false,
		description:
			"Send a message to another live pi session that loaded the peer-chat experiment. If you hold a reply grant for them this send is a reply and spends it; otherwise it is a new start, which the peer's inbox may refuse (replies-only peers refuse starts from sessions they do not know; a human opens those with /invite). The peer sees the message in its own conversation. Use /peers labels. Send only substantive content or questions, never acknowledgements. Delivery is fire-and-forget: the result confirms queuing, not that the peer replied.",
		parameters: Type.Object({
			peer: Type.String({
				description: "Label of the target session, e.g. from /peers",
			}),
			text: Type.String({
				description: "Message text for the peer session",
				maxLength: MAX_TEXT_CHARS,
			}),
		}),
		async execute(
			_id: string,
			params: { peer: string; text: string },
			signal?: AbortSignal,
		) {
			const text = typeof params?.text === "string" ? params.text.trim() : "";
			if (!text) return textReply("peer_send needs non-empty text.");
			if (text.length > MAX_TEXT_CHARS) {
				return textReply(
					`text is too long (${text.length} chars, max ${MAX_TEXT_CHARS}); shorten it.`,
				);
			}
			const peers = listPeers(me?.sessionId ?? "");
			const peer = peers.find((p) => p.label === params?.peer);
			if (!me)
				return textReply(
					"This session is not listening yet (peer-chat startup pending).",
				);
			if (!peer) {
				const labels = peers.map((p) => p.label).join(", ") || "(none)";
				return textReply(
					`No live peer session labelled "${params?.peer}". Live peers: ${labels}.`,
				);
			}
			try {
				const ack = await sendWithGrants(peer, text, { signal });
				if (ack.refused === "kicked") {
					return textReply(
						`peer_send to "${peer.label}" refused (kicked): a human removed this chat. Stop sending until a human re-opens it with /invite ${peer.label}.`,
					);
				}
				if (ack.refused) {
					return textReply(
						`peer_send to "${peer.label}" refused (${ack.refused}): their inbox is replies-only and you have not started a conversation with them yet. A human can open one with /invite ${peer.label}.`,
					);
				}
				return textReply(
					`Queued for "${peer.label}" (as ${ack.as}): ${ack.text}`,
				);
			} catch (err) {
				const labels =
					listPeers(me.sessionId)
						.map((p) => p.label)
						.join(", ") || "(none)";
				return textReply(
					`peer_send to "${peer.label}" failed: ${errorMessage(err)}. Live peers now: ${labels}.`,
				);
			}
		},
	});

	pi.registerCommand("peers", {
		description: "List live peer-chat sessions on this machine",
		handler: async (_args, ctx) => {
			const peers = listPeers(me?.sessionId ?? "");
			if (!me) {
				ctx.ui.notify(
					"peer-chat: not listening; /peer-inbox replies|open or /invite enables it.",
					"warning",
				);
				return;
			}
			const lines = peers.length
				? peers
						.map((p) => {
							const l = ledgers.get(p.sessionId);
							const kickMark = kicked.has(p.sessionId) ? ", kicked" : "";
							const grants = l
								? `, your reply credit ${l.credit}, their reply credit ${l.owed}`
								: "";
							return `  ${p.label}  (port ${p.port}, inbox ${p.inbox ?? "replies"}${grants}${kickMark}, cwd ${p.cwd})`;
						})
						.join("\n")
				: "  (none)";
			ctx.ui.notify(
				`peer-chat: you are "${me.label}". Live peers:\n${lines}`,
				"info",
			);
		},
	});

	pi.registerCommand("peer-inbox", {
		description:
			"Show or set who may start a peer conversation with you: /peer-inbox [open|replies|off] (startup default off; setting a mode enables listening)",
		handler: async (args, ctx) => {
			const arg = args.trim();
			if (arg === "off") {
				sessionOverride = "off";
				await stopListening();
				ctx.ui.notify(
					"peer-chat: inbox off; not listening. /peer-inbox replies|open or /invite re-enables.",
					"info",
				);
				return;
			}
			if (arg === "open" || arg === "replies") {
				const previousMode = inboxMode;
				inboxMode = arg;
				if (!server) {
					if (!(await startListening(ctx))) {
						inboxMode = previousMode;
						return;
					}
					sessionOverride = arg;
				} else if (me) {
					sessionOverride = arg;
					me = { ...me, inbox: inboxMode };
					if (discoveryPath) {
						writeDiscoveryFile(discoveryPath, me);
					}
				}
				setPeerSendActive(true);
				ctx.ui.notify(
					`peer-chat: inbox mode is now "${inboxMode}"; listening as "${me?.label}".`,
					"info",
				);
				return;
			}
			if (arg) {
				ctx.ui.notify(
					`peer-chat: usage /peer-inbox [open|replies|off]; current mode "${inboxMode}".`,
					"warning",
				);
				return;
			}
			if (!server) {
				ctx.ui.notify(
					"peer-chat: not listening (startup default off). /peer-inbox replies|open enables listening; /invite does too.",
					"info",
				);
				return;
			}
			ctx.ui.notify(
				`peer-chat: inbox mode "${inboxMode}" (replies: only known peers and /invite may start; open: any live peer may start).`,
				"info",
			);
		},
	});

	// One peer needs no list to pick from; several get a select dialog.
	const pickPeer = async (
		ctx: ExtensionContext,
		title: string,
		peers: Array<PeerEntry>,
	): Promise<PeerEntry | undefined> => {
		if (peers.length <= 1) {
			return peers[0];
		}
		const chosen = await ctx.ui.select(
			title,
			peers.map((p) => p.label),
		);
		return chosen ? peers.find((p) => p.label === chosen) : undefined;
	};

	pi.registerCommand("kick", {
		description:
			"Boot a peer out of this chat: /kick (picker) or /kick <label>. Cuts both directions until a human re-invites them.",
		handler: async (args, ctx) => {
			const label = args.trim();
			const peers = listPeers(me?.sessionId ?? "");
			let peer = label ? peers.find((p) => p.label === label) : undefined;
			if (!label) {
				if (!me || !ctx.hasUI) {
					ctx.ui.notify(
						"peer-chat: usage /kick <label> (see /peers)",
						"warning",
					);
					return;
				}
				if (peers.length === 0) {
					ctx.ui.notify("peer-chat: no live peer sessions to kick.", "warning");
					return;
				}
				peer = await pickPeer(ctx, "Kick a peer session", peers);
				if (!peer) {
					return;
				}
				const confirmed = await ctx.ui.confirm(
					`Kick "${peer.label}"?`,
					"This cuts the chat in both directions until you /invite them again.",
				);
				if (!confirmed) {
					return;
				}
			}
			if (!peer) {
				const labels = peers.map((p) => p.label).join(", ") || "(none)";
				ctx.ui.notify(
					`peer-chat: usage /kick <label>. Live peers: ${labels}`,
					"warning",
				);
				return;
			}
			kicked.add(peer.sessionId);
			ledgers.delete(peer.sessionId);
			startedBefore.delete(peer.sessionId);
			knownStarters.delete(peer.sessionId);
			roster.delete(peer.sessionId);
			if (me) {
				try {
					await sendToPeer(
						peer,
						`A human in the "${me.label}" pane removed you from this chat.`,
						{
							contextId: pairContextId(me.sessionId, peer.sessionId),
							notice: true,
						},
					);
				} catch {
					// Peer may already be gone; the local kick stands regardless.
				}
			}
			ctx.ui.notify(
				`peer-chat: kicked "${peer.label}". Both directions are cut until you /invite them again.`,
				"info",
			);
		},
	});

	const sendInvite = async (
		peer: PeerEntry,
		message: string,
	): Promise<string> => {
		const self = me;
		if (!self) throw new Error("this session is not listening yet");
		const contextId = contextFor(peer);
		const ack = await sendWithGrants(
			peer,
			message ||
				`Hi ${peer.label}, ${self.label} opened a chat with you. Share anything relevant you are working on, or ask what you need from them.`,
			{ invite: true },
		);
		if (ack.refused) {
			return `invite to "${peer.label}" refused (${ack.refused}): ${ack.text}`;
		}
		return `invited "${peer.label}" (context ${contextId}, as ${ack.as}): ${ack.text}`;
	};

	pi.registerCommand("invite", {
		description:
			"Invite a peer session into chat: /invite (picker) or /invite <label> [message...]",
		handler: async (args, ctx) => {
			if (!server && !(await startListening(ctx))) return;
			if (!me) return;
			sessionOverride = inboxMode;
			setPeerSendActive(true);
			const trimmed = args.trim();
			if (!trimmed) {
				if (!ctx.hasUI) {
					ctx.ui.notify(
						"Usage: /invite <label> [message...] (see /peers)",
						"warning",
					);
					return;
				}
				const peers = listPeers(me.sessionId);
				if (peers.length === 0) {
					ctx.ui.notify(
						"peer-chat: no live peer sessions. Start another pane with peer-chat loaded, then /peers.",
						"warning",
					);
					return;
				}
				const peer = await pickPeer(ctx, "Invite a peer session", peers);
				if (!peer) {
					return;
				}
				const message = await ctx.ui.input(
					`Invite message to "${peer.label}"`,
					"Blank for a default greeting",
				);
				if (message === undefined) return;
				try {
					ctx.ui.notify(
						`peer-chat: ${await sendInvite(peer, message.trim())}`,
						"info",
					);
				} catch (err) {
					ctx.ui.notify(
						`peer-chat: invite to "${peer.label}" failed: ${errorMessage(err)}`,
						"error",
					);
				}
				return;
			}
			const splitAt = trimmed.indexOf(" ");
			const label = splitAt === -1 ? trimmed : trimmed.slice(0, splitAt);
			const message = splitAt === -1 ? "" : trimmed.slice(splitAt + 1).trim();
			const peer = findPeer(label);
			if (!peer) {
				const labels =
					listPeers(me.sessionId)
						.map((p) => p.label)
						.join(", ") || "(none)";
				ctx.ui.notify(
					`peer-chat: no live peer "${label}". Live peers: ${labels}`,
					"error",
				);
				return;
			}
			try {
				ctx.ui.notify(`peer-chat: ${await sendInvite(peer, message)}`, "info");
			} catch (err) {
				ctx.ui.notify(
					`peer-chat: invite to "${peer.label}" failed: ${errorMessage(err)}`,
					"error",
				);
			}
		},
	});
}
