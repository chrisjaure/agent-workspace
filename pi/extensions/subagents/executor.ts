// A2A AgentExecutor adapter: translates @a2a-js/sdk execution requests
// into HostSessionJobEngine submissions and job outcomes back into task
// events. This is the host-session dispatch seam: the SDK owns the
// protocol (Agent Card, JSON-RPC, task store, cancel routing); the engine
// owns driving the visible TUI session.
import { Role, TaskState } from "@a2a-js/sdk";
import type { Message, Part } from "@a2a-js/sdk";
import { AgentEvent } from "@a2a-js/sdk/server";
import type {
	AgentExecutor,
	ExecutionEventBus,
	RequestContext,
} from "@a2a-js/sdk/server";
import type { AttachmentRef, JsonObject } from "./client.ts";
import type {
	HostSessionJobEngine,
	JobContentPart,
	JobOutcome,
} from "./job-engine.ts";

export type { AttachmentRef };

export interface HostSessionExecutorOptions {
	/** Notified when a task is accepted and submitted to the engine. */
	onTaskReceived?: (taskId: string, contextId: string, text: string) => void;
	/**
	 * Materialize `url` file attachments into prompt content parts. The
	 * receiver owns reading and policy-checking the referenced files; this
	 * adapter never reads bytes itself. Throws with a task-failing detail.
	 */
	materializeAttachments?: (
		files: Array<AttachmentRef>,
	) => Promise<Array<JobContentPart>>;
}

function textPart(value: string): Part {
	return {
		content: { $case: "text", value },
		metadata: {},
		filename: "",
		mediaType: "text/plain",
	};
}

function dataPart(value: JsonObject): Part {
	return {
		content: { $case: "data", value },
		metadata: {},
		filename: "",
		mediaType: "application/json",
	};
}

function agentMessage(
	taskId: string,
	contextId: string,
	parts: Array<Part>,
): Message {
	return {
		messageId: crypto.randomUUID(),
		contextId,
		taskId,
		role: Role.ROLE_AGENT,
		parts,
		metadata: {},
		extensions: [],
		referenceTaskIds: [],
	};
}

function messageFiles(message: Message): {
	files: Array<AttachmentRef>;
	unsupported?: string;
} {
	const files: Array<AttachmentRef> = [];
	for (const p of message.parts) {
		const c = p.content;
		if (!c || c.$case === "text") {
			continue;
		}
		if (c.$case === "url") {
			files.push({
				url: c.value,
				filename: p.filename,
				mediaType: p.mediaType,
			});
		} else {
			return {
				files,
				unsupported: `unsupported part kind "${c.$case}" (attachments must be file:// url parts)`,
			};
		}
	}
	return { files };
}

function messageText(message: Message): string {
	return message.parts
		.filter((p) => p.content?.$case === "text")
		.map((p) => (p.content?.$case === "text" ? p.content.value : ""))
		.filter(Boolean)
		.join("\n");
}

export class HostSessionExecutor implements AgentExecutor {
	private readonly engine: HostSessionJobEngine;
	private readonly opts: HostSessionExecutorOptions;
	/** Paused (input-required) tasks: taskId -> contextId, for cancel. */
	private readonly pausedTaskContexts = new Map<string, string>();

	constructor(
		engine: HostSessionJobEngine,
		opts: HostSessionExecutorOptions = {},
	) {
		this.engine = engine;
		this.opts = opts;
	}

