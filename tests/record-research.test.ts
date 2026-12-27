// Unit tests for record_research naming and write containment; tool logic
// lives in agents/researcher/tools/record_research.ts and scoped-tool argv
// compilation tests in tests/agent-launcher.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	recordFilename,
	resolveRecordPath,
	saveRecord,
} from "../agents/researcher/tools/record_research.ts";

function tempProject(): string {
	return mkdtempSync(path.join(os.tmpdir(), "record-research-test-"));
}

describe("record_research scoped tool", () => {
	test("filename is generated from the heading slug plus a content hash", () => {
		const name = recordFilename("# Alpha Beta!\n\nBody\n");
		assert.match(name, /^alpha-beta-[0-9a-f]{8}\.md$/);
		assert.equal(recordFilename("# Alpha Beta!\n\nBody\n"), name);
		assert.match(recordFilename("no heading\n"), /^research-[0-9a-f]{8}\.md$/);
		assert.ok(!name.includes("/") && !name.includes("\\"));
	});

	test("resolveRecordPath rejects separators and non-Markdown names", () => {
		assert.throws(
			() => resolveRecordPath("/proj", "../evil.md"),
			/refused unsafe/,
		);
		assert.throws(
			() => resolveRecordPath("/proj", "notes.txt"),
			/refused unsafe/,
		);
		const { dir, target } = resolveRecordPath("/proj", "notes.md");
		assert.equal(dir, path.join("/proj", "docs", "research"));
		assert.equal(target, path.join(dir, "notes.md"));
	});

	test("saveRecord writes exactly the content under docs/research and overwrites identical records", async () => {
		const root = tempProject();
		try {
			const content = "# Report\n\nFindings.\n";
			const saved = await saveRecord(root, content);
			assert.equal(
				saved,
				path.join("docs", "research", recordFilename(content)),
			);
			assert.equal(readFileSync(path.join(root, saved), "utf8"), content);
			assert.equal(await saveRecord(root, content), saved);
			const other = await saveRecord(root, "# Report\n\nDifferent.\n");
			assert.notEqual(other, saved);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("saveRecord rejects empty content", async () => {
		const root = tempProject();
		try {
			await assert.rejects(() => saveRecord(root, "  \n"), /non-empty/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("saveRecord refuses a symlinked docs/research escape", async () => {
		const root = tempProject();
		const outside = tempProject();
		try {
			await mkdir(path.join(root, "docs"), { recursive: true });
			symlinkSync(outside, path.join(root, "docs", "research"), "dir");
			await assert.rejects(
				() => saveRecord(root, "# Report\n\nBody\n"),
				/resolves outside the project/,
			);
		} finally {
			await rm(root, { recursive: true, force: true });
			await rm(outside, { recursive: true, force: true });
		}
	});

	test("saveRecord refuses a symlink at the target filename", async () => {
		const root = tempProject();
		const outsideFile = path.join(tempProject(), "outside.md");
		writeFileSync(outsideFile, "outside\n");
		try {
			const content = "# Report\n\nBody\n";
			const dir = path.join(root, "docs", "research");
			await mkdir(dir, { recursive: true });
			symlinkSync(outsideFile, path.join(dir, recordFilename(content)));
			await assert.rejects(
				() => saveRecord(root, content),
				/target path is a symlink/,
			);
			assert.equal(readFileSync(outsideFile, "utf8"), "outside\n");
		} finally {
			await rm(root, { recursive: true, force: true });
			await rm(path.dirname(outsideFile), { recursive: true, force: true });
		}
	});
});
