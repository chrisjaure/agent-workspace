// HTTP transport for subagent tasks: an Express app serving the Agent
// Card plus the @a2a-js/sdk JSON-RPC handler over a DefaultRequestHandler
// backed by an in-memory task store. Bearer auth (launcher-generated
// per-instance token) gates the RPC surface; the Agent Card stays open on
// loopback for launcher readiness checks, as before.
import { timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import type { AgentCard } from "@a2a-js/sdk";
import { DefaultRequestHandler, InMemoryTaskStore } from "@a2a-js/sdk/server";
import type { AgentExecutor, TaskStore } from "@a2a-js/sdk/server";
import {
	agentCardHandler,
	jsonRpcHandler,
	UserBuilder,
} from "@a2a-js/sdk/server/express";

export { AgentEvent } from "@a2a-js/sdk/server";
export type {
	AgentExecutor,
	ExecutionEventBus,
	RequestContext,
} from "@a2a-js/sdk/server";

export const DEFAULT_MAX_BODY_BYTES = 1_048_576;

export interface SubagentServerOptions {
	name: string;
	description: string;
	/** Port the card's interface URL points at (launcher-allocated). */
	port: number;
	/** When set, RPC requests must carry `Authorization: Bearer <token>`. */
	authToken?: string;
	maxBodyBytes?: number;
	executor: AgentExecutor;
	/** Defaults to InMemoryTaskStore (tasks do not survive host restart). */
	taskStore?: TaskStore;
}

export function buildAgentCard(opts: {
	name: string;
	description: string;
	port: number;
}): AgentCard {
	return {
		name: opts.name,
		description: opts.description,
		supportedInterfaces: [
			{
				url: `http://127.0.0.1:${opts.port}/`,
				protocolBinding: "JSONRPC",
				protocolVersion: "1.0",
				tenant: "",
			},
		],
		provider: undefined,
		version: "1.0.0",
		capabilities: { streaming: true, pushNotifications: false, extensions: [] },
		securitySchemes: {},
		securityRequirements: [],
		defaultInputModes: ["text/plain"],
		defaultOutputModes: ["text/plain"],
		skills: [],
		signatures: [],
	};
}

const BEARER_PREFIX = "Bearer ";
const HTTP_STATUS_UNAUTHORIZED = 401;

function bearerAuth(token: string) {
	return (req: Request, res: Response, next: NextFunction) => {
		const header = String(req.headers.authorization ?? "");
		const provided = header.startsWith(BEARER_PREFIX)
			? header.slice(BEARER_PREFIX.length)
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

export function createSubagentApp(
	opts: SubagentServerOptions,
): express.Express {
	const card = buildAgentCard(opts);
	const requestHandler = new DefaultRequestHandler(
		card,
		opts.taskStore ?? new InMemoryTaskStore(),
		opts.executor,
	);
	const app = express();
	// Agent Card (open): canonical path plus the legacy alias the previous
	// hand-rolled server served; launcher readiness polls the canonical one.
	const cardHandler = agentCardHandler({ agentCardProvider: async () => card });
	app.use("/.well-known/agent-card.json", cardHandler);
	app.use("/.well-known/agent.json", cardHandler);
	if (opts.authToken) {
		app.use(bearerAuth(opts.authToken));
	}
	app.use(express.json({ limit: opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES }));
	app.use(
		jsonRpcHandler({
			requestHandler,
			userBuilder: UserBuilder.noAuthentication,
		}),
	);
	return app;
}

export function listenSubagentServer(
	app: express.Express,
	port: number,
): Promise<Server> {
	return new Promise((resolve, reject) => {
		const server = app.listen(port, "127.0.0.1", () => resolve(server));
		server.once("error", reject);
	});
}
