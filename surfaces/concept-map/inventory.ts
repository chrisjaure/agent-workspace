// SDK resource inventory for the concept-map extractor: extension tools,
// commands, and load errors as pi itself discovers them in a workspace,
// replacing regex source scanning. Configuration is hermetic (in-memory
// settings, so no package installs or settings-driven disabling; project
// trust denied, so project-local .pi resources are excluded; prompts,
// themes, context files, and skills off), but discovery executes extension
// factory code in-process: factories may read env or touch the filesystem.
// Ambient agent env vars that gate registration are scrubbed during the
// load and restored after, so a subagent-run build inventories the same
// extensions as a parent-run build. Package-provided extensions are out
// of scope; only locally discovered extensions are inventoried, matching
// the declared-config baseline extract.ts builds. Activation analysis
// lives in activations.ts; the live MCP overlay in live.ts.
import path from "node:path";
import {
	DefaultResourceLoader,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

export interface InventoryTool {
	name: string;
	defaultActive: boolean;
}

export interface InventoryExtension {
	name: string;
	entryPath: string;
	tools: Array<InventoryTool>;
	commands: Array<string>;
}

export interface InventoryError {
	path: string;
	error: string;
}

export interface ExtensionInventory {
	extensions: Array<InventoryExtension>;
	errors: Array<InventoryError>;
}

// Env vars that make extensions skip registration when pi runs them inside
// a subagent (peer-chat, subagents). Scrubbed so inventory is independent
// of who launched the build.
const SCRUBBED_ENV = ["AGENT_LOCAL_PORT", "AGENT_INSTANCE_ID", "AGENT_DEPTH"];

// Code-unit comparison: localeCompare output varies with process locale,
// which would make generated graph output non-reproducible.
function cmp(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

// Promise-chain mutex: env scrubbing mutates process-global state, so
// overlapping loads must not interleave save/delete/restore sequences.
let scrubChain: Promise<unknown> = Promise.resolve();

// Serialized scrub/restore: concurrent loads never observe each other's
// restored env, and the ambient env is restored even when fn throws.
export function withScrubbedEnv<T>(fn: () => Promise<T>): Promise<T> {
	const run = scrubChain.then(async () => {
		const saved = new Map<string, string | undefined>();
		for (const key of SCRUBBED_ENV) {
			saved.set(key, process.env[key]);
			delete process.env[key];
		}
		try {
			return await fn();
		} finally {
			for (const [key, value] of saved) {
				if (value === undefined) {
					delete process.env[key];
				} else {
					process.env[key] = value;
				}
			}
		}
	});
	scrubChain = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

function extensionName(entryPath: string): string {
	const base = path.basename(entryPath);
	if (base.startsWith("index.")) {
		return path.basename(path.dirname(entryPath));
	}
	return base.replace(/\.(ts|js|mjs|cjs)$/, "");
}

function relTo(root: string, p: string): string {
	const r = path.relative(root, p);
	return r.startsWith("..") ? p : r.split(path.sep).join("/");
}

export async function loadInventory(
	workspaceRoot: string,
): Promise<ExtensionInventory> {
	const agentDir = path.join(workspaceRoot, "pi");
	const loader = new DefaultResourceLoader({
		cwd: workspaceRoot,
		agentDir,
		settingsManager: SettingsManager.inMemory(),
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	const { extensions, errors } = await withScrubbedEnv(async () => {
		await loader.reload({ resolveProjectTrust: async () => false });
		return loader.getExtensions();
	});
	return {
		extensions: extensions
			.map((ext) => ({
				name: extensionName(ext.resolvedPath),
				entryPath: relTo(workspaceRoot, ext.resolvedPath),
				tools: [...ext.tools.values()]
					.map((t) => ({
						name: t.definition.name,
						defaultActive: t.definition.defaultActive !== false,
					}))
					.sort((x, y) => cmp(x.name, y.name)),
				commands: [...ext.commands.keys()].sort(cmp),
			}))
			.sort((x, y) => cmp(x.name, y.name)),
		errors: errors.map((e) => ({
			path: relTo(workspaceRoot, e.path),
			error: e.error,
		})),
	};
}
