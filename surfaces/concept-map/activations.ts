// Static discovery of runtime tool activations in pi extensions: finds the
// helper functions that call setActiveTools(), any direct calls outside a
// helper, and registerTool sites that start inactive (defaultActive: false).
// Context attribution (which command/event/tool activates what) also
// lives here, resolved within each extension directory; the concept-map
// extractor consumes the result instead of hand-maintaining an activations
// table.
//
// Contract: edges carry a source label (command:/tool:/event: terminal
// contexts, passed-as:<prop> for external callback roots, or residual
// fn:<name>/unclassified when no terminal is reachable), a target tool,
// and a direction. Diagnostics name every conditional tool with no
// activation edge, every residual source, and every unknown direction, so
// consumers can fail loud instead of dropping edges silently. Resolution
// (deps wiring, caller links) is scoped per directory argument.
//
// Known limits, by design: registration APIs must be called on a receiver
// literally named pi; a helper passed as a prop must be defined in the
// wiring file (imported helpers are not wired); tool names and activation
// booleans must be literals; fn: identity is file-scoped; deps objects must
// be passed inline to an Identifier-called host to get host-bound matching
// (otherwise member matching falls back to prop-name only). A passed-as:
// activation counts toward coverage, so consumers must attach such edges
// to a node or fail loud; dropping them silently voids the contract.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseSync } from "oxc-parser";

export interface AstNode {
	type: string;
	start?: number;
	end?: number;
	[key: string]: unknown;
}

export interface ActivatorHelper {
	name: string;
	tools: Array<string>;
	file: string;
}

export interface DirectActivation {
	tools: Array<string>;
	file: string;
	line: number;
	start: number;
	end: number;
}

export interface HelperCall {
	helper: string;
	file: string;
	line: number;
	start: number;
	end: number;
	// Literal first argument when the call passes one (usually the
	// activation boolean); undefined for dynamic arguments.
	firstArgBool: boolean | undefined;
	enclosingFn: string | undefined;
}

export interface ConditionalToolSite {
	name: string;
	file: string;
	line: number;
}

export type ActivationDirection = "activate" | "deactivate" | "unknown";

export interface ActivationEdge {
	// Terminal registration context (command:<name>, tool:<name>,
	// event:<name>), passed-as:<prop> for an external callback root, or
	// residual fn:<name>/unclassified when no terminal was reachable.
	source: string;
	targetTool: string;
	direction: ActivationDirection;
	file: string;
	line: number;
	via: string;
}

export interface ActivationDiscovery {
	helpers: Array<ActivatorHelper>;
	helperCalls: Array<HelperCall>;
	edges: Array<ActivationEdge>;
	direct: Array<DirectActivation>;
	conditional: Array<ConditionalToolSite>;
	diagnostics: Array<string>;
}

function isNode(value: unknown): value is AstNode {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as AstNode).type === "string"
	);
}

function children(node: AstNode): Array<AstNode> {
	const out: Array<AstNode> = [];
	for (const value of Object.values(node)) {
		if (Array.isArray(value)) {
			for (const item of value) if (isNode(item)) out.push(item);
		} else if (isNode(value)) {
			out.push(value);
		}
	}
	return out;
}

function walk(node: AstNode, fn: (n: AstNode) => void): void {
	fn(node);
	for (const child of children(node)) walk(child, fn);
}

function buildParents(program: AstNode): Map<AstNode, AstNode> {
	const parents = new Map<AstNode, AstNode>();
	walk(program, (node) => {
		for (const child of children(node)) parents.set(child, node);
	});
	return parents;
}

function memberPropName(call: AstNode): string | undefined {
	const callee = call.callee;
	if (!isNode(callee) || callee.type !== "MemberExpression") return undefined;
	if (callee.computed === true) return undefined;
	const prop = callee.property;
	if (!isNode(prop)) return undefined;
	if (prop.type === "Identifier" && typeof prop.name === "string") {
		return prop.name;
	}
	if (prop.type === "Literal" && typeof prop.value === "string") {
		return prop.value;
	}
	return undefined;
}

function isSetActiveToolsCall(node: AstNode): boolean {
	return (
		node.type === "CallExpression" && memberPropName(node) === "setActiveTools"
	);
}

function stringLiteral(node: AstNode | undefined): string | undefined {
	if (node && node.type === "Literal" && typeof node.value === "string") {
		return node.value;
	}
	return undefined;
}

