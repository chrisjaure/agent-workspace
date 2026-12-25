// Instance resolution for delegation: ensure a subagent instance is
// running (validated launcher adapter) and resolve an already-running
// instance from the registry without spawning. Local-wire request
// policy lives in delegate-client.ts; error taxonomy in
// delegate-errors.ts.
import {
	ensureSubagent,
	resolveWorkspaceRoot,
	LauncherError,
} from "./launcher.ts";
import type { LaunchInfo } from "./launcher.ts";
import { agentStateDir, readRegistry, registryPath } from "./registry.ts";
import { DelegateError, errMessage } from "./delegate-errors.ts";

/** A running instance's connection details, resolved from the registry. */
export interface RegisteredInstance {
	endpoint: string;
	token: string;
}

const INSTANCE_NAME_RE = /^[a-z0-9_-]+$/;
const INSTANCE_CONTEXT_RE = /^[A-Za-z0-9_-]+$/;
const ENDPOINT_PREVIEW_CHARS = 200;

/**
 * Resolve a running instance's endpoint/token from the launcher
 * registry by name+context, without ensuring or spawning anything
 * (stop_agent must never resurrect a pane just to cancel into it).
 * Throws DelegateError when no usable instance is registered.
 */
export function resolveRegisteredInstance(
	name: string,
	contextId: string,
	opts?: { stateDir?: string; workspaceRoot?: string },
): RegisteredInstance {
	if (!INSTANCE_NAME_RE.test(name) || !INSTANCE_CONTEXT_RE.test(contextId)) {
		throw new DelegateError(
			"agent_error",
			`invalid instance handle '${name}' (${contextId})`,
			false,
		);
	}
	const root = opts?.workspaceRoot ?? resolveWorkspaceRoot();
	const stateDir = opts?.stateDir ?? (root ? agentStateDir(root) : undefined);
	if (!stateDir) {
		throw new DelegateError(
			"launcher_error",
			"cannot resolve the workspace state dir for instance lookup",
			false,
		);
	}
	const file = registryPath(stateDir, name, contextId);
	const reg = readRegistry(file);
	if (
		reg.port === undefined ||
		!reg.token ||
		reg.name !== name ||
		reg.context !== contextId
	) {
		throw new DelegateError(
			"launcher_error",
			`no running instance registered for '${name}' (${contextId})`,
			false,
		);
	}
	return { endpoint: `http://127.0.0.1:${reg.port}`, token: reg.token };
}

/** Ensure an instance is running and validate the launcher's endpoint before trusting it. */
export async function ensure(
	name: string,
	contextId: string | undefined,
	signal: AbortSignal | undefined,
	ensureFn: typeof ensureSubagent = ensureSubagent,
	worktree?: string,
): Promise<LaunchInfo> {
	try {
		const info = await ensureFn(name, contextId ?? "", {
			signal,
			...(worktree ? { worktree } : null),
		});
		// Validate before trusting: a stale or foreign process must never
		// silently become this delegation's endpoint.
		if (
			!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.endpoint) ||
			info.name !== name
		) {
			throw new DelegateError(
				"launcher_error",
				`launcher returned invalid endpoint for agent '${name}': ${JSON.stringify(info)?.slice(0, ENDPOINT_PREVIEW_CHARS)}`,
				false,
			);
		}
		return info;
	} catch (error) {
		if (error instanceof DelegateError) {
			throw error;
		}
		if (
			signal?.aborted ||
			(error instanceof Error && error.name === "AbortError") ||
			(error instanceof LauncherError && error.kind === "aborted")
		) {
			throw new DelegateError(
				"aborted",
				"talk_to_agent aborted (caller cancelled)",
			);
		}
		if (error instanceof LauncherError) {
			throw new DelegateError(
				"launcher_error",
				`launcher failed for agent '${name}': ${error.message}`,
				error.permanent ? false : undefined,
			);
		}
		throw new DelegateError(
			"launcher_error",
			`launcher failed for agent '${name}': ${errMessage(error)}`,
		);
	}
}
