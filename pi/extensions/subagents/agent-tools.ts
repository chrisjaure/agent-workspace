// Agent tool for root (depth-0) agents: talk_to_agent. It goes through
// the internal subagent launcher: ensure the target is running, deliver
// the task over the private local wire (async dispatch + snapshot
// polling), return the reply plus, on first call, an agentId. Only caller abort
// (Ctrl+C in the root session) issues a best-effort cancel with a
// fresh signal, so the subagent turn actually stops instead of being
// orphaned; a lost dispatch ack never cancels (see delegate-client.ts).
// There is deliberately no
// mode parameter: every delegation is a context-addressed instance
// (fresh unless the caller threads a previous agentId). Spawning for
// human visibility/interjection is the launcher's stacked pane, not a model
// tool: an endpoint without the instance token is not callable, so a
// standalone ensure tool would be a dead end for models.
//
// Launched subagents never see these tools: the launcher passes an
// --exclude-tools list and sets AGENT_DEPTH=1, which also disables
// registration here as defense in depth.
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Box, Text } from "@earendil-works/pi-tui";
import { parseDefinition } from "./definition.ts";
import { createCompletionWatcher } from "./completion-watcher.ts";
import type { CompletionWatcherOptions } from "./completion-watcher.ts";
import { ensureSubagent, resolveWorkspaceRoot } from "./launcher.ts";
import { agentStateDir } from "./registry.ts";
import { ensure, resolveRegisteredInstance } from "./delegate-instances.ts";
import type { RegisteredInstance } from "./delegate-instances.ts";
import { delegateViaLocalWire, stopViaLocalWire } from "./delegate-client.ts";
import type { DelegateOutcome, StopStatus } from "./delegate-client.ts";
import {
	DelegateError,
	abortError,
	errMessage,
	retryableFor,
} from "./delegate-errors.ts";
import type { DelegateErrorKind } from "./delegate-errors.ts";
import { attachmentRefs, MAX_ATTACHMENTS } from "./delegate-attachments.ts";
import { formatCharCount, previewOneLine } from "../lib/render-text.ts";
import { toJsonObject } from "./wire.ts";
import type { JsonObject } from "./wire.ts";

export { attachmentRefs, MAX_ATTACHMENTS };
export { resolveRegisteredInstance, delegateViaLocalWire };
export type { RegisteredInstance, DelegateOutcome };

/** Result details for stop_agent: a confirmed cancel, a cancel whose
 * confirmation timed out, or a task that had already finished. */
interface StopDetails {
	status?: StopStatus;
	name: string;
	agentId: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
}

const HTTP_STATUS_NOT_FOUND = 404;
const TASK_PREVIEW_CHARS = 80;
const QUESTION_PREVIEW_CHARS = 120;

// Renderers parse display fields from the JSON content text: execute()
// returns JSON.stringify(details), while result.details widens to unknown
// in the inferred tool type.
function parseResultJson(text: string): JsonObject | undefined {
	try {
		return toJsonObject(JSON.parse(text));
	} catch {
		return undefined;
	}
}

function stringField(
	details: JsonObject | undefined,
	key: string,
): string | undefined {
	const value = details?.[key];
	return typeof value === "string" ? value : undefined;
}

function errorText(details: JsonObject | undefined): string | undefined {
	const raw = details?.error;
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return undefined;
	}
	const kind = stringField(raw, "kind");
	const message = stringField(raw, "message");
	return kind && message ? `Error (${kind}): ${message}` : undefined;
}

interface DelegateDetails {
	status?: "completed" | "working";
	reply?: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
	agentId?: string;
}

