// Peer server and grant economy: message-mode A2A endpoint plus the
// per-pair ledger both directions. State is an explicit object created
// per extension instance (no module globals), so concurrent sessions
// in one process stay independent.
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import { Role } from "@a2a-js/sdk";
import type { AgentCard } from "@a2a-js/sdk";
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
import type { InboxMode, PeerEntry } from "./discovery.ts";
import { listPeers } from "./discovery.ts";
import type { PeerChatMeta } from "./peer-client.ts";
import { pairContextId, parsePeerChatMeta, sendToPeer } from "./peer-client.ts";

// PI_PEER_PORT_BASE overrides the bind range start (tests use a range
// disjoint from the subagent launcher's, which also probes from 9921;
// parallel test files otherwise race for the same ports). The default
// range is disjoint from the launcher's 9921..9999: a peer listener
// squatting on a launcher port would look like a foreign pane there.
const FALLBACK_PORT_BASE = 10_021;
const HIGHEST_PORT = 65_535;
const HTTP_STATUS_UNAUTHORIZED = 401;
const PORT_BASE = ((): number => {
	const parsed = Number(process.env.PI_PEER_PORT_BASE);
	return Number.isInteger(parsed) && parsed >= 1 && parsed <= HIGHEST_PORT
		? parsed
		: FALLBACK_PORT_BASE;
})();
const PORT_SPAN = 100;
export const MAX_TEXT_CHARS = 8000;

interface PeerLedger {
	/** Reply grants this session may spend sending to the peer. */
	credit: number;
	/** Reply grants the peer may spend sending to this session. */
	owed: number;
}

export interface PeerState {
	me: PeerEntry | null;
	/** peer sessionId -> contextId */
	roster: Map<string, string>;
	/** Grant economy, local per-pair ledger derived from observed traffic. */
	ledgers: Map<string, PeerLedger>;
	/** Peers we successfully started to. */
	startedBefore: Set<string>;
	/** Peers whose starts we accepted. */
	knownStarters: Set<string>;
	// Scope: sessionId binding stops label spoofing and ledger splitting,
	// it is not authentication. A same-uid process can read every
	// discovery token and claim any sessionId (borrowing knownStarter
	// status or injecting notices); defending that needs a different
	// boundary (separate uids or out-of-band per-pair secrets).
	/** Peer sessionIds a human booted from this chat. */
	kicked: Set<string>;
	inboxMode: InboxMode;
	consecutivePeerTurns: number;
}

export function createPeerState(): PeerState {
	return {
		me: null,
		roster: new Map(),
		ledgers: new Map(),
		startedBefore: new Set(),
		knownStarters: new Set(),
		kicked: new Set(),
		inboxMode: "replies",
		consecutivePeerTurns: 0,
	};
}

export function ledgerFor(state: PeerState, peerSessionId: string): PeerLedger {
	let entry = state.ledgers.get(peerSessionId);
	if (!entry) {
		entry = { credit: 0, owed: 0 };
		state.ledgers.set(peerSessionId, entry);
	}
	return entry;
}

export function contextFor(state: PeerState, peer: PeerEntry): string {
	if (!state.me) {
		return pairContextId(peer.sessionId, peer.sessionId);
	}
	let ctxId = state.roster.get(peer.sessionId);
	if (!ctxId) {
		ctxId = pairContextId(state.me.sessionId, peer.sessionId);
		state.roster.set(peer.sessionId, ctxId);
	}
	return ctxId;
}

export function clearPeer(state: PeerState, peerSessionId: string): void {
	state.kicked.add(peerSessionId);
	state.ledgers.delete(peerSessionId);
	state.startedBefore.delete(peerSessionId);
	state.knownStarters.delete(peerSessionId);
	state.roster.delete(peerSessionId);
}

function bearerAuth(token: string) {
	return (req: Request, res: Response, next: NextFunction) => {
		const header = String(req.headers.authorization ?? "");
		const provided = header.startsWith("Bearer ")
			? header.slice("Bearer ".length)
			: "";
		const a = Buffer.from(provided);
		const b = Buffer.from(token);
		if (a.length !== b.length || !timingSafeEqual(a, b)) {
			res.status(HTTP_STATUS_UNAUTHORIZED).json({
				jsonrpc: "2.0",
				id: null,
				error: { code: -32_004, message: "unauthorized" },
			});
			return;
		}
		next();
	};
}