function literalsIn(node: AstNode | undefined): Array<string> {
	const out: Array<string> = [];
	if (!node) return out;
	walk(node, (n) => {
		const value = stringLiteral(n);
		if (value !== undefined) out.push(value);
	});
	return out;
}

// Tool names come from the first setActiveTools argument only: array
// elements, spread operands, and conditional branches (including the
// filter comparison in a removal branch, which names a managed tool).
function callTools(call: AstNode): Array<string> {
	const args = Array.isArray(call.arguments) ? call.arguments : [];
	const first = args.find(isNode);
	if (!first) return [];
	return [...new Set(literalsIn(unwrap(first)))];
}

function unwrap(node: AstNode): AstNode {
	let cur = node;
	while (
		cur.type === "TSAsExpression" ||
		cur.type === "TSSatisfiesExpression" ||
		cur.type === "TSNonNullExpression"
	) {
		if (!isNode(cur.expression)) break;
		cur = cur.expression;
	}
	return cur;
}

// Walk a function body without descending into nested functions: a nested
// callback's setActiveTools call is that callback's site, not the outer
// function's.
function walkOwnBody(fn: AstNode, visit: (n: AstNode) => void): void {
	const bodies = [fn.body];
	const visitNode = (node: AstNode): void => {
		visit(node);
		for (const child of children(node)) {
			if (
				child.type === "ArrowFunctionExpression" ||
				child.type === "FunctionExpression" ||
				child.type === "FunctionDeclaration"
			) {
				continue;
			}
			visitNode(child);
		}
	};
	for (const body of bodies) if (isNode(body)) visitNode(body);
}

function lineAt(source: string, offset: number | undefined): number {
	if (offset === undefined) return 1;
	let line = 1;
	for (let i = 0; i < offset && i < source.length; i++) {
		if (source[i] === "\n") line++;
	}
	return line;
}

function namedFunctions(
	program: AstNode,
): Array<{ name: string; fn: AstNode }> {
	const out: Array<{ name: string; fn: AstNode }> = [];
	walk(program, (node) => {
		if (
			node.type === "FunctionDeclaration" &&
			isNode(node.id) &&
			typeof node.id.name === "string"
		) {
			out.push({ name: node.id.name, fn: node });
		}
		if (
			node.type === "VariableDeclarator" &&
			isNode(node.id) &&
			node.id.type === "Identifier" &&
			typeof node.id.name === "string" &&
			isNode(node.init) &&
			(node.init.type === "ArrowFunctionExpression" ||
				node.init.type === "FunctionExpression")
		) {
			out.push({ name: node.id.name, fn: node.init });
		}
	});
	return out;
}

function propertyValue(obj: AstNode, key: string): AstNode | undefined {
	const props = obj.properties;
	if (!Array.isArray(props)) return undefined;
	for (const prop of props) {
		if (!isNode(prop) || prop.type !== "Property") continue;
		const k = prop.key;
		if (!isNode(k)) continue;
		const name =
			k.type === "Identifier" && typeof k.name === "string"
				? k.name
				: stringLiteral(k);
		if (name === key && isNode(prop.value)) return unwrap(prop.value);
	}
	return undefined;
}

function registrationContext(call: AstNode): string | undefined {
	const prop = memberPropName(call);
	// Registration APIs are pi's; other emitters also have .on(), and
	// matching them would invent pi events that do not exist.
	const receiver = isNode(call.callee) ? call.callee.object : undefined;
	if (
		!isNode(receiver) ||
		receiver.type !== "Identifier" ||
		receiver.name !== "pi"
	) {
		return undefined;
	}
	const args = Array.isArray(call.arguments) ? call.arguments : [];
	const first = args.find(isNode);
	if (!first) return undefined;
	if (prop === "registerCommand" || prop === "on") {
		const name = stringLiteral(unwrap(first));
		if (name === undefined) return undefined;
		return prop === "registerCommand" ? `command:${name}` : `event:${name}`;
	}
	if (prop === "registerTool" && first.type === "ObjectExpression") {
		const name = stringLiteral(propertyValue(first, "name"));
		if (name !== undefined) return `tool:${name}`;
	}
	return undefined;
}

