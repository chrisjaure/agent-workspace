// Run: sh tests/extension-check.sh, or node --test tests/oxlint-plugin.test.ts
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import plugin, {
	isAllowlisted,
	isLiteralImportSource,
} from "../scripts/oxlint-plugin.ts";
import type {
	AllowlistEntry,
	ImportExpressionNode,
	RuleContext,
} from "../scripts/oxlint-plugin.ts";

const allow: Array<AllowlistEntry> = [
	{
		file: "pi/extensions/subagents/agent-receiver.ts",
		sourceText: "specifier",
	},
];

describe("isLiteralImportSource", () => {
	test("accepts string literals and substitution-free templates", () => {
		assert.equal(
			isLiteralImportSource({ type: "Literal", value: "./x.ts" }),
			true,
		);
		assert.equal(
			isLiteralImportSource({ type: "TemplateLiteral", expressions: [] }),
			true,
		);
	});

	test("rejects non-string literals, interpolated templates, and variables", () => {
		assert.equal(isLiteralImportSource({ type: "Literal", value: 1 }), false);
		assert.equal(
			isLiteralImportSource({ type: "TemplateLiteral", expressions: [{}] }),
			false,
		);
		assert.equal(isLiteralImportSource({ type: "Identifier" }), false);
	});
});

describe("isAllowlisted", () => {
	test("matches on repo-relative suffix plus exact source text", () => {
		assert.equal(
			isAllowlisted(
				"/repo/pi/extensions/subagents/agent-receiver.ts",
				"specifier",
				allow,
			),
			true,
		);
		assert.equal(
			isAllowlisted("/repo/tests/agent-receiver.test.ts", "specifier", allow),
			false,
		);
		assert.equal(
			isAllowlisted(
				"/repo/pi/extensions/subagents/agent-receiver.ts",
				"other",
				allow,
			),
			false,
		);
	});
});

function reportsFor(
	filename: string,
	sourceText: string,
	source: ImportExpressionNode["source"],
): Array<string> {
	const messages: Array<string> = [];
	const context: RuleContext = {
		filename,
		options: [{ allow }],
		sourceCode: { getText: () => sourceText },
		report: (descriptor) => {
			messages.push(descriptor.message);
		},
	};
	const rule = plugin.rules["no-opaque-dynamic-import"];
	assert.ok(
		rule !== undefined && "create" in rule && rule.create !== undefined,
	);
	const visitor = rule.create(context);
	assert.ok(visitor.ImportExpression !== undefined);
	visitor.ImportExpression({ source });
	return messages;
}

describe("no-opaque-dynamic-import rule", () => {
	test("reports a non-literal specifier outside the allowlist", () => {
		const messages = reportsFor("/repo/tests/example.test.ts", "specifier", {
			type: "Identifier",
		});
		assert.equal(messages.length, 1);
		assert.match(messages[0] ?? "", /string literal/);
	});

	test("does not report literals or allowlisted grandfathered sites", () => {
		assert.deepEqual(
			reportsFor("/repo/tests/example.test.ts", '"./x.ts"', {
				type: "Literal",
				value: "./x.ts",
			}),
			[],
		);
		assert.deepEqual(
			reportsFor(
				"/repo/pi/extensions/subagents/agent-receiver.ts",
				"specifier",
				{ type: "Identifier" },
			),
			[],
		);
	});
});
