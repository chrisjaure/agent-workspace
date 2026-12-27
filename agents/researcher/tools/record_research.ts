// record_research: persists a Markdown research report for the researcher
// agent without granting broad write access. The write is confined to flat
// *.md files directly under docs/research/ in the delegated project.
import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import {
	type ExtensionAPI,
	withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";

export function recordFilename(content: string): string {
	const heading = content.match(/^#\s+(.+)$/m)?.[1] ?? "";
	const slug =
		heading
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 48)
			.replace(/-+$/g, "") || "research";
	const hash = createHash("sha256").update(content).digest("hex").slice(0, 8);
	return `${slug}-${hash}.md`;
}

export function resolveRecordPath(
	projectRoot: string,
	filename: string,
): { dir: string; target: string } {
	if (
		filename.includes("/") ||
		filename.includes("\\") ||
		path.basename(filename) !== filename ||
		!filename.endsWith(".md")
	) {
		throw new Error(`record_research refused unsafe filename: ${filename}`);
	}
	const dir = path.join(projectRoot, "docs", "research");
	const target = path.join(dir, filename);
	if (path.dirname(target) !== dir) {
		throw new Error(`record_research refused unsafe path: ${filename}`);
	}
	return { dir, target };
}

export async function saveRecord(
	projectRoot: string,
	content: string,
): Promise<string> {
	if (content.trim() === "") {
		throw new Error("record_research requires non-empty Markdown content");
	}
	const filename = recordFilename(content);
	const { dir, target } = resolveRecordPath(projectRoot, filename);
	return withFileMutationQueue(target, async () => {
		await mkdir(dir, { recursive: true });
		const rootReal = await realpath(projectRoot);
		const dirReal = await realpath(dir);
		if (dirReal !== path.join(rootReal, "docs", "research")) {
			throw new Error(
				"record_research refused: docs/research resolves outside the project",
			);
		}
		try {
			const existing = await lstat(target);
			if (existing.isSymbolicLink()) {
				throw new Error("record_research refused: target path is a symlink");
			}
		} catch (error) {
			if ((error as { code?: unknown }).code !== "ENOENT") throw error;
		}
		await writeFile(target, content, "utf8");
		return path.join("docs", "research", filename);
	});
}

export default function recordResearchExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "record_research",
		label: "Record Research",
		description:
			"Save a Markdown research report as a flat .md file directly under docs/research/ in the current project. The filename is generated. Still return the report in your reply.",
		promptSnippet: "Save a Markdown research report under docs/research/",
		promptGuidelines: [
			"Call record_research with the full Markdown report when the research should be saved as a project file.",
		],
		parameters: Type.Object({
			content: Type.String({
				description: "The full Markdown report to save.",
			}),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const saved = await saveRecord(ctx.cwd ?? process.cwd(), params.content);
			return {
				content: [{ type: "text", text: `Saved research to ${saved}` }],
				details: { path: saved },
			};
		},
	});
}