// Nearest registration ancestor wins over passed-as props (a callback prop
// created inside a registerTool config still fires during that tool's
// execution). A named function boundary stops the walk: what encloses the
// function definition is wiring for the cross-file pass, not lexical
// context of the call site.
function classifyContext(
	parents: Map<AstNode, AstNode>,
	fnNameOf: Map<AstNode, string>,
	site: AstNode,
): string {
	let passedAs: string | undefined;
	let cur: AstNode | undefined = parents.get(site);
	while (cur) {
		if (cur.type === "CallExpression") {
			const ctx = registrationContext(cur);
			if (ctx !== undefined) return ctx;
		}
		if (
			cur.type === "Property" &&
			passedAs === undefined &&
			cur.computed !== true
		) {
			const obj = parents.get(cur);
			const holder = obj ? parents.get(obj) : undefined;
			if (
				obj?.type === "ObjectExpression" &&
				holder?.type === "CallExpression"
			) {
				const key = isNode(cur.key) ? cur.key : undefined;
				const keyName =
					key?.type === "Identifier" && typeof key.name === "string"
						? key.name
						: key
							? stringLiteral(key)
							: undefined;
				if (keyName !== undefined) passedAs = `passed-as:${keyName}`;
			}
		}
		const fnName = fnNameOf.get(cur);
		if (fnName !== undefined) return passedAs ?? `fn:${fnName}`;
		cur = parents.get(cur);
	}
	return passedAs ?? "unclassified";
}

// Polarity of a helper body: additive if every setActiveTools argument in
// its own body adds literal tools (array literal/spread), removal if every
// one filters, unknown when mixed or dynamic. A conditional both-adds-and-
// removes helper (the setPeerSendActive shape) is unknown: call sites
// supply polarity via their literal argument.
function helperPolarity(fn: AstNode): ActivationDirection {
	const votes = new Set<string>();
	const voteOn = (arg: AstNode): void => {
		const a = unwrap(arg);
		if (a.type === "ArrayExpression") votes.add("activate");
		else if (a.type === "CallExpression" && memberPropName(a) === "filter")
			votes.add("deactivate");
		else if (a.type === "ConditionalExpression") {
			if (isNode(a.consequent)) voteOn(a.consequent);
			if (isNode(a.alternate)) voteOn(a.alternate);
		} else votes.add("unknown");
	};
	walkOwnBody(fn, (node) => {
		if (!isSetActiveToolsCall(node)) return;
		const args = Array.isArray(node.arguments) ? node.arguments : [];
		const first = args.find(isNode);
		if (first) voteOn(first);
	});
	if (votes.size === 1 && votes.has("activate")) return "activate";
	if (votes.size === 1 && votes.has("deactivate")) return "deactivate";
	return "unknown";
}

function directDirection(call: AstNode): ActivationDirection {
	const args = Array.isArray(call.arguments) ? call.arguments : [];
	const first = args.find(isNode);
	if (!first) return "unknown";
	const a = unwrap(first);
	if (a.type === "ArrayExpression") return "activate";
	if (a.type === "CallExpression" && memberPropName(a) === "filter")
		return "deactivate";
	return "unknown";
}

function conditionalToolsIn(
	program: AstNode,
	file: string,
	source: string,
): Array<ConditionalToolSite> {
	const out: Array<ConditionalToolSite> = [];
	walk(program, (node) => {
		if (node.type !== "CallExpression") return;
		if (memberPropName(node) !== "registerTool") return;
		const args = Array.isArray(node.arguments) ? node.arguments : [];
		const config = args.find(isNode);
		if (!config || config.type !== "ObjectExpression") return;
		const name = stringLiteral(propertyValue(config, "name"));
		const def = propertyValue(config, "defaultActive");
		if (name !== undefined && def?.type === "Literal" && def.value === false) {
			out.push({ name, file, line: lineAt(source, node.start) });
		}
	});
	return out;
}

function listTsFiles(dir: string): Array<string> {
	// A scope may be a single entry file (single-file extensions) or a
	// directory tree (directory extensions).
	if (statSync(dir).isFile()) {
		return dir.endsWith(".ts") && !dir.endsWith(".d.ts") ? [dir] : [];
	}
	const out: Array<string> = [];
	const stack = [dir];
	while (stack.length > 0) {
		const current = stack.pop() as string;
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (entry.name !== "node_modules") {
					stack.push(path.join(current, entry.name));
				}
			} else if (
				entry.isFile() &&
				entry.name.endsWith(".ts") &&
				!entry.name.endsWith(".d.ts") &&
				!entry.name.endsWith(".test.ts") &&
				!entry.name.endsWith(".spec.ts") &&
				!current
					.split(path.sep)
					.some((seg) => ["test", "tests", "__tests__"].includes(seg))
			) {
				out.push(path.join(current, entry.name));
			}
		}
	}
	return out.sort();
}

