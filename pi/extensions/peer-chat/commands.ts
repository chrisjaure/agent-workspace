// Slash commands for peer-chat: /peers, /peer-inbox, /kick, /invite.
// Listening lifecycle, discovery records, and the peer_send tool live in
// index.ts; this module reaches that state only through PeerCommandDeps.
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { InboxSetting, PeerEntry } from "./discovery.ts";
import { listPeers } from "./discovery.ts";
import { pairContextId, sendToPeer } from "./peer-client.ts";
import type { PeerState } from "./peer-app.ts";
import { clearPeer, contextFor, sendWithGrants } from "./peer-app.ts";

export interface PeerCommandDeps {
	state: PeerState;
	isListening: () => boolean;
	startListening: (ctx: ExtensionContext) => Promise<boolean>;
	stopListening: () => Promise<void>;
	setPeerSendActive: (active: boolean) => void;
	setSessionOverride: (setting: InboxSetting) => void;
	// Rewrite the discovery record after state.me was updated in place
	// (index.ts owns the path); no-op when nothing is listening.
	syncDiscoveryInbox: () => void;
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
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

export function registerPeerCommands(
	pi: ExtensionAPI,
	deps: PeerCommandDeps,
): void {
	const { state } = deps;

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
				deps.setSessionOverride("off");
				await deps.stopListening();
				ctx.ui.notify(
					"peer-chat: inbox off; not listening. /peer-inbox replies|open or /invite re-enables.",
					"info",
				);
				return;
			}
			if (arg === "open" || arg === "replies") {
				const previousMode = state.inboxMode;
				state.inboxMode = arg;
				if (!deps.isListening()) {
					if (!(await deps.startListening(ctx))) {
						state.inboxMode = previousMode;
						return;
					}
					deps.setSessionOverride(arg);
				} else if (state.me) {
					deps.setSessionOverride(arg);
					state.me = { ...state.me, inbox: state.inboxMode };
					deps.syncDiscoveryInbox();
				}
				deps.setPeerSendActive(true);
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
			if (!deps.isListening()) {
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

	pi.registerCommand("invite", {
		description:
			"Invite a peer session into chat: /invite (picker) or /invite <label> [message...]",
		handler: async (args, ctx) => {
			if (!deps.isListening() && !(await deps.startListening(ctx))) {
				return;
			}
			if (!state.me) {
				return;
			}
			deps.setSessionOverride(state.inboxMode);
			deps.setPeerSendActive(true);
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
