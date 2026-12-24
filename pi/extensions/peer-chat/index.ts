// Peer chat: attended pi sessions talk with each other over A2A.
// Modules: discovery.ts (roster/files), peer-app.ts (server + grant
// ledger), peer-client.ts (SendMessage transport); this file is the pi
// wiring: opt-in resolution, lifecycle, tool and slash commands.
//
//
// On the wire this is a message-mode A2A agent: SendMessage is acked
// immediately with a Message, the text is injected into the live session
// as a followUp custom message, and the model replies later with its own
// SendMessage in the same contextId.
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import { Box, MouseRegion, Text } from "@earendil-works/pi-tui";
import { formatCharCount, previewOneLine } from "../lib/render-text.ts";
import { toJsonObject } from "../lib/json.ts";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { InboxSetting, PeerEntry } from "./discovery.ts";
import { DISCOVERY_DIR, listPeers, writeDiscoveryFile } from "./discovery.ts";
import type { PeerChatMeta } from "./peer-client.ts";
import { pairContextId, sendToPeer } from "./peer-client.ts";
import type { PeerListening, PeerState } from "./peer-app.ts";
import {
	MAX_TEXT_CHARS,
	clearPeer,
	contextFor,
	createPeerState,
	listenPeerApp,
	sendWithGrants,
} from "./peer-app.ts";

export { DISCOVERY_DIR };
export type { PeerEntry };

const LOOP_CAP = 6;
const PREVIEW_CHARS = 120;
const LABEL_TAIL_CHARS = 6;
const TOKEN_BYTES = 24;

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

interface TextReply {
	content: Array<{ type: "text"; text: string }>;
	details: Record<string, never>;
}

function textReply(text: string): TextReply {
	return { content: [{ type: "text", text }], details: {} };
}

interface PeerMsgDetails {
	from: string;
	contextId: string | undefined;
	invite: boolean;
	text: string | undefined;
}

function parsePeerMsgDetails(details: unknown): PeerMsgDetails {
	const fallback: PeerMsgDetails = {
		from: "unknown peer",
		contextId: undefined,
		invite: false,
		text: undefined,
	};
	const peerChat = toJsonObject(toJsonObject(details)?.peerChat);
	if (!peerChat) {
		return fallback;
	}
	return {
		from: typeof peerChat.from === "string" ? peerChat.from : fallback.from,
		contextId:
			typeof peerChat.contextId === "string" ? peerChat.contextId : undefined,
		invite: peerChat.invite === true,
		text: typeof peerChat.text === "string" ? peerChat.text : undefined,
	};
}

// The dialog returns the chosen string, so duplicate labels are
// disambiguated with cwd:port in the option text and the pick maps
// back by index, never by label lookup.
async function pickPeer(
	ctx: ExtensionContext,
	title: string,
	peers: Array<PeerEntry>,
): Promise<PeerEntry | undefined> {
	if (peers.length <= 1) {
		return peers[0];
	}
	const labels = peers.map((p) => p.label);
	const options = peers.map((p) =>
		labels.filter((l) => l === p.label).length > 1
			? `${p.label} (${p.cwd}:${p.port})`
			: p.label,
	);
	const chosen = await ctx.ui.select(title, options);
	const index = chosen === undefined ? -1 : options.indexOf(chosen);
	return index >= 0 ? peers[index] : undefined;
}

// Session IDs are UUIDv7 (time-ordered), so take the tail, not the
// prefix (prefixes collide across sessions started together).
function fallbackLabel(ctx: ExtensionContext): string {
	return `${path.basename(ctx.cwd)}-${ctx.sessionManager
		.getSessionId()
		.replaceAll("-", "")
		.slice(-LABEL_TAIL_CHARS)}`;
}