// Prototype/Array/Map methods are never injected deps callbacks; excluding
// them keeps member-site matching from firing on everyday calls.
const STANDARD_METHODS = new Set([
	"map",
	"filter",
	"forEach",
	"reduce",
	"reduceRight",
	"push",
	"pop",
	"shift",
	"unshift",
	"slice",
	"splice",
	"join",
	"includes",
	"indexOf",
	"lastIndexOf",
	"find",
	"findIndex",
	"some",
	"every",
	"keys",
	"values",
	"entries",
	"get",
	"set",
	"has",
	"add",
	"delete",
	"clear",
	"trim",
	"trimStart",
	"trimEnd",
	"toString",
	"concat",
	"flat",
	"flatMap",
	"sort",
	"reverse",
	"fill",
	"at",
	"startsWith",
	"endsWith",
	"split",
	"replace",
	"match",
	"test",
	"then",
	"catch",
	"finally",
]);

interface WiringRecord {
	prop: string;
	targetName: string;
	file: string;
	line: number;
	// Host binding: the object literal was passed as argument
	// hostArgIndex to a call of hostCallee, so only member calls on that
	// function's parameter (in its file) match this wiring. Undefined
	// when the object is not a direct call argument (fallback: any
	// receiver matches, the pre-host-binding heuristic).
	hostCallee: string | undefined;
	hostArgIndex: number | undefined;
}

interface MemberSite {
	prop: string;
	context: string;
	firstArgBool: boolean | undefined;
	file: string;
	line: number;
	receiverRoot: string | undefined;
	enclosingFn: string | undefined;
}

interface FnLink {
	source: string;
	targetFn: string;
	// fn: identity is file-scoped: targetFile is where targetFn is
	// defined, sourceFile where a fn: source label is defined.
	targetFile: string;
	sourceFile: string;
}

interface FileAnalysis {
	file: string;
	fnNames: Set<string>;
	fnParams: Map<string, Array<string | undefined>>;
	helpersByName: Map<
		string,
		{ tools: Array<string>; polarity: ActivationDirection }
	>;
	localEdges: Array<ActivationEdge>;
	wirings: Array<WiringRecord>;
	memberSites: Array<MemberSite>;
	links: Array<FnLink>;
}

