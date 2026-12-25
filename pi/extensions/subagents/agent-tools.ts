// Agent tool for root (depth-0) agents: talk_to_agent. It goes through
// the internal subagent launcher: ensure the target is running, deliver
// the task over the private local wire (async dispatch + snapshot
// polling), return the reply plus a context handle. Only caller abort
// (Ctrl+C in the root session) issues a best-effort cancel with a
// fresh signal, so the subagent turn actually stops instead of being
// orphaned; a lost dispatch ack never cancels (see delegate-client.ts).
// There is deliberately no
// mode parameter: every delegation is a context-addressed instance
// (fresh unless the caller threads a previous contextId). Spawning for
// human visibility/interjection is the launcher's stacked pane, not a model
// tool: an endpoint without the instance token is not callable, so a
// standalone ensure tool would be a dead end for models.
//
// Launched subagents never see these tools: the launcher passes an
// --exclude-tools list and sets AGENT_DEPTH=1, which also disables
// registration here as defense in depth.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
	contextId: string;
	taskId: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
}

const HTTP_STATUS_NOT_FOUND = 404;
const TASK_PREVIEW_CHARS = 80;
const QUESTION_PREVIEW_CHARS = 120;
const TASK_ID_PREVIEW_CHARS = 13;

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
	status?: "completed" | "timeout" | "working";
	reply?: string;
	taskId?: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
	contextId: string;
	endpoint?: string;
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
							taskId: delivery.taskId,
							contextId: delivery.contextId,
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

interface TalkParams {
	name: string;
	task: string;
	contextId?: string;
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
	endpoint: string,
): DelegateDetails & { endpoint: string } {
	switch (outcome.status) {
		case "completed":
			return {
				status: "completed",
				reply: outcome.reply,
				contextId: outcome.contextId,
				taskId: outcome.taskId,
				endpoint,
			};
		case "timeout":
			return {
				status: "timeout",
				contextId: outcome.contextId,
				taskId: outcome.taskId,
				endpoint,
			};
		case "working":
			return {
				status: "working",
				contextId: outcome.contextId,
				taskId: outcome.taskId,
				endpoint,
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
	const contextId =
		params.contextId ??
		`ctx-${Date.now()}-${Math.floor(Math.random() * CONTEXT_ID_RANDOM_RANGE)}`;
	let endpoint: string | undefined;
	try {
		const refs = attachmentRefs(params.attachments ?? []);
		const info = await ensure(
			params.name,
			contextId,
			signal,
			deps.ensureLauncher,
			params.worktree,
		);
		endpoint = info.endpoint;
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
		const out = detailsFromOutcome(outcome, info.endpoint);
		// Tasks that outlive this call (non-blocking dispatch or a lost
		// dispatch ack) get a watcher so their result is injected
		// into this session when they finish. Registered before
		// returning: the watcher's first snapshot poll covers a
		// job that completes before the first poll.
		if (outcome.status === "working" || outcome.status === "timeout") {
			deps.watcher.watch({
				name: params.name,
				contextId: outcome.contextId,
				taskId: outcome.taskId,
				endpoint: info.endpoint,
				token: info.token,
				sessionId,
			});
			deps.onBackgroundDispatch?.();
		}
		return {
			content: [{ type: "text", text: JSON.stringify(out) }],
			details: out,
		};
	} catch (error) {
		const out = {
			error: delegateErrorInfo(error, signal, true),
			contextId,
			endpoint,
		};
		return {
			content: [{ type: "text", text: JSON.stringify(out) }],
			details: out,
		};
	}
}

async function executeStopAgent(
	params: { name: string; contextId: string; taskId: string },
	deps: {
		resolveInstance: (name: string, contextId: string) => RegisteredInstance;
		watcher: AgentWatcher;
		stopTimeoutMs?: number;
	},
): Promise<{
	content: Array<{ type: "text"; text: string }>;
	details: StopDetails;
}> {
	const base = {
		name: params.name,
		contextId: params.contextId,
		taskId: params.taskId,
	};
	try {
		const instance = deps.resolveInstance(params.name, params.contextId);
		// Suppress delivery before awaiting cancellation to narrow
		// the completion-versus-stop race.
		const suppressed = deps.watcher.stopWatching(params.taskId);
		let status: StopStatus;
		try {
			status = await stopViaLocalWire(
				instance,
				params.taskId,
				deps.stopTimeoutMs,
			);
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
		description: `Delegate a task to a named subagent; returns its reply and a contextId. Omit contextId for a fresh, isolated instance (parallel-safe); pass a previous contextId to continue it. A subagent needing input asks in its reply text: answer by calling again with that contextId. With wait:false the reply is delivered later as a message instead of the tool result; a lost dispatch ack returns {status:"timeout",...} likewise.\nAvailable subagents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.String({
				description: "Subagent name",
			}),
			task: Type.String({ description: "Task text" }),
			contextId: Type.Optional(
				Type.String({
					description: "Previous contextId to continue that conversation",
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
			text += theme.fg("accent", args.name);
			const taskPreview = previewOneLine(args.task ?? "", TASK_PREVIEW_CHARS);
			if (taskPreview) {
				text += theme.fg("dim", ` ${taskPreview}`);
			}
			if (args.contextId) {
				text += theme.fg("dim", ` (${args.contextId})`);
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
			const name = context.args.name;
			const expandHint = expanded
				? ""
				: theme.fg(
						"dim",
						` (${context.keyHint("app.tools.expand", "to expand")})`,
					);
			const status = stringField(details, "status");
			const contextId = stringField(details, "contextId");
			if (status === "completed") {
				const reply = stringField(details, "reply") ?? "";
				let text = theme.fg("success", "\u2713 completed");
				text += theme.fg(
					"dim",
					` \u00b7 ${name} \u00b7 ${formatCharCount(reply.length)} \u00b7 ${contextId}`,
				);
				text += expandHint;
				if (expanded && reply.trim()) {
					text += `\n${theme.fg("toolOutput", reply.replace(/^\n+/, ""))}`;
				}
				return new Text(text, 0, 0);
			}
			if (status === "timeout" || status === "working") {
				let text = theme.fg("warning", status);
				text += theme.fg(
					"dim",
					` \u00b7 ${name} \u00b7 task ${stringField(details, "taskId")} \u00b7 ${contextId}`,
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
				onBackgroundDispatch: () => setStopActive(),
			}),
	});

	pi.registerTool({
		name: "stop_agent",
		label: "Stop Agent",
		defaultActive: false,
		description:
			'Stop a running subagent task by name/contextId/taskId from its talk_to_agent result: cancels it, suppresses its completion delivery, and never spawns a pane. Returns {status:"cancelled"|"cancel_requested"|"already_finished",...}.',
		parameters: Type.Object({
			name: Type.String({
				description: "Subagent name",
			}),
			contextId: Type.String({
				description: "contextId from the result",
			}),
			taskId: Type.String({
				description: "taskId from the result",
			}),
		}),
		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("stop_agent "));
			text += theme.fg("accent", args.name);
			text += theme.fg(
				"dim",
				` ${args.taskId.slice(0, TASK_ID_PREVIEW_CHARS)}...`,
			);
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
				theme.fg(
					"dim",
					` \u00b7 ${context.args.name} \u00b7 ${context.args.taskId.slice(0, TASK_ID_PREVIEW_CHARS)}...`,
				);
			return new Text(text, 0, 0);
		},
		execute: (_id, params) =>
			executeStopAgent(params, {
				resolveInstance: resolveWithDeps,
				watcher,
				stopTimeoutMs: deps.stopTimeoutMs,
			}),
	});
}