export default function (pi: ExtensionAPI): void {
	// Load gating: launched subagent panes carry the local-wire env the
	// launcher sets (and depth 1, as in subagents/agent-tools); peer
	// surface stays off there regardless of how the extension was loaded.
	if (
		process.env.AGENT_LOCAL_PORT !== undefined ||
		process.env.AGENT_INSTANCE_ID !== undefined ||
		process.env.AGENT_DEPTH === "1"
	) {
		return;
	}
	pi.registerFlag("peer-inbox", {
		description: "Peer-chat inbox at startup: off (default), replies, or open",
		type: "string",
	});
	const state: PeerState = createPeerState();
	let listening: PeerListening | null = null;
	let discoveryPath: string | null = null;
	// In-session opt-in from /peer-inbox or /invite; beats the startup
	// default when session_start re-fires (reload) on this instance.
	// Never written back to settings.
	let sessionOverride: InboxSetting | null = null;
	let uiRef: ExtensionContext["ui"] | null = null;

	const setPeerSendActive = (active: boolean): void => {
		try {
			const current = pi.getActiveTools();
			if (current.includes("peer_send") === active) {
				return;
			}
			pi.setActiveTools(
				active
					? [...current, "peer_send"]
					: current.filter((name) => name !== "peer_send"),
			);
		} catch {
			// Hosts without tool-registry access simply never activate it.
		}
	};

	// Collapsed by default with a one-line preview; click (or the
	// global ctrl+o) toggles. Click state is closure-local: Pi rebuilds
	// renderer output on global toggle/invalidate, resetting it to the
	// global expanded state.
	pi.registerMessageRenderer?.("peer-msg", (message, options, theme) => {
		if (typeof message.content !== "string") {
			return undefined;
		}
		const content = message.content;
		const details = parsePeerMsgDetails(message.details);
		const kind = details.invite
			? "peer invite"
			: content.startsWith("[Notice from peer session")
				? "peer notice"
				: "peer message";
		const rawText = details.text ?? content;
		let collapsed = theme.fg(
			"accent",
			`${kind} from "${details.from}"${details.contextId ? ` \u00b7 ${details.contextId}` : ""}`,
		);
		collapsed += theme.fg(
			"toolOutput",
			`: ${previewOneLine(rawText, PREVIEW_CHARS)}`,
		);
		collapsed += theme.fg(
			"dim",
			` \u00b7 ${formatCharCount(rawText.length)} (${options.keyHint("app.tools.expand", "ctrl+o")} or click to expand)`,
		);
		const expandedText = theme.fg("toolOutput", content);
		let expanded = options.expanded;
		const body = new Text(expanded ? expandedText : collapsed, 0, 0);
		const box = new Box(options.outputPad, 1, (t) =>
			theme.bg("customMessageBg", t),
		);
		box.addChild(body);
		return new MouseRegion(box, (event) => {
			if (event.type !== "click" || event.button !== "left") {
				return undefined;
			}
			expanded = !expanded;
			body.setText(expanded ? expandedText : collapsed);
			return { handled: true };
		});
	});

	const deliverInbound = (
		text: string,
		meta: PeerChatMeta,
		contextId: string,
	): void => {
		setPeerSendActive(true);
		const from = meta.fromLabel ?? "unknown peer";
		const waking = state.consecutivePeerTurns < LOOP_CAP;
		if (waking) {
			state.consecutivePeerTurns++;
		}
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
		if (event.source === "interactive") {
			state.consecutivePeerTurns = 0;
		}
	});

	const labelFor = (ctx: ExtensionContext): string =>
		pi.getSessionName()?.trim() || fallbackLabel(ctx);

	const startListening = async (ctx: ExtensionContext): Promise<boolean> => {
		if (listening) {
			return true;
		}
		const sessionId = ctx.sessionManager.getSessionId();
		const label = labelFor(ctx);
		const token = randomBytes(TOKEN_BYTES).toString("hex");
		try {
			listening = await listenPeerApp(label, token, state, {
				onDeliver: deliverInbound,
				onDrop: (message) => uiRef?.notify(message, "warning"),
			});
		} catch (error) {
			ctx.ui.notify(`peer-chat: ${errorMessage(error)}`, "error");
			return false;
		}
		const { port } = listening;

		state.me = {
			label,
			sessionId,
			pid: process.pid,
			port,
			token,
			cwd: ctx.cwd,
			startedAt: Date.now(),
			inbox: state.inboxMode,
		};
		discoveryPath = path.join(DISCOVERY_DIR, `${sessionId}.json`);
		try {
			writeDiscoveryFile(discoveryPath, state.me);
		} catch (error) {
			// Listening with no discovery record is a half-started state
			// (invisible, uninvitable): tear the listener back down.
			const started = listening;
			listening = null;
			state.me = null;
			discoveryPath = null;
			started.server.close();
			ctx.ui.notify(
				`peer-chat: failed to write discovery record: ${errorMessage(error)}`,
				"error",
			);
			return false;
		}
		ctx.ui.notify(
			`peer-chat: listening as "${label}" on 127.0.0.1:${port}`,
			"info",
		);
		return true;
	};

	pi.on("session_info_changed", async (event, ctx) => {
		if (!state.me || !discoveryPath) {
			return;
		}
		const label = event.name?.trim() || fallbackLabel(ctx);
		if (label === state.me.label) {
			return;
		}
		const next = { ...state.me, label };
		writeDiscoveryFile(discoveryPath, next);
		state.me = next;
		listening?.rename(label);
	});

	const stopListening = async (): Promise<void> => {
		if (discoveryPath) {
			rmSync(discoveryPath, { force: true });
		}
		discoveryPath = null;
		state.me = null;
		const current = listening?.server ?? null;
		listening = null;
		if (current) {
			await new Promise<void>((resolve) => {
				current.close(() => resolve());
			});
		}
		setPeerSendActive(false);
	};

	// Startup default only: CLI flag beats the settings.json
	// `peerChat.inbox` value (global pi/settings.json, or a trusted
	// project's .pi/settings.json; Pi's SettingsManager already drops
	// project settings for untrusted projects, so no trust check here).
	// Unset everywhere means off (inert).
	const resolveInboxSetting = (): InboxSetting => {
		const flag = pi.getFlag("peer-inbox");
		if (flag === "off" || flag === "replies" || flag === "open") {
			return flag;
		}
		if (typeof flag === "string" && flag !== "") {
			uiRef?.notify(
				`peer-chat: ignoring invalid --peer-inbox "${flag}"; treating as off.`,
				"warning",
			);
			return "off";
		}
		try {
			const settings = new Map<string, unknown>(
				Object.entries(pi.getSettings()),
			);
			const peerChat = settings.get("peerChat");
			if (
				typeof peerChat === "object" &&
				peerChat !== null &&
				!Array.isArray(peerChat)
			) {
				const inbox: unknown = new Map<string, unknown>(
					Object.entries(peerChat),
				).get("inbox");
				if (inbox === "off" || inbox === "replies" || inbox === "open") {
					return inbox;
				}
			}
		} catch {
			return "off";
		}
		return "off";
	};

	pi.on("session_start", async (_event, ctx) => {
		uiRef = ctx.ui;
		const setting = sessionOverride ?? resolveInboxSetting();
		if (setting === "off") {
			if (listening) {
				await stopListening();
			}
			return;
		}
		state.inboxMode = setting;
		if (listening) {
			// Re-fire while listening: keep the discovery record in
			// sync with the mode the executor enforces.
			if (state.me && state.me.inbox !== state.inboxMode) {
				state.me = { ...state.me, inbox: state.inboxMode };
				if (discoveryPath) {
					writeDiscoveryFile(discoveryPath, state.me);
				}
			}
			return;
		}
		if (await startListening(ctx)) {
			// A prior command opt-in survives a same-instance
			// session_start re-fire with its tool.
			if (sessionOverride !== null) {
				setPeerSendActive(true);
			}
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
			"Send a message to another live pi session with peer-chat enabled. If you hold a reply grant for them this send is a reply and spends it; otherwise it is a new start, which the peer's inbox may refuse (replies-only peers refuse starts from sessions they do not know; a human opens those with /invite). The peer sees the message in its own conversation. Use /peers labels. Send only substantive content or questions, never acknowledgements. Delivery is fire-and-forget: the result confirms queuing, not that the peer replied.",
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
			if (!text) {
				return textReply("peer_send needs non-empty text.");
			}
			if (text.length > MAX_TEXT_CHARS) {
				return textReply(
					`text is too long (${text.length} chars, max ${MAX_TEXT_CHARS}); shorten it.`,
				);
			}
			if (!state.me) {
				return textReply(
					"This session is not listening (peer-chat off). A human enables it with /peer-inbox or /invite.",
				);
			}
			const peers = listPeers(state.me.sessionId);
			const matches = peers.filter((p) => p.label === params?.peer);
			if (matches.length > 1) {
				return textReply(
					`peer_send to "${params?.peer}" refused (ambiguous): ${matches.length} live peer sessions share that label. Ask your human to disambiguate (for example /name one pane, or /kick the spare), then retry.`,
				);
			}
			const peer = matches[0];
			if (!peer) {
				const labels = peers.map((p) => p.label).join(", ") || "(none)";
				return textReply(
					`No live peer session labelled "${params?.peer}". Live peers: ${labels}.`,
				);
			}
			try {
				const ack = await sendWithGrants(state, peer, text, { signal });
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
			} catch (error) {
				const labels =
					listPeers(state.me.sessionId)
						.map((p) => p.label)
						.join(", ") || "(none)";
				return textReply(
					`peer_send to "${peer.label}" failed: ${errorMessage(error)}. Live peers now: ${labels}.`,
				);
			}
		},
	});

	pi.registerCommand("peers", {
		description: "List live peer-chat sessions on this machine",
		handler: async (_args, ctx) => {
			if (!state.me) {
				ctx.ui.notify(
					"peer-chat: not listening; /peer-inbox replies|open or /invite enables it.",
					"warning",
				);
				return;
			}
			const peers = listPeers(state.me.sessionId);
			const lines = peers.length
				? peers
						.map((p) => {
							const l = state.ledgers.get(p.sessionId);
							const kickMark = state.kicked.has(p.sessionId) ? ", kicked" : "";
							const grants = l
								? `, your reply credit ${l.credit}, their reply credit ${l.owed}`
								: "";
							return `  ${p.label}  (port ${p.port}, inbox ${p.inbox ?? "replies"}${grants}${kickMark}, cwd ${p.cwd})`;
						})
						.join("\n")
				: "  (none)";
			ctx.ui.notify(
				`peer-chat: you are "${state.me.label}". Live peers:\n${lines}`,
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
				const previousMode = state.inboxMode;
				state.inboxMode = arg;
				if (!listening) {
					if (!(await startListening(ctx))) {
						state.inboxMode = previousMode;
						return;
					}
					sessionOverride = arg;
				} else if (state.me) {
					sessionOverride = arg;
					state.me = { ...state.me, inbox: state.inboxMode };
					if (discoveryPath) {
						writeDiscoveryFile(discoveryPath, state.me);
					}
				}
				setPeerSendActive(true);
				ctx.ui.notify(
					`peer-chat: inbox mode is now "${state.inboxMode}"; listening as "${state.me?.label}".`,
					"info",
				);
				return;
			}
			if (arg) {
				ctx.ui.notify(
					`peer-chat: usage /peer-inbox [open|replies|off]; current mode "${state.inboxMode}".`,
					"warning",
				);
				return;
			}
			if (!listening) {
				ctx.ui.notify(
					"peer-chat: not listening (startup default off). /peer-inbox replies|open enables listening; /invite does too.",
					"info",
				);
				return;
			}
			ctx.ui.notify(
				`peer-chat: inbox mode "${state.inboxMode}" (replies: only known peers and /invite may start; open: any live peer may start).`,
				"info",
			);
		},
	});

	pi.registerCommand("kick", {
		description:
			"Boot a peer out of this chat: /kick (picker) or /kick <label>. Cuts both directions until a human re-invites them.",
		handler: async (args, ctx) => {
			const label = args.trim();
			if (!state.me) {
				ctx.ui.notify(
					"peer-chat: not listening; /peer-inbox replies|open or /invite enables it (see /peers).",
					"warning",
				);
				return;
			}
			const peers = listPeers(state.me.sessionId);
			let peer = label ? peers.find((p) => p.label === label) : undefined;
			if (label && peers.filter((p) => p.label === label).length > 1) {
				ctx.ui.notify(
					`peer-chat: "${label}" matches several live peers; run /kick with no args and pick from the list.`,
					"warning",
				);
				return;
			}
			if (!label) {
				if (!ctx.hasUI) {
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
			clearPeer(state, peer.sessionId);
			if (state.me) {
				try {
					await sendToPeer(
						state.me,
						peer,
						`A human in the "${state.me.label}" pane removed you from this chat.`,
						{
							contextId: pairContextId(state.me.sessionId, peer.sessionId),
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
		const self = state.me;
		if (!self) {
			throw new Error("this session is not listening yet");
		}
		const contextId = contextFor(state, peer);
		const ack = await sendWithGrants(
			state,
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
			if (!listening && !(await startListening(ctx))) {
				return;
			}
			if (!state.me) {
				return;
			}
			sessionOverride = state.inboxMode;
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
				const peers = listPeers(state.me.sessionId);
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
				if (message === undefined) {
					return;
				}
				try {
					ctx.ui.notify(
						`peer-chat: ${await sendInvite(peer, message.trim())}`,
						"info",
					);
				} catch (error) {
					ctx.ui.notify(
						`peer-chat: invite to "${peer.label}" failed: ${errorMessage(error)}`,
						"error",
					);
				}
				return;
			}
			const splitAt = trimmed.indexOf(" ");
			const label = splitAt === -1 ? trimmed : trimmed.slice(0, splitAt);
			const message = splitAt === -1 ? "" : trimmed.slice(splitAt + 1).trim();
			// Labels may contain spaces (/name is verbatim) or collide.
			// A typed first token that is a label prefix, or that matches
			// several peers, cannot be resolved honestly: refuse and
			// send the human to the picker instead of guessing.
			const rosterNow = listPeers(state.me.sessionId);
			const exact = rosterNow.filter((p) => p.label === label);
			const spaced = rosterNow.filter((p) => p.label.startsWith(`${label} `));
			if (exact.length > 1 || spaced.length > 0) {
				const why =
					spaced.length > 0
						? `it is the start of the spaced label${spaced.length > 1 ? "s" : ""} ${spaced.map((p) => `"${p.label}"`).join(", ")}`
						: "several live peers share that label";
				ctx.ui.notify(
					`peer-chat: "${label}" is ambiguous (${why}); the typed form cannot address it. Run /invite with no args and pick from the list.`,
					"warning",
				);
				return;
			}
			const peer = exact.length === 1 ? exact[0] : undefined;
			if (!peer) {
				const labels = rosterNow.map((p) => p.label).join(", ") || "(none)";
				ctx.ui.notify(
					`peer-chat: no live peer "${label}". Live peers: ${labels}`,
					"error",
				);
				return;
			}
			try {
				ctx.ui.notify(`peer-chat: ${await sendInvite(peer, message)}`, "info");
			} catch (error) {
				ctx.ui.notify(
					`peer-chat: invite to "${peer.label}" failed: ${errorMessage(error)}`,
					"error",
				);
			}
		},
	});
}
