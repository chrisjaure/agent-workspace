// Pure two-hop focus paths for the concept map.
// Browser copy: build.ts inlines this file (types and export list
// stripped) before client.js; the client passes its node lookup, edges,
// and first-edge predicate (the simulation-aware first-hop gate)
// explicitly. No globals, no DOM.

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

function nodeLookup(nodes: Hop2Nodes, id: string): Hop2Node | undefined {
	if (Array.isArray(nodes)) return nodes.find((n) => n.id === id);
	if (nodes instanceof Map) return nodes.get(id);
	return nodes[id];
}

function incident(id: string, edges: Array<Hop2Edge>): Array<Hop2Edge> {
	return edges.filter((e) => e.source === id || e.target === id);
}

// Continue one edge past an extension or MCP intermediate in the same
// direction of travel (root -> extension -> tool, researcher -> MCP server
// -> exposed tool, and the reverses); commands stay one hop away from
// their registering extension.
function hop2Edges(
	id: string,
	nodes: Hop2Nodes,
	edges: Array<Hop2Edge>,
	firstEdgePasses?: Hop2FirstEdgePasses,
): Array<Hop2Result> {
	if (typeof firstEdgePasses !== "function")
		throw new Error("hop2Edges requires a firstEdgePasses predicate");
	const passes = firstEdgePasses;
	const out: Array<Hop2Result> = [];
	for (const e1 of incident(id, edges)) {
		if (!passes(e1, id)) continue;
		const fwd = e1.source === id;
		const mid = fwd ? e1.target : e1.source;
		const midNode = nodeLookup(nodes, mid);
		if (!midNode || (midNode.type !== "extension" && midNode.type !== "mcp"))
			continue;
		for (const e2 of incident(mid, edges)) {
			if (e2 === e1 || !e2.explicit || e2.kind === "provides-command") continue;
			let far: string;
			if (fwd) {
				if (e2.source !== mid) continue;
				far = e2.target;
			} else {
				if (e2.target !== mid) continue;
				far = e2.source;
			}
			if (far === id) continue;
			const farNode = nodeLookup(nodes, far);
			if (!farNode || farNode.type === "package") continue;
			out.push({ edge: e2, via: mid, far });
		}
	}
	return out;
}

export { hop2Edges };
