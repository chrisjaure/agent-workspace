// Pure two-hop focus paths for the concept map.
// Browser copy: build.mjs inlines this file (export list stripped) before
// client.js; the client passes its node lookup, edges, and first-edge
// predicate (the simulation-aware first-hop gate) explicitly.
// No globals, no DOM.
function nodeLookup(nodes, id) {
	if (Array.isArray(nodes)) {
		for (var i = 0; i < nodes.length; i++) {
			if (nodes[i] && nodes[i].id === id) return nodes[i];
		}
		return undefined;
	}
	if (nodes && typeof nodes.get === "function") return nodes.get(id);
	return nodes ? nodes[id] : undefined;
}
function incident(id, edges) {
	return edges.filter(function (e) {
		return e.source === id || e.target === id;
	});
}
// Continue one edge past an extension or MCP intermediate in the same
// direction of travel (root -> extension -> tool, researcher -> MCP server
// -> exposed tool, and the reverses); commands stay one hop away from
// their registering extension.
function hop2Edges(id, nodes, edges, firstEdgePasses) {
	if (typeof firstEdgePasses !== "function")
		throw new Error("hop2Edges requires a firstEdgePasses predicate");
	var passes = firstEdgePasses;
	var out = [];
	incident(id, edges).forEach(function (e1) {
		if (!passes(e1, id)) return;
		var fwd = e1.source === id;
		var mid = fwd ? e1.target : e1.source;
		var midNode = nodeLookup(nodes, mid);
		if (!midNode || (midNode.type !== "extension" && midNode.type !== "mcp"))
			return;
		incident(mid, edges).forEach(function (e2) {
			if (e2 === e1 || !e2.explicit || e2.kind === "provides-command") return;
			var far;
			if (fwd) {
				if (e2.source !== mid) return;
				far = e2.target;
			} else {
				if (e2.target !== mid) return;
				far = e2.source;
			}
			if (far === id) return;
			var farNode = nodeLookup(nodes, far);
			if (!farNode || farNode.type === "package") return;
			out.push({ edge: e2, via: mid, far: far });
		});
	});
	return out;
}
export { hop2Edges };
