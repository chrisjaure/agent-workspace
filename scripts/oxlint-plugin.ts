// Oxlint plugin: ban dynamic imports whose specifier is not a literal.
//
// A non-literal specifier hides a dependency edge from the import graph in
// scripts/affected.ts, which then has to treat every test reaching the file
// as affected by any TypeScript change. Dynamic import stays available for
// lazy or optional loading; the specifier must be a string literal (or a
// template literal without substitutions). Grandfathered sites are listed
// in oxlint.config.ts until the refactor that removes them lands.
//
// Loaded by oxlint via jsPlugins (Node type-stripping, so erasable syntax
// only) and unit-tested in tests/oxlint-plugin.test.ts.

export interface AllowlistEntry {
	file: string;
	sourceText: string;
}

export interface ImportSource {
	type: string;
	value?: unknown;
	expressions?: Array<unknown>;
}

export interface ImportExpressionNode {
	source: ImportSource;
}

export interface AllowlistOption {
	allow?: Array<AllowlistEntry>;
}

export interface RuleContext {
	filename: string;
	options: Array<AllowlistOption>;
	sourceCode: { getText: (node: ImportSource) => string };
	report: (descriptor: { node: ImportExpressionNode; message: string }) => void;
}

export function isLiteralImportSource(source: ImportSource): boolean {
	if (source.type === "Literal") {
		return typeof source.value === "string";
	}
	if (source.type === "TemplateLiteral") {
		return source.expressions === undefined || source.expressions.length === 0;
	}
	return false;
}

export function isAllowlisted(
	filename: string,
	sourceText: string,
	allow: Array<AllowlistEntry>,
): boolean {
	const normalized = filename.replaceAll("\\", "/");
	return allow.some(
		(entry) =>
			(normalized === entry.file || normalized.endsWith(`/${entry.file}`)) &&
			sourceText === entry.sourceText,
	);
}

function parseAllowlist(
	options: Array<AllowlistOption>,
): Array<AllowlistEntry> {
	const allow = options[0]?.allow;
	return Array.isArray(allow) ? allow : [];
}

export default {
	rules: {
		"no-opaque-dynamic-import": {
			meta: {
				type: "problem",
				schema: [
					{
						type: "object",
						properties: {
							allow: {
								type: "array",
								items: {
									type: "object",
									properties: {
										file: { type: "string" },
										sourceText: { type: "string" },
									},
									required: ["file", "sourceText"],
									additionalProperties: false,
								},
							},
						},
						additionalProperties: false,
					},
				],
			},
			create(context: RuleContext): {
				ImportExpression: (node: ImportExpressionNode) => void;
			} {
				const allow = parseAllowlist(context.options);
				return {
					ImportExpression(node: ImportExpressionNode): void {
						if (isLiteralImportSource(node.source)) {
							return;
						}
						const sourceText = context.sourceCode.getText(node.source);
						if (isAllowlisted(context.filename, sourceText, allow)) {
							return;
						}
						context.report({
							node,
							message:
								"dynamic import specifier must be a string literal; " +
								"a non-literal specifier hides a dependency edge from scripts/affected.ts",
						});
					},
				};
			},
		},
	},
};
