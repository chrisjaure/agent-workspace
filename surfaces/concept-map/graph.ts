// Graph contract for the concept-map extractor output (graph.json).
// Node detail/summary shapes are discriminated by node type; build.ts and
// the tests narrow on `type` instead of casting through unknown. Runtime
// enforcement of this shape at JSON boundaries lives in schema.ts.

export type NodeType =
	| "root"
	| "package"
	| "model"
	| "skill"
	| "tool"
	| "mcp"
	| "definition"
	| "extension"
	| "command";

export type NodeOrigin =
	| "config"
	| "workspace"
	| "private"
	| "builtin"
	| "mcp"
	| "extension";

export type LaunchMode = "subagent" | "root";

interface BaseNode<T extends NodeType, O extends NodeOrigin, S, D> {
	id: string;
	type: T;
	name: string;
	label: string;
	subtitle: string;
	origin: O;
	filePath: string | null;
	badges: Array<string>;
	summary: S;
	detail: D;
}

export interface RootDetail {
	defaultModelRaw: string;
	defaultModelResolved: string;
	defaultModelMatchedBySuffix: boolean;
	defaultThinkingLevel: unknown;
	defaultToolsRaw: Array<string>;
	defaultToolsResolved: Array<string>;
	scopedModels: Array<string>;
	packageSpecs: Array<string>;
	skillDiscovery: string;
}
export interface RootSummary {
	defaultModel: string;
	defaultThinkingLevel: string;
	defaultTools: string;
	scopedModels: number;
	packages: number;
	workspaceSkills: string;
}
export type RootNode = BaseNode<"root", "config", RootSummary, RootDetail>;

export interface PackageDetail {
	spec: string;
	packageName: string;
}
export interface PackageSummary {
	spec: string;
	version: string;
}
export type PackageNode = BaseNode<
	"package",
	"config",
	PackageSummary,
	PackageDetail
>;

export interface ModelDetail {
	modelId: string;
	shortName: string;
	scopedInSettings: boolean;
	isRootDefault: boolean;
	referencedByDefinitions: Array<string>;
	referencedCount: number;
	blackholeRoles: Array<string>;
}
export interface ModelSummary {
	provider: string;
	scopedInSettings: boolean;
	usedByDefinitions: number;
}
export type ModelNode = BaseNode<"model", "config", ModelSummary, ModelDetail>;

export interface WorkspaceSkillDetail {
	skillName: string;
	description: string;
	origin: "workspace";
	directory: string;
	ownerDefinition: null;
	inheritedByDefinitions: Array<string>;
	explicitlyLoadedBy: Array<string>;
}
export interface WorkspaceSkillSummary {
	origin: "workspace";
	inheritedBy: string;
	explicitlyLoadedBy: number;
}
export interface PrivateSkillDetail {
	skillName: string;
	description: string;
	origin: "private";
	directory: string;
	ownerDefinition: string;
	inheritedByDefinitions: Array<string>;
	explicitlyLoadedBy: Array<string>;
}
export interface PrivateSkillSummary {
	origin: "private";
	owner: string;
	inheritedBy: string;
}
export type SkillNode =
	| BaseNode<"skill", "workspace", WorkspaceSkillSummary, WorkspaceSkillDetail>
	| BaseNode<"skill", "private", PrivateSkillSummary, PrivateSkillDetail>;

export interface BuiltinToolDetail {
	toolName: string;
	origin: "private" | "builtin";
	declaredByDefinitions: Array<string>;
}
export interface BuiltinToolSummary {
	declaredByCount: number;
	origin: string;
}
export interface McpToolDetail {
	mcpServer: string;
	piToolName: string;
	declaredByDefinitions: Array<string>;
}
export interface ExtensionToolDetail {
	providedBy: string;
}
export type EmptySummary = Record<string, never>;
export type ToolNode =
	| BaseNode<"tool", "private", BuiltinToolSummary, BuiltinToolDetail>
	| BaseNode<"tool", "builtin", BuiltinToolSummary, BuiltinToolDetail>
	| BaseNode<"tool", "mcp", EmptySummary, McpToolDetail>
	| BaseNode<"tool", "extension", EmptySummary, ExtensionToolDetail>;

export interface McpDetail {
	serverName: string;
	declaredByDefinitions: Array<string>;
	disabledBySubagentNoMcpDefinitions: Array<string>;
	toolPattern: string;
	exposedToolNames: Array<string>;
}
export interface McpSummary {
	declaredBy: string;
	subagentNoMcpCount: number;
}
export type McpNode = BaseNode<"mcp", "config", McpSummary, McpDetail>;

export interface DefinitionDetail {
	path: string;
	absPath: string;
	description: string;
	model: string;
	thinking: string;
	maxTurns: string;
	maxTurnsNumber: number | null;
	skillsPresent: boolean;
	skills: Array<string>;
	skillDiscovery: string;
	noSkillsFlag: boolean;
	privateSkills: Array<string>;
	skillPaths: Array<string>;
	toolsPresent: boolean;
	declaredTools: Array<string>;
	compiledToolsCsv: string;
	compiledToolTokens: Array<string>;
	privateTools: Array<string>;
	mcpPresent: boolean;
	mcp: Array<string>;
	mcpDisabledInSubagent: boolean;
	harnessOverride: Array<string>;
	rootModeIgnored: {
		toolsAndMcp: Array<string>;
		maxTurnsEnforced: boolean;
		privateToolsStillLoadedViaE: boolean;
		rootHasToolsFlag: boolean;
		rootHasNoMcpFlag: boolean;
	};
}
export interface DefinitionSummary {
	model: string;
	thinking: string;
	"subagent.max_turns": string;
	skills: string;
	"subagent.tools": string;
	compiledTools: string;
}
export type DefinitionNode = BaseNode<
	"definition",
	"workspace",
	DefinitionSummary,
	DefinitionDetail
>;

export interface ExtensionDetail {
	entry: string;
	tools: Array<string>;
	commands: Array<string>;
}
export interface ExtensionSummary {
	provides: string;
}
export type ExtensionNode = BaseNode<
	"extension",
	"extension",
	ExtensionSummary,
	ExtensionDetail
>;

export interface CommandDetail {
	providedBy: string;
}
export type CommandNode = BaseNode<
	"command",
	"extension",
	EmptySummary,
	CommandDetail
>;

export type GraphNode =
	| RootNode
	| PackageNode
	| ModelNode
	| SkillNode
	| ToolNode
	| McpNode
	| DefinitionNode
	| ExtensionNode
	| CommandNode;

export interface GraphEdge {
	source: string;
	target: string;
	kind: string;
	explicit: boolean;
	modes: Array<LaunchMode>;
	label: string;
}

export interface ConceptGraph {
	schemaVersion: 1;
	workspaceRoot: string;
	sourceNote: string;
	counts: {
		nodes: number;
		edges: number;
		explicitEdges: number;
		byType: Partial<Record<NodeType, number>>;
	};
	nodes: Array<GraphNode>;
	edges: Array<GraphEdge>;
}