	async execute(
		requestContext: RequestContext,
		eventBus: ExecutionEventBus,
	): Promise<void> {
		const { taskId, contextId } = requestContext;
		if (requestContext.task) {
			this.pausedTaskContexts.delete(taskId);
			// Resuming an interrupted (e.g. input-required) task: the SDK
			// persisted it, history included. Announce working via a status
			// update only; a fresh task event would reset stored history.
			eventBus.publish(
				AgentEvent.statusUpdate({
					taskId,
					contextId,
					status: {
						state: TaskState.TASK_STATE_WORKING,
						message: undefined,
						timestamp: new Date().toISOString(),
					},
					metadata: {},
				}),
			);
		} else {
			// First event must be a task (or message) event: publish the working
			// task before anything else, including for follow-up turns.
			eventBus.publish(
				AgentEvent.task({
					id: taskId,
					contextId,
					status: {
						state: TaskState.TASK_STATE_WORKING,
						message: undefined,
						timestamp: new Date().toISOString(),
					},
					artifacts: [],
					history: [],
					metadata: {},
				}),
			);
		}
		const text = messageText(requestContext.userMessage);
		if (!text) {
			this.publishFailure(eventBus, taskId, contextId, {
				kind: "empty_reply",
				detail: "message contained no text parts",
			});
			return;
		}
		const { files, unsupported } = messageFiles(requestContext.userMessage);
		if (unsupported) {
			this.publishFailure(eventBus, taskId, contextId, {
				kind: "agent_error",
				detail: unsupported,
			});
			return;
		}
		let content: Array<JobContentPart> | undefined;
		if (files.length > 0) {
			if (!this.opts.materializeAttachments) {
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "agent_error",
					detail: "attachments are not supported by this receiver",
				});
				return;
			}
			try {
				const parts = await this.opts.materializeAttachments(files);
				content = [{ type: "text", text }, ...parts];
			} catch (error) {
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "agent_error",
					detail: error instanceof Error ? error.message : String(error),
				});
				return;
			}
		}
		this.opts.onTaskReceived?.(taskId, contextId, text);
		const handle = this.engine.submit({ taskId, contextId, text, content });
		const outcome = await handle.done;
		this.publishOutcome(eventBus, taskId, contextId, outcome);
	}

	async cancelTask(taskId: string, eventBus: ExecutionEventBus): Promise<void> {
		// A live job publishes its own terminal canceled status via the
		// in-flight execute() once the engine outcome resolves
		// (immediately for queued jobs, after the aborted turn settles
		// for running ones).
		if (this.engine.cancel(taskId)) {
			return;
		}
		// No live job: the task is paused in input-required (its execute()
		// already returned, but the SDK keeps its bus alive). Publish the
		// terminal canceled status here or the cancel RPC hangs waiting
		// for an event that never comes. The SDK handler rejects cancels
		// for unknown/terminal tasks before they reach the executor.
		const contextId = this.pausedTaskContexts.get(taskId);
		if (contextId === undefined) {
			return;
		}
		this.pausedTaskContexts.delete(taskId);
		eventBus.publish(
			AgentEvent.statusUpdate({
				taskId,
				contextId,
				status: {
					state: TaskState.TASK_STATE_CANCELED,
					message: agentMessage(taskId, contextId, [
						textPart("cancelled while waiting for caller input"),
						dataPart({ errorKind: "cancelled" }),
					]),
					timestamp: new Date().toISOString(),
				},
				metadata: {},
			}),
		);
	}

	private publishOutcome(
		eventBus: ExecutionEventBus,
		taskId: string,
		contextId: string,
		outcome: JobOutcome,
	): void {
		switch (outcome.kind) {
			case "completed":
				eventBus.publish(
					AgentEvent.artifactUpdate({
						taskId,
						contextId,
						artifact: {
							artifactId: "reply",
							name: "reply",
							description: "",
							parts: [textPart(outcome.reply)],
							metadata: {},
							extensions: [],
						},
						append: false,
						lastChunk: true,
						metadata: {},
					}),
				);
				eventBus.publish(
					AgentEvent.statusUpdate({
						taskId,
						contextId,
						status: {
							state: TaskState.TASK_STATE_COMPLETED,
							message: undefined,
							timestamp: new Date().toISOString(),
						},
						metadata: {},
					}),
				);
				return;
			case "input_required":
				this.pausedTaskContexts.set(taskId, contextId);
				// Interrupted, not terminal: the question rides the status
				// message (text plus a kind data part, one canonical source),
				// and the caller resumes this same task by answering.
				eventBus.publish(
					AgentEvent.statusUpdate({
						taskId,
						contextId,
						status: {
							state: TaskState.TASK_STATE_INPUT_REQUIRED,
							message: agentMessage(taskId, contextId, [
								textPart(outcome.question),
								dataPart({ kind: "input_required" }),
							]),
							timestamp: new Date().toISOString(),
						},
						metadata: {},
					}),
				);
				return;
			case "cancelled":
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "cancelled",
					detail: "cancelled",
					state: TaskState.TASK_STATE_CANCELED,
				});
				return;
			case "timeout":
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "timeout",
					detail: `timed out waiting for agent (stage: ${outcome.stage})`,
					data: { stage: outcome.stage },
				});
				return;
			case "budget_exceeded":
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "budget_exceeded",
					detail: `turn budget exceeded (aborted after ${outcome.turns} turns)`,
					data: { turns: outcome.turns },
				});
				return;
			case "empty_reply":
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "empty_reply",
					detail: "agent produced no reply (aborted or errored)",
				});
				return;
		}
	}

	// Failure outcomes carry a structured data part ({errorKind, ...}) next
	// to the human-readable text, so clients classify without parsing text.
	private publishFailure(
		eventBus: ExecutionEventBus,
		taskId: string,
		contextId: string,
		failure: {
			kind: string;
			detail: string;
			state?: TaskState;
			data?: JsonObject;
		},
	): void {
		eventBus.publish(
			AgentEvent.statusUpdate({
				taskId,
				contextId,
				status: {
					state: failure.state ?? TaskState.TASK_STATE_FAILED,
					message: agentMessage(taskId, contextId, [
						textPart(failure.detail),
						dataPart({ errorKind: failure.kind, ...(failure.data ?? {}) }),
					]),
					timestamp: new Date().toISOString(),
				},
				metadata: {},
			}),
		);
	}
}
