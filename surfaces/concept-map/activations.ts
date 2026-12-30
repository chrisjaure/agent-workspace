// Static discovery of runtime tool activations in pi extensions: finds the
// helper functions that call setActiveTools(), any direct calls outside a
// helper, and registerTool sites that start inactive (defaultActive: false).
// Context attribution (which command/event/tool activates what) lives here
// too as it grows; the concept-map extractor consumes the result instead of
// hand-maintaining an activations table.
import { readdirSync, readFileSync } from "node:fs";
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
	// Registration context (command:<name>, tool:<name>, event:<name>),
	// or fn:<name> / passed-as:<prop> when the lexical context is a plain
	// function or callback prop (resolved across files in a later pass).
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
		else if (a.type === "CallExpression") votes.add("deactivate");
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
	if (a.type === "CallExpression") return "deactivate";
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

function discoverInFile(file: string, result: ActivationDiscovery): void {
	const source = readFileSync(file, "utf8");
	const parsed = parseSync(file, source);
	if (parsed.errors.length > 0) {
		for (const err of parsed.errors) {
			result.diagnostics.push(`${file}: parse error: ${err.message}`);
		}
		return;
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
	for (const node of directSites) {
		const ctx = classifyContext(parents, fnNameOf, node);
		for (const tool of callTools(node)) {
			result.edges.push({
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
			result.edges.push({
				source: sourceCtx,
				targetTool: tool,
				direction,
				file,
				line: lineAt(source, node.start),
				via: callee.name,
			});
		}
	});
	result.conditional.push(...conditionalToolsIn(program, file, source));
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
		for (const file of listTsFiles(dir)) discoverInFile(file, result);
	}
	return result;
}
