// Type-only declarations for the concept-map pure modules, which are
// plain .mjs with no build step. Wildcard specifiers because relative
// ambient declarations are ignored by TypeScript.

declare module "*/concept-map/prompts.mjs" {
	export interface PromptDetail {
		absPath?: string;
		model?: string;
		thinking?: string;
		skillsPresent?: boolean;
		skills?: Array<string>;
		privateSkills?: Array<string>;
		privateTools?: Array<string>;
		declaredTools?: Array<string>;
		mcp?: Array<string>;
		mcpPresent?: boolean;
		maxTurns?: number | string;
	}
	export interface PromptNode {
		name: string;
		filePath?: string;
		detail: PromptDetail;
	}
	export type WsSkills = Array<string | { name: string }> | number | undefined;
	export function thinkingNote(d: { thinking?: string }): string;
	export function currentSkillsState(
		d: PromptDetail,
		wsSkills: WsSkills,
	): string;
	export function privateNote(d: PromptDetail): string;
	export function scopeSkillsPrompt(
		node: PromptNode,
		targets: Array<string>,
		wsSkills?: WsSkills,
	): string;
	export function changeModelPrompt(
		node: PromptNode,
		targetModel: string,
	): string;
	export function restrictMcpPrompt(
		node: PromptNode,
		targets: Array<string>,
	): string;
	export function generatePrompt(
		node: PromptNode,
		promptState: {
			action?: string;
			skills?: Array<string>;
			model?: string;
			mcp?: Array<string>;
		},
		wsSkills?: WsSkills,
	): string;
}

declare module "*/concept-map/skills.mjs" {
	export type WsSkillEntry = string | { name: string };
	export function resolveWsSkillName(
		raw: string,
		wsSkills: Array<WsSkillEntry>,
	): string | null;
	export function effectiveSkillNames(
		d: { skillsPresent?: boolean; skills?: Array<string> },
		wsSkills: Array<WsSkillEntry>,
	): Array<string>;
}

declare module "*/concept-map/hop2.mjs" {
	export interface Hop2Node {
		id: string;
		type: string;
	}
	export interface Hop2Edge {
		source: string;
		target: string;
		kind: string;
		explicit: boolean;
	}
	export type Hop2Nodes =
		| Array<Hop2Node>
		| Map<string, Hop2Node>
		| Record<string, Hop2Node>;
	export type Hop2FirstEdgePasses = (edge: Hop2Edge, id: string) => boolean;
	export interface Hop2Result {
		edge: Hop2Edge;
		via: string;
		far: string;
	}
	// Throws when firstEdgePasses is omitted or not a function.
	export function hop2Edges(
		id: string,
		nodes: Hop2Nodes,
		edges: Array<Hop2Edge>,
		firstEdgePasses?: Hop2FirstEdgePasses,
	): Array<Hop2Result>;
}

declare module "*/concept-map/extract.mjs" {
	export interface GraphNode {
		id: string;
		type: string;
		name: string;
		label: string;
		detail: {
			exposedToolNames?: Array<string>;
			declaredByDefinitions?: Array<string>;
			mcpServer?: string;
		};
	}
	export interface GraphEdge {
		source: string;
		target: string;
		kind: string;
		explicit: boolean;
		modes: Array<string>;
	}
	export interface ConceptGraph {
		schemaVersion: number;
		workspaceRoot: string;
		counts: {
			nodes: number;
			edges: number;
			explicitEdges: number;
			byType: Record<string, number>;
		};
		nodes: Array<GraphNode>;
		edges: Array<GraphEdge>;
	}
	export function buildGraph(workspaceRoot?: string): ConceptGraph;
}
