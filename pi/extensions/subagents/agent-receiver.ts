// Agent receiver: serves A2A tasks (@a2a-js/sdk) by injecting them into
// this host TUI session, so the task, tool calls, and reply are all visible
// in the agent's own pane. The receiver is layered under
// pi/extensions/subagents/: job-engine.ts (transport-agnostic job
// serialization, reply attribution, deadlines, abort/budget semantics),
// executor.ts (SDK AgentExecutor adapter over the engine), server.ts
// (Express transport: Agent Card + bearer auth + JSON-RPC handler), and
// client.ts (programmatic client primitives used by agent-tools.ts).
// This file keeps the `agent-definition` permission authorizer link and
// wires the engine to the Pi host session (branch reads, dispatch, abort,
// turn/settle events, last-seen heartbeat touches).
//
// This extension auto-loads in every session but the HTTP receiver stays
// inert unless the launcher set AGENT_A2A_PORT (launcher-owned allocation;
// caller environment from a calling agent is never trusted for the port).
// When AGENT_TOKEN is set (launcher-generated per instance), RPC calls must
// carry `Authorization: Bearer <token>`; the Agent Card stays open on
// loopback for launcher readiness checks.
//
// The authorizer link registers in every session; outside a launched agent
// it always defers, so root-session behavior is unchanged.
import { readFileSync, realpathSync, statSync, utimesSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { REQUEST_INPUT_TOOL } from "./definition.ts";
import { HostSessionJobEngine } from "./job-engine.ts";
import type { HostSession, JobContentPart } from "./job-engine.ts";
import { HostSessionExecutor } from "./executor.ts";
import type { AttachmentRef } from "./executor.ts";
import {
	createSubagentApp,
	DEFAULT_MAX_BODY_BYTES,
	listenSubagentServer,
} from "./server.ts";

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

// --- agent-definition authorizer link (slice 4) ---
// Per-agent permission scoping through pi-permission-system's authorizer
// chain (activated by `authorizerChain` in the workspace permission
// config). Only launcher-set env counts: AGENT_TOOLS is the definition's
// compiled tool list (patterns allowed). Every launched pane is
// unattended (there is no attended/persona mode), so:
//   declared tool        -> allow (config deny rules still decided first;
//                           the chain owner caps allows on path/external
//                           surfaces down to defer regardless)
//   path/external asks   -> deny fast (an unattended prompt would hang
//                           the sync caller)
//   undeclared tool      -> deny fast with a teaching reason
// Root sessions (no launcher env) always defer.
function toolPatternMatches(pattern: string, toolName: string): boolean {
	if (!pattern.includes("*")) {
		return pattern === toolName;
	}
	const source = pattern
		.split("*")
		.map((part) => part.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
		.join(".*");
	return new RegExp(`^${source}$`).test(toolName);
}

function isPathFamilySurface(surface: string | undefined): boolean {
	if (!surface) {
		return true;
	}
	return (
		surface === "path" ||
		surface.startsWith("path_") ||
		surface === "external_directory" ||
		surface.startsWith("external_directory_")
	);
}

interface AuthorizerDetails {
	toolName?: unknown;
	surface?: unknown;
	accessIntent?: { surface?: unknown };
}

type AuthorizerDecision =
	| { kind: "allow" }
	| { kind: "defer" }
	| { kind: "deny"; reason: string };

async function agentDefinitionAuthorize(
	details: AuthorizerDetails,
): Promise<AuthorizerDecision> {
	if (!process.env.AGENT_A2A_PORT) {
		return { kind: "defer" };
	}
	const toolName: string = asString(details?.toolName) ?? "";
	const surface: string | undefined =
		asString(details?.accessIntent?.surface) ?? asString(details?.surface);
	if (isPathFamilySurface(surface)) {
		return {
			kind: "deny",
			reason:
				"path/external-directory access needs human approval, and launched subagents fail fast instead of prompting (the caller is blocked waiting for a reply)",
		};
	}
	// request_input is always available to launched subagents: explicit
	// allowlists get it appended at compile time, and no-allowlist
	// definitions (empty AGENT_TOOLS) must not deny the ask tool.
	if (toolName === REQUEST_INPUT_TOOL) {
		return { kind: "allow" };
	}
	const declared = (process.env.AGENT_TOOLS || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (toolName && declared.some((p) => toolPatternMatches(p, toolName))) {
		return { kind: "allow" };
	}
	return {
		kind: "deny",
		reason: `tool '${toolName || surface || "unknown"}' is not in this agent definition's tools, and launched subagents fail fast instead of prompting`,
	};
}

// Registration is scoped to one session generation: the permission
// service (and its authorizer registry) is rebuilt per generation, while
// this module can outlive it inside one Pi process (/new, /resume,
// /reload rebind extensions without re-evaluating modules). A
// process-wide latch would therefore skip registration in every later
// generation and log authorizer_chain_unregistered_link on each ask.
// Track the session the link is registered in, dispose on shutdown, and
// re-register per generation; repeat `permissions:ready` emissions
// within one generation stay idempotent.
let registeredSessionId: string | null = null;
/** Serializes permissions:ready handling so overlapping emissions cannot race registration. */
let permissionsReadyChain: Promise<void> = Promise.resolve();
let disposeAuthorizer: (() => void) | undefined;
/** This node's permissions service, captured for attachment policy checks. */
let permissionService: PermissionServiceLike | undefined;

function clearAuthorizerRegistration(): void {
	const dispose = disposeAuthorizer;
	registeredSessionId = null;
	disposeAuthorizer = undefined;
	permissionService = undefined;
	try {
		dispose?.();
	} catch {
		// already disposed; nothing to clean up
	}
}

interface PermissionServiceLike {
	registerAuthorizer: (
		name: string,
		fn: (details: AuthorizerDetails) => Promise<AuthorizerDecision>,
	) => (() => void) | void;
	checkPermission?: (
		surface: string,
		value?: string,
		agentName?: string,
	) => { state?: unknown } | undefined;
}

function isSessionGetter(
	value: unknown,
): value is (id: string) => PermissionServiceLike | undefined {
	return typeof value === "function";
}

function isPermissionService(value: unknown): value is PermissionServiceLike {
	return (
		typeof value === "object" &&
		value !== null &&
		"registerAuthorizer" in value &&
		typeof value.registerAuthorizer === "function"
	);
}

function registerAgentDefinitionLink(pi: ExtensionAPI) {
	pi.on("session_shutdown", () => clearAuthorizerRegistration());
	pi.events.on("permissions:ready", (data: unknown) => {
		permissionsReadyChain = permissionsReadyChain
			.catch(() => undefined)
			.then(() => onPermissionsReady(data));
	});
}

async function onPermissionsReady(data: unknown): Promise<void> {
	const sessionId =
		typeof data === "object" &&
		data !== null &&
		"sessionId" in data &&
		typeof data.sessionId === "string"
			? data.sessionId
			: undefined;
	if (!sessionId || registeredSessionId === sessionId) {
		return;
	}
	// A stale registration from an earlier generation of this process:
	// its registry is gone, so release it before registering anew.
	if (registeredSessionId !== null) {
		clearAuthorizerRegistration();
	}
	let service: PermissionServiceLike | undefined;
	try {
		// Non-literal specifier: the package lives in the npm extensions
		// tree, not in this agent dir's resolution path (runtime loads
		// it from pi's own module resolution).
		const specifier: string = "@gotgenes/pi-permission-system";
		const mod: unknown = await import(specifier);
		if (
			typeof mod === "object" &&
			mod !== null &&
			"getPermissionsService" in mod &&
			isSessionGetter(mod.getPermissionsService)
		) {
			const candidate = mod.getPermissionsService(sessionId);
			if (isPermissionService(candidate)) {
				service = candidate;
			}
		}
	} catch {
		// fall through to the session-services registry below
	}
	if (!service) {
		try {
			const key = Symbol.for("@gotgenes/pi-permission-system:session-services");
			const registry: unknown = Object.getOwnPropertyDescriptor(
				globalThis,
				key,
			)?.value;
			let candidate: unknown;
			if (
				typeof registry === "object" &&
				registry !== null &&
				"get" in registry &&
				isSessionGetter(registry.get)
			) {
				candidate = registry.get.call(registry, sessionId);
			} else if (typeof registry === "object" && registry !== null) {
				candidate = Object.entries(registry).find(
					([k]) => k === sessionId,
				)?.[1];
			}
			if (isPermissionService(candidate)) {
				service = candidate;
			}
		} catch {
			// leave service undefined; registration below is skipped
		}
	}
	if (!service) {
		return;
	}
	permissionService = service;
	try {
		const dispose = service.registerAuthorizer(
			"agent-definition",
			agentDefinitionAuthorize,
		);
		// Registration can land after a generation switch raced this
		// handler; only claim the session if we are still current.
		if (registeredSessionId === null) {
			registeredSessionId = sessionId;
			disposeAuthorizer = typeof dispose === "function" ? dispose : undefined;
		} else if (typeof dispose === "function") {
			// Duplicate emission registered alongside the current one;
			// drop ours so exactly one link serves the session.
			try {
				dispose();
			} catch {
				// already disposed; nothing to clean up
			}
		}
	} catch {
		// Duplicate name in this node's registry (ready fires twice per
		// docs, and concurrent emissions can race the check above); the
		// existing link keeps serving this session.
		if (registeredSessionId === null) {
			registeredSessionId = sessionId;
		}
	}
}

// --- attachment materialization (receiver-reads-by-path) ---
//
// Attachment `url` parts carry file:// paths, never bytes. The receiver
// resolves symlinks FIRST (a lexical /tmp path can canonicalize outside the
// allowed tree, and the permission layer's lexical allow would otherwise
// win), then policy-checks the canonical path against the same directional
// surfaces the pane's own `read` tool is gated by: in-cwd `path_read`,
// out-of-cwd `external_directory_read`. Only an exact `allow` proceeds;
// `deny`, `ask` (unattended pane: prompting would stall the caller), and an
// unresolvable permissions service all reject fail-closed. This keeps
// attachments at parity with `read` instead of inventing a second policy.

export const MAX_ATTACHMENT_COUNT = 8;
export const MAX_ATTACHMENT_BYTES = 524_288;
export const MAX_ATTACHMENTS_TOTAL_BYTES = 1_048_576;
const DEFAULT_JOB_TIMEOUT_MS = 240_000;

const ATTACHMENT_IMAGE_MIME = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);

export interface AttachmentPolicy {
	cwd: string;
	agentName?: string;
	checkPermission?: (
		surface: string,
		value?: string,
		agentName?: string,
	) => { state?: unknown } | undefined;
}

export function materializeAttachments(
	files: Array<AttachmentRef>,
	policy: AttachmentPolicy,
): Array<JobContentPart> {
	if (files.length > MAX_ATTACHMENT_COUNT) {
		throw new Error(
			`too many attachments (${files.length} > ${MAX_ATTACHMENT_COUNT})`,
		);
	}
	let cwdReal = policy.cwd;
	try {
		cwdReal = realpathSync(policy.cwd);
	} catch {
		// cwd vanished; keep the lexical path for policy checks
	}
	const parts: Array<JobContentPart> = [];
	let total = 0;
	for (const f of files) {
		let lexical: string;
		try {
			lexical = fileURLToPath(f.url);
		} catch {
			throw new Error(`attachment is not a file:// url: ${f.url}`);
		}
		let resolved: string;
		try {
			resolved = realpathSync(lexical);
		} catch {
			throw new Error(`attachment not found: ${lexical}`);
		}
		const inside =
			resolved === cwdReal || resolved.startsWith(cwdReal + path.sep);
		const surface = inside ? "path_read" : "external_directory_read";
		const state = policy.checkPermission?.(
			surface,
			resolved,
			policy.agentName,
		)?.state;
		if (state !== "allow") {
			throw new Error(
				`attachment denied by permission policy (${surface}=${typeof state === "string" ? state : "unavailable"}): ${resolved}`,
			);
		}
		const size = statSync(resolved).size;
		if (size > MAX_ATTACHMENT_BYTES) {
			throw new Error(
				`attachment too large (${size} > ${MAX_ATTACHMENT_BYTES} bytes): ${resolved}`,
			);
		}
		total += size;
		if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
			throw new Error(
				`attachments exceed total size cap (${MAX_ATTACHMENTS_TOTAL_BYTES} bytes)`,
			);
		}
		const bytes = readFileSync(resolved);
		if (ATTACHMENT_IMAGE_MIME.has(f.mediaType)) {
			parts.push({
				type: "image",
				data: bytes.toString("base64"),
				mimeType: f.mediaType,
			});
			continue;
		}
		if (bytes.includes(0)) {
			throw new Error(`attachment is binary, not text or image: ${resolved}`);
		}
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			throw new Error(`attachment is not valid UTF-8 text: ${resolved}`);
		}
		parts.push({
			type: "text",
			text: `<file name="${resolved}">\n${text}\n</file>`,
		});
	}
	return parts;
}

