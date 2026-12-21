// A2A AgentExecutor adapter: translates @a2a-js/sdk execution requests
// into HostSessionJobEngine submissions and job outcomes back into task
// events. This is the host-session dispatch seam: the SDK owns the
// protocol (Agent Card, JSON-RPC, task store, cancel routing); the engine
// owns driving the visible TUI session.
import { Role, TaskState, type Message, type Part } from "@a2a-js/sdk";
import {
	AgentEvent,
	type AgentExecutor,
	type ExecutionEventBus,
	type RequestContext,
} from "@a2a-js/sdk/server";
import type { AttachmentRef } from "./client.ts";
import type { HostSessionJobEngine, JobContentPart, JobOutcome } from "./job-engine.ts";

export type { AttachmentRef };

export interface HostSessionExecutorOptions {
	/** Notified when a task is accepted and submitted to the engine. */
	onTaskReceived?: (taskId: string, contextId: string, text: string) => void;
	/**
	 * Materialize `url` file attachments into prompt content parts. The
	 * receiver owns reading and policy-checking the referenced files; this
	 * adapter never reads bytes itself. Throws with a task-failing detail.
	 */
	materializeAttachments?: (files: AttachmentRef[]) => Promise<JobContentPart[]>;
}

function textPart(value: string): Part {
	return {
		content: { $case: "text", value },
		metadata: {},
		filename: "",
		mediaType: "text/plain",
	};
}

function dataPart(value: Record<string, unknown>): Part {
	return {
		content: { $case: "data", value },
		metadata: {},
		filename: "",
		mediaType: "application/json",
	};
}

function agentMessage(taskId: string, contextId: string, parts: Part[]): Message {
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

function messageFiles(message: Message): { files: AttachmentRef[]; unsupported?: string } {
	const files: AttachmentRef[] = [];
	for (const p of message.parts) {
		const c = p.content;
		if (!c || c.$case === "text") continue;
		if (c.$case === "url") {
			files.push({ url: c.value, filename: p.filename, mediaType: p.mediaType });
		} else {
			return { files, unsupported: `unsupported part kind "${c.$case}" (attachments must be file:// url parts)` };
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

	constructor(engine: HostSessionJobEngine, opts: HostSessionExecutorOptions = {}) {
		this.engine = engine;
		this.opts = opts;
	}

	async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
		const { taskId, contextId } = requestContext;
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
			this.publishFailure(eventBus, taskId, contextId, { kind: "agent_error", detail: unsupported });
			return;
		}
		let content: JobContentPart[] | undefined;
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
			} catch (err) {
				this.publishFailure(eventBus, taskId, contextId, {
					kind: "agent_error",
					detail: err instanceof Error ? err.message : String(err),
				});
				return;
			}
		}
		this.opts.onTaskReceived?.(taskId, contextId, text);
		const handle = this.engine.submit({ taskId, contextId, text, content });
		const outcome = await handle.done;
		this.publishOutcome(eventBus, taskId, contextId, outcome);
	}

	async cancelTask(taskId: string, _eventBus: ExecutionEventBus): Promise<void> {
		// The in-flight execute() publishes the terminal canceled status
		// once the engine outcome resolves (immediately for queued jobs,
		// after the aborted turn settles for running ones). Unknown or
		// already-settled tasks are a no-op here; the SDK handler rejects
		// cancels for terminal tasks before they reach the executor.
		this.engine.cancel(taskId);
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
			data?: Record<string, unknown>;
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
