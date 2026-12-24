// Peer client: one fire-and-forget SendMessage to a listening peer.
// Pure transport; grant decisions live in peer-app.ts.
import { createHash, randomUUID } from "node:crypto";
import { Role } from "@a2a-js/sdk";
import type { Message } from "@a2a-js/sdk";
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
import type { PeerEntry } from "./discovery.ts";

const SEND_TIMEOUT_MS = 5000;
const CONTEXT_ID_HASH_CHARS = 12;
const CARD_RETRY_DELAY_MS = 50;

export interface PeerChatMeta {
	fromLabel?: string;
	fromSessionId?: string;
	contextId?: string;
	invite?: boolean;
	as?: "start" | "reply";
	refused?: string;
	/** System-style notice (kick): delivered without touching the ledger. */
	notice?: boolean;
	queued?: boolean;
}

export function parsePeerChatMeta(value: unknown): PeerChatMeta {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return {};
	}
	const fields = new Map<string, unknown>(Object.entries(value));
	const meta: PeerChatMeta = {};
	const fromLabel = fields.get("fromLabel");
	const fromSessionId = fields.get("fromSessionId");
	const contextId = fields.get("contextId");
	const invite = fields.get("invite");
	const as = fields.get("as");
	const refused = fields.get("refused");
	const notice = fields.get("notice");
	const queued = fields.get("queued");
	if (typeof fromLabel === "string") {
		meta.fromLabel = fromLabel;
	}
	if (typeof fromSessionId === "string") {
		meta.fromSessionId = fromSessionId;
	}
	if (typeof contextId === "string") {
		meta.contextId = contextId;
	}
	if (typeof invite === "boolean") {
		meta.invite = invite;
	}
	if (as === "start" || as === "reply") {
		meta.as = as;
	}
	if (typeof refused === "string") {
		meta.refused = refused;
	}
	if (typeof notice === "boolean") {
		meta.notice = notice;
	}
	if (typeof queued === "boolean") {
		meta.queued = queued;
	}
	return meta;
}

export function pairContextId(a: string, b: string): string {
	// Hash the full pair: session IDs are time-ordered (UUIDv7), so any
	// prefix slice collides for sessions started in the same millisecond.
	const [x, y] = [a, b].sort();
	const hash = createHash("sha256")
		.update(`${x}:${y}`)
		.digest("hex")
		.slice(0, CONTEXT_ID_HASH_CHARS);
	return `chat-${hash}`;
}

export async function sendToPeer(
	me: PeerEntry,
	peer: PeerEntry,
	text: string,
	meta: PeerChatMeta,
	signal?: AbortSignal,
): Promise<{ text: string; refused?: string }> {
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
			setTimeout(resolve, CARD_RETRY_DELAY_MS);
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
		const refused = parsePeerChatMeta(result.metadata?.peerChat).refused;
		return { text: ack || "queued", refused };
	}
	return { text: "queued" };
}
