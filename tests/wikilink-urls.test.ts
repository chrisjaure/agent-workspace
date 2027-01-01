// Run: sh tests/extension-check.sh, or node --test tests/wikilink-urls.test.ts
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { linkifyWikilinks } from "../pi/extensions/wikilink-urls.ts";

const BASE = "http://localhost:3001/notes/";

describe("linkifyWikilinks", () => {
	test("plain page link", () => {
		assert.equal(
			linkifyWikilinks("see [[Todos/memory-rigor]] here"),
			`see [Todos/memory-rigor](${BASE}Todos/memory-rigor) here`,
		);
	});

	test("bare page name and spaces are URL-encoded", () => {
		assert.equal(
			linkifyWikilinks("see [[AI Resources]]"),
			`see [AI Resources](${BASE}AI%20Resources)`,
		);
	});

	test("alias becomes the link text", () => {
		assert.equal(
			linkifyWikilinks("see [[Todos/memory-rigor|the rigor task]]"),
			`see [the rigor task](${BASE}Todos/memory-rigor)`,
		);
	});

	test("heading fragment carries over", () => {
		assert.equal(
			linkifyWikilinks("see [[Todos/memory-rigor#Open questions]]"),
			`see [Todos/memory-rigor#Open questions](${BASE}Todos/memory-rigor#Open%20questions)`,
		);
	});

	test("link inside inline code stays literal", () => {
		assert.equal(
			linkifyWikilinks("write `parent: [[Todos/x]]` then [[Todos/y]]"),
			"write `parent: [[Todos/x]]` then " + `[Todos/y](${BASE}Todos/y)`,
		);
	});

	test("links inside fenced blocks stay literal", () => {
		const input = "```\nparent: [[Todos/x]]\n```\n[[Todos/y]]";
		const expected =
			"```\nparent: [[Todos/x]]\n```\n" + `[Todos/y](${BASE}Todos/y)`;
		assert.equal(linkifyWikilinks(input), expected);
	});

	test("embeds stay literal", () => {
		assert.equal(linkifyWikilinks("![[image.png]]"), "![[image.png]]");
	});

	test("anchor-only and URL targets stay literal", () => {
		assert.equal(linkifyWikilinks("see [[#Local]]"), "see [[#Local]]");
		assert.equal(
			linkifyWikilinks("see [[https://example.com]]"),
			"see [[https://example.com]]",
		);
	});

	test("shorter fence run inside a longer fence does not close it", () => {
		const input = "````\ncode\n```\n[[Page]]\n````\n[[Page]]";
		const expected =
			"````\ncode\n```\n[[Page]]\n````\n" + `[Page](${BASE}Page)`;
		assert.equal(linkifyWikilinks(input), expected);
	});

	test("fence line with trailing text does not close a fence", () => {
		const input = "```\ncode\n```notclose\n[[Page]]\n```\n[[Page]]";
		const expected =
			"```\ncode\n```notclose\n[[Page]]\n```\n" + `[Page](${BASE}Page)`;
		assert.equal(linkifyWikilinks(input), expected);
	});

	test("multi-line code span stays literal", () => {
		const input = "`foo\n[[Page]]\nbar`";
		assert.equal(linkifyWikilinks(input), input);
	});

	test("exact-run matching: single span inside unmatched triple run", () => {
		const input = "see ```x`[[P]]` end";
		assert.equal(linkifyWikilinks(input), input);
	});

	test("closing run longer than opening is not a code span", () => {
		assert.equal(
			linkifyWikilinks("`[[Page]]``"),
			"`" + `[Page](${BASE}Page)` + "``",
		);
	});

	test("parentheses in page names are percent-encoded", () => {
		assert.equal(
			linkifyWikilinks("see [[Foo)bar]]"),
			`see [Foo)bar](${BASE}Foo%29bar)`,
		);
	});

	test("nested brackets do not produce broken markdown", () => {
		assert.equal(
			linkifyWikilinks("[[outer [[inner]]"),
			`[[outer [inner](${BASE}inner)`,
		);
	});

	test("unterminated wikilink is untouched (streaming-safe)", () => {
		assert.equal(linkifyWikilinks("see [[Todos/mem"), "see [[Todos/mem");
	});
});