function listAgents(): string {
	const roots = [
		resolveWorkspaceRoot(),
		process.cwd(),
		process.env.AGENT_WORKSPACE_DIR,
	].filter((root): root is string => Boolean(root));
	for (const root of roots) {
		const dir = path.join(root, "agents");
		if (!existsSync(dir)) {
			continue;
		}
		const folders: Array<string> = [];
		for (const entry of readdirSync(dir).sort()) {
			try {
				if (statSync(path.join(dir, entry)).isDirectory()) {
					folders.push(entry);
				}
			} catch {
				// Broken symlink or raced removal: not an agent folder.
			}
		}
		const lines = folders.map((name) => {
			const definitionPath = path.join(dir, name, "AGENT.md");
			if (!existsSync(definitionPath)) {
				return `- ${name}: (missing AGENT.md)`;
			}
			try {
				const def = parseDefinition(readFileSync(definitionPath, "utf8"));
				return `- ${name}: ${def.description.replaceAll(/\s+/g, " ").trim()}`;
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				return `- ${name}: (definition failed to parse: ${msg})`;
			}
		});
		if (lines.length) {
			return lines.join("\n");
		}
	}
	return "(no agent definitions found)";
}

export interface DelegateDeps {
	ensureSubagent?: typeof ensureSubagent;
	/** Resolve a running instance for stop_agent without spawning one. */
	resolveInstance?: (name: string, contextId: string) => RegisteredInstance;
	/** Base dir for persisted watcher entries (tests; default: workspace state dir). */
	stateDir?: string;
	/** Stop end-to-end bound in ms (tests shrink it; production default 5s when unset). */
	stopTimeoutMs?: number;
	/** Watcher retry/backoff overrides (tests shrink real-timer backoff; production defaults when unset). */
	watcherRetry?: Pick<
		CompletionWatcherOptions,
		"maxAttempts" | "retryBaseMs" | "retryMaxMs" | "backoffFactor"
	>;
}

function watcherStateDirFor(stateDirOverride?: string): string | undefined {
	if (stateDirOverride) {
		return stateDirOverride;
	}
	const root = resolveWorkspaceRoot();
	return root ? agentStateDir(root) : undefined;
}

/** Session-scoped agentIds (worker-1, worker-2) for canonical contextIds. */
interface SessionAgentIds {
	/** Map an agentId to its canonical contextId; other values pass through. */
	resolve(sessionId: string | undefined, value: string): string;
	/** Assign (or return the existing) agentId for a fresh context. */
	register(
		sessionId: string | undefined,
		name: string,
		contextId: string,
	): string | undefined;
	agentIdFor(
		sessionId: string | undefined,
		contextId: string,
	): string | undefined;
	/** Remember the latest dispatched task for a context (stop resolution). */
	recordJob(
		sessionId: string | undefined,
		contextId: string,
		jobId: string,
	): void;
	jobFor(sessionId: string | undefined, contextId: string): string | undefined;
}

interface AgentIdFileData {
	byAgentId: Map<string, string>;
	byContext: Map<string, string>;
	counters: Map<string, number>;
	latestJobByContext: Map<string, string>;
}

function stringMapFrom(value: unknown): Map<string, string> {
	const map = new Map<string, string>();
	const obj = toJsonObject(value);
	if (obj) {
		for (const [key, entry] of Object.entries(obj)) {
			if (typeof entry === "string") {
				map.set(key, entry);
			}
		}
	}
	return map;
}

function emptyAgentIdData(): AgentIdFileData {
	return {
		byAgentId: new Map(),
		byContext: new Map(),
		counters: new Map(),
		latestJobByContext: new Map(),
	};
}

