// Shared private local-wire primitives used by both ends of the wire
// (launcher, receiver/server, bench registry view) and by client-side
// helpers: the protocol identity string, JSON body validation, and the
// unauthenticated /health probe. Job calls (submit/get/cancel) and
// their policy live in client.ts; launch/reuse policy (including the
// launcher's TCP port-occupancy distinction) lives in launcher.ts.
// JSON-value parsing itself lives in ../lib/json.ts and is re-exported
// here for existing wire consumers.
import { toJsonObject } from "../lib/json.ts";
import type { JsonObject } from "../lib/json.ts";

export { toJsonObject, toJsonValue } from "../lib/json.ts";
export type { JsonObject, JsonValue } from "../lib/json.ts";

export const LOCAL_WIRE_PROTOCOL = "local-wire/1";

export const HEALTH_PROBE_TIMEOUT_MS = 2000;

export interface HealthSnapshot {
	name: string;
	protocol: string;
	instanceId: string;
}

export interface HealthExpectation {
	name: string;
	/** When set (including ""), the snapshot instanceId must equal it. */
	instanceId?: string;
}

export function healthMatchesSnapshot(
	health: HealthSnapshot | undefined,
	expected: HealthExpectation,
): boolean {
	return (
		health !== undefined &&
		health.name === expected.name &&
		health.protocol === LOCAL_WIRE_PROTOCOL &&
		(expected.instanceId === undefined ||
			health.instanceId === expected.instanceId)
	);
}

export type HealthProbeResult =
	| { kind: "responded"; health: HealthSnapshot | undefined }
	| { kind: "unreachable" };

/**
 * One-shot /health probe. `responded` means an HTTP response arrived
 * (health is undefined when the status was not ok or the body was not
 * a well-formed health snapshot); `unreachable` means no response
 * arrived (network error, timeout, or abort). The distinction lets
 * callers fall back to a TCP occupancy check only when nothing spoke.
 */
export async function probeHealth(
	endpoint: string,
	signal?: AbortSignal,
): Promise<HealthProbeResult> {
	let res: Response;
	try {
		res = await fetch(`${endpoint}/health`, { signal });
	} catch {
		return { kind: "unreachable" };
	}
	if (!res.ok) {
		return { kind: "responded", health: undefined };
	}
	let body: JsonObject | undefined;
	try {
		body = toJsonObject(await res.json());
	} catch {
		body = undefined;
	}
	if (
		typeof body?.name !== "string" ||
		typeof body?.protocol !== "string" ||
		typeof body?.instanceId !== "string"
	) {
		return { kind: "responded", health: undefined };
	}
	return {
		kind: "responded",
		health: {
			name: body.name,
			protocol: body.protocol,
			instanceId: body.instanceId,
		},
	};
}

/** Unauthenticated health probe; undefined when unreachable or malformed. */
export async function fetchHealth(
	endpoint: string,
	signal?: AbortSignal,
): Promise<HealthSnapshot | undefined> {
	const probe = await probeHealth(endpoint, signal);
	return probe.kind === "responded" ? probe.health : undefined;
}

export async function probeHealthMatches(
	endpoint: string,
	expected: HealthExpectation,
	signal?: AbortSignal,
): Promise<boolean> {
	const probe = await probeHealth(endpoint, signal);
	return (
		probe.kind === "responded" && healthMatchesSnapshot(probe.health, expected)
	);
}