// Send under the grant economy: a send spending held credit is a reply
// (mints nothing); any other send is a start (mints one reply grant
// for the peer). A replies-mode peer we never started to cannot be
// started by the model: refused locally so the reason is visible.
export async function sendWithGrants(
	state: PeerState,
	peer: PeerEntry,
	text: string,
	opts: { invite?: boolean; signal?: AbortSignal },
): Promise<{ text: string; refused?: string; as: "start" | "reply" }> {
	if (!state.me) {
		throw new Error("this session is not listening yet");
	}
	if (state.kicked.has(peer.sessionId) && !opts.invite) {
		return { text: "refused", refused: "kicked", as: "start" };
	}
	const ledger = ledgerFor(state, peer.sessionId);
	const isReply = ledger.credit > 0;
	if (!isReply && !opts.invite) {
		const peerMode = peer.inbox ?? "replies";
		if (peerMode === "replies" && !state.startedBefore.has(peer.sessionId)) {
			return {
				text: "refused",
				refused: "replies-only",
				as: "start",
			};
		}
	}
	const as = isReply ? "reply" : "start";
	if (isReply) {
		ledger.credit--;
	}
	try {
		const ack = await sendToPeer(
			state.me,
			peer,
			text,
			{
				contextId: contextFor(state, peer),
				invite: opts.invite ?? false,
				as,
			},
			opts.signal,
		);
		if (ack.refused) {
			if (isReply) {
				ledger.credit++;
			}
			return { text: ack.text, refused: ack.refused, as };
		}
		if (as === "start") {
			ledger.owed++;
			state.startedBefore.add(peer.sessionId);
		}
		if (opts.invite) {
			state.kicked.delete(peer.sessionId);
		}
		return { text: ack.text, as };
	} catch (error) {
		if (isReply) {
			ledger.credit++;
		}
		throw error;
	}
}

export interface PeerServerHooks {
	onDeliver: (text: string, meta: PeerChatMeta, contextId: string) => void;
	onDrop: (message: string) => void;
}

