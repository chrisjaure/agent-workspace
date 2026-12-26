// Shared sanitizer for per-session state file names under the agent
// state dir: session ids and job ids become path segments here.
export function safePathSegment(value: string): string {
	return value.replaceAll(/[^A-Za-z0-9_-]/g, "_");
}