function analyzeFile(
	file: string,
	result: ActivationDiscovery,
): FileAnalysis | undefined {
	const source = readFileSync(file, "utf8");
	const parsed = parseSync(file, source);
	if (parsed.errors.length > 0) {
		for (const err of parsed.errors) {
			result.diagnostics.push(`${file}: parse error: ${err.message}`);
		}
		return undefined;
	}
	const program = parsed.program as unknown as AstNode;
	const parents = buildParents(program);
	const fns = namedFunctions(program);
	const helperFns = new Map<AstNode, ActivatorHelper>();
	for (const { name, fn } of fns) {
		const tools = new Set<string>();
		let callsSetActiveTools = false;
		walkOwnBody(fn, (node) => {
			if (isSetActiveToolsCall(node)) {
				callsSetActiveTools = true;
				for (const tool of callTools(node)) tools.add(tool);
			}
		});
		// Helper-ness is containing a setActiveTools call, even when its
		// argument is dynamic (tools then stays empty here and CP2 flags
		// the record as unresolved rather than misclassifying as direct).
		if (callsSetActiveTools) {
			helperFns.set(fn, { name, tools: [...tools], file });
		}
	}
	for (const helper of helperFns.values()) result.helpers.push(helper);
	const directSites: Array<AstNode> = [];
	walk(program, (node) => {
		if (!isSetActiveToolsCall(node)) return;
		let insideHelper = false;
		let cur: AstNode | undefined = parents.get(node);
		while (cur && !insideHelper) {
			insideHelper = helperFns.has(cur);
			cur = parents.get(cur);
		}
		if (!insideHelper) {
			directSites.push(node);
			result.direct.push({
				tools: callTools(node),
				file,
				line: lineAt(source, node.start),
				start: node.start ?? 0,
				end: node.end ?? 0,
			});
		}
	});
	const helperNames = new Map<string, ActivatorHelper>();
	for (const helper of helperFns.values()) helperNames.set(helper.name, helper);
	const fnNameOf = new Map<AstNode, string>();
	for (const { name, fn } of fns) fnNameOf.set(fn, name);
	const polarityOf = new Map<string, ActivationDirection>();
	for (const { name, fn } of fns) {
		if (helperFns.has(fn)) polarityOf.set(name, helperPolarity(fn));
	}
	const localEdges: Array<ActivationEdge> = [];
	for (const node of directSites) {
		const ctx = classifyContext(parents, fnNameOf, node);
		for (const tool of callTools(node)) {
			localEdges.push({
				source: ctx,
				targetTool: tool,
				direction: directDirection(node),
				file,
				line: lineAt(source, node.start),
				via: "setActiveTools",
			});
		}
	}
	walk(program, (node) => {
		if (node.type !== "CallExpression" || !isNode(node.callee)) return;
		const callee = node.callee;
		if (callee.type !== "Identifier" || typeof callee.name !== "string") return;
		if (!helperNames.has(callee.name)) return;
		let enclosingFn: string | undefined;
		let cur: AstNode | undefined = parents.get(node);
		while (cur && enclosingFn === undefined) {
			enclosingFn = fnNameOf.get(cur);
			cur = parents.get(cur);
		}
		const args = Array.isArray(node.arguments) ? node.arguments : [];
		const firstRaw = args.find(isNode);
		const first = firstRaw ? unwrap(firstRaw) : undefined;
		const firstArgBool =
			first && first.type === "Literal" && typeof first.value === "boolean"
				? first.value
				: undefined;
		result.helperCalls.push({
			helper: callee.name,
			file,
			line: lineAt(source, node.start),
			start: node.start ?? 0,
			end: node.end ?? 0,
			firstArgBool,
			enclosingFn,
		});
		const helper = helperNames.get(callee.name) as ActivatorHelper;
		const sourceCtx = classifyContext(parents, fnNameOf, node);
		const direction: ActivationDirection =
			firstArgBool !== undefined
				? firstArgBool
					? "activate"
					: "deactivate"
				: (polarityOf.get(callee.name) ?? "unknown");
		if (helper.tools.length === 0) {
			result.diagnostics.push(
				`${file}:${lineAt(source, node.start)}: helper ${callee.name} has no literal tool names`,
			);
		}
		for (const tool of helper.tools) {
			localEdges.push({
				source: sourceCtx,
				targetTool: tool,
				direction,
				file,
				line: lineAt(source, node.start),
				via: callee.name,
			});
		}
	});
	const fnNames = new Set(fns.map((f) => f.name));
	const wirings: Array<WiringRecord> = [];
	const memberSites: Array<MemberSite> = [];
	const links: Array<FnLink> = [];
	walk(program, (node) => {
		if (
			node.type === "Property" &&
			node.computed !== true &&
			isNode(node.key) &&
			isNode(node.value)
		) {
			const keyName =
				node.key.type === "Identifier" && typeof node.key.name === "string"
					? node.key.name
					: stringLiteral(node.key);
			const val = node.value;
			if (
				keyName !== undefined &&
				val.type === "Identifier" &&
				typeof val.name === "string" &&
				fnNames.has(val.name)
			) {
				const obj = parents.get(node);
				const holder = obj ? parents.get(obj) : undefined;
				let hostCallee: string | undefined;
				let hostArgIndex: number | undefined;
				if (
					obj?.type === "ObjectExpression" &&
					holder?.type === "CallExpression"
				) {
					const hArgs = Array.isArray(holder.arguments) ? holder.arguments : [];
					hostArgIndex = hArgs.indexOf(obj);
					const hCallee = holder.callee;
					if (
						isNode(hCallee) &&
						hCallee.type === "Identifier" &&
						typeof hCallee.name === "string"
					) {
						hostCallee = hCallee.name;
					}
				}
				wirings.push({
					prop: keyName,
					targetName: val.name,
					file,
					line: lineAt(source, node.start),
					hostCallee,
					hostArgIndex,
				});
			}
		}
		if (node.type !== "CallExpression" || !isNode(node.callee)) return;
		const callee = node.callee;
		if (callee.type === "Identifier" && typeof callee.name === "string") {
			if (!fnNames.has(callee.name) || helperNames.has(callee.name)) return;
			links.push({
				source: classifyContext(parents, fnNameOf, node),
				targetFn: callee.name,
				targetFile: file,
				sourceFile: file,
			});
			return;
		}
		if (callee.type !== "MemberExpression" || callee.computed === true) return;
		const prop = memberPropName(node);
		let receiverRoot: string | undefined;
		{
			let obj: unknown = callee.object;
			while (
				isNode(obj) &&
				obj.type === "MemberExpression" &&
				isNode(obj.object)
			) {
				obj = obj.object;
			}
			if (
				isNode(obj) &&
				obj.type === "Identifier" &&
				typeof obj.name === "string"
			) {
				receiverRoot = obj.name;
			}
		}
		if (
			prop === undefined ||
			receiverRoot === "pi" ||
			prop === "setActiveTools" ||
			prop === "registerTool" ||
			prop === "registerCommand" ||
			prop === "on" ||
			STANDARD_METHODS.has(prop)
		) {
			return;
		}
		let enclosingFn: string | undefined;
		{
			let cur: AstNode | undefined = parents.get(node);
			while (cur && enclosingFn === undefined) {
				enclosingFn = fnNameOf.get(cur);
				cur = parents.get(cur);
			}
		}
		const args = Array.isArray(node.arguments) ? node.arguments : [];
		const firstRaw = args.find(isNode);
		const first = firstRaw ? unwrap(firstRaw) : undefined;
		memberSites.push({
			prop,
			context: classifyContext(parents, fnNameOf, node),
			firstArgBool:
				first && first.type === "Literal" && typeof first.value === "boolean"
					? first.value
					: undefined,
			file,
			line: lineAt(source, node.start),
			receiverRoot,
			enclosingFn,
		});
	});
	const helpersByName = new Map<
		string,
		{ tools: Array<string>; polarity: ActivationDirection }
	>();
	for (const [name, helper] of helperNames) {
		helpersByName.set(name, {
			tools: helper.tools,
			polarity: polarityOf.get(name) ?? "unknown",
		});
	}
	result.conditional.push(...conditionalToolsIn(program, file, source));
	const fnParams = new Map<string, Array<string | undefined>>();
	for (const { name, fn } of fns) {
		const params = Array.isArray(fn.params) ? fn.params : [];
		fnParams.set(
			name,
			params.map((p) =>
				isNode(p) && p.type === "Identifier" && typeof p.name === "string"
					? p.name
					: undefined,
			),
		);
	}
	return {
		file,
		fnNames,
		fnParams,
		helpersByName,
		localEdges,
		wirings,
		memberSites,
		links,
	};
}