function createAgentIdRegistry(
	getStateDir: () => string | undefined,
): SessionAgentIds {
	const cache = new Map<string, AgentIdFileData>();
	function fileFor(sessionId: string): string | undefined {
		const base = getStateDir();
		if (!base) {
			return undefined;
		}
		const safe = sessionId.replaceAll(/[^A-Za-z0-9_-]/g, "_");
		return path.join(base, "agent-ids", `${safe}.json`);
	}
	function load(sessionId: string): AgentIdFileData {
		const cached = cache.get(sessionId);
		if (cached) {
			return cached;
		}
		let data = emptyAgentIdData();
		const file = fileFor(sessionId);
		if (file) {
			try {
				const parsed = toJsonObject(JSON.parse(readFileSync(file, "utf8")));
				if (parsed) {
					const counters = new Map<string, number>();
					const rawCounters = toJsonObject(parsed.counters);
					if (rawCounters) {
						for (const [key, entry] of Object.entries(rawCounters)) {
							if (typeof entry === "number") {
								counters.set(key, entry);
							}
						}
					}
					data = {
						byAgentId: stringMapFrom(parsed.byAgentId),
						byContext: stringMapFrom(parsed.byContext),
						counters,
						latestJobByContext: stringMapFrom(
							parsed.latestJobByContext ?? parsed.latestTaskByContext,
						),
					};
				}
			} catch {
				// Corrupt or missing agentId file: start empty, ids still work raw.
			}
		}
		cache.set(sessionId, data);
		return data;
	}
	function save(sessionId: string, data: AgentIdFileData): void {
		const file = fileFor(sessionId);
		if (!file) {
			return;
		}
		try {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(
				file,
				JSON.stringify({
					byAgentId: Object.fromEntries(data.byAgentId),
					byContext: Object.fromEntries(data.byContext),
					counters: Object.fromEntries(data.counters),
					latestJobByContext: Object.fromEntries(data.latestJobByContext),
				}),
			);
		} catch {
			// Persistence is best-effort; in-memory agentIds still resolve.
		}
	}
	return {
		resolve(sessionId, value) {
			if (!sessionId) {
				return value;
			}
			return load(sessionId).byAgentId.get(value) ?? value;
		},
		register(sessionId, name, contextId) {
			if (!sessionId) {
				return undefined;
			}
			const data = load(sessionId);
			const existing = data.byContext.get(contextId);
			if (existing) {
				return existing;
			}
			let agentId: string;
			do {
				const next = (data.counters.get(name) ?? 0) + 1;
				data.counters.set(name, next);
				agentId = `${name}-${next}`;
			} while (data.byAgentId.has(agentId));
			data.byAgentId.set(agentId, contextId);
			data.byContext.set(contextId, agentId);
			save(sessionId, data);
			return agentId;
		},
		agentIdFor(sessionId, contextId) {
			if (!sessionId) {
				return undefined;
			}
			return load(sessionId).byContext.get(contextId);
		},
		recordJob(sessionId, contextId, jobId) {
			if (!sessionId) {
				return;
			}
			const data = load(sessionId);
			data.latestJobByContext.set(contextId, jobId);
			save(sessionId, data);
		},
		jobFor(sessionId, contextId) {
			if (!sessionId) {
				return undefined;
			}
			return load(sessionId).latestJobByContext.get(contextId);
		},
	};
}

type AgentWatcher = ReturnType<typeof createCompletionWatcher>;

function createAgentWatcher(
	pi: ExtensionAPI,
	deps: DelegateDeps,
	resolveInstance: DelegateDeps["resolveInstance"],
): AgentWatcher {
	const resolveWithDeps = resolveInstance ?? resolveRegisteredInstance;
	return createCompletionWatcher({
		getStateDir: () => watcherStateDirFor(deps.stateDir),
		resolveInstance: resolveWithDeps,
		maxAttempts: deps.watcherRetry?.maxAttempts,
		retryBaseMs: deps.watcherRetry?.retryBaseMs,
		retryMaxMs: deps.watcherRetry?.retryMaxMs,
		backoffFactor: deps.watcherRetry?.backoffFactor,
		deliver: (delivery) => {
			try {
				pi.sendMessage?.(
					{
						customType: "subagent-result",
						content: delivery.content,
						display: true,
						details: {
							subagent: delivery.name,
							...(delivery.agentId ? { agentId: delivery.agentId } : null),
							status: delivery.status,
						},
					},
					{ deliverAs: "steer", triggerTurn: true },
				);
			} catch {
				// Session already gone: exactly-once delivery means no retry.
			}
		},
	});
}

