// Runtime schema for the concept-map graph contract (graph.json) and
// concept-data.json, enforced at every JSON boundary: extract.ts output,
// build.ts --graph/concept-data input, and the bench map --json shim.
// The Static<> types below are the canonical TS types for graph nodes;
// detail/summary shapes are discriminated by node type.
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";

const strArr = Type.Array(Type.String());

const nodeBaseFields = {
	id: Type.String(),
	name: Type.String(),
	label: Type.String(),
	subtitle: Type.String(),
	filePath: Type.Union([Type.String(), Type.Null()]),
	badges: strArr,
};

function nodeSchema<
	const TypeName extends string,
	const Summary extends TSchema,
	const Detail extends TSchema,
>(
	typeName: TypeName,
	origin: string | TSchema,
	summary: Summary,
	detail: Detail,
) {
	return Type.Object({
		...nodeBaseFields,
		type: Type.Literal(typeName),
		origin: typeof origin === "string" ? Type.Literal(origin) : origin,
		summary,
		detail,
	});
}

const emptySummary = Type.Object({});

const rootDetail = Type.Object({
	defaultModelRaw: Type.String(),
	defaultModelResolved: Type.String(),
	defaultModelMatchedBySuffix: Type.Boolean(),
	defaultThinkingLevel: Type.Unknown(),
	defaultToolsRaw: strArr,
	defaultToolsResolved: strArr,
	scopedModels: strArr,
	packageSpecs: strArr,
	skillDiscovery: Type.String(),
});
const rootSummary = Type.Object({
	defaultModel: Type.String(),
	defaultThinkingLevel: Type.String(),
	defaultTools: Type.String(),
	scopedModels: Type.Number(),
	packages: Type.Number(),
	workspaceSkills: Type.String(),
	mcpServers: Type.Optional(Type.String()),
});
const rootNode = nodeSchema("root", "config", rootSummary, rootDetail);

const packageNode = nodeSchema(
	"package",
	"config",
	Type.Object({ spec: Type.String(), version: Type.String() }),
	Type.Object({ spec: Type.String(), packageName: Type.String() }),
);

const modelNode = nodeSchema(
	"model",
	"config",
	Type.Object({
		provider: Type.String(),
		scopedInSettings: Type.Boolean(),
		usedByDefinitions: Type.Number(),
	}),
	Type.Object({
		modelId: Type.String(),
		shortName: Type.String(),
		scopedInSettings: Type.Boolean(),
		isRootDefault: Type.Boolean(),
		referencedByDefinitions: strArr,
		referencedCount: Type.Number(),
		blackholeRoles: strArr,
	}),
);

const workspaceSkillNode = nodeSchema(
	"skill",
	"workspace",
	Type.Object({
		origin: Type.Literal("workspace"),
		inheritedBy: Type.String(),
		explicitlyLoadedBy: Type.Number(),
	}),
	Type.Object({
		skillName: Type.String(),
		description: Type.String(),
		origin: Type.Literal("workspace"),
		directory: Type.String(),
		ownerDefinition: Type.Null(),
		inheritedByDefinitions: strArr,
		explicitlyLoadedBy: strArr,
		disableModelInvocation: Type.Boolean(),
	}),
);
const privateSkillNode = nodeSchema(
	"skill",
	"private",
	Type.Object({
		origin: Type.Literal("private"),
		owner: Type.String(),
		inheritedBy: Type.String(),
	}),
	Type.Object({
		skillName: Type.String(),
		description: Type.String(),
		origin: Type.Literal("private"),
		directory: Type.String(),
		ownerDefinition: Type.String(),
		inheritedByDefinitions: strArr,
		explicitlyLoadedBy: strArr,
	}),
);