// Resolve an fn:<name> source by BFS over caller links and callback-prop
// wiring (both file-scoped). Every reachable terminal (command:/event:/
// tool:/passed-as:) becomes a source; fn: hops are traversed alongside
// terminals, never pruned by them, so indirect callers are not lost.
// Cycles terminate via the visited set, and an edge always survives: with
// no terminal reachable the original fn: source is returned unchanged
// (CP4 surfaces it as an unresolved diagnostic, never a silent drop).
function resolveSource(
	source: string,
	sourceFile: string,
	links: Array<FnLink>,
	wirings: Array<WiringRecord>,
): Array<string> {
	if (!source.startsWith("fn:")) return [source];
	const visited = new Set([`${source}@${sourceFile}`]);
	const queue: Array<{ label: string; file: string }> = [
		{ label: source, file: sourceFile },
	];
	const terminals: Array<string> = [];
	const seenTerminal = new Set<string>();
	while (queue.length > 0) {
		const cur = queue.shift() as { label: string; file: string };
		const name = cur.label.slice(3);
		const next: Array<{ label: string; file: string }> = [];
		for (const link of links) {
			if (link.targetFn === name && link.targetFile === cur.file) {
				next.push({ label: link.source, file: link.sourceFile });
			}
		}
		for (const wiring of wirings) {
			if (wiring.targetName === name && wiring.file === cur.file) {
				next.push({ label: `passed-as:${wiring.prop}`, file: cur.file });
			}
		}
		for (const node of next) {
			if (node.label.startsWith("fn:")) {
				const key = `${node.label}@${node.file}`;
				if (!visited.has(key)) {
					visited.add(key);
					queue.push(node);
				}
			} else if (!seenTerminal.has(node.label)) {
				seenTerminal.add(node.label);
				terminals.push(node.label);
			}
		}
	}
	return terminals.length > 0 ? terminals : [source];
}