/** Agent name encoded in a registry agentId (`worker-1` -> `worker`). */
function agentNameFromAgentId(agentId: string): string | undefined {
	const match = /^(.*)-\d+$/.exec(agentId);
	return match?.[1] ? match[1] : undefined;
}

interface TalkParams {
	name?: string;
	task: string;
	agentId?: string;
	worktree?: string;
	attachments?: Array<string>;
	wait?: boolean;
}

function delegateErrorInfo(
	error: unknown,
	signal: AbortSignal | undefined,
	mapAbort: boolean,
): { kind: DelegateErrorKind; message: string; retryable: boolean } {
	const delegateErr =
		error instanceof DelegateError
			? error
			: mapAbort &&
				  (signal?.aborted ||
						(error instanceof Error && error.name === "AbortError"))
				? new DelegateError("aborted", abortError().message)
				: new DelegateError("agent_error", errMessage(error));
	return {
		kind: delegateErr.kind,
		message: delegateErr.message,
		retryable: delegateErr.retryableOverride ?? retryableFor(delegateErr.kind),
	};
}

function detailsFromOutcome(
	outcome: DelegateOutcome,
	agentId?: string,
): DelegateDetails {
	switch (outcome.status) {
		case "completed":
			return {
				status: "completed",
				reply: outcome.reply,
				...(agentId ? { agentId } : null),
			};
		// A lost dispatch ack is caller-visibly just another background
		// job: same status, same later delivery (and never re-dispatch).
		case "timeout":
		case "working":
			return {
				status: "working",
				...(agentId ? { agentId } : null),
			};
		default: {
			const unreachable: never = outcome;
			throw new Error(
				`unhandled delegate outcome: ${JSON.stringify(unreachable)}`,
			);
		}
	}
}

async function executeTalkToAgent(
	params: TalkParams,
	signal: AbortSignal | undefined,
	ctx: { sessionManager: { getSessionId: () => string } },
	deps: {
		ensureLauncher: typeof ensureSubagent;
		watcher: AgentWatcher;
		agentIds?: SessionAgentIds;
		onBackgroundDispatch?: () => void;
	},
): Promise<{
	content: Array<{ type: "text"; text: string }>;
	details: DelegateDetails;
}> {
	const sessionId =
		typeof ctx?.sessionManager?.getSessionId === "function"
			? ctx.sessionManager.getSessionId()
			: undefined;
	const resolvedContextId = params.agentId
		? (deps.agentIds?.resolve(sessionId, params.agentId) ?? params.agentId)
		: undefined;
	// A registered agentId resolves to a different (canonical) context and
	// encodes its agent name; name may then be omitted and must not disagree.
	const nameFromAgentId =
		params.agentId && resolvedContextId !== params.agentId
			? agentNameFromAgentId(params.agentId)
			: undefined;
	const effectiveName = params.name ?? nameFromAgentId;
	const contextId =
		resolvedContextId ??
		`ctx-${Date.now()}-${Math.floor(Math.random() * CONTEXT_ID_RANDOM_RANGE)}`;
	const freshAgentId =
		params.agentId === undefined && effectiveName
			? deps.agentIds?.register(sessionId, effectiveName, contextId)
			: undefined;
	const knownAgentId =
		freshAgentId ?? deps.agentIds?.agentIdFor(sessionId, contextId);
	try {
		if (!effectiveName) {
			throw new DelegateError(
				"agent_error",
				"name is required for a fresh instance: pass name, or a known agentId from this session",
			);
		}
		if (params.name && nameFromAgentId && params.name !== nameFromAgentId) {
			throw new DelegateError(
				"agent_error",
				`agentId '${params.agentId}' belongs to agent '${nameFromAgentId}', not '${params.name}'`,
			);
		}
		const refs = attachmentRefs(params.attachments ?? []);
		const info = await ensure(
			effectiveName,
			contextId,
			signal,
			deps.ensureLauncher,
			params.worktree,
		);
		const outcome = await delegateViaLocalWire(
			info,
			params.task,
			contextId,
			signal,
			{
				attachments: refs.length > 0 ? refs : undefined,
				wait: params.wait,
			},
		);
		deps.agentIds?.recordJob(sessionId, outcome.contextId, outcome.jobId);
		const out = detailsFromOutcome(outcome, freshAgentId);
		// Tasks that outlive this call (non-blocking dispatch or a lost
		// dispatch ack) get a watcher so their result is injected
		// into this session when they finish. Registered before
		// returning: the watcher's first snapshot poll covers a
		// job that completes before the first poll.
		if (outcome.status === "working" || outcome.status === "timeout") {
			deps.watcher.watch({
				name: effectiveName,
				contextId: outcome.contextId,
				jobId: outcome.jobId,
				endpoint: info.endpoint,
				token: info.token,
				sessionId,
				agentId: knownAgentId,
			});
			deps.onBackgroundDispatch?.();
		}
		return {
			content: [{ type: "text", text: JSON.stringify(out) }],
			details: out,
		};
	} catch (error) {
		const out: DelegateDetails = {
			error: delegateErrorInfo(error, signal, true),
			...(freshAgentId ? { agentId: freshAgentId } : null),
		};
		return {
			content: [{ type: "text", text: JSON.stringify(out) }],
			details: out,
		};
	}
}