const builtinToolSummary = Type.Object({
	declaredByCount: Type.Number(),
	origin: Type.String(),
});
const builtinToolDetail = Type.Object({
	toolName: Type.String(),
	origin: Type.Union([Type.Literal("private"), Type.Literal("builtin")]),
	declaredByDefinitions: strArr,
});
const privateToolNode = nodeSchema(
	"tool",
	"private",
	builtinToolSummary,
	builtinToolDetail,
);
const builtinToolNode = nodeSchema(
	"tool",
	"builtin",
	builtinToolSummary,
	builtinToolDetail,
);
const mcpToolNode = nodeSchema(
	"tool",
	"mcp",
	emptySummary,
	Type.Object({
		mcpServer: Type.String(),
		piToolName: Type.String(),
		declaredByDefinitions: strArr,
		liveVerified: Type.Optional(Type.Literal(true)),
		exposure: Type.Optional(Type.String()),
		active: Type.Optional(Type.Boolean()),
	}),
);
const extensionToolNode = nodeSchema(
	"tool",
	"extension",
	emptySummary,
	Type.Object({ providedBy: Type.String() }),
);

const mcpNode = nodeSchema(
	"mcp",
	"config",
	Type.Object({
		declaredBy: Type.String(),
		subagentNoMcpCount: Type.Number(),
	}),
	Type.Object({
		serverName: Type.String(),
		declaredByDefinitions: strArr,
		disabledBySubagentNoMcpDefinitions: strArr,
		toolPattern: Type.String(),
		exposedToolNames: strArr,
		// "connected" means at least one live tool became visible; a
		// connected server exposing zero tools reports "unconnected".
		liveStatus: Type.Optional(
			Type.Union([Type.Literal("connected"), Type.Literal("unconnected")]),
		),
		liveToolNames: Type.Optional(strArr),
	}),
);

const definitionNode = nodeSchema(
	"definition",
	"workspace",
	Type.Object({
		model: Type.String(),
		thinking: Type.String(),
		"subagent.max_turns": Type.String(),
		skills: Type.String(),
		"subagent.tools": Type.String(),
		compiledTools: Type.String(),
	}),
	Type.Object({
		path: Type.String(),
		absPath: Type.String(),
		description: Type.String(),
		model: Type.String(),
		thinking: Type.String(),
		maxTurns: Type.String(),
		maxTurnsNumber: Type.Union([Type.Number(), Type.Null()]),
		skillsPresent: Type.Boolean(),
		skills: strArr,
		skillDiscovery: Type.String(),
		noSkillsFlag: Type.Boolean(),
		privateSkills: strArr,
		skillPaths: strArr,
		toolsPresent: Type.Boolean(),
		declaredTools: strArr,
		compiledToolsCsv: Type.String(),
		compiledToolTokens: strArr,
		privateTools: strArr,
		mcpPresent: Type.Boolean(),
		mcp: strArr,
		mcpDisabledInSubagent: Type.Boolean(),
		harnessOverride: strArr,
		rootModeIgnored: Type.Object({
			toolsAndMcp: strArr,
			maxTurnsEnforced: Type.Boolean(),
			privateToolsStillLoadedViaE: Type.Boolean(),
			rootHasToolsFlag: Type.Boolean(),
			rootHasNoMcpFlag: Type.Boolean(),
		}),
	}),
);

const extensionNode = nodeSchema(
	"extension",
	"extension",
	Type.Object({ provides: Type.String() }),
	Type.Object({
		entry: Type.String(),
		tools: strArr,
		commands: strArr,
	}),
);

const commandNode = nodeSchema(
	"command",
	"extension",
	emptySummary,
	Type.Object({ providedBy: Type.String() }),
);

export const GraphNodeSchema = Type.Union([
	rootNode,
	packageNode,
	modelNode,
	workspaceSkillNode,
	privateSkillNode,
	privateToolNode,
	builtinToolNode,
	mcpToolNode,
	extensionToolNode,
	mcpNode,
	definitionNode,
	extensionNode,
	commandNode,
]);

export type GraphNode = Static<typeof GraphNodeSchema>;
export type NodeType = GraphNode["type"];
export type LaunchMode = "subagent" | "root";

export const GraphEdgeSchema = Type.Object({
	source: Type.String(),
	target: Type.String(),
	kind: Type.String(),
	explicit: Type.Boolean(),
	modes: Type.Array(
		Type.Union([Type.Literal("subagent"), Type.Literal("root")]),
	),
	label: Type.String(),
});
export type GraphEdge = Static<typeof GraphEdgeSchema>;