function createPeerApp(
	label: string,
	token: string,
	state: PeerState,
	hooks: PeerServerHooks,
): { app: Express; card: AgentCard } {
	const selfLabel = (): string => state.me?.label ?? label;
	const executor: AgentExecutor = {
		async execute(requestContext, eventBus) {
			const msg = requestContext.userMessage;
			const text = msg.parts
				.map((p) => (p.content?.$case === "text" ? p.content.value : ""))
				.filter(Boolean)
				.join("\n")
				.slice(0, MAX_TEXT_CHARS);
			const meta = parsePeerChatMeta(msg.metadata?.peerChat);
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
				? listPeers(state.me?.sessionId ?? "").find(
						(p) => p.sessionId === senderId,
					)
				: undefined;
			const fromLabel = senderEntry?.label ?? meta.fromLabel ?? "unknown peer";
			const identifiedMeta: PeerChatMeta = { ...meta, fromLabel };
			if (senderId) {
				state.roster.set(senderId, contextId);
			}
			const ackMessage = (value: string, peerChatMeta: PeerChatMeta) =>
				AgentEvent.message({
					messageId: randomUUID(),
					contextId,
					taskId: "",
					role: Role.ROLE_AGENT,
					parts: [
						{
							content: { $case: "text", value },
							metadata: {},
							filename: "",
							mediaType: "text/plain",
						},
					],
					metadata: { peerChat: peerChatMeta },
					extensions: [],
					referenceTaskIds: msg.taskId ? [msg.taskId] : [],
				});
			// Receiver backstop: this ledger is authoritative over the
			// sender's claimed start/reply. Owed grant present => this
			// is a reply (spend it); otherwise it is a start, allowed
			// only in open mode, by a known starter, or by /invite.
			// No sessionId means no ledger identity to charge: refuse
			// before notice handling so kicks cannot be evaded by
			// omitting it.
			if (!senderId) {
				hooks.onDrop(
					`peer-chat: dropped a message with no peer session identity (claimed "${fromLabel}")`,
				);
				eventBus.publish(
					ackMessage(
						`refused (unidentified): peer messages must carry the sender session id`,
						{ refused: "unidentified", fromLabel: selfLabel() },
					),
				);
				return;
			}
			if (meta.notice) {
				hooks.onDeliver(text, identifiedMeta, contextId);
				eventBus.publish(
					ackMessage("notice delivered", { fromLabel: selfLabel() }),
				);
				return;
			}
			const ledger = ledgerFor(state, senderId);
			let refused: string | undefined;
			if (state.kicked.has(senderId)) {
				refused = "kicked";
			} else if (ledger.owed > 0) {
				ledger.owed--;
			} else if (
				state.inboxMode === "replies" &&
				!meta.invite &&
				!state.knownStarters.has(senderId)
			) {
				refused = "replies-only";
			} else {
				ledger.credit++;
				ledger.owed = 0;
				state.knownStarters.add(senderId);
			}
			if (refused) {
				hooks.onDrop(
					refused === "kicked"
						? `peer-chat: dropped a message from kicked peer "${fromLabel}"`
						: `peer-chat: dropped a start from "${fromLabel}" (replies-only; use /invite or /peer-inbox open)`,
				);
				eventBus.publish(
					ackMessage(
						refused === "kicked"
							? `refused (kicked): a human in ${selfLabel()}'s pane removed this chat; stop sending until a human re-opens it`
							: `refused (${refused}): ${selfLabel()} only accepts replies or starts from known peers`,
						{ refused, fromLabel: selfLabel() },
					),
				);
				return;
			}
			hooks.onDeliver(text, identifiedMeta, contextId);
			eventBus.publish(
				ackMessage(`queued for ${selfLabel()} to read in its live session`, {
					queued: true,
					fromLabel: selfLabel(),
				}),
			);
		},
		async cancelTask() {
			// Message-mode: nothing runs server-side to cancel.
		},
	};

	const card: AgentCard = {
		name: label,
		description: "An attended pi session reachable for peer chat over A2A",
		supportedInterfaces: [
			{
				// Placeholder: listenPeerApp stamps the bound port before
				// the server can answer, so the card never misadvertises.
				url: "http://127.0.0.1:0/",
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
	// Callers read it from the same-uid discovery files.
	app.use("/.well-known/agent-card.json", cardHandler);
	app.use(bearerAuth(token));
	app.use(express.json({ limit: 1_048_576 }));
	app.use(
		jsonRpcHandler({
			requestHandler,
			userBuilder: UserBuilder.noAuthentication,
		}),
	);
	return { app, card };
}

export interface PeerListening {
	server: Server;
	port: number;
	/** Reflect a /name change in the advertised AgentCard. */
	rename: (label: string) => void;
}

function listenOnce(app: Express, port: number): Promise<Server> {
	return new Promise<Server>((resolve, reject) => {
		// Not app.listen's callback: express fires it even when the bind
		// then fails EADDRINUSE, which would resolve onto an occupied port.
		// Detach the opposite listener on settle: a leftover once-error
		// would swallow the first post-listen error and leave the next
		// one with no listener (process crash).
		const srv = app.listen(port, "127.0.0.1");
		const onError = (err: Error): void => {
			srv.off("listening", onListening);
			reject(err);
		};
		const onListening = (): void => {
			srv.off("error", onError);
			resolve(srv);
		};
		srv.once("listening", onListening);
		srv.once("error", onError);
	});
}

// Bind-retry: try each port in the range in turn, stamping the card
// URL with the port that actually bound, so an EADDRINUSE retry never
// advertises a port this session is not on.
export async function listenPeerApp(
	label: string,
	token: string,
	state: PeerState,
	hooks: PeerServerHooks,
): Promise<PeerListening> {
	const { app, card } = createPeerApp(label, token, state, hooks);
	const iface = card.supportedInterfaces[0];
	let lastError: unknown;
	for (let port = PORT_BASE; port < PORT_BASE + PORT_SPAN; port++) {
		if (iface) {
			iface.url = `http://127.0.0.1:${port}/`;
		}
		try {
			const server = await listenOnce(app, port);
			return {
				server,
				port,
				rename: (name) => {
					card.name = name;
				},
			};
		} catch (error) {
			lastError = error;
			if (!(
				error instanceof Error &&
				"code" in error &&
				error.code === "EADDRINUSE"
			)) {
				throw error;
			}
		}
	}
	throw new Error(
		`no free port in ${PORT_BASE}..${PORT_BASE + PORT_SPAN - 1}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
	);
}