async function executeStopAgent(
	params: {
		agentId: string;
		sessionId?: string;
	},
	deps: {
		resolveInstance: (name: string, contextId: string) => RegisteredInstance;
		watcher: AgentWatcher;
		agentIds?: SessionAgentIds;
		stopTimeoutMs?: number;
	},
): Promise<{
	content: Array<{ type: "text"; text: string }>;
	details: StopDetails;
}> {
	const contextId =
		deps.agentIds?.resolve(params.sessionId, params.agentId) ?? params.agentId;
	const name =
		agentNameFromAgentId(
			deps.agentIds?.agentIdFor(params.sessionId, contextId) ?? params.agentId,
		) ?? params.agentId;
	const base = {
		name,
		agentId: params.agentId,
	};
	try {
		const jobId = deps.agentIds?.jobFor(params.sessionId, contextId);
		if (!jobId) {
			throw new DelegateError(
				"agent_error",
				`no known task for agent '${params.agentId}' in this session`,
			);
		}
		const instance = deps.resolveInstance(name, contextId);
		// Suppress delivery before awaiting cancellation to narrow
		// the completion-versus-stop race.
		const suppressed = deps.watcher.stopWatching(jobId);
		let status: StopStatus;
		try {
			status = await stopViaLocalWire(instance, jobId, deps.stopTimeoutMs);
		} catch (error) {
			// Restore the suppressed watcher unless a 404 means the
			// job is already gone receiver-side (restoring would
			// only fail it).
			const jobGone =
				error instanceof DelegateError &&
				error.status === HTTP_STATUS_NOT_FOUND;
			if (!jobGone) {
				deps.watcher.resumeWatching(suppressed);
			}
			throw error;
		}
		const out: StopDetails = { ...base, status };
		return {
			content: [{ type: "text", text: JSON.stringify(out) }],
			details: out,
		};
	} catch (error) {
		const out: StopDetails = {
			...base,
			error: delegateErrorInfo(error, undefined, false),
		};
		return {
			content: [{ type: "text", text: JSON.stringify(out) }],
			details: out,
		};
	}
}

/** Random suffix range for generated contextIds. */
const CONTEXT_ID_RANDOM_RANGE = 1_000_000;