export const ConceptGraphSchema = Type.Object({
	schemaVersion: Type.Literal(1),
	workspaceRoot: Type.String(),
	sourceNote: Type.String(),
	counts: Type.Object({
		nodes: Type.Number(),
		edges: Type.Number(),
		explicitEdges: Type.Number(),
		byType: Type.Record(Type.String(), Type.Number()),
	}),
	nodes: Type.Array(GraphNodeSchema),
	edges: Type.Array(GraphEdgeSchema),
});
export type ConceptGraph = Static<typeof ConceptGraphSchema>;

export const ConceptDataSchema = Type.Object({
	ownerConcept: Type.Record(Type.String(), Type.String()),
	CONCEPTS: Type.Optional(
		Type.Array(
			Type.Object({
				id: Type.String(),
				cat: Type.String(),
				title: Type.Array(Type.String()),
				gloss: Type.String(),
				inst: Type.String(),
				desc: Type.Optional(Type.String()),
				box: Type.Optional(
					Type.Object({
						x: Type.Number(),
						y: Type.Number(),
						w: Type.Number(),
						h: Type.Number(),
					}),
				),
			}),
		),
	),
});
export type ConceptData = Static<typeof ConceptDataSchema>;

function firstSchemaError(schema: TSchema, value: unknown): string {
	for (const rawErr of Value.Errors(schema, value)) {
		const err = rawErr as { path?: string; message: string };
		return `${err.path || "(root)"}: ${err.message}`;
	}
	return "no details";
}

/** Validate an untrusted graph value; throws an Error prefixed with source on schema or invariant failure. */
export function parseConceptGraph(
	value: unknown,
	source: string,
): ConceptGraph {
	if (!Value.Check(ConceptGraphSchema, value)) {
		throw new Error(
			`${source}: invalid concept graph: ${firstSchemaError(ConceptGraphSchema, value)}`,
		);
	}
	const graph = value;
	const fail = (msg: string): never => {
		throw new Error(`${source}: invalid concept graph: ${msg}`);
	};
	if (graph.counts.nodes !== graph.nodes.length)
		fail(
			`counts.nodes ${graph.counts.nodes} != nodes.length ${graph.nodes.length}`,
		);
	if (graph.counts.edges !== graph.edges.length)
		fail(
			`counts.edges ${graph.counts.edges} != edges.length ${graph.edges.length}`,
		);
	const explicit = graph.edges.filter((e) => e.explicit).length;
	if (graph.counts.explicitEdges !== explicit)
		fail(
			`counts.explicitEdges ${graph.counts.explicitEdges} != explicit edge count ${explicit}`,
		);
	const actualByType = new Map<string, number>();
	for (const n of graph.nodes)
		actualByType.set(n.type, (actualByType.get(n.type) ?? 0) + 1);
	const byTypeKeys = new Set([
		...Object.keys(graph.counts.byType),
		...actualByType.keys(),
	]);
	for (const type of byTypeKeys) {
		const declared = graph.counts.byType[type];
		const actual = actualByType.get(type) ?? 0;
		if (declared !== actual)
			fail(`counts.byType.${type} ${declared} != actual node count ${actual}`);
	}
	const ids = new Set<string>();
	for (const n of graph.nodes) {
		if (ids.has(n.id)) fail(`duplicate node id ${n.id}`);
		ids.add(n.id);
	}
	for (const e of graph.edges) {
		if (!ids.has(e.source) || !ids.has(e.target))
			fail(`dangling edge ${e.source} -> ${e.target} (${e.kind})`);
	}
	return graph;
}

/** Validate concept-data.json content; throws an Error prefixed with source on schema failure. */
export function parseConceptData(value: unknown, source: string): ConceptData {
	if (!Value.Check(ConceptDataSchema, value)) {
		throw new Error(
			`${source}: invalid concept data: ${firstSchemaError(ConceptDataSchema, value)}`,
		);
	}
	return value;
}
