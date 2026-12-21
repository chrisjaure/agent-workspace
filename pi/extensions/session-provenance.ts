// Activate versioned git hooks (.githooks/) for the session's repo, so
// commits made from pi sessions carry provenance without manual setup.
// Only fills an unset core.hooksPath; an existing setting is left alone.
// Failures are silent: activation is a convenience, never a session blocker.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileAsync = promisify(execFile);

export default function sessionProvenanceExtension(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const cwd = ctx.cwd ?? process.cwd();
		try {
			const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd });
			const top = stdout.trim();
			if (!top || !existsSync(path.join(top, ".githooks", "prepare-commit-msg"))) return;
			let current = "";
			try {
				const { stdout } = await execFileAsync("git", ["config", "--get", "core.hooksPath"], { cwd: top });
				current = stdout;
			} catch {
				// Unset key: git config --get exits 1. That is the case we fill.
			}
			if (current.trim()) return;
			await execFileAsync("git", ["config", "core.hooksPath", path.join(top, ".githooks")], { cwd: top });
		} catch {
			// Not a git repo, no git binary, or already configured: stay silent.
		}
	});
}