function requestInputReply(text: string) {
	return { content: [{ type: "text" as const, text }], details: {} };
}

// --- receiver wiring ---
export default function (pi: ExtensionAPI): void {
	registerAgentDefinitionLink(pi);
	const port = Number(process.env.AGENT_A2A_PORT || 0);
	if (!port) {
		return;
	}
	const name = process.env.AGENT_NAME || "agent";
	const description = process.env.AGENT_DESCRIPTION || "";
	const authToken = process.env.AGENT_TOKEN || "";
	const jobTimeoutMs = Number(
		process.env.AGENT_JOB_TIMEOUT_MS || DEFAULT_JOB_TIMEOUT_MS,
	);
	const maxTurns = Number(process.env.AGENT_MAX_TURNS || 0); // 0 = unlimited
	// Launcher registry file for ephemeral instances: touched on each task
	// (and heartbeat while a task runs) so the launcher's lazy reap only
	// closes panes that are genuinely idle.
	const lastSeenFile = process.env.AGENT_LAST_SEEN_FILE || "";
	let ctxRef: ExtensionContext | null = null;
	let server: Server | null = null;

	const host: HostSession = {
		branch: () => {
			try {
				return ctxRef?.sessionManager?.getBranch?.() ?? [];
			} catch {
				return [];
			}
		},
		dispatch: (content: string | Array<JobContentPart>) => {
			pi.sendUserMessage(content, { deliverAs: "followUp" });
		},
		abort: () => {
			try {
				ctxRef?.abort?.();
			} catch {
				// session already gone; abort is best-effort
			}
		},
		touchActivity: () => {
			if (!lastSeenFile) {
				return;
			}
			try {
				utimesSync(lastSeenFile, new Date(), new Date());
			} catch {
				// heartbeat is advisory; a failed touch only risks an early reap
			}
		},
	};
	const engine = new HostSessionJobEngine({ host, jobTimeoutMs, maxTurns });

	// Subagent-to-caller channel: recording a question pauses the active
	// job at the next turn boundary (engine turns it into an
	// input-required task outcome); the caller answers by resuming the
	// same A2A task. Registered only in launched panes (port gate above);
	// the launcher appends this tool to every explicit allowlist.
	const MAX_QUESTION_CHARS = 10_000;
	pi.registerTool({
		name: REQUEST_INPUT_TOOL,
		label: "Request Input",
		description:
			"Ask the calling agent a question you cannot proceed without. Records the question, pauses this task (input-required), and waits for the caller's answer as a follow-up. Call it at most once per task, then end your turn without further work on the task.",
		parameters: Type.Object({
			question: Type.String({
				description:
					"The single question for the caller, with any context needed to answer it",
				maxLength: MAX_QUESTION_CHARS,
			}),
		}),
		async execute(_id: string, params: { question: string }) {
			const question =
				typeof params?.question === "string" ? params.question.trim() : "";
			if (!question) {
				return requestInputReply(
					"request_input needs a non-empty question. Ask one specific question, or continue without it.",
				);
			}
			if (question.length > MAX_QUESTION_CHARS) {
				return requestInputReply(
					`question is too long (${question.length} chars, max ${MAX_QUESTION_CHARS}); shorten it to the essentials.`,
				);
			}
			const { recorded, alreadyPending } = engine.requestInput(question);
			if (alreadyPending) {
				return requestInputReply(
					"A question is already pending for this task. End your turn now; the caller will answer it.",
				);
			}
			if (!recorded) {
				return requestInputReply(
					"No caller is waiting on a task right now, so there is nobody to answer this. Continue working, or finish with your best answer.",
				);
			}
			return requestInputReply(
				"Question recorded; it will be delivered to the caller when this turn ends and the task pauses for their answer. End your turn now with a brief note that you are waiting; do not do further work on this task.",
			);
		},
	});

	pi.on("turn_end", () => {
		engine.handleTurnEnd();
	});
	pi.on("agent_settled", () => {
		engine.handleAgentSettled();
	});

	pi.on("session_start", async (_event, ctx) => {
		ctxRef = ctx;
		const executor = new HostSessionExecutor(engine, {
			materializeAttachments: async (files) =>
				materializeAttachments(files, {
					cwd: ctx.cwd ?? process.cwd(),
					agentName: name,
					checkPermission: (surface, value, agentName) =>
						permissionService?.checkPermission?.(surface, value, agentName),
				}),
			onTaskReceived: () => {
				try {
					ctx.ui.notify(`${name}: task received via HTTP :${port}`, "info");
				} catch {
					// UI layer gone; the task itself still runs
				}
			},
		});
		const app = createSubagentApp({
			name,
			description,
			port,
			authToken: authToken || undefined,
			maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
			executor,
		});
		try {
			server = await listenSubagentServer(app, port);
		} catch (error: unknown) {
			ctx.ui.notify(
				`${name}: receiver failed to listen on 127.0.0.1:${port}: ${errorMessage(error)}`,
				"error",
			);
			process.stderr.write(
				`${name}: receiver listen failed on :${port}: ${errorMessage(error)}\n`,
			);
			return;
		}
		server.on("error", (err: Error) => {
			process.stderr.write(
				`${name}: receiver error: ${err.stack ?? err.message}\n`,
			);
		});
		ctx.ui.notify(
			`${name}: agent receiver listening on 127.0.0.1:${port}`,
			"info",
		);
	});

	pi.on("session_shutdown", async () => {
		const current = server;
		server = null;
		if (current) {
			await new Promise<void>((resolve) => {
				current.close(() => resolve());
			});
		}
	});
}
