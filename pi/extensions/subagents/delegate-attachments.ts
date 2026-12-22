// Attachment path conversion for delegate_agent: resolves caller-specified
// local paths to file:// refs. Content is never read here; the receiver
// reads and policy-checks each path. Error classification lives in
// delegate-errors.ts.
import { statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AttachmentRef } from "./client.ts";
import { DelegateError } from "./delegate-errors.ts";

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
	".txt": "text/plain",
	".md": "text/plain",
	".patch": "text/plain",
	".diff": "text/plain",
	".log": "text/plain",
	".json": "application/json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
};

/** Maximum attachments per delegate_agent call. */
export const MAX_ATTACHMENTS = 8;

/**
 * Resolve caller-specified attachment paths to `file://` refs. Content is
 * never read here: the receiver reads and policy-checks each path, so the
 * caller's LLM context never carries the bytes. Throws DelegateError
 * (agent_error) on missing/non-file paths before any pane is ensured.
 */
export function attachmentRefs(paths: Array<string>): Array<AttachmentRef> {
	if (paths.length > MAX_ATTACHMENTS) {
		throw new DelegateError(
			"agent_error",
			`too many attachments (${paths.length} > ${MAX_ATTACHMENTS})`,
		);
	}
	return paths.map((p) => {
		const abs = path.resolve(p);
		let st;
		try {
			st = statSync(abs);
		} catch {
			throw new DelegateError("agent_error", `attachment not found: ${abs}`);
		}
		if (!st.isFile()) {
			throw new DelegateError(
				"agent_error",
				`attachment is not a file: ${abs}`,
			);
		}
		return {
			url: pathToFileURL(abs).href,
			filename: path.basename(abs),
			mediaType:
				ATTACHMENT_MIME_BY_EXT[path.extname(abs).toLowerCase()] ??
				"application/octet-stream",
		};
	});
}
