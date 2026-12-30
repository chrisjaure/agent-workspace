// SDK resource inventory for the concept-map extractor: extension tools,
// commands, skills, and load errors as pi itself discovers them in a
// workspace, replacing regex source scanning and the static skills walk.
// Configuration is hermetic (in-memory settings, so no package installs
// or settings-driven disabling; project trust denied, so project-local
// .pi resources are excluded; prompts, themes, and context files off),
// but discovery executes extension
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

export interface InventorySkill {
	name: string;
	description: string;
	dirName: string;
	absDir: string;
	// Pi hides these from automatic model selection (only /skill:name
	// reaches them), so they never count as inherited via discovery.
	disableModelInvocation: boolean;
}

export interface ExtensionInventory {
	extensions: Array<InventoryExtension>;
	skills: Array<InventorySkill>;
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

type LoaderOptions = ConstructorParameters<typeof DefaultResourceLoader>[0];

async function runLoader(workspaceRoot: string, options: LoaderOptions) {
	const loader = new DefaultResourceLoader(options);
	return withScrubbedEnv(async () => {
		await loader.reload({ resolveProjectTrust: async () => false });
		const ext = loader.getExtensions();
		const loaded = loader.getSkills();
		return {
			extensions: ext.extensions,
			errors: ext.errors,
			skills: loaded.skills,
			skillDiagnostics: loaded.diagnostics,
		};
	});
}

function mapExtensions(
	workspaceRoot: string,
	extensions: Awaited<ReturnType<typeof runLoader>>["extensions"],
): Array<InventoryExtension> {
	return extensions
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
		.sort((x, y) => cmp(x.name, y.name));
}

function hermeticOptions(workspaceRoot: string): LoaderOptions {
	return {
		cwd: workspaceRoot,
		agentDir: path.join(workspaceRoot, "pi"),
		settingsManager: SettingsManager.inMemory(),
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	};
}

export async function loadInventory(
	workspaceRoot: string,
): Promise<ExtensionInventory> {
	const { extensions, errors, skills, skillDiagnostics } = await runLoader(
		workspaceRoot,
		hermeticOptions(workspaceRoot),
	);
	// Skills are charted only as direct children of pi/skills (the declared
	// baseline scope); anything pi loads from elsewhere fails loud below
	// rather than silently widening scope. Warning diagnostics on skills pi
	// did load are not fatal; warnings for SKILL.md files pi excluded are.
	const skillsRoot = path.resolve(workspaceRoot, "pi", "skills");
	const scopedSkills = new Set<string>();
	const outOfScope: Array<string> = [];
	for (const s of skills) {
		const resolved = path.resolve(s.baseDir);
		if (path.dirname(resolved) === skillsRoot) {
			scopedSkills.add(resolved);
		} else {
			outOfScope.push(s.filePath);
		}
	}
	const loadedSkillPaths = new Set(skills.map((s) => s.filePath));
	return {
		extensions: mapExtensions(workspaceRoot, extensions),
		skills: skills
			.filter((s) => scopedSkills.has(path.resolve(s.baseDir)))
			.map((s) => ({
				name: s.name,
				description: s.description,
				dirName: path.basename(s.baseDir),
				absDir: s.baseDir,
				disableModelInvocation: s.disableModelInvocation === true,
			}))
			.sort((x, y) => cmp(x.dirName, y.dirName)),
		errors: [
			...errors.map((e) => ({
				path: relTo(workspaceRoot, e.path),
				error: e.error,
			})),
			...outOfScope.map((p) => ({
				path: relTo(workspaceRoot, p),
				error: "skill loaded from outside pi/skills scope",
			})),
			...skillDiagnostics
				.filter(
					(d) =>
						d.type === "collision" ||
						d.type === "error" ||
						(d.path !== undefined &&
							path.basename(d.path) === "SKILL.md" &&
							!loadedSkillPaths.has(d.path)),
				)
				.map((d) => ({
					path: d.path ? relTo(workspaceRoot, d.path) : "",
					error:
						d.collision !== undefined
							? `${d.message} (collision: ${relTo(workspaceRoot, d.collision.winnerPath)} wins over ${relTo(workspaceRoot, d.collision.loserPath)})`
							: d.message,
				})),
		],
	};
}

// Scoped per-agent tools (agents/<name>/tools/*.ts, launched via -e) are
// not agent-dir extensions, so the main inventory never sees them. This
// pass loads exactly those paths with extension discovery otherwise off:
// registered tool names come from pi, not from filename stems.
export async function loadScopedToolInventory(
	workspaceRoot: string,
	toolPaths: Array<string>,
): Promise<ExtensionInventory> {
	if (toolPaths.length === 0) {
		return { extensions: [], skills: [], errors: [] };
	}
	const { extensions, errors } = await runLoader(workspaceRoot, {
		...hermeticOptions(workspaceRoot),
		noExtensions: true,
		noSkills: true,
		additionalExtensionPaths: toolPaths,
	});
	return {
		extensions: mapExtensions(workspaceRoot, extensions),
		skills: [],
		errors: errors.map((e) => ({
			path: relTo(workspaceRoot, e.path),
			error: e.error,
		})),
	};
}