function wiringMatchesSite(
	wiring: WiringRecord,
	site: MemberSite,
	analyses: Array<FileAnalysis>,
): boolean {
	if (wiring.hostCallee === undefined || wiring.hostArgIndex === undefined) {
		return true;
	}
	const candidates = analyses.filter((a) =>
		a.fnParams.has(wiring.hostCallee as string),
	);
	const preferred =
		candidates.find((a) => a.file === wiring.file) ??
		(candidates.length === 1 ? candidates[0] : undefined);
	if (!preferred) return true;
	const params = preferred.fnParams.get(wiring.hostCallee) as Array<
		string | undefined
	>;
	const param = params[wiring.hostArgIndex];
	if (param === undefined) return true;
	return (
		site.file === preferred.file &&
		site.receiverRoot === param &&
		(site.enclosingFn === undefined || site.enclosingFn === wiring.hostCallee)
	);
}

function resolveDirEdges(analyses: Array<FileAnalysis>): Array<ActivationEdge> {
	const byFile = new Map(analyses.map((a) => [a.file, a]));
	const wirings = analyses.flatMap((a) => a.wirings);
	const wiringByProp = new Map<string, Array<WiringRecord>>();
	for (const w of wirings) {
		const list = wiringByProp.get(w.prop) ?? [];
		list.push(w);
		wiringByProp.set(w.prop, list);
	}
	const links: Array<FnLink> = analyses.flatMap((a) => a.links);
	const edges: Array<ActivationEdge> = analyses.flatMap((a) => a.localEdges);
	for (const analysis of analyses) {
		for (const site of analysis.memberSites) {
			for (const wiring of wiringByProp.get(site.prop) ?? []) {
				if (!wiringMatchesSite(wiring, site, analyses)) continue;
				const target = byFile.get(wiring.file);
				const helper = target?.helpersByName.get(wiring.targetName);
				if (helper) {
					const direction: ActivationDirection =
						site.firstArgBool !== undefined
							? site.firstArgBool
								? "activate"
								: "deactivate"
							: helper.polarity;
					for (const tool of helper.tools) {
						edges.push({
							source: site.context,
							targetTool: tool,
							direction,
							file: site.file,
							line: site.line,
							via: wiring.targetName,
						});
					}
				} else if (target?.fnNames.has(wiring.targetName)) {
					links.push({
						source: site.context,
						targetFn: wiring.targetName,
						targetFile: wiring.file,
						sourceFile: site.file,
					});
				}
			}
		}
	}
	const out: Array<ActivationEdge> = [];
	const seenEdges = new Set<string>();
	for (const edge of edges) {
		for (const source of resolveSource(
			edge.source,
			edge.file,
			links,
			wirings,
		)) {
			const resolved = { ...edge, source };
			const key = [
				resolved.source,
				resolved.targetTool,
				resolved.direction,
				resolved.via,
				resolved.file,
				resolved.line,
			].join("\u0000");
			if (!seenEdges.has(key)) {
				seenEdges.add(key);
				out.push(resolved);
			}
		}
	}
	return out;
}

export function discoverActivations(dirs: Array<string>): ActivationDiscovery {
	const result: ActivationDiscovery = {
		helpers: [],
		helperCalls: [],
		edges: [],
		direct: [],
		conditional: [],
		diagnostics: [],
	};
	for (const dir of dirs) {
		const analyses: Array<FileAnalysis> = [];
		for (const file of listTsFiles(dir)) {
			const analysis = analyzeFile(file, result);
			if (analysis) analyses.push(analysis);
		}
		result.edges.push(...resolveDirEdges(analyses));
	}
	const activated = new Set(
		result.edges
			.filter((e) => e.direction === "activate")
			.map((e) => e.targetTool),
	);
	for (const site of result.conditional) {
		if (!activated.has(site.name)) {
			result.diagnostics.push(
				`uncovered conditional tool ${site.name} (${site.file}:${site.line}): no activation edge`,
			);
		}
	}
	for (const edge of result.edges) {
		if (edge.source.startsWith("fn:") || edge.source === "unclassified") {
			result.diagnostics.push(
				`unresolved source ${edge.source} for tool ${edge.targetTool} (${edge.file}:${edge.line})`,
			);
		}
		if (edge.direction === "unknown") {
			result.diagnostics.push(
				`unknown direction ${edge.source} -> ${edge.targetTool} (${edge.file}:${edge.line})`,
			);
		}
	}
	result.diagnostics = [...new Set(result.diagnostics)];
	return result;
}
