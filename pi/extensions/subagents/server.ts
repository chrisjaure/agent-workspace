// Private local-wire HTTP transport for subagent jobs: an Express app
// serving health identity plus bearer-gated submit/result/cancel
// endpoints over a JobService. Loopback only; the per-instance token
// (launcher-generated) gates every route except unauthenticated health,
// which carries identity only and no secrets.
import { timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { LOCAL_WIRE_PROTOCOL, toJsonValue } from "./client.ts";
import type { JobGateway } from "./job-service.ts";

export const DEFAULT_MAX_BODY_BYTES = 1_048_576;

export interface LocalServerOptions {
	name: string;
	/** Launcher-minted identity echoed by /health and checked on reuse. */
	instanceId: string;
	/** When set, job routes must carry `Authorization: Bearer <token>`. */
	authToken?: string;
	maxBodyBytes?: number;
	jobs: JobGateway;
}

const BEARER_PREFIX = "Bearer ";
const HTTP_STATUS_BAD_REQUEST = 400;
const HTTP_STATUS_UNAUTHORIZED = 401;
const HTTP_STATUS_NOT_FOUND = 404;
const HTTP_STATUS_PAYLOAD_TOO_LARGE = 413;
const HTTP_STATUS_ACCEPTED = 202;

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
				errorKind: "unauthorized",
				detail: "unauthorized",
			});
			return;
		}
		next();
	};
}

function jobNotFound(res: Response): void {
	res.status(HTTP_STATUS_NOT_FOUND).json({
		errorKind: "agent_error",
		detail: "job not found (receiver may have restarted)",
	});
}

export function createLocalApp(opts: LocalServerOptions): express.Express {
	const app = express();
	app.disable("x-powered-by");
	// Health (open): identity for launcher readiness/reuse checks.
	app.get("/health", (_req, res) => {
		res.json({
			name: opts.name,
			protocol: LOCAL_WIRE_PROTOCOL,
			instanceId: opts.instanceId,
		});
	});
	if (opts.authToken) {
		app.use(bearerAuth(opts.authToken));
	}
	app.use(express.json({ limit: opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES }));
	app.post("/jobs", async (req, res) => {
		const result = await opts.jobs.submit(toJsonValue(req.body));
		if ("rejection" in result) {
			res.status(result.rejection.status).json({
				errorKind: result.rejection.errorKind,
				detail: result.rejection.detail,
			});
			return;
		}
		res.status(HTTP_STATUS_ACCEPTED).json(result.snapshot);
	});
	app.get("/jobs/:jobId", (req, res) => {
		const snapshot = opts.jobs.snapshot(req.params.jobId);
		if (!snapshot) {
			jobNotFound(res);
			return;
		}
		res.json(snapshot);
	});
	app.post("/jobs/:jobId/cancel", async (req, res) => {
		const snapshot = await opts.jobs.cancel(req.params.jobId);
		if (!snapshot) {
			jobNotFound(res);
			return;
		}
		res.json(snapshot);
	});
	// JSON body failures (malformed, over the size cap) become structured
	// rejections instead of Express HTML error pages.
	app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
		if (res.headersSent) {
			next(err);
			return;
		}
		const errType =
			typeof err === "object" && err !== null && "type" in err
				? err.type
				: undefined;
		const errStatus =
			typeof err === "object" && err !== null && "status" in err
				? err.status
				: undefined;
		if (errType === "entity.too.large") {
			res.status(HTTP_STATUS_PAYLOAD_TOO_LARGE).json({
				errorKind: "agent_error",
				detail: "request body too large",
			});
			return;
		}
		if (err instanceof SyntaxError || errStatus === HTTP_STATUS_BAD_REQUEST) {
			res.status(HTTP_STATUS_BAD_REQUEST).json({
				errorKind: "agent_error",
				detail: "malformed JSON body",
			});
			return;
		}
		next(err);
	});
	return app;
}

export function listenLocalServer(
	app: express.Express,
	port: number,
): Promise<Server> {
	return new Promise((resolve, reject) => {
		const server = app.listen(port, "127.0.0.1", () => resolve(server));
		server.once("error", reject);
	});
}
