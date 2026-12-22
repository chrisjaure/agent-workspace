// Project-local extension (lives in .pi/extensions, so it loads only
// for pi sessions rooted in this repo and only when the project is
// trusted). On session_start it activates the versioned git hooks
// (.githooks/) for the session's repo by injecting core.hooksPath
// through the GIT_CONFIG_* environment, so commits made from this pi
// session's bash tools use them. Nothing is written to git config
// files: the setting lives only in this process's environment
// (verified: env config outranks local file config). Existing
// GIT_CONFIG_COUNT entries are preserved by appending (the appended
// core.hooksPath entry wins over any earlier one).
// Failures are silent: activation is a convenience, never a session blocker.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileAsync = promisify(execFile);

export default function sessionProvenanceExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		const cwd = ctx.cwd ?? process.cwd();
		try {
			const { stdout } = await execFileAsync(
				"git",
				["rev-parse", "--show-toplevel"],
				{ cwd },
			);
			const top = stdout.trim();
			if (
				!top ||
				!existsSync(path.join(top, ".githooks", "prepare-commit-msg"))
			) {
				return;
			}
			const parsed = Number(process.env.GIT_CONFIG_COUNT ?? 0);
			const index = Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
			process.env[`GIT_CONFIG_KEY_${index}`] = "core.hooksPath";
			process.env[`GIT_CONFIG_VALUE_${index}`] = path.join(top, ".githooks");
			process.env.GIT_CONFIG_COUNT = String(index + 1);
		} catch {
			// Not a git repo or no git binary: stay silent.
		}
	});
}