export default function (pi: ExtensionAPI, deps: DelegateDeps = {}): void {
	const ensureWithDeps = deps.ensureSubagent ?? ensureSubagent;
	const resolveWithDeps = deps.resolveInstance ?? resolveRegisteredInstance;
	if (process.env.AGENT_DEPTH === "1") {
		return;
	}
	const catalog = listAgents();

	// Collapsed-by-default display; model-visible content unchanged
	// (see completion-watcher.ts).
	pi.registerMessageRenderer?.("subagent-result", (message, options, theme) => {
		const { expanded, outputPad } = options;
		if (typeof message.content !== "string") {
			return undefined;
		}
		const content = message.content;
		const separator = content.indexOf("\n\n");
		const status = stringField(toJsonObject(message.details), "status");
		const color = status?.includes("completed") ? "success" : "error";
		let text: string;
		if (expanded) {
			text =
				separator === -1
					? theme.fg(color, content)
					: theme.fg("toolOutput", content);
		} else if (separator === -1) {
			text = theme.fg(color, previewOneLine(content, QUESTION_PREVIEW_CHARS));
			text += theme.fg(
				"dim",
				` (${options.keyHint("app.tools.expand", "to expand")})`,
			);
		} else {
			const headline = content.slice(0, separator).replace(/:$/, "");
			const body = content.slice(separator + "\n\n".length);
			text = theme.fg(color, headline);
			text += theme.fg(
				"dim",
				` \u00b7 ${formatCharCount(body.length)} (${options.keyHint("app.tools.expand", "to expand")})`,
			);
		}
		const box = new Box(outputPad, 1, (t) => theme.bg("customMessageBg", t));
		box.addChild(new Text(text, 0, 0));
		return box;
	});

	const watcher = createAgentWatcher(pi, deps, deps.resolveInstance);
	const agentIds = createAgentIdRegistry(() =>
		watcherStateDirFor(deps.stateDir),
	);

	// stop_agent is useless until a stoppable task exists, so it stays
	// inactive until a background dispatch or a rehydrated watcher.
	const setStopActive = (): void => {
		try {
			const current = pi.getActiveTools();
			if (!current.includes("stop_agent")) {
				pi.setActiveTools([...current, "stop_agent"]);
			}
		} catch {
			// Hosts without tool-registry access simply never activate it.
		}
	};

	pi.on?.("session_start", (_event, ctx) => {
		if (watcher.rehydrate(ctx.sessionManager.getSessionId()) > 0) {
			setStopActive();
		}
	});

	pi.on?.("session_shutdown", () => {
		watcher.shutdown();
	});

	pi.registerTool({
		name: "talk_to_agent",
		label: "Delegate Agent",
		description: `Delegate a task to a named subagent; returns its reply and, on first call only, an agentId for the conversation. Omit agentId for a fresh, isolated instance (parallel-safe); pass a previous agentId to continue it (name may be omitted then). A subagent needing input asks in its reply text: answer by calling again with that agentId. With wait:false the reply is delivered later as a message instead of the tool result; a lost dispatch ack also returns {status:"working",...}; never re-dispatch then, the job is already running.\nAvailable subagents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.Optional(
				Type.String({
					description:
						"Subagent name; required for a fresh instance, omit when continuing by agentId",
				}),
			),
			task: Type.String({ description: "Task text" }),
			agentId: Type.Optional(
				Type.String({
					description:
						"agentId from the first result for an existing conversation (e.g. worker-1); omit for a fresh instance",
				}),
			),
			worktree: Type.Optional(
				Type.String({
					description:
						"Git worktree (basename or listed path) to run the pane in; omit for the context's bound cwd. Use absolute paths for attachments in that worktree.",
				}),
			),
			attachments: Type.Optional(
				Type.Array(Type.String(), {
					description:
						"Local file paths to attach to the task prompt (prefer a scratch file over pasting its contents)",
				}),
			),
			wait: Type.Optional(
				Type.Boolean({
					description:
						"Return right after dispatch instead of waiting (default true). Reply delivered later as a message.",
				}),
			),
		}),
		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("talk_to_agent "));
			text += theme.fg("accent", args.name ?? args.agentId ?? "");
			const taskPreview = previewOneLine(args.task ?? "", TASK_PREVIEW_CHARS);
			if (taskPreview) {
				text += theme.fg("dim", ` ${taskPreview}`);
			}
			if (args.agentId) {
				text += theme.fg("dim", ` (${args.agentId})`);
			}
			return new Text(text, 0, 0);
		},
		renderResult(result, { expanded, isPartial }, theme, context) {
			if (isPartial) {
				return new Text(theme.fg("warning", "Delegating..."), 0, 0);
			}
			const textPart = result.content.find((c) => c.type === "text");
			const details =
				textPart?.type === "text" ? parseResultJson(textPart.text) : undefined;
			const error = errorText(details);
			if (error) {
				return new Text(theme.fg("error", error), 0, 0);
			}
			const name =
				context.args.name ??
				context.args.agentId ??
				stringField(details, "agentId") ??
				"agent";
			const expandHint = expanded
				? ""
				: theme.fg(
						"dim",
						` (${context.keyHint("app.tools.expand", "to expand")})`,
					);
			const status = stringField(details, "status");
			const agentId = stringField(details, "agentId");
			if (status === "completed") {
				const reply = stringField(details, "reply") ?? "";
				let text = theme.fg("success", "\u2713 completed");
				text += theme.fg(
					"dim",
					` \u00b7 ${name}${agentId ? ` \u00b7 ${agentId}` : ""} \u00b7 ${formatCharCount(reply.length)}`,
				);
				text += expandHint;
				if (expanded && reply.trim()) {
					text += `\n${theme.fg("toolOutput", reply.replace(/^\n+/, ""))}`;
				}
				return new Text(text, 0, 0);
			}
			if (status === "working") {
				let text = theme.fg("warning", status);
				text += theme.fg(
					"dim",
					` \u00b7 ${name}${agentId ? ` \u00b7 ${agentId}` : ""}`,
				);
				return new Text(text, 0, 0);
			}
			const fallbackText =
				textPart?.type === "text"
					? previewOneLine(textPart.text, QUESTION_PREVIEW_CHARS)
					: "done";
			return new Text(theme.fg("muted", fallbackText), 0, 0);
		},
		execute: (_id, params, signal, _onUpdate, ctx) =>
			executeTalkToAgent(params, signal, ctx, {
				ensureLauncher: ensureWithDeps,
				watcher,
				agentIds,
				onBackgroundDispatch: () => setStopActive(),
			}),
	});

	pi.registerTool({
		name: "stop_agent",
		label: "Stop Agent",
		defaultActive: false,
		description:
			'Stop a running subagent task by agentId: cancels it, suppresses its completion delivery, and never spawns a pane. Returns {status:"cancelled"|"cancel_requested"|"already_finished",...}.',
		parameters: Type.Object({
			agentId: Type.String({
				description: "agentId from the first result",
			}),
		}),
		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("stop_agent "));
			text += theme.fg("accent", args.agentId);
			return new Text(text, 0, 0);
		},
		renderResult(result, _options, theme, context) {
			const textPart = result.content.find((c) => c.type === "text");
			const details =
				textPart?.type === "text" ? parseResultJson(textPart.text) : undefined;
			const error = errorText(details);
			if (error) {
				return new Text(theme.fg("error", error), 0, 0);
			}
			const status = stringField(details, "status") ?? "already_finished";
			const color =
				status === "cancelled"
					? "success"
					: status === "cancel_requested"
						? "warning"
						: "muted";
			const glyph = status === "cancelled" ? "\u2713 " : "";
			const text =
				theme.fg(color, `${glyph}${status}`) +
				theme.fg("dim", ` \u00b7 ${context.args.agentId}`);
			return new Text(text, 0, 0);
		},
		execute: (_id, params, _signal, _onUpdate, ctx) =>
			executeStopAgent(
				{
					...params,
					sessionId:
						typeof ctx?.sessionManager?.getSessionId === "function"
							? ctx.sessionManager.getSessionId()
							: undefined,
				},
				{
					resolveInstance: resolveWithDeps,
					watcher,
					agentIds,
					stopTimeoutMs: deps.stopTimeoutMs,
				},
			),
	});
}
